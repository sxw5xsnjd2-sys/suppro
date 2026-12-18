import { invokeAccountFunction } from "@src/lib/invokeAccountFunction";

// Detailed evidence and rankings are Premium-only. This app reads them only
// through the premium-content Edge Function, which verifies the entitlement
// server-side. The database-level lockdown that stops direct reads is deferred
// to Phase 3 (supabase/migrations-deferred/202611280002_protect_premium_evidence.sql),
// because installed older app versions still read them directly. Results
// are returned in the { data, error } shape of the former direct queries and
// are never persisted, so nothing protected outlives a lost entitlement.

const PREMIUM_CONTENT_FUNCTION = "premium-content";
const MAX_EVIDENCE_IDS_PER_REQUEST = 20;

export async function fetchPremiumContent(action, params = {}, { signal } = {}) {
  try {
    const result = await invokeAccountFunction(
      PREMIUM_CONTENT_FUNCTION,
      { action, ...params },
      { fallbackMessage: "We couldn't load the research right now.", signal }
    );
    // An answer without rows isn't the same as "there are none".
    if (!Array.isArray(result?.data)) throw new Error("Unexpected premium content response");
    return { data: result.data, error: null };
  } catch (error) {
    return { data: null, error };
  }
}

// Evidence text and benefit rows for the given supplements, keyed by id.
export async function fetchSupplementEvidenceById(supplementIds) {
  const ids = Array.from(
    new Set(
      (supplementIds ?? [])
        .map((id) => (typeof id === "string" ? id.trim() : ""))
        .filter(Boolean)
    )
  );
  const byId = new Map();
  for (let start = 0; start < ids.length; start += MAX_EVIDENCE_IDS_PER_REQUEST) {
    const { data, error } = await fetchPremiumContent("supplement_evidence", {
      supplementIds: ids.slice(start, start + MAX_EVIDENCE_IDS_PER_REQUEST),
    });
    if (error) throw error;
    for (const row of data ?? []) {
      if (row?.id) byId.set(row.id, row);
    }
  }
  return byId;
}
