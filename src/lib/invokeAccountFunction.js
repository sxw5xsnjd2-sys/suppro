import { getNonAnonymousAccessToken } from "@src/lib/authState";
import { normalizeEdgeFunctionError } from "@src/lib/edgeFunctionErrors";
import { supabase } from "@src/lib/supabase";

function parseJsonObject(text) {
  try {
    const parsed = JSON.parse(text);
    return parsed && typeof parsed === "object" && !Array.isArray(parsed)
      ? parsed
      : null;
  } catch {
    return null;
  }
}

export function createAccountFunctionError(fields) {
  const error = new Error(fields.message || "Something went wrong.");
  Object.assign(error, fields);
  return error;
}

// Calls an Edge Function as the signed-in (non-anonymous) member. Errors carry
// status, code and the parsed body, so callers can tell a quota or Premium
// answer (which offers the paywall) from an outage (which offers a retry).
export async function invokeAccountFunction(
  functionName,
  body,
  { fallbackMessage = "Something went wrong. Please try again.", signal, expectedUserId } = {}
) {
  const { data: sessionData, error: sessionError } =
    await supabase.auth.getSession();
  if (sessionError) throw sessionError;

  const accessToken = getNonAnonymousAccessToken(sessionData?.session);
  if (!accessToken || (expectedUserId && sessionData?.session?.user?.id !== expectedUserId)) {
    throw createAccountFunctionError({
      status: 401,
      code: "signed_out",
      message: "Sign in to continue.",
    });
  }

  const { data, error } = await supabase.functions.invoke(functionName, {
    headers: { Authorization: `Bearer ${accessToken}` },
    body,
    signal,
  });

  if (!error) return data ?? {};

  const context = error?.context;
  if (context && typeof context.status === "number" && typeof context.text === "function") {
    const responseText = await context.text().catch(() => "");
    const normalized = normalizeEdgeFunctionError({
      status: context.status,
      responseText,
      retryAfterHeader:
        typeof context.headers?.get === "function"
          ? context.headers.get("Retry-After")
          : null,
      fallbackMessage,
      unauthorizedMessage: "Sign in again to continue.",
    });
    throw createAccountFunctionError({
      ...normalized,
      body: parseJsonObject(responseText),
    });
  }

  throw createAccountFunctionError({
    message: fallbackMessage,
    status: null,
    code: "network_error",
    body: null,
  });
}
