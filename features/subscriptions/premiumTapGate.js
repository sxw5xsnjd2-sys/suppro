// What happens when a Premium button is tapped. Pure JavaScript (no React or
// app imports) so it runs under Node tests; useSubscriptionAccess creates the
// app's single instance and PremiumTapGateHost keeps it up to date.
//
// - Status known: Premium runs the action now; Free opens the paywall.
// - Status still loading (or failed): the tap is remembered (one at a time,
//   the latest wins) and the host shows "Checking..." with Cancel, or
//   "Try again"/Cancel once the check fails or takes too long. When the
//   status arrives, Premium runs the action and Free opens the paywall. The
//   tap is dropped if the screen or the account changes first.
// - One paywall at a time: taps while one is open share it. Only the tap that
//   opened it continues, and only after a verified purchase or restore, on
//   the same screen and account.

export const PREMIUM_TAP_STATUS = Object.freeze({
  PREMIUM: "premium",
  FREE: "free",
  CHECKING: "checking",
  UNAVAILABLE: "unavailable",
});

export const PENDING_PREMIUM_TAP_STATES = Object.freeze({
  IDLE: "idle",
  CHECKING: "checking",
  FAILED: "failed",
});

// A status check still running after this long is offered as a retry.
export const PREMIUM_TAP_CHECK_TIMEOUT_MS = 12000;

// The tap's account and screen are still current. A value that wasn't known
// at tap time (navigation not ready yet, account still loading) doesn't
// count as a change.
const changed = (from, to) => (from ?? null) !== null && from !== (to ?? null);
const sameContext = (tapped, now) =>
  !changed(tapped?.accountId, now?.accountId) &&
  !changed(tapped?.routeKey, now?.routeKey);

export function createPremiumTapGate({
  setTimer = setTimeout,
  clearTimer = clearTimeout,
  checkTimeoutMs = PREMIUM_TAP_CHECK_TIMEOUT_MS,
} = {}) {
  // present({ replace }) resolves to true only for a verified purchase or
  // restore. getContext() is { accountId, routeKey } right now.
  let deps = {
    present: null,
    retryStatus: null,
    getContext: () => ({ accountId: null, routeKey: null }),
    onEvent: () => {},
  };
  let status = PREMIUM_TAP_STATUS.CHECKING;
  let pending = null;
  let pendingState = PENDING_PREMIUM_TAP_STATES.IDLE;
  let checkTimer = null;
  let paywallSession = null;
  const listeners = new Set();

  const emit = (event, details) => deps.onEvent?.(event, details);

  const setPendingState = (next) => {
    if (next !== PENDING_PREMIUM_TAP_STATES.CHECKING && checkTimer !== null) {
      clearTimer(checkTimer);
      checkTimer = null;
    }
    if (next === pendingState) return;
    pendingState = next;
    listeners.forEach((listener) => listener());
  };

  const startCheckTimer = () => {
    if (checkTimer !== null) clearTimer(checkTimer);
    checkTimer = setTimer(() => {
      checkTimer = null;
      if (pending && pendingState === PENDING_PREMIUM_TAP_STATES.CHECKING) {
        emit("pending_check_slow");
        setPendingState(PENDING_PREMIUM_TAP_STATES.FAILED);
      }
    }, checkTimeoutMs);
  };

  const clearPending = (reason) => {
    if (!pending) return null;
    const cleared = pending;
    pending = null;
    setPendingState(PENDING_PREMIUM_TAP_STATES.IDLE);
    if (reason) emit("pending_discarded", { reason, actionName: cleared.actionName });
    return cleared;
  };

  const openPaywall = ({ replace = false, onAccess, present } = {}) => {
    if (paywallSession) {
      emit("paywall_already_open");
      return paywallSession;
    }
    const presentPaywall = present ?? deps.present;
    if (typeof presentPaywall !== "function") return Promise.resolve(false);

    const context = deps.getContext();
    paywallSession = Promise.resolve()
      .then(() => presentPaywall({ replace }))
      .catch(() => false)
      .then((unlocked) => {
        if (unlocked === true && typeof onAccess === "function") {
          if (sameContext(context, deps.getContext())) {
            emit("continued_after_paywall");
            onAccess();
          } else {
            emit("continuation_discarded", { reason: "context_changed" });
          }
        }
        return unlocked === true;
      })
      .finally(() => {
        paywallSession = null;
      });
    return paywallSession;
  };

  const resolvePending = () => {
    if (!pending) return;
    if (!sameContext(pending.context, deps.getContext())) {
      clearPending("context_changed");
      return;
    }
    if (status === PREMIUM_TAP_STATUS.PREMIUM) {
      const tap = clearPending();
      emit("pending_premium", { actionName: tap.actionName });
      tap.onAccess?.();
    } else if (status === PREMIUM_TAP_STATUS.FREE) {
      const tap = clearPending();
      emit("pending_free", { actionName: tap.actionName });
      // The latest paywall setup (offerings may have loaded since the tap).
      openPaywall({
        replace: tap.replace,
        onAccess: tap.onAccess,
        present: deps.present ?? tap.present,
      });
    } else if (status === PREMIUM_TAP_STATUS.UNAVAILABLE) {
      setPendingState(PENDING_PREMIUM_TAP_STATES.FAILED);
    }
  };

  return {
    configure(nextDeps) {
      deps = { ...deps, ...nextDeps };
    },

    subscribe(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },

    getPendingState: () => pendingState,

    isPaywallOpen: () => paywallSession !== null,

    // A Premium button was tapped. True means run the action now.
    request({ actionName, onAccess, replace = false, statusView, present } = {}) {
      if (statusView) status = statusView;
      if (status === PREMIUM_TAP_STATUS.PREMIUM) {
        clearPending();
        return true;
      }
      if (status === PREMIUM_TAP_STATUS.FREE) {
        clearPending();
        openPaywall({ replace, onAccess, present });
        return false;
      }
      if (paywallSession) return false;

      const isRepeat = Boolean(pending);
      pending = {
        actionName,
        onAccess,
        replace,
        present,
        context: deps.getContext(),
      };
      emit(isRepeat ? "pending_replaced" : "pending_started", { actionName });
      if (status === PREMIUM_TAP_STATUS.UNAVAILABLE) {
        setPendingState(PENDING_PREMIUM_TAP_STATES.FAILED);
      } else if (pendingState !== PENDING_PREMIUM_TAP_STATES.CHECKING) {
        setPendingState(PENDING_PREMIUM_TAP_STATES.CHECKING);
        startCheckTimer();
      }
      return false;
    },

    // The status, account or screen changed. Without a status, the last one
    // is kept (a navigation or account change).
    update(statusView) {
      if (statusView) status = statusView;
      resolvePending();
    },

    retry() {
      if (!pending) return;
      emit("pending_retry", { actionName: pending.actionName });
      setPendingState(PENDING_PREMIUM_TAP_STATES.CHECKING);
      startCheckTimer();
      // The new answer arrives through update().
      Promise.resolve()
        .then(() => deps.retryStatus?.())
        .catch(() => null);
    },

    cancel() {
      clearPending("cancelled");
    },

    openPaywall,
  };
}
