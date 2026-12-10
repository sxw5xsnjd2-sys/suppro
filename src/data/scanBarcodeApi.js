import * as Crypto from "expo-crypto";
import { useAccountAccessStore } from "@/features/subscriptions/accountAccessStore";
import { invokeAccountFunction } from "@src/lib/invokeAccountFunction";
import {
  createScannerFailure,
  SCAN_QUOTA_EXCEEDED_CODE,
  SCANNER_FAILURE_CATEGORIES,
} from "@src/lib/scannerFailure";

// Client for the scan-barcode Edge Function, which holds every external
// product-data provider and the free monthly scan allowance. One scan = one
// operation id; retries of the same scan reuse it and are never charged twice.

const SCAN_BARCODE_FUNCTION = "scan-barcode";

export function createScanOperationId() {
  return Crypto.randomUUID();
}

function toScannerFailure(error) {
  const code = typeof error?.code === "string" ? error.code : null;
  if (code === SCAN_QUOTA_EXCEEDED_CODE) {
    useAccountAccessStore.getState().applyUsage("scan", error?.body?.usage);
  }
  return createScannerFailure({
    category:
      error?.status === 401
        ? SCANNER_FAILURE_CATEGORIES.authSessionRequired
        : code === SCAN_QUOTA_EXCEEDED_CODE
          ? SCANNER_FAILURE_CATEGORIES.backendValidationFailure
          : SCANNER_FAILURE_CATEGORIES.networkError,
    code: code || "barcode_lookup_failed",
    message:
      code === SCAN_QUOTA_EXCEEDED_CODE
        ? "You've used your free scans for this month."
        : error?.status === 401
          ? "Please sign in again to continue."
          : "We couldn't finish checking product databases. Please try again.",
    status: error?.status ?? null,
    retryAfterSeconds: error?.retryAfterSeconds ?? null,
    isQuotaLimited: Boolean(error?.isQuotaLimited),
  });
}

async function callScanBarcode(body) {
  try {
    const data = await invokeAccountFunction(SCAN_BARCODE_FUNCTION, body, {
      fallbackMessage: "We couldn't finish checking product databases.",
    });
    if (data?.usage) {
      useAccountAccessStore.getState().applyUsage("scan", data.usage);
    }
    return data;
  } catch (error) {
    throw toScannerFailure(error);
  }
}

// Admits the scan. status: "succeeded" (catalogue product with ingredients,
// already counted), "reserved" (free scan held until it succeeds or is
// released) or "unmetered" (Premium). Throws scan_quota_exceeded when no free
// scans are left, before any lookup work.
export function beginBarcodeScan({ operationId, barcode, barcodeType }) {
  return callScanBarcode({ action: "begin", operationId, barcode, barcodeType });
}

// External providers, server-side. Resolves to { product, provider,
// finalized } or null when no provider has the product. Throws on outages so
// a temporary failure is never treated as "not found".
export async function lookupBarcodeProviders({
  operationId,
  barcode,
  barcodeType,
  purpose = "product",
}) {
  const data = await callScanBarcode({
    action: "lookup",
    operationId,
    barcode,
    barcodeType,
    purpose,
  });
  if (data?.status !== "found" || !data.product || typeof data.product !== "object") {
    return null;
  }
  return {
    product: data.product,
    provider: typeof data.provider === "string" ? data.provider : null,
    finalized:
      purpose === "product" &&
      typeof data.product.ingredientsText === "string" &&
      data.product.ingredientsText.trim().length > 0,
  };
}

// Records a successful scan found another way (e.g. a DSLD match). Idempotent.
export function completeBarcodeScan({ operationId, barcode, barcodeType, source }) {
  return callScanBarcode({ action: "complete", operationId, barcode, barcodeType, source });
}

// Returns a held scan after a failure or when the member leaves without a
// result. Succeeded scans are never released. Best effort.
export function releaseBarcodeScan(operationId) {
  if (!operationId) return Promise.resolve(null);
  return invokeAccountFunction(SCAN_BARCODE_FUNCTION, { action: "release", operationId })
    .then((data) => {
      useAccountAccessStore.getState().refresh({ force: true });
      return data;
    })
    .catch(() => null);
}
