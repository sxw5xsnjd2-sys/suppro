// In-memory stand-ins for the NIH guard RPCs (migration
// 20261214180000_scan_dsld_guard.sql) and the edge quota RPC, with the same
// rules, for the offline comparisons. pgTAP tests the SQL itself.

export function createFakeGuardDatabase({ nowMs = () => Date.now() } = {}) {
  const state = { openUntil: 0, failures: 0, bucket: null, used: 0 };
  async function rpc(name, args) {
    const now = nowMs();
    if (name === "reserve_external_api_requests") {
      if (state.openUntil > now) {
        return { data: { allowed: false, reason: "circuit_open", retry_after_seconds: Math.ceil((state.openUntil - now) / 1000), consecutive_failures: state.failures }, error: null };
      }
      const bucket = Math.floor(now / 1000 / args.p_bucket_seconds);
      if (bucket !== state.bucket) { state.bucket = bucket; state.used = 0; }
      if (state.used + args.p_requests > args.p_bucket_limit) {
        return { data: { allowed: false, reason: "budget_exhausted", retry_after_seconds: 60, consecutive_failures: state.failures }, error: null };
      }
      state.used += args.p_requests;
      return { data: { allowed: true, reason: "ok", retry_after_seconds: null, consecutive_failures: state.failures }, error: null };
    }
    if (name === "record_external_api_outcome") {
      if (args.p_outcome === "throttled") {
        const rest = Math.min(3600, Math.max(30, args.p_retry_after_seconds ?? 600));
        state.openUntil = Math.max(state.openUntil, now + rest * 1000);
        state.failures = 0;
      } else if (args.p_outcome === "failed") {
        state.failures += 1;
        if (state.failures >= args.p_failure_threshold) {
          state.openUntil = Math.max(state.openUntil, now + args.p_failure_cooldown_seconds * 1000);
          state.failures = 0;
        }
      } else {
        state.failures = 0;
      }
      return { data: { open_until: state.openUntil ? new Date(state.openUntil).toISOString() : null, consecutive_failures: state.failures }, error: null };
    }
    throw new Error(`unknown rpc ${name}`);
  }
  return { rpc, state };
}

// enforce_edge_function_quota for one policy: a short window and a day.
export function createFakeQuota({ shortWindowSeconds, shortWindowLimit, dailyLimit, nowMs = () => Date.now() }) {
  const counts = new Map();
  return async function enforce(userId) {
    const now = nowMs();
    const shortKey = `${userId}:s:${Math.floor(now / 1000 / shortWindowSeconds)}`;
    const dayKey = `${userId}:d:${Math.floor(now / 86_400_000)}`;
    const shortCount = counts.get(shortKey) ?? 0;
    const dayCount = counts.get(dayKey) ?? 0;
    if (shortCount >= shortWindowLimit || dayCount >= dailyLimit) {
      return { ok: false, status: 429, body: { error: "Too many requests.", code: "rate_limit_exceeded" }, headers: { "Retry-After": "60" } };
    }
    counts.set(shortKey, shortCount + 1);
    counts.set(dayKey, dayCount + 1);
    return { ok: true };
  };
}
