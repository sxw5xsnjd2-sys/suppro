const DEFAULT_PUBLIC_MESSAGE = "Something went wrong. Please try again."
export function createRequestId() {
  return typeof crypto !== "undefined" && typeof crypto.randomUUID === "function"
    ? crypto.randomUUID()
    : `req-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`
}

// The label is a constant chosen by the call site. Exception fields, including
// name and code, may contain requests, personal data, or provider credentials.
export function logInternalError(logger, label) {
  const requestId = createRequestId()
  logger?.error?.(label, { requestId })
  return requestId
}

/**
 * @param {{ message?: string, code?: string, requestId?: string | null }} [options]
 */
export function internalErrorResponseBody({
  message = DEFAULT_PUBLIC_MESSAGE,
  code = "internal_error",
  requestId = null,
} = {}) {
  return requestId ? { error: message, code, requestId } : { error: message, code }
}
