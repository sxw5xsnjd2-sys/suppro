// Stage B: one authoritative barcode resolution on the server, in the order
// and with the eligibility the app has always used:
//   1. SUPPRO's catalogue (supplement_products_master, the app's candidate
//      order). A row ends the lookup, with or without ingredients.
//   2. DSLD, for retail EAN/UPC codes when enabled. A failure falls through to
//      the providers, as on the device, but the miss can no longer be genuine.
//   3. External providers, for retail EAN/UPC codes only, stopping at the
//      first product (barcode-providers.js).
// Pure module: every lookup is injected.
//
// outcome:
//   identified   a product candidate was found (not a claim that it is the
//                right product: the UK benchmark measures correctness)
//   not_found    every applicable step completed and answered "not found"
//   unavailable  the catalogue failed, or nothing was found while DSLD or a
//                provider failed, answered with malformed data, was skipped
//                (NIH throttling, the shared NIH budget, the member's NIH
//                budget) or ran out of time
//   rate_limited the member's paid-provider budget refused the provider
//                step: not a resolution at all, so never measured as one
import { isDefinitiveProviderMiss } from "./aggregate-measurement.js"
import { isRetailBarcodeType } from "./barcode-providers.js"

export class CatalogueUnavailableError extends Error {
  constructor() {
    super("catalogue_lookup_failed")
    this.name = "CatalogueUnavailableError"
  }
}

export async function resolveBarcodeProduct({
  barcodeType,
  findCatalogRow,
  lookupDsld = null,
  lookupProviders = null,
  dsldEnabled = true,
}) {
  const retail = isRetailBarcodeType(barcodeType)
  const steps = { catalogue: "not_run", dsld: "not_applicable", providers: "not_applicable" }

  let row
  try {
    row = await findCatalogRow()
  } catch {
    steps.catalogue = "unavailable"
    return { outcome: "unavailable", source: null, steps, failure: new CatalogueUnavailableError() }
  }
  if (row) {
    steps.catalogue = "found"
    return { outcome: "identified", source: "catalog", row, steps }
  }
  steps.catalogue = "not_found"

  let dsld = null
  if (retail && dsldEnabled && lookupDsld) {
    try {
      dsld = await lookupDsld()
    } catch {
      dsld = { checked: true, cacheHit: false, confidence: null, dsldMatch: null, lookupError: true }
    }
    steps.dsld = dsld?.dsldMatch ? "found" : dsld?.lookupError || !dsld?.checked ? "unavailable" : "not_found"
    if (dsld?.dsldMatch) {
      return { outcome: "identified", source: "dsld", dsld, steps }
    }
  }

  let providers = null
  if (retail && lookupProviders) {
    try {
      providers = await lookupProviders()
    } catch {
      providers = { status: "unavailable", attempts: [] }
    }
    if (providers?.status === "rate_limited") {
      steps.providers = "rate_limited"
      return { outcome: "rate_limited", source: null, dsld, providers, steps }
    }
    steps.providers = providers?.status === "found"
      ? "found"
      : isDefinitiveProviderMiss(providers) ? "not_found" : "unavailable"
    if (providers?.status === "found") {
      return { outcome: "identified", source: "provider", dsld, providers, steps }
    }
  }

  const genuine = steps.dsld !== "unavailable" && steps.providers !== "unavailable"
  return { outcome: genuine ? "not_found" : "unavailable", source: null, dsld, providers, steps }
}
