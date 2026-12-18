import { edgeMeasurement } from "../_shared/edge-measurement.ts";
import "jsr:@supabase/functions-js/edge-runtime.d.ts";
import { createClient } from "https://esm.sh/@supabase/supabase-js@2";
import {
  admitMonthlyUsage,
  finalizeMonthlyUsage,
  grantScanRecovery,
  releaseMonthlyUsage,
  resolveAccountTier,
} from "../_shared/access.ts";
import { SCAN_RESERVATION_TTL_SECONDS } from "../_shared/access-policy.js";
import {
  readBarcodeProviderConfig,
  resolveBarcodeFromProviders,
} from "../_shared/barcode-providers.js";
import { createDsldCacheReader, lookupDsldScanMatch } from "../_shared/dsld-scan-match.js";
import {
  createGuardedLabelFetcher,
  createInflightCoalescer,
  createSupabaseDsldGuard,
} from "../_shared/dsld-guard.js";
import { buildVerifiedDsldBody, fetchDsldLabel } from "../_shared/persist-product-policy.js";
import { createProductQualityLoader } from "../_shared/product-quality.js";
import { enforceEdgeFunctionQuota } from "../_shared/quota.ts";
import { authenticateSupabaseUser } from "../_shared/revenuecat.ts";
import { createScanBarcodeHandler } from "../_shared/scan-barcode-handler.js";
import { MASTER_SCAN_PRODUCT_COLUMNS } from "../../../features/scanner/masterScanProduct.js";

// Barcode scans: free monthly allowance plus every external product-data
// provider. Provider credentials (HEALTHCARE_API_KEY, GO_UPC_API_KEY,
// EAN_SEARCH_TOKEN) are Edge Function secrets and never reach the app.

const corsHeaders = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers":
    "authorization, x-client-info, apikey, content-type",
};

const supabaseUrl = Deno.env.get("SUPABASE_URL") ?? "";
const serviceRoleKey = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY") ?? "";
const adminSupabase = supabaseUrl && serviceRoleKey
  ? createClient(supabaseUrl, serviceRoleKey, {
    auth: { persistSession: false, autoRefreshToken: false },
  })
  : null;

// The server-side catalogue save after a provider lookup (AI enrichment is
// off by default, so this is a short database write). Allows for a cold start
// of persist-go-upc-product: without the saved record the app has no product
// id to add to the Stack for this scan. Same bound as resolve-supplement-product.
const PERSIST_TIMEOUT_MS = 3500;

// Stage B "resolve": DSLD is looked up here instead of on the device. Each
// NIH request is bounded (the device had no limit); at most three run at a
// time, with the same candidates and ranking as the app.
// Off unless SCAN_DSLD_LOOKUP_ENABLED=true, exactly like the app's
// EXPO_PUBLIC_ENABLE_DSLD_LOOKUP: set both to the same value so moving the
// lookup to the server never changes which products are found.
//
// NIH safeguards (_shared/dsld-guard.js, migration 20261214180000): a shared
// hourly request budget below NIH's 1,000 per IP (SCAN_DSLD_GLOBAL_HOURLY_LIMIT,
// default 700), a circuit breaker for throttling and repeated failures that
// every instance sees, and a per-member budget of uncached lookups
// (SCAN_DSLD_ACCOUNT_HOURLY_LIMIT, default 30). Identical lookups running at
// once in this instance share one NIH lookup.
const DSLD_REQUEST_TIMEOUT_MS = 4000;
const dsldEnabled = (Deno.env.get("SCAN_DSLD_LOOKUP_ENABLED") ?? "").trim().toLowerCase() === "true";
const readCachedDsldMatch = adminSupabase ? createDsldCacheReader(adminSupabase) : null;
const loadProductQuality = adminSupabase ? createProductQualityLoader(adminSupabase) : null;
const { guard: dsldGuard } = createSupabaseDsldGuard({
  adminSupabase,
  enforceEdgeFunctionQuota,
  env: (name: string) => Deno.env.get(name),
});
const coalesceDsldLookup = createInflightCoalescer();

// Overall time for resolve's lookups (catalogue, DSLD, providers).
const resolveDeadlineMs = (() => {
  const value = Number((Deno.env.get("SCAN_RESOLVE_DEADLINE_MS") ?? "").trim());
  return Number.isInteger(value) && value >= 5000 && value <= 45000 ? value : 25000;
})();

async function lookupDsldGuarded(
  { barcode, barcodeType, userId }: { barcode: string; barcodeType: string; userId: string },
) {
  if (!dsldGuard) {
    return { checked: true, cacheHit: false, confidence: null, dsldMatch: null, lookupError: true, skipped: "guard_unavailable" };
  }
  return coalesceDsldLookup(`${barcodeType}:${barcode}`, async () => {
    const result = await lookupDsldScanMatch({
      barcode,
      barcodeType,
      readCache: readCachedDsldMatch,
      fetchImpl: fetch,
      timeoutMs: DSLD_REQUEST_TIMEOUT_MS,
      parallel: true,
      admitRequests: dsldGuard.admitter(userId),
    });
    await dsldGuard.report(result.network);
    return result;
  });
}

// A single label read (DSLD cache hits, to save NIH's own label), inside the
// shared budget and circuit breaker.
const fetchDsldLabelGuarded = createGuardedLabelFetcher({
  guard: dsldGuard,
  fetchLabel: fetchDsldLabel,
  fetchImpl: fetch,
});

// Internal save through persist-go-upc-product for the member (their quota
// still applies). Bounded so a slow save never holds up the scan.
async function persistForMember(body: Record<string, unknown>) {
  if (!supabaseUrl || !serviceRoleKey) return null;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), PERSIST_TIMEOUT_MS);
  try {
    const response = await fetch(`${supabaseUrl}/functions/v1/persist-go-upc-product`, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${serviceRoleKey}`,
        apikey: serviceRoleKey,
        "Content-Type": "application/json",
      },
      body: JSON.stringify(body),
      signal: controller.signal,
    });
    if (!response.ok) return null;
    const saved = await response.json();
    return saved && typeof saved === "object" && saved.productId ? saved : null;
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

const handler = createScanBarcodeHandler({
  authenticate: (authHeader: string | null) =>
    authenticateSupabaseUser({ adminSupabase, authHeader }),
  enforceQuota: (userId: string) =>
    enforceEdgeFunctionQuota({
      adminSupabase,
      policyKey: "scan-barcode",
      userId,
    }),
  resolveTier: (userId: string) =>
    resolveAccountTier({ adminSupabase, userId }),
  admit: ({ userId, operationId, resourceKey, isPremium }) =>
    admitMonthlyUsage(adminSupabase, {
      userId,
      feature: "scan",
      operationId,
      resourceKey,
      isPremium,
      ttlSeconds: SCAN_RESERVATION_TTL_SECONDS,
    }),
  finalize: ({ userId, operationId, resourceKey, result }) =>
    finalizeMonthlyUsage(adminSupabase, {
      userId,
      operationId,
      resourceKey,
      result,
    }),
  release: ({ userId, operationId }) =>
    releaseMonthlyUsage(adminSupabase, { userId, operationId }),
  grantRecovery: ({ userId, operationId, resourceKey, reason }) =>
    grantScanRecovery(adminSupabase, {
      userId,
      operationId,
      resourceKey,
      reason,
    }),
  findCatalogProduct: async (barcodes: string[]) => {
    const { data, error } = await adminSupabase
      .from("supplement_products_master")
      .select("product_id, ingredient_count")
      .in("barcode", barcodes)
      .limit(5);
    if (error) throw new Error("catalogue_lookup_failed");
    const rows = Array.isArray(data) ? data : [];
    return {
      productId: rows.find((row) => Number(row?.ingredient_count) > 0)?.product_id ?? rows[0]?.product_id ?? null,
      found: rows.length > 0,
      hasIngredients: rows.some((row) => Number(row?.ingredient_count) > 0),
    };
  },
  // The server saves what it fetched itself, through persist-go-upc-product
  // as an internal caller (the member's quota still applies). Bounded so a
  // slow save never holds up the scan.
  persistProviderProduct: ({ userId, provider, product, barcode, barcodeType }) =>
    persistForMember({
      source: provider,
      barcode,
      barcodeType,
      productName: product?.productName,
      brand: product?.brand,
      servingSizeText: product?.servingSizeText,
      ingredientsText: product?.ingredientsText,
      imageUrl: product?.imageUrl,
      imageSourceUrl: product?.imageSourceUrl,
      imageProvider: product?.imageProvider,
      onBehalfOfUserId: userId,
    }),
  // Stage B "resolve".
  findCatalogRows: async (barcodes: string[]) => {
    const { data, error } = await adminSupabase
      .from("supplement_products_master")
      .select(`${MASTER_SCAN_PRODUCT_COLUMNS}, ingredient_count`)
      .in("barcode", barcodes)
      .limit(10);
    if (error) throw new Error("catalogue_lookup_failed");
    return Array.isArray(data) ? data : [];
  },
  lookupDsld: lookupDsldGuarded,
  fetchDsldLabel: fetchDsldLabelGuarded,
  // The label the server fetched itself, saved through the same verified
  // DSLD body a member's save is rebuilt into, so no second NIH fetch.
  persistDsldLabel: ({ userId, label, barcode, barcodeType }) => {
    const body = buildVerifiedDsldBody({ label, barcode, barcodeType });
    return body ? persistForMember({ ...body, onBehalfOfUserId: userId }) : Promise.resolve(null);
  },
  loadProductQuality: (args) => loadProductQuality ? loadProductQuality(args) : Promise.resolve(null),
  dsldEnabled,
  resolveDeadlineMs,
  admitProviderLookup: (userId: string) =>
    enforceEdgeFunctionQuota({
      adminSupabase,
      policyKey: "scan-provider-lookup",
      userId,
    }),
  lookupProviders: ({ barcode, barcodeType, purpose, signal }) =>
    resolveBarcodeFromProviders({
      barcode,
      barcodeType,
      purpose,
      config: readBarcodeProviderConfig((name: string) => Deno.env.get(name)),
      fetchImpl: fetch,
      signal,
    }),
  measurement: edgeMeasurement(adminSupabase),
  corsHeaders,
});

Deno.serve((req) => {
  if (!adminSupabase && req.method !== "OPTIONS") {
    return new Response(
      JSON.stringify({ error: "Barcode scanning is temporarily unavailable." }),
      {
        status: 500,
        headers: { ...corsHeaders, "Content-Type": "application/json" },
      },
    );
  }
  return handler(req);
});
