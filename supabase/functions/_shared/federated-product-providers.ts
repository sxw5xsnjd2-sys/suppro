import { sameBarcode } from "./barcode-providers.js";
import { buildVerifiedDsldBody, normalizeDsldLabelId } from "./persist-product-policy.js";
import {
  buildProductEvidenceScoreData,
  scoreMatchedIngredientsForProduct,
} from "../../../features/supplements/recommendedDoseScoring.js";
import {
  CATALOGUE_PAGE_SIZE,
  FEDERATED_SEARCH_CACHE_VERSION,
  MAX_EAN_SEARCH_PAGES,
  MAX_EAN_SEARCH_RESULTS,
  fetchBoundedEanPages,
  mergeFederatedCandidates,
  normalizeFederatedCandidate,
  getSearchWords,
  normalizeSearchBarcode,
} from "./federated-product-search-policy.js";

const DSLD_BASE_URL = "https://api.ods.od.nih.gov/dsld/v9";
const EAN_SEARCH_BASE_URL = "https://api.ean-search.org/api";
const GO_UPC_BASE_URL = "https://go-upc.com/api/v1/code";
const FETCH_TIMEOUT_MS = 1_250;

type SupabaseClient = any;

function trimString(value: unknown): string {
  return typeof value === "string" ? value.trim() : "";
}

function firstString(...values: unknown[]) {
  return values.map(trimString).find(Boolean) ?? "";
}

function providerError(response: Response) {
  const error = new Error(`Provider request failed with status ${response.status}`) as Error & {
    status?: number;
  };
  error.status = response.status;
  return error;
}

async function fetchJson(url: URL | string, options: RequestInit = {}) {
  const controller = new AbortController();
  const timeoutId = setTimeout(() => controller.abort(), FETCH_TIMEOUT_MS);
  try {
    const response = await fetch(url, { ...options, signal: controller.signal });
    if (!response.ok) throw providerError(response);
    return await response.json();
  } finally {
    clearTimeout(timeoutId);
  }
}

function evidenceSnapshot(score: unknown) {
  return typeof score === "number" && Number.isFinite(score) && score >= 0 && score <= 100
    ? {
        type: "overall_product_evidence",
        score,
        calculatedAt: new Date().toISOString(),
        calculationVersion: "recommended-dose-product-evidence.v1",
      }
    : null;
}

async function calculateCachedProductEvidence(
  ingredientRows: any[],
  supplementsByCatalogId: Map<string, any>,
  servingSizeText: string,
) {
  if (!ingredientRows?.length || !supplementsByCatalogId.size) return null;
  const matches = ingredientRows.map((row: any) => ({
    catalogId: trimString(row?.canonical_supplement_id),
    catalogName: trimString(supplementsByCatalogId.get(trimString(row?.canonical_supplement_id))?.name),
    ingredientName: trimString(row?.canonical_name),
    ingredientRaw: trimString(row?.canonical_name),
    dosageValue: Number.isFinite(Number(row?.dosage_value)) ? Number(row.dosage_value) : null,
    dosageUnit: trimString(row?.dosage_unit) || null,
    dosageOriginalText: trimString(row?.dosage_original_text) || null,
    dosageDisplay: trimString(row?.dosage_original_text) || null,
    chemicalForm: trimString(row?.chemical_form) || null,
    amountBasis: trimString(row?.amount_basis) || null,
    doseConfidence: trimString(row?.dose_confidence) || null,
    doseReviewReason: trimString(row?.dose_review_reason) || null,
  }));
  const scored = scoreMatchedIngredientsForProduct({
    matchedIngredients: matches,
    supplementsByCatalogId,
    servingSizeText,
  });
  const comparable = scored.filter((row: any) => Number.isFinite(row?.evidenceScore));
  if (!comparable.length || comparable.some((row: any) => row?.doseComparisonValid !== true)) return null;
  return evidenceSnapshot(buildProductEvidenceScoreData(scored)?.evidenceScore);
}

async function loadProductEvidenceSnapshots(adminSupabase: SupabaseClient, rows: any[]) {
  const productIds = rows.map((row) => trimString(row?.product_id)).filter(Boolean);
  if (!productIds.length) return new Map<string, any>();
  const { data: ingredientRows, error: ingredientError } = await adminSupabase
    .from("product_active_ingredients")
    .select(
      "product_id, canonical_supplement_id, canonical_name, dosage_value, dosage_unit, dosage_original_text, chemical_form, amount_basis, dose_confidence, dose_review_reason",
    )
    .in("product_id", productIds)
    .eq("ingredient_type", "active");
  if (ingredientError || !ingredientRows?.length) return new Map<string, any>();

  const supplementIds = Array.from(new Set(
    ingredientRows.map((row: any) => trimString(row?.canonical_supplement_id)).filter(Boolean),
  ));
  if (!supplementIds.length) return new Map<string, any>();
  const { data: supplements, error: supplementError } = await adminSupabase
    .from("supplements")
    .select("id, name, evidence_score, recommended_dose_status, recommended_dose_json, dose_scoring_profile_json")
    .in("id", supplementIds);
  if (supplementError || !supplements?.length) return new Map<string, any>();

  const supplementsByCatalogId = new Map<string, any>(
    supplements.map((row: any) => [trimString(row?.id), row]),
  );
  const ingredientsByProduct = new Map<string, any[]>();
  ingredientRows.forEach((row: any) => {
    const productId = trimString(row?.product_id);
    ingredientsByProduct.set(productId, [...(ingredientsByProduct.get(productId) ?? []), row]);
  });
  return new Map(await Promise.all(rows.map(async (row: any) => {
    const productId = trimString(row?.product_id);
    return [productId, await calculateCachedProductEvidence(
      ingredientsByProduct.get(productId) ?? [],
      supplementsByCatalogId,
      trimString(row?.serving_size_text),
    )] as [string, any];
  })));
}

async function masterRowsToCandidates(adminSupabase: SupabaseClient, rows: any[]) {
  const snapshotsByProductId = await loadProductEvidenceSnapshots(adminSupabase, rows ?? []);
  return (rows ?? []).map((row: any) => ({
    provider: "master",
    providerStableId: trimString(row?.product_id),
    canonicalProductId: trimString(row?.product_id),
    name: firstString(row?.display_name, row?.product_id),
    brand: trimString(row?.brand_name) || null,
    barcode: normalizeSearchBarcode(row?.barcode) || null,
    imageUrl: trimString(row?.image_url) || null,
    servingSizeText: trimString(row?.serving_size_text) || null,
    verificationStatus: trimString(row?.verification_status) || "verified",
    completenessStatus: Number(row?.ingredient_count) > 0 ? "complete" : "incomplete",
    navigationDescriptor: {
      type: "canonical_product",
      productId: trimString(row?.product_id),
    },
    evidenceSnapshot: snapshotsByProductId.get(trimString(row?.product_id)) ?? null,
  }));
}

export function createFederatedSearchCache(adminSupabase: SupabaseClient, logDiagnostic: Function) {
  return {
    async get(cacheKey: string) {
      const { data, error } = await adminSupabase
        .from("supplement_product_search_cache")
        .select("cache_version, provider, normalized_query, provider_status, response_json, fetched_at, expires_at")
        .eq("cache_key", cacheKey)
        .maybeSingle();
      if (error) {
        logDiagnostic("cache_read", error);
        return null;
      }
      if (!data) return null;
      return {
        cacheVersion: data.cache_version,
        provider: data.provider,
        normalizedQuery: data.normalized_query,
        providerStatus: data.provider_status,
        results: Array.isArray(data.response_json) ? data.response_json : [],
        fetchedAt: data.fetched_at,
        expiresAt: data.expires_at,
      };
    },
    async set(cacheKey: string, value: any) {
      const { error } = await adminSupabase.from("supplement_product_search_cache").upsert({
        cache_key: cacheKey,
        cache_version: value.cacheVersion || FEDERATED_SEARCH_CACHE_VERSION,
        provider: value.provider,
        normalized_query: value.normalizedQuery,
        provider_status: value.providerStatus,
        response_json: value.results,
        fetched_at: value.fetchedAt,
        expires_at: value.expiresAt,
      }, { onConflict: "cache_key" });
      if (error) logDiagnostic("cache_write", error);
    },
  };
}

export function createFederatedProductProviders({
  adminSupabase,
  eanSearchToken,
}: {
  adminSupabase: SupabaseClient;
  eanSearchToken: string;
}) {
  return {
    // Every product whose name and brand hold all the words, then ones
    // containing the ingredient (see search_catalogue_products). Nothing is
    // left out for being unverified or missing an image or dose.
    async master(normalizedQuery: string, offset = 0) {
      const { data, error } = await adminSupabase.rpc("search_catalogue_products", {
        p_query: normalizedQuery,
        p_limit: CATALOGUE_PAGE_SIZE + 1,
        p_offset: offset,
      });
      if (error) throw error;
      const rows = data ?? [];
      return {
        results: await masterRowsToCandidates(adminSupabase, rows.slice(0, CATALOGUE_PAGE_SIZE)),
        hasMore: rows.length > CATALOGUE_PAGE_SIZE,
      };
    },

    async dsldCache(normalizedQuery: string) {
      const words = getSearchWords(normalizedQuery);
      if (!words.length) return { results: [] };
      let query = adminSupabase
        .from("dsld_products_cache")
        .select("dsld_id, product_name, brand_name, barcode_normalized, serving_size, source_url");
      for (const word of words) {
        query = query.or(`product_name.ilike."%${word}%",brand_name.ilike."%${word}%"`);
      }
      const { data, error } = await query.order("product_name").order("dsld_id").limit(8);
      if (error) throw error;
      return {
        results: (data ?? []).map((row: any) => ({
          provider: "dsld_cache",
          providerStableId: String(row.dsld_id),
          name: firstString(row.product_name, `DSLD ${row.dsld_id}`),
          brand: trimString(row.brand_name) || null,
          barcode: normalizeSearchBarcode(row.barcode_normalized) || null,
          servingSizeText: trimString(row.serving_size) || null,
          verificationStatus: "dsld_verified",
          completenessStatus: "complete",
        })),
      };
    },

    async dsldLive(normalizedQuery: string) {
      const url = new URL(`${DSLD_BASE_URL}/search-filter`);
      url.searchParams.set("q", normalizedQuery);
      url.searchParams.set("status", "2");
      url.searchParams.set("sort_by", "_score");
      url.searchParams.set("size", "8");
      const payload = await fetchJson(url, { headers: { accept: "application/json" } });
      const hits = Array.isArray(payload?.hits) ? payload.hits : Array.isArray(payload) ? payload : [];
      return {
        results: hits.map((hit: any) => {
          const source = hit?._source ?? hit;
          const stableId = firstString(hit?._id, source?.id, source?.labelId);
          return {
            provider: "dsld",
            providerStableId: stableId,
            name: firstString(source?.fullName, source?.productName, source?.product_name, source?.name),
            brand: firstString(source?.brandName, source?.brand_name) || null,
            barcode: normalizeSearchBarcode(firstString(source?.upcSku, source?.barcode)) || null,
            verificationStatus: "dsld_search_result",
            completenessStatus: "incomplete",
          };
        }).filter((row: any) => row.providerStableId && row.name),
      };
    },

    async ean(normalizedQuery: string) {
      if (!eanSearchToken) return { status: "config_blocked", results: [] };
      const rows = await fetchBoundedEanPages({
        maxPages: MAX_EAN_SEARCH_PAGES,
        limit: MAX_EAN_SEARCH_RESULTS,
        fetchPage: async (page: number) => {
          const url = new URL(EAN_SEARCH_BASE_URL);
          url.searchParams.set("op", "product-search");
          url.searchParams.set("format", "json");
          url.searchParams.set("name", normalizedQuery);
          url.searchParams.set("page", String(page));
          url.searchParams.set("token", eanSearchToken);
          const payload = await fetchJson(url, { headers: { accept: "application/json" } });
          return Array.isArray(payload) ? payload : [];
        },
      });
      return {
        results: rows.map((row: any) => ({
          provider: "ean_search",
          providerStableId: firstString(row?.ean, row?.id),
          name: trimString(row?.name),
          brand: trimString(row?.brand) || null,
          barcode: normalizeSearchBarcode(row?.ean) || null,
          imageUrl: firstString(row?.image, row?.imageUrl) || null,
          verificationStatus: "ean_search_unverified",
          completenessStatus: "incomplete",
        })).filter((row: any) => row.providerStableId && row.name),
      };
    },

    async go() {
      return { status: "config_blocked", results: [] };
    },
  };
}

async function fetchGoUpcBarcode(
  barcode: string,
  goUpcApiKey: string,
  telemetry?: any,
) {
  if (!barcode || !goUpcApiKey) return null;
  const finish = telemetry?.start?.("external_provider_call", {
    provider: "go_upc",
  });
  try {
    const payload = await fetchJson(`${GO_UPC_BASE_URL}/${encodeURIComponent(barcode)}`, {
      headers: { Authorization: `Bearer ${goUpcApiKey}`, accept: "application/json" },
    });
    finish?.({ found: Boolean(payload?.product), success: true });
    return payload;
  } catch (error) {
    if (Number((error as any)?.status) === 404) {
      finish?.({ found: false, httpStatus: 404, success: true });
      return null;
    }
    finish?.({ success: false, error });
    throw error;
  }
}

async function invokeExistingPersistence({
  supabaseUrl,
  serviceRoleKey,
  payload,
  telemetry,
}: any) {
  const response = await fetch(`${supabaseUrl}/functions/v1/persist-go-upc-product`, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${serviceRoleKey}`,
      apikey: serviceRoleKey,
      "Content-Type": "application/json",
      "x-trace-id": telemetry?.traceId || "",
      "x-latency-flow": telemetry?.flow || "external_product_selection",
      "x-latency-action": telemetry?.action || "select_external_product",
    },
    body: JSON.stringify(payload),
    signal: AbortSignal.timeout(3500),
  });
  if (!response.ok) throw providerError(response);
  return await response.json();
}

export async function loadCanonicalProduct(adminSupabase: SupabaseClient, productId: string) {
  const { data, error } = await adminSupabase
    .from("supplement_products_master")
    .select("product_id, barcode, display_name, serving_size_text, ingredient_count, image_url, verification_status")
    .eq("product_id", productId)
    .maybeSingle();
  if (error) throw error;
  if (!data) return null;
  return (await masterRowsToCandidates(adminSupabase, [data]))[0] ?? null;
}

export async function resolveExternalCandidate({
  candidate,
  userId,
  adminSupabase,
  supabaseUrl,
  serviceRoleKey,
  goUpcApiKey,
  telemetry,
}: any) {
  if (candidate.canonicalProductId) {
    return await loadCanonicalProduct(adminSupabase, candidate.canonicalProductId);
  }

  let descriptor: any = { ...candidate };
  let persistencePayload: any = null;
  let sourceId = "";
  if (candidate.provider === "dsld" || candidate.provider === "dsld_cache") {
    sourceId = normalizeDsldLabelId(candidate.providerStableId);
    if (sourceId) {
      const label = await fetchJson(`${DSLD_BASE_URL}/label/${sourceId}`, {
        headers: { accept: "application/json" },
      });
      const rawCode = trimString(label?.upcSku);
      const barcode = /^[0-9 -]+$/.test(rawCode) ? rawCode.replace(/[ -]/g, "") : rawCode;
      if (barcode && (!candidate.barcode || sameBarcode(barcode, candidate.barcode)) &&
          (!label.id || normalizeDsldLabelId(label.id) === sourceId)) {
        persistencePayload = buildVerifiedDsldBody({ label, barcode, barcodeType: "" });
      }
    }
  } else if (candidate.provider === "ean_search" && candidate.barcode &&
             sameBarcode(candidate.providerStableId, candidate.barcode)) {
    const payload = await fetchGoUpcBarcode(candidate.barcode, goUpcApiKey, telemetry);
    const productName = trimString(payload?.product?.name);
    if (productName && sameBarcode(String(payload?.code ?? ""), candidate.barcode)) {
      sourceId = candidate.barcode;
      persistencePayload = {
        barcode: sourceId, barcodeType: "", productName, source: "go_upc",
        brand: trimString(payload.product.brand),
        ingredientsText: firstString(payload.product.ingredients?.text, payload.product.ingredients),
        imageUrl: trimString(payload.product.imageUrl),
      };
    }
  }

  if (persistencePayload) {
    descriptor = { ...descriptor, name: persistencePayload.productName, brand: persistencePayload.brand,
      barcode: persistencePayload.barcode, imageUrl: persistencePayload.imageUrl || null,
      servingSizeText: persistencePayload.servingSizeText || null, evidenceSnapshot: null,
      verificationStatus: persistencePayload.source === "dsld" ? "dsld_verified" : "go_upc_unverified" };
  } else {
    descriptor = { ...descriptor, verificationStatus: "unverified", completenessStatus: "incomplete", evidenceSnapshot: null };
  }
  if (!persistencePayload) {
    return normalizeFederatedCandidate(descriptor, candidate.provider);
  }
  const finishPersistence = telemetry?.start?.("product_persistence", {
    provider: "supabase",
  });
  let persisted;
  try {
    persisted = await invokeExistingPersistence({
      supabaseUrl,
      serviceRoleKey,
      payload: { ...persistencePayload, onBehalfOfUserId: userId },
      telemetry,
    });
    finishPersistence?.({ found: Boolean(persisted?.productId), success: true });
  } catch (error) {
    finishPersistence?.({ success: false, error });
    throw error;
  }
  const canonicalProductId = trimString(persisted?.productId);
  if (!canonicalProductId) return normalizeFederatedCandidate(descriptor, candidate.provider);

  const sourceRows = [{ provider: persistencePayload.source, stableId: sourceId }];
  const finishProvenance = telemetry?.start?.("provenance_writes", {
    provider: "supabase",
  });
  const { error: provenanceError } = await adminSupabase
    .from("supplement_product_source_links")
    .upsert(sourceRows.map((source) => ({
      source: source.provider,
      provider_stable_id: source.stableId,
      normalized_barcode: persistencePayload.barcode,
      canonical_product_id: canonicalProductId,
      source_metadata: { verificationStatus: descriptor.verificationStatus },
    })), { onConflict: "source,provider_stable_id", ignoreDuplicates: true });
  if (provenanceError) {
    finishProvenance?.({ success: false, error: provenanceError });
    throw provenanceError;
  }
  finishProvenance?.({ rowCount: sourceRows.length, success: true });
  const finishEvidenceReload = telemetry?.start?.("evidence_reload", {
    provider: "supabase",
  });
  let canonical;
  try {
    canonical = await loadCanonicalProduct(adminSupabase, canonicalProductId);
    finishEvidenceReload?.({ found: Boolean(canonical), success: true });
  } catch (error) {
    finishEvidenceReload?.({ success: false, error });
    throw error;
  }
  const resolvedDescriptor = normalizeFederatedCandidate({
    ...descriptor,
    canonicalProductId,
  }, candidate.provider);
  return canonical && resolvedDescriptor
    ? mergeFederatedCandidates(canonical, resolvedDescriptor)
    : canonical ?? resolvedDescriptor;
}

export function createFederatedDiagnosticLogger(functionName: string, _secrets: string[]) {
  return (stage: string, error: unknown) => {
    console.error(`[${functionName}] provider operation failed`, {
      stage,
      status: error instanceof Response ? error.status : undefined,
    });
  };
}
