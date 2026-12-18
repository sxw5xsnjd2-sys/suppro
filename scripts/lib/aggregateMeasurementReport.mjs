const LABELS = {
  catalogue: "Catalogue match among definitive catalogue checks",
  catalogue_availability: "Catalogue checks with a definitive answer",
  catalogue_ingredients: "Catalogue matches with recorded ingredients",
  fallback: "External fallback hit among definitive product lookups",
  fallback_availability: "External fallback lookups with a definitive answer",
  fallback_label: "External hits with ingredient text",
  photo_extraction: "Photo attempts returning active ingredient rows",
  provider: "Product hits among definitive provider responses",
  provider_availability: "Product attempts with a definitive provider response",
};

// Stage B rates (schemaVersion 4). Numerators and denominators are listed in
// docs/measurement.md; each line is independent of the others.
const STAGE_B_RESOLUTION_LABELS = {
  resolution: "Overall identification among completed barcode resolutions",
  resolution_availability: "Barcode resolutions completed without an unresolved failure",
  resolution_verified_record: "Identified products from SUPPRO, NIH or member-verified records",
  resolution_ingredient_data: "Identified products with any ingredient data",
  resolution_ingredient_match: "Matched active ingredients among identified products with ingredient data",
  resolution_quality_availability: "Identified products whose data quality could be read",
  resolution_dose_usable: "Products with matched actives and at least one usable dose",
  resolution_dose_complete: "Products with matched actives where every dose is usable",
  resolution_score_ready: "Identified products ready for a dose-adjusted benefit score",
};
const STAGE_B_PHOTO_LABELS = {
  photo_ocr: "Photo attempts where OCR read label text",
  photo_ocr_availability: "Photo attempts where OCR answered",
  photo_saved: "Photo attempts that saved a catalogue product",
  photo_recovery: "Photo attempts recovering a product with matched actives",
  photo_ingredient_match: "Saved photo products with matched actives",
  photo_dose_usable: "Saved photo products with at least one usable dose",
  photo_score_ready: "Saved photo products ready for a dose-adjusted benefit score",
};
const SOURCE_NAMES = { catalogue: "SUPPRO catalogue", dsld: "NIH DSLD", provider: "External provider" };
const PHOTO_CONTEXTS = {
  missing_product: "Not in catalogue",
  known_product: "Already in catalogue",
  unknown: "Catalogue context unknown",
};
const LATENCY_COHORTS = {
  all: "All resolutions",
  catalogue: "Catalogue",
  dsld: "NIH DSLD",
  provider: "External provider",
  not_found: "Genuine misses",
  unavailable: "Unavailable",
};
const SUPPORTED_SCHEMAS = new Set([3, 4]);

const VALUE = new Intl.NumberFormat("en-GB");
function count(n) { return VALUE.format(n ?? 0); }
function latency(ms) { return ms === 120001 ? "> 120000 ms" : `≤ ${ms} ms`; }
function rate(label, b) { return `${label} · ${b.percent}% (${b.volume} observations)`; }

function stageALine({ metric, cohort, buckets: b }, costs) {
  const prefix = cohort === "all" ? "" : `${cohort} · `;
  if (metric === "begins") return `  Admitted barcode starts · ${b.volume}`;
  if (Object.hasOwn(LABELS, metric)) return `  ${prefix}${rate(LABELS[metric], b)}`;
  if (metric === "provider_latency") {
    const tail = b.p95 == null ? "" : ` · p95 ${latency(b.p95)}`;
    return `  ${cohort} · p50 ${latency(b.p50)}${tail}`;
  }
  if (metric === "provider_requests") {
    const plan = costs.providers?.[cohort];
    const unitCost = plan?.pricing === "free" ? 0 : plan?.perRequest ??
      (plan?.monthlyFee != null && plan?.includedRequests > 0 ? plan.monthlyFee / plan.includedRequests : null);
    const spend = unitCost != null
      ? `${plan.currency ?? "GBP"} ${(unitCost * b.http).toFixed(2)} estimated allocation${plan.confirmed ? "" : " (unconfirmed)"}`
      : "cost unavailable";
    return `  ${cohort} · ~${count(b.http)} HTTP requests · ${spend}`;
  }
  if (metric === "api") {
    const estimated = Object.entries(b).filter(([key]) => key.startsWith("micros_"))
      .map(([key, v]) => v === 0 ? `< 1 ${key.slice(7)}` : `~${count(v / 1e6)} ${key.slice(7)}`);
    const totals = [["input_tokens", "input tokens"], ["cached_input_tokens", "cached"], ["output_tokens", "output tokens"], ["units", "units"]]
      .filter(([key]) => b[key] != null).map(([key, label]) => `~${count(b[key])} ${label}`);
    return `  ${cohort} · ~${count(b.requests)} requests · ~${count(b.unknown_cost)} unknown cost${totals.length ? ` · ${totals.join(" · ")}` : ""} · ${estimated.length ? estimated.join(" + ") + " priced estimate" : "cost unavailable"}`;
  }
  return null;
}

function stageBLine({ metric, cohort, buckets: b }) {
  if (metric === "resolutions") return `  Barcode resolutions (current app) · ${b.volume}`;
  if (metric === "resolution_source") return `  ${rate(`${SOURCE_NAMES[cohort] ?? cohort} share of identified products`, b)}`;
  if (metric === "resolution_latency") {
    const tail = b.p95 == null ? "" : ` · p95 ${latency(b.p95)}`;
    return `  End-to-end lookup · ${LATENCY_COHORTS[cohort] ?? cohort} · p50 ${latency(b.p50)}${tail}`;
  }
  if (Object.hasOwn(STAGE_B_RESOLUTION_LABELS, metric)) return `  ${rate(STAGE_B_RESOLUTION_LABELS[metric], b)}`;
  if (Object.hasOwn(STAGE_B_PHOTO_LABELS, metric)) {
    return `  ${PHOTO_CONTEXTS[cohort] ?? cohort} · ${rate(STAGE_B_PHOTO_LABELS[metric], b)}`;
  }
  return null;
}

// Reading order for Stage B lines (the snapshot is sorted by name).
const RESOLUTION_ORDER = ["resolutions", "resolution", "resolution_availability", "resolution_source",
  "resolution_verified_record", "resolution_ingredient_data", "resolution_ingredient_match",
  "resolution_quality_availability", "resolution_dose_usable", "resolution_dose_complete",
  "resolution_score_ready", "resolution_latency"];
const PHOTO_ORDER = ["photo_ocr_availability", "photo_ocr", "photo_saved", "photo_recovery",
  "photo_ingredient_match", "photo_dose_usable", "photo_score_ready"];
const COHORT_ORDER = ["all", "catalogue", "dsld", "provider", "not_found", "unavailable",
  "missing_product", "known_product", "unknown"];
function position(list, value) {
  const index = list.indexOf(value);
  return index === -1 ? list.length : index;
}
function byResolutionOrder(a, b) {
  return position(RESOLUTION_ORDER, a.metric) - position(RESOLUTION_ORDER, b.metric) ||
    position(COHORT_ORDER, a.cohort) - position(COHORT_ORDER, b.cohort);
}
function byPhotoOrder(a, b) {
  return position(COHORT_ORDER, a.cohort) - position(COHORT_ORDER, b.cohort) ||
    position(PHOTO_ORDER, a.metric) - position(PHOTO_ORDER, b.metric);
}

function isStageBResolution(metric) {
  return metric === "resolutions" || metric === "resolution_source" || metric === "resolution_latency" ||
    Object.hasOwn(STAGE_B_RESOLUTION_LABELS, metric);
}

export function renderAggregateMeasurementReport(report, { testDataLabel = null, costs = {} } = {}) {
  if (!SUPPORTED_SCHEMAS.has(report?.schemaVersion) || !Array.isArray(report.quarters)) {
    throw new Error("Expected a quarterly measurement snapshot (schema 3 or 4).");
  }
  const stageB = report.schemaVersion === 4;
  const lines = [stageB ? "SUPPRO · Stage A and Stage B server measurement" : "SUPPRO · Stage A server measurement"];
  const label = report.meta?.testDataLabel ?? testDataLabel;
  if (label) lines.push(`*** ${label} ***`);
  lines.push("Closed UTC quarters. Participating requests only. Counts are banded or rounded. Missing figures are unavailable or suppressed.");
  if (stageB) {
    lines.push("Barcode resolution covers current app versions only; older versions contribute the Stage A stage measures. Identified means a product candidate was found, not that it was independently verified as the right product (the UK benchmark assesses correctness).");
    lines.push("Unavailable lookups (outages, timeouts, malformed answers) are excluded from identification. Photo recovery is reported separately and never turns a barcode miss into an identification.");
  } else {
    lines.push("Catalogue and fallback are separate stages. Overall identification, genuine end-to-end misses, usable doses, score readiness and matched photo recovery are unavailable until Stage B.");
  }
  lines.push("Provider hit rates depend on cascade order. Latency and HTTP totals include image and recovery checks. Costs cover measured usage only.");
  if (!report.quarters.length) lines.push("No releasable quarter yet.");
  for (const { quarter, metrics } of report.quarters) {
    const q = Math.ceil(Number(quarter.slice(5, 7)) / 3);
    lines.push(`\n${quarter.slice(0, 4)} Q${q}`);
    if (!stageB) {
      for (const entry of metrics) {
        const line = stageALine(entry, costs);
        if (line) lines.push(line);
      }
      continue;
    }
    const resolution = [];
    const photo = [];
    const stages = [];
    for (const entry of metrics) {
      if (!stageBLine(entry)) {
        const line = stageALine(entry, costs);
        if (line) stages.push(line);
      } else if (isStageBResolution(entry.metric)) resolution.push(entry);
      else photo.push(entry);
    }
    const resolutionLines = [...resolution].sort(byResolutionOrder).map(stageBLine);
    const photoLines = [...photo].sort(byPhotoOrder).map(stageBLine);
    lines.push(" Barcode resolution (Stage B)", ...(resolutionLines.length ? resolutionLines : ["  No releasable figure."]));
    lines.push(" Photo recovery (Stage B)", ...(photoLines.length ? photoLines : ["  No releasable figure."]));
    lines.push(" Stages, providers and costs (Stage A)", ...(stages.length ? stages : ["  No releasable figure."]));
  }
  return lines.join("\n");
}
