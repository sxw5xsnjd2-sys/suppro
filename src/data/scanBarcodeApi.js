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
          : error?.status === 429 && typeof error?.message === "string" && error.message.trim()
            // The server's own rate-limit wording (for example the
            // paid-provider budget for new products).
            ? error.message.trim()
            : code === "scan_timeout"
              ? "Checking product databases took too long. Please try again."
              : "We couldn't finish checking product databases. Please try again.",
    status: error?.status ?? null,
    retryAfterSeconds: error?.retryAfterSeconds ?? null,
    isQuotaLimited: Boolean(error?.isQuotaLimited),
  });
}

// resolve's lookups finish within 25 s on the server and the charge is made
// only after that, so the app waits a little longer than the server can take
// (Android has no read timeout of its own). A retry of the same scan replays
// the stored result and is never charged twice.
export const RESOLVE_CLIENT_TIMEOUT_MS = 40000;

async function callScanBarcode(body, { timeoutMs = null } = {}) {
  const controller = timeoutMs ? new AbortController() : null;
  const timer = controller ? setTimeout(() => controller.abort(), timeoutMs) : null;
  try {
    const data = await invokeAccountFunction(SCAN_BARCODE_FUNCTION, body, {
      fallbackMessage: "We couldn't finish checking product databases.",
      signal: controller?.signal,
    });
    if (data?.usage) {
      useAccountAccessStore.getState().applyUsage("scan", data.usage);
    }
    return data;
  } catch (error) {
    throw toScannerFailure(error);
  } finally {
    if (timer) clearTimeout(timer);
  }
}

// Admits the scan. status: "succeeded" (catalogue product with ingredients,
// already counted), "reserved" (free scan held until it succeeds or is
// released) or "unmetered" (Premium). Throws scan_quota_exceeded when no free
// scans are left, before any lookup work.
export function beginBarcodeScan({ operationId, barcode, barcodeType }) {
  return callScanBarcode({ action: "begin", operationId, barcode, barcodeType });
}

// Stage B: the whole scan on the server in one request (admission,
// catalogue, NIH DSLD, providers, saving, charging and the free recovery for
// a confirmed miss). Resolves to the server's answer:
//   { status: "found", source: "catalog", master }       catalogue row
//   { status: "found", source: "dsld", dsld: { match }, image?, persisted? }
//   { status: "found", source: "provider", provider, product, persisted? }
//   { status: "not_found", recovery?, recoveries? }
// with scan: "succeeded" (counted), "reserved" (free scan held), "unmetered"
// (Premium), "recovery" or "recovery_limit". Throws on outages, exactly like
// lookup, so a temporary failure is never treated as "not found". A server
// that predates "resolve" refuses it as an unknown action: this resolves to
// { unsupported: true } and the app uses begin/lookup/complete instead.
export async function resolveBarcodeScan({ operationId, barcode, barcodeType }) {
  let data;
  try {
    data = await callScanBarcode(
      { action: "resolve", operationId, barcode, barcodeType },
      { timeoutMs: RESOLVE_CLIENT_TIMEOUT_MS },
    );
  } catch (error) {
    if (error?.status === 400 && error?.code === "invalid_request") {
      return { unsupported: true };
    }
    throw error;
  }
  noteScanRecovery(operationId, data?.recovery, data?.recoveries);
  return data && typeof data === "object" ? data : {};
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
  noteScanRecovery(operationId, data?.recovery, data?.recoveries);
  if (data?.status !== "found" || !data.product || typeof data.product !== "object") {
    return null;
  }
  return {
    product: data.product,
    provider: typeof data.provider === "string" ? data.provider : null,
    // The catalogue record the server saved from its own copy, or null.
    persisted:
      data.persisted && typeof data.persisted === "object" && data.persisted.productId
        ? data.persisted
        : null,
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

// Adding a product the scan didn't find is free. The app only asks; the server
// checks the miss itself (catalogue and providers) and, if it's genuine,
// turns the held scan into a free recovery for this barcode. Resolves to
// { status, recoveries } from the server, or null when the request failed (in
// which case asking again is allowed). status is "recovery", "recovery_limit"
// (the monthly limit for adding products is reached: the scan was released
// uncharged and can't continue), "not_eligible", "unmetered" or "succeeded".
// recoveries is the server's { limit, used, remaining, resetsAt } or null.
// A photo submission waits for this first.
const recoveryRequests = new Map();

function toRecoveryResult(status, recoveries) {
  if (typeof status !== "string" || !status) return null;
  const allowance =
    recoveries && typeof recoveries === "object" && Number.isFinite(recoveries.limit)
      ? recoveries
      : null;
  return { status, recoveries: allowance };
}

export function requestScanRecovery({ operationId, barcode, barcodeType }) {
  if (!operationId || !barcode) return Promise.resolve(null);
  const pending = recoveryRequests.get(operationId);
  if (pending) return pending;

  const request = callScanBarcode({
    action: "recover",
    operationId,
    barcode,
    barcodeType,
  })
    .then((data) => toRecoveryResult(data?.status, data?.recoveries))
    .catch((error) =>
      // An operation closed by the monthly limit refuses further work with
      // this code (e.g. after the app was reopened).
      error?.code === "scan_recovery_limit"
        ? toRecoveryResult("recovery_limit", error?.body?.recoveries)
        : null
    )
    .then((result) => {
      if (!result) recoveryRequests.delete(operationId);
      return result;
    });
  recoveryRequests.set(operationId, request);
  return request;
}

// Lookups that confirm a miss grant the recovery (or report the monthly
// limit) themselves; this records the answer so a later "recover" isn't
// needed.
export function noteScanRecovery(operationId, status, recoveries) {
  if (operationId && (status === "recovery" || status === "recovery_limit")) {
    recoveryRequests.set(
      operationId,
      Promise.resolve(toRecoveryResult(status, recoveries))
    );
  }
}

// Returns a held scan after a failure or when the member leaves without a
// result. Succeeded scans are never released. Best effort.
export function releaseBarcodeScan(operationId) {
  if (!operationId) return Promise.resolve(null);
  recoveryRequests.delete(operationId);
  return invokeAccountFunction(SCAN_BARCODE_FUNCTION, { action: "release", operationId })
    .then((data) => {
      useAccountAccessStore.getState().refresh({ force: true });
      return data;
    })
    .catch(() => null);
}
