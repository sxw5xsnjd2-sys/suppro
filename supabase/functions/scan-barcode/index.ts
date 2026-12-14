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
import { enforceEdgeFunctionQuota } from "../_shared/quota.ts";
import { authenticateSupabaseUser } from "../_shared/revenuecat.ts";
import { createScanBarcodeHandler } from "../_shared/scan-barcode-handler.js";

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
  persistProviderProduct: async ({ userId, provider, product, barcode, barcodeType }) => {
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
        body: JSON.stringify({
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
  },
  lookupProviders: ({ barcode, barcodeType, purpose }) =>
    resolveBarcodeFromProviders({
      barcode,
      barcodeType,
      purpose,
      config: readBarcodeProviderConfig((name: string) => Deno.env.get(name)),
      fetchImpl: fetch,
    }),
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
