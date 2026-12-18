import "jsr:@supabase/functions-js/edge-runtime.d.ts";
import { catalogueBarcode } from "../_shared/barcode-identity.js";
import { createClient } from "https://esm.sh/@supabase/supabase-js@2";
import { refreshProductScoreInBackground } from "../_shared/product-score-refresh.ts";
import { canonicalizeBarcodeType, isRetailBarcodeType, isValidBarcode, normalizeBarcode as normalizeBarcodeValue, lookupOpenFoodFacts } from "../_shared/barcode-providers.js";
import {
  createAiEnrichmentGate,
  PERSIST_CALLERS,
  createPersistRequestAuthorizer,
  fetchDsldLabel,
  readPersistSecurityConfig,
} from "../_shared/persist-product-policy.js";
import { enforceEdgeFunctionQuota } from "../_shared/quota.ts";
import { createGuardedLabelFetcher, createSupabaseDsldGuard } from "../_shared/dsld-guard.js";
import { authenticateSupabaseUser } from "../_shared/revenuecat.ts";
import { internalErrorResponseBody, logInternalError } from "../_shared/safe-error-response.js";
import { createAiUsageLedger } from "../_shared/ai-usage-ledger.ts";
import {
  createLatencyTrace,
  instrumentEdgeRequest,
} from "../../../src/lib/latencyTelemetry.js";

type LatencyTrace = ReturnType<typeof createLatencyTrace>;

const corsHeaders = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers":
    "authorization, x-client-info, apikey, content-type, x-trace-id, x-latency-flow, x-latency-action",
  "Access-Control-Expose-Headers": "x-trace-id, x-edge-duration-ms, server-timing",
};

const supabaseUrl = Deno.env.get("SUPABASE_URL");
const supabaseServiceRoleKey = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY");
const openAiApiKey = Deno.env.get("OPENAI_API_KEY");
const OPENAI_MODEL = "gpt-4.1-mini";
const OPENAI_ENRICHMENT_TIMEOUT_MS = 10_000;
const OPENAI_ENRICHMENT_MAX_OUTPUT_TOKENS = 600;


const adminSupabase = supabaseUrl && supabaseServiceRoleKey
  ? createClient(supabaseUrl, supabaseServiceRoleKey)
  : null;

// Who may save, and what (see _shared/persist-product-policy.js). Members'
// product data is re-fetched from a free source or not saved at all.
const persistSecurityConfig = readPersistSecurityConfig((name: string) =>
  Deno.env.get(name)
);
const enforceQuota = (args: {
  policyKey: string;
  userId: string;
  dailyLimitOverride?: number;
}) => enforceEdgeFunctionQuota({ adminSupabase, ...args });
const authorizePersistRequest = createPersistRequestAuthorizer({
  authenticateUser: (authHeader: string) =>
    authenticateSupabaseUser({ adminSupabase, authHeader }),
  enforceQuota,
  // NIH re-check of a member's DSLD save, inside scan-barcode's shared NIH
  // budget and circuit breaker (_shared/dsld-guard.js).
  fetchDsldLabel: createGuardedLabelFetcher({
    guard: createSupabaseDsldGuard({
      adminSupabase,
      enforceEdgeFunctionQuota: null,
      env: (name: string) => Deno.env.get(name),
    }).guard,
    fetchLabel: fetchDsldLabel,
    fetchImpl: fetch,
  }),
  lookupOpenFoodFacts: (barcode: string, barcodeType: string) =>
    lookupOpenFoodFacts({ barcode, barcodeType, fetchImpl: fetch }),
  config: persistSecurityConfig,
  serviceRoleKey: supabaseServiceRoleKey ?? "",
  internalServiceRoleKey: Deno.env.get("INTERNAL_SERVICE_ROLE_KEY") ?? "",
});
const allowAiEnrichment = createAiEnrichmentGate({
  config: persistSecurityConfig,
  enforceQuota,
  claimProduct: async (barcode: string) => {
    const { data, error } = await adminSupabase!.rpc("claim_scan_ingredient_research", { p_barcode: barcode });
    return !error && data === true;
  },
});

function jsonResponse(
  data: unknown,
  status = 200,
  extraHeaders: Record<string, string> = {},
) {
  return new Response(JSON.stringify(data), {
    status,
    headers: {
      ...corsHeaders,
      "Content-Type": "application/json",
      ...extraHeaders,
    },
  });
}

function trimString(value: unknown): string {
  return typeof value === "string" ? value.trim() : "";
}

function normalizeProvisionalIngredientText(value: unknown) {
  return trimString(value)
    .normalize("NFKC")
    .replace(
      /[\u00AD\u034F\u061C\u115F\u1160\u17B4\u17B5\u180B-\u180F\u200B-\u200F\u202A-\u202E\u2060-\u206F\uFE00-\uFE0F\uFEFF]/g,
      "",
    )
    .replace(/\s+/g, " ")
    .trim();
}

function sanitizeStringArray(value: unknown): string[] {
  if (!Array.isArray(value)) {
    return [];
  }

  return value
    .map((item) => normalizeProvisionalIngredientText(item))
    .filter(Boolean);
}

function normalizeDosageUnit(value: string) {
  const normalized = trimString(value).toLowerCase().replace(/[µμ]/g, "u");
  if (!normalized) {
    return null;
  }
  if (normalized === "ug") {
    return "mcg";
  }
  if (normalized === "iu") {
    return "IU";
  }
  return normalized;
}

function stripProvisionalMarketingText(value: string) {
  const trimmed = normalizeProvisionalIngredientText(value)
    .replace(
      /^(?:the supplement includes key ingredients such as|the supplement includes|key ingredients(?: include| are| such as)?|includes key ingredients such as|ingredients include|contains)\s+/i,
      "",
    );

  const keptSentences = trimmed
    .split(/(?<!\d)[.!?]+(?!\d)/)
    .map((sentence) => normalizeProvisionalIngredientText(sentence))
    .filter(Boolean)
    .filter(
      (sentence) =>
        !/^(?:these components|these ingredients|carefully selected|selected to|designed to|formulated to|to support|supporting|helps?\b|helping\b|promotes?\b|promoting\b|provides?\b|providing\b)/i
          .test(sentence),
    )
    .map((sentence) =>
      sentence.replace(
        /\b(?:these components|these ingredients|carefully selected|selected to|designed to|formulated to|to support|supporting|helps?\b|helping\b|promotes?\b|promoting\b|provides?\b|providing\b).*$/i,
        "",
      )
    )
    .map((sentence) => normalizeProvisionalIngredientText(sentence))
    .filter(Boolean);

  return keptSentences.join(", ");
}

function titleCaseFallback(value: string) {
  if (!value || /[A-Z]/.test(value)) {
    return value;
  }

  return value.replace(/\b[a-z]/g, (match) => match.toUpperCase());
}

function normalizeProvisionalIngredientName(
  value: string,
  preferVitaminPrefix: boolean,
) {
  let next = normalizeProvisionalIngredientText(value)
    .replace(/^ingredients?\s*:\s*/i, "")
    .replace(/^(?:and|with|plus)\b[\s,:-]*/i, "")
    .replace(/^[,;:•·-]+/, "")
    .replace(/[,;:•·-]+$/, "")
    .trim();

  if (!next) {
    return { name: "", carriesVitaminContext: preferVitaminPrefix };
  }

  let carriesVitaminContext = preferVitaminPrefix;
  if (/^vitamins?\s+/i.test(next)) {
    next = next.replace(/^vitamins?\s+/i, "").trim();
    carriesVitaminContext = true;
  } else if (/^minerals?\s+/i.test(next)) {
    next = next.replace(/^minerals?\s+/i, "").trim();
  }

  const vitaminCodeMatch = next.match(/^([A-Za-z])(?:[\s-]*([0-9]{0,2}))?$/);
  if (
    vitaminCodeMatch &&
    (carriesVitaminContext ||
      /^(?:A|B|C|D|E|K)$/i.test(vitaminCodeMatch[1]))
  ) {
    const vitaminSuffix = `${vitaminCodeMatch[1].toUpperCase()}${
      vitaminCodeMatch[2] ?? ""
    }`;
    return {
      name: `Vitamin ${vitaminSuffix}`,
      carriesVitaminContext: true,
    };
  }

  const explicitVitaminMatch = next.match(
    /^vitamin\s+([A-Za-z])(?:[\s-]*([0-9]{0,2}))?$/i,
  );
  if (explicitVitaminMatch) {
    return {
      name: `Vitamin ${explicitVitaminMatch[1].toUpperCase()}${
        explicitVitaminMatch[2] ?? ""
      }`,
      carriesVitaminContext: true,
    };
  }

  return {
    name: titleCaseFallback(next),
    carriesVitaminContext,
  };
}

function parseProvisionalIngredient(
  value: string,
  preferVitaminPrefix: boolean,
) {
  let next = normalizeProvisionalIngredientText(value)
    .replace(
      /\b(?:these components|these ingredients|carefully selected|selected to|designed to|formulated to|to support|supporting|helps?\b|helping\b|promotes?\b|promoting\b|provides?\b|providing\b).*$/i,
      "",
    )
    .trim();

  if (!next) {
    return { ingredient: null, carriesVitaminContext: preferVitaminPrefix };
  }

  const dosageMatch = next.match(
    /\b(\d+(?:[.,]\d+)?)\s*(mg|mcg|µg|μg|ug|g|kg|iu|ml|l)\b/i,
  );
  const dosageValue = dosageMatch
    ? Number.parseFloat(dosageMatch[1].replace(",", "."))
    : null;
  const dosageUnit = dosageMatch ? normalizeDosageUnit(dosageMatch[2]) : null;
  const dosageDisplay = Number.isFinite(dosageValue) && dosageUnit
    ? `${String(dosageValue).replace(/\.0$/, "")} ${dosageUnit}`
    : null;

  if (dosageMatch) {
    next = next
      .replace(
        /\(?\b\d+(?:[.,]\d+)?\s*(mg|mcg|µg|μg|ug|g|kg|iu|ml|l)\b(?:\s*\/\s*serving)?\)?/i,
        "",
      )
      .replace(/\(\s*\)/g, "")
      .trim();
  }

  const normalizedName = normalizeProvisionalIngredientName(
    next,
    preferVitaminPrefix,
  );
  if (!normalizedName.name) {
    return {
      ingredient: null,
      carriesVitaminContext: normalizedName.carriesVitaminContext,
    };
  }

  return {
    ingredient: {
      name: normalizedName.name,
      dosageValue: Number.isFinite(dosageValue) ? dosageValue : null,
      dosageUnit,
      dosageDisplay,
    },
    carriesVitaminContext: normalizedName.carriesVitaminContext,
  };
}

function buildProvisionalActiveIngredients(
  sourceIngredients: unknown,
  ingredientsText: string,
) {
  const providedIngredients = sanitizeStringArray(sourceIngredients);
  const normalizedText = stripProvisionalMarketingText(ingredientsText)
    .replace(/\s+(?:and|plus)\s+/gi, ", ");
  const rawIngredients = providedIngredients.length > 0
    ? providedIngredients
    : normalizedText
      .split(/\s*,\s*(?=[A-Za-z])|[;\n]+/)
      .map((item) => normalizeProvisionalIngredientText(item))
      .filter(Boolean);

  const parsedIngredients = [];
  const seenIngredients = new Set<string>();
  let carriesVitaminContext = false;

  rawIngredients.forEach((item) => {
    const parsed = parseProvisionalIngredient(item, carriesVitaminContext);
    carriesVitaminContext = parsed.carriesVitaminContext;

    if (!parsed.ingredient?.name) {
      return;
    }

    const key = [
      parsed.ingredient.name.toLowerCase(),
      parsed.ingredient.dosageDisplay ?? "",
    ].join("|");
    if (seenIngredients.has(key)) {
      return;
    }

    seenIngredients.add(key);
    parsedIngredients.push(parsed.ingredient);
  });

  return parsedIngredients.slice(0, 80);
}

function sanitizeDsldActiveIngredients(value: unknown) {
  if (!Array.isArray(value)) {
    return [];
  }

  const seenIngredients = new Set<string>();
  const ingredients = [];

  value.forEach((item) => {
    if (!item || typeof item !== "object") {
      return;
    }

    const row = item as Record<string, unknown>;
    const name = normalizeProvisionalIngredientText(row.name);
    if (!name) {
      return;
    }

    const dosageValueRaw = row.dosageValue;
    const dosageValue = typeof dosageValueRaw === "number" &&
        Number.isFinite(dosageValueRaw)
      ? dosageValueRaw
      : null;
    const dosageUnit = trimString(row.dosageUnit) || null;
    const dosageDisplay = trimString(row.dosageDisplay) ||
      (Number.isFinite(dosageValue) && dosageUnit
        ? `${dosageValue} ${dosageUnit}`
        : null);
    const ingredientType = trimString(row.ingredientType) || null;
    const parentBlend = trimString(row.parentBlend) || null;
    const key = [
      name.toLowerCase(),
      dosageDisplay ?? "",
      ingredientType ?? "",
      parentBlend ?? "",
    ].join("|");

    if (seenIngredients.has(key)) {
      return;
    }

    seenIngredients.add(key);
    ingredients.push({
      name,
      dosageValue,
      dosageUnit,
      dosageDisplay,
      ingredientType,
      parentBlend,
    });
  });

  return ingredients.slice(0, 120);
}

function getProvisionalBaseSource(source: string) {
  if (source === "ean_search" || source === "ean_search_plus_openai") {
    return "ean_search";
  }
  if (
    source === "open_food_facts" ||
    source === "open_food_facts_plus_openai"
  ) {
    return "open_food_facts";
  }
  if (source === "healthcare_api" || source === "healthcare_api_plus_openai") {
    return "healthcare_api";
  }
  return "go_upc";
}

function isProvisionalVerificationStatus(value: unknown) {
  const status = trimString(value);
  return (
    status === "go_upc_unverified" ||
    status === "ean_search_unverified" ||
    status === "open_food_facts_unverified" ||
    status === "healthcare_api_unverified"
  );
}

function getBodyByteLength(value: string) {
  return new TextEncoder().encode(value).length;
}

async function enrichIngredientsWithOpenAI({
  memberId,
  barcode,
  productName,
  brand,
  telemetry,
}: {
  memberId: string;
  barcode: string;
  productName: string;
  brand: string;
  telemetry?: LatencyTrace;
}) {
  if (!openAiApiKey || !productName) {
    return "";
  }

  const searchName = brand ? `${brand} ${productName}`.trim() : productName;
  const requestBodyBase = {
    model: OPENAI_MODEL,
    max_output_tokens: OPENAI_ENRICHMENT_MAX_OUTPUT_TOKENS,
    input: [
      {
        role: "system",
        content:
          "You find supplement product ingredient lists from public manufacturer or retailer label/product pages. Return only the full supplement ingredient list as plain text. Do not include marketing claims. If no reliable ingredient list is found, return an empty string.",
      },
      {
        role: "user",
        content: [
          "Use web search to find the ingredient list for this exact supplement product.",
          `Product name: ${searchName}`,
          `Brand: ${brand || "unknown"}`,
          `Barcode: ${barcode}`,
          "Only accept public manufacturer or retailer label/product pages.",
          "The product name plus brand or barcode must match.",
          "Reject near-matches, different flavours, variants, sizes, or similar products unless the page clearly identifies the same product.",
          "Return only the full supplement ingredient list as plain text, including amounts or dosages when available.",
          "Return an empty string if uncertain or if no reliable ingredient list is found.",
        ].join("\n"),
      },
    ],
  };

  {
    const toolType = "web_search";
    const finishResearch = telemetry?.start("openai_ingredient_research", {
      attempt: 1,
      provider: "openai",
      timeoutMs: OPENAI_ENRICHMENT_TIMEOUT_MS,
    });
    const controller = new AbortController();
    const timeoutId = setTimeout(
      () => controller.abort(),
      OPENAI_ENRICHMENT_TIMEOUT_MS,
    );

    try {
      // Usage ledger (Phase 1): tokens and web-search calls, not the text.
      const aiUsage = createAiUsageLedger({ adminSupabase, memberId });
      const response = await aiUsage.fetch("https://api.openai.com/v1/responses", {
        method: "POST",
        headers: {
          Authorization: `Bearer ${openAiApiKey}`,
          "Content-Type": "application/json",
        },
        signal: controller.signal,
        body: JSON.stringify({
          ...requestBodyBase,
          tools: [{ type: toolType }],
        }),
      }, { feature: "product_enrichment", requestedModel: OPENAI_MODEL });

      if (!response.ok) {
        console.error("[go-upc-persist] ingredient research failed", { status: response.status });
        finishResearch?.({ httpStatus: response.status, success: false });
        return "";
      }

      const data = await response.json();
      const output = Array.isArray(data?.output) ? data.output : [];
      const text = trimString(data?.output_text) || output
        .filter((item: { type: string }) => item?.type === "message")
        .flatMap((item: { content?: { type: string; text?: string }[] }) => item.content ?? [])
        .filter((part: { type: string }) => part?.type === "output_text")
        .map((part: { text?: string }) => trimString(part.text)).join("\n");

      if (!text || text.length < 5) {
        finishResearch?.({ found: false, success: true });
        return "";
      }

      finishResearch?.({ found: true, success: true });
      return text.slice(0, 4000);
    } catch (error) {
      finishResearch?.({ success: false, error });
      logInternalError(console, "[go-upc-persist] ingredient research unavailable");
      return "";
    } finally {
      clearTimeout(timeoutId);
    }
  }

  return "";
}

Deno.serve(async (request) => {
  if (request.method === "OPTIONS") {
    return new Response("ok", { headers: corsHeaders });
  }

  if (request.method !== "POST") return jsonResponse({ error: "Method not allowed." }, 405);
  return instrumentEdgeRequest(
    request,
    { flow: "product_persistence", action: "persist_external_product" },
    async (telemetry) => {
  if (!adminSupabase) {
    logInternalError(console, "[go-upc-persist] missing service configuration");
    return jsonResponse(
      internalErrorResponseBody({ code: "service_unavailable" }),
      503,
    );
  }

  const rawBodyText = await request.text();
  if (!trimString(rawBodyText)) {
    return jsonResponse(
      {
        error: "Request body is required.",
        code: "invalid_request_payload",
      },
      400,
    );
  }

  if (getBodyByteLength(rawBodyText) > 30_000) {
    return jsonResponse(
      {
        error: "Request payload is too large.",
        code: "payload_too_large",
      },
      413,
    );
  }

  let body;
  try {
    body = JSON.parse(rawBodyText);
  } catch {
    return jsonResponse(
      {
        error: "Request body must be valid JSON.",
        code: "invalid_request_payload",
      },
      400,
    );
  }
  if (!body || typeof body !== "object" || Array.isArray(body)) {
    return jsonResponse(
      { error: "Request body must be a JSON object.", code: "invalid_request_payload" },
      400,
    );
  }

  // Internal callers keep their trusted body; a member's body is replaced by
  // the server's own copy of the product, or the save is declined.
  const authorization = await authorizePersistRequest({
    authorizationHeader: request.headers.get("Authorization") ?? "",
    apiKeyHeader: request.headers.get("apikey") ?? "",
    body,
  });
  if (!authorization.ok) {
    return jsonResponse(
      authorization.body,
      authorization.status,
      authorization.headers ?? {},
    );
  }
  body = authorization.body;

  const barcodeType = canonicalizeBarcodeType(body?.barcodeType);
  const barcode = normalizeBarcodeValue(body?.barcode, barcodeType);
  const requestedSource = trimString(body?.source).toLowerCase();
  const source = requestedSource === "dsld"
    ? "dsld"
    : requestedSource === "ean_search"
    ? "ean_search"
    : requestedSource === "ean_search_plus_openai"
    ? "ean_search_plus_openai"
    : requestedSource === "open_food_facts"
    ? "open_food_facts"
    : requestedSource === "open_food_facts_plus_openai"
    ? "open_food_facts_plus_openai"
    : requestedSource === "go_upc_plus_openai"
    ? "go_upc_plus_openai"
    : requestedSource === "healthcare_api"
    ? "healthcare_api"
    : "go_upc";
  const isProvisionalSource = source !== "dsld";
  const provisionalBaseSource = getProvisionalBaseSource(source);
  const productName = trimString(body?.productName);
  const brand = trimString(body?.brand);
  const servingSizeText = trimString(body?.servingSizeText);
  let ingredientsText = trimString(body?.ingredientsText);
  const storageBarcode = catalogueBarcode(barcode, barcodeType);
  const hadRequestIngredientsText = Boolean(ingredientsText);
  const imageUrl = trimString(body?.imageUrl);
  const imageSourceUrl = trimString(body?.imageSourceUrl) || imageUrl;
  const imageProvider = trimString(body?.imageProvider) ||
    (imageUrl ? provisionalBaseSource : "");

  if (!barcode || !productName || !isValidBarcode(barcode, barcodeType)) {
    return jsonResponse(
      {
        error: "barcode, valid barcodeType, and productName are required.",
        code: "invalid_request_payload",
      },
      400,
    );
  }

  const dsldActiveIngredients = source === "dsld"
    ? sanitizeDsldActiveIngredients(body?.sourceIngredients)
    : [];
  const dsldConfidence = trimString(body?.dsldConfidence).toLowerCase();
  const hasExactDsldBarcodeMatch = body?.exactBarcodeMatch === true ||
    dsldConfidence === "high";

  if (
    source === "dsld" &&
    (!hasExactDsldBarcodeMatch || dsldActiveIngredients.length === 0)
  ) {
    return jsonResponse(
      {
        error:
          "DSLD persistence requires an exact high-confidence match with structured ingredients.",
        code: "invalid_request_payload",
      },
      400,
    );
  }

  // Paid AI research only when switched on and within limits; otherwise the
  // product is saved without ingredients and the app offers label photos.
  if (
    authorization.callerKind === PERSIST_CALLERS.INTERNAL &&
    isRetailBarcodeType(barcodeType) &&
    Deno.env.get("PERSIST_AI_PUBLIC_CATALOGUE_APPROVED") === "true" &&
    isProvisionalSource &&
    !ingredientsText &&
    (await allowAiEnrichment({ userId: authorization.userId, barcode: storageBarcode, barcodeType }))
  ) {
    ingredientsText = await enrichIngredientsWithOpenAI({
      memberId: authorization.userId,
      barcode,
      productName,
      brand,
      telemetry,
    });
  }
  const usedOpenAiIngredientEnrichment = Boolean(
    !hadRequestIngredientsText && ingredientsText,
  );
  const sourceForName =
    source === "open_food_facts" && usedOpenAiIngredientEnrichment
      ? "open_food_facts_plus_openai"
      : source;

  const structuredGoUpcIngredients = isProvisionalSource
    ? sanitizeDsldActiveIngredients(
      Array.isArray(body?.active_ingredients_json)
        ? body.active_ingredients_json
        : Array.isArray(body?.activeIngredientsJson)
        ? body.activeIngredientsJson
        : body?.sourceIngredients,
    )
    : [];
  const provisionalActiveIngredients = isProvisionalSource
    ? structuredGoUpcIngredients.length > 0
      ? structuredGoUpcIngredients
      : buildProvisionalActiveIngredients(
        body?.sourceIngredients,
        ingredientsText,
      )
    : [];

  const finishPersistence = telemetry.start("product_persistence_database_work", {
    provider: "supabase",
  });
  try {
    const { data: saved, error } = await adminSupabase.rpc("persist_scan_catalogue_product", {
      p_barcode: storageBarcode, p_source: isProvisionalSource ? provisionalBaseSource : "dsld", p_name: productName,
      p_data: {
        barcodeType, fullName: brand ? `${brand} ${productName}` : productName, nameSource: sourceForName,
        ingredientsText, servingSizeText, imageUrl, imageSourceUrl, imageProvider,
        activeIngredients: isProvisionalSource ? provisionalActiveIngredients : dsldActiveIngredients,
        // Link these ingredients for Add to Stack only when they are the
        // provider's or NIH's own label data, never AI-researched text.
        linkLabelIngredients: !usedOpenAiIngredientEnrichment && !source.includes("openai"),
      },
    });
    if (error || !saved?.master) throw new Error("catalogue_save_failed");
    const master = saved.master;
    if (saved.written) {
      refreshProductScoreInBackground({ adminSupabase, productId: saved.productId, reason: "external_product_canonicalized" });
    }
    finishPersistence({ success: true, ingredientCount: master.ingredient_count });
    return jsonResponse({
      productId: saved.productId, createdProduct: saved.createdProduct, barcode: master.barcode || barcode,
      displayName: master.display_name, nameSource: master.name_source, ingredientsText: saved.ingredientsText,
      servingSizeText: master.serving_size_text, activeIngredientsJson: master.active_ingredients_json,
      active_ingredients_json: master.active_ingredients_json, ingredientCount: master.ingredient_count,
      ingredient_count: master.ingredient_count, imageUrl: master.image_url, imageSourceUrl: master.image_source_url,
      imageProvider: master.image_provider, imageStatus: master.image_status, verificationStatus: master.verification_status,
      isProvisional: isProvisionalVerificationStatus(master.verification_status), preservedHigherQualityExisting: !saved.written,
      linkedIngredientCount: Number(saved.linkedIngredientCount) || 0,
    });
  } catch (error) {
    finishPersistence({ success: false, error });
    const requestId = logInternalError(console, "[go-upc-persist] failed");
    return jsonResponse(
      internalErrorResponseBody({
        message: "We couldn't save this product. Please try again.",
        code: "persistence_failed",
        requestId,
      }),
      500,
    );
  }
    },
  ).catch(() => jsonResponse(internalErrorResponseBody({
    code: "persistence_failed", requestId: logInternalError(console, "[go-upc-persist] request failed"),
  }), 503));
});
