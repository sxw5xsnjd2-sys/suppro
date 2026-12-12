import { create } from "zustand";
import { invokeAccountFunction } from "@src/lib/invokeAccountFunction";
import { countTapTimingEvent } from "@src/lib/tapTiming";

// The signed-in member's server-verified tier and free monthly allowances.
// Kept in memory only and tied to one account id, so a previous account's
// usage can never appear after switching accounts. Used for responsive UI
// (remaining-scan labels, offering the paywall before work starts); every
// metered request is still decided by the server.

const ACCOUNT_ACCESS_FUNCTION = "account-access";
const FRESH_FOR_MS = 30 * 1000;

let inFlight = null;

function emptyState(accountId = null) {
  return {
    accountId,
    status: "idle",
    access: null,
    errorCode: null,
    updatedAt: 0,
  };
}

export const useAccountAccessStore = create((set, get) => ({
  ...emptyState(),

  setAccount: (accountId) => {
    const nextAccountId = typeof accountId === "string" && accountId ? accountId : null;
    if (nextAccountId === get().accountId) return;
    inFlight = null;
    set(emptyState(nextAccountId));
  },

  // refreshEntitlement asks the server to re-check RevenueCat now (after a
  // purchase or restore) instead of using its short-lived cache.
  refresh: async ({ force = false, refreshEntitlement = false } = {}) => {
    const { accountId, status, updatedAt } = get();
    if (!accountId) return null;
    if (!force && status === "ready" && Date.now() - updatedAt < FRESH_FOR_MS) {
      return get().access;
    }
    if (inFlight && !refreshEntitlement) return inFlight;

    const request = (async () => {
      if (get().status !== "ready") set({ status: "loading" });
      try {
        countTapTimingEvent("accountAccessRequests");
        const access = await invokeAccountFunction(
          ACCOUNT_ACCESS_FUNCTION,
          refreshEntitlement ? { refresh: true } : {},
          { fallbackMessage: "We couldn't load your SUPPRO allowances." }
        );
        if (get().accountId !== accountId) return null;
        set({ status: "ready", access, errorCode: null, updatedAt: Date.now() });
        return access;
      } catch (error) {
        if (get().accountId !== accountId) return null;
        set({ status: "error", errorCode: error?.code ?? "unavailable" });
        return null;
      }
    })();
    inFlight = request;
    try {
      return await request;
    } finally {
      if (inFlight === request) inFlight = null;
    }
  },

  // Applies the usage the server returned with a metered response, so the
  // label updates without another round trip.
  applyUsage: (feature, usage) => {
    if (!usage || typeof usage !== "object") return;
    const { access } = get();
    if (!access) return;
    const key = feature === "stack_view" ? "stackViews" : "scans";
    const limit = Number.isFinite(usage.limit) ? usage.limit : access[key]?.limit;
    const used = Number.isFinite(usage.used) ? usage.used : access[key]?.used ?? 0;
    const reserved = Number.isFinite(usage.reserved) ? usage.reserved : 0;
    set({
      access: {
        ...access,
        [key]: {
          limit,
          used,
          reserved,
          remaining: Number.isFinite(usage.remaining)
            ? usage.remaining
            : Math.max((limit ?? 0) - used - reserved, 0),
        },
        resetsAt: usage.resetsAt || access.resetsAt,
      },
    });
  },
}));

export function getAccountAccessSnapshot() {
  return useAccountAccessStore.getState().access;
}
