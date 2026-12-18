import {
  createDsldCacheReader,
  lookupDsldScanMatch,
} from "../../supabase/functions/_shared/dsld-scan-match.js";
import { supabase } from "@src/lib/supabase";
import { ENABLE_DSLD_LOOKUP } from "@src/lib/runtimeConfig";
import { normalizeBarcode as normalizeOpenFoodFactsBarcode } from "./getOpenFoodFactsProduct";

// The device-side DSLD lookup used by the legacy scan path (a backend without
// scan-barcode's "resolve" action). The matching rules live in
// supabase/functions/_shared/dsld-scan-match.js, shared with the server.
// Requests stay sequential with no timeout, as before.

function trimString(value) {
  return typeof value === "string" ? value.trim() : "";
}

const readCachedDsldMatch = createDsldCacheReader(supabase);

export async function maybeFetchDsldScanMatch({
  barcode,
  barcodeType,
  productName,
  telemetry,
}) {
  const normalizedBarcode = normalizeOpenFoodFactsBarcode(barcode, barcodeType);
  const empty = {
    checked: false,
    cacheHit: false,
    confidence: null,
    dsldMatch: null,
  };

  if (!ENABLE_DSLD_LOOKUP || !trimString(normalizedBarcode)) {
    return empty;
  }

  const result = await lookupDsldScanMatch({
    barcode: normalizedBarcode,
    barcodeType,
    productName,
    readCache: readCachedDsldMatch,
    fetchImpl: (url, init) => fetch(url, init),
    telemetry,
  });

  return {
    checked: result.checked,
    cacheHit: result.cacheHit,
    confidence: result.confidence,
    dsldMatch: result.dsldMatch,
    ...(result.lookupError ? { lookupError: true } : {}),
  };
}
