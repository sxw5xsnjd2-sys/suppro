import {
  getPublicStackSignature,
  isPublicVisibility,
  isStackPublishBlockedError,
} from "@/features/stacks/stackPolicy";

// A Stack is shared only from a public profile; the server refuses to store
// one for a private profile.
function isStackShared(profile) {
  return (
    isPublicVisibility(profile?.profile_visibility) &&
    isPublicVisibility(profile?.stack_visibility)
  );
}

function normalizeAccountId(accountId) {
  return typeof accountId === "string" && accountId.trim()
    ? accountId.trim()
    : null;
}

export function createPublicStackSyncController({
  api,
  getSupplementSnapshot,
  getExpectedSupplementStoreKey,
  buildStackInput,
  getToday,
  logger = console,
}) {
  // accountId is undefined until the root layout has resolved who is signed in.
  let state = {
    accountId: undefined,
    profile: null,
    profileStatus: "idle",
    stackUpdatedAt: null,
    syncStatus: "idle",
    syncError: null,
  };
  let operationQueue = Promise.resolve();
  let pendingSync = null;
  let pendingForce = false;
  let lastPublished = null;
  const listeners = new Set();

  function setState(patch) {
    state = { ...state, ...patch };
    listeners.forEach((listener) => {
      try {
        listener(state);
      } catch (error) {
        logger.error("Failed to notify public stack listener", error);
      }
    });
  }

  function enqueue(task) {
    const run = operationQueue.then(task);
    operationQueue = run.catch((error) => {
      logger.warn("Public stack update failed", error);
    });
    return run;
  }

  async function loadProfile(accountId) {
    if (!state.profile) setState({ profileStatus: "loading" });

    try {
      const { profile, stackUpdatedAt } =
        await api.fetchOwnPublicStackState(accountId);
      if (state.accountId !== accountId) return;
      if (!isStackShared(profile)) lastPublished = null;
      setState({
        profile: profile ?? null,
        stackUpdatedAt: stackUpdatedAt ?? null,
        profileStatus: "ready",
      });
    } catch (error) {
      if (state.accountId !== accountId) return;
      logger.warn("Failed to load public profile", error);
      setState({ profileStatus: state.profile ? "ready" : "error" });
    }
  }

  async function runSync({ force }) {
    const { accountId, profile } = state;
    if (!accountId || !isStackShared(profile)) {
      return { status: "skipped" };
    }

    // Never publish from another account's (or a half-loaded) Tracker; the
    // store subscription requests another sync once hydration finishes.
    const snapshot = getSupplementSnapshot();
    if (
      !snapshot?.hydrated ||
      snapshot.storeKey !== getExpectedSupplementStoreKey(accountId)
    ) {
      return { status: "waiting" };
    }

    const items = buildStackInput(snapshot.supplements, { today: getToday() });
    const signature = getPublicStackSignature(items);
    if (
      !force &&
      lastPublished?.accountId === accountId &&
      lastPublished.signature === signature
    ) {
      return { status: "unchanged" };
    }

    setState({ syncStatus: "syncing", syncError: null });

    try {
      const result = await api.publishStack(accountId, items);
      if (state.accountId !== accountId) return { status: "stale" };
      lastPublished = { accountId, signature };
      setState({
        syncStatus: "synced",
        stackUpdatedAt: result?.updatedAt ?? state.stackUpdatedAt,
      });
      return { status: "published" };
    } catch (error) {
      if (state.accountId !== accountId) return { status: "stale" };

      if (isStackPublishBlockedError(error)) {
        // The server refused because the Stack is private (possibly changed on
        // another device). Reload the settings rather than retrying.
        lastPublished = null;
        setState({ syncStatus: "idle", syncError: null });
        await loadProfile(accountId);
        return { status: "blocked" };
      }

      logger.warn("Failed to publish public stack", error);
      setState({ syncStatus: "error", syncError: error });
      return { status: "error", error };
    }
  }

  function requestSync({ force = false } = {}) {
    pendingForce = pendingForce || force;
    if (pendingSync) return pendingSync;

    pendingSync = enqueue(() => {
      // Cleared before running so changes made mid-sync queue one more pass.
      pendingSync = null;
      const forceRun = pendingForce;
      pendingForce = false;
      return runSync({ force: forceRun });
    });
    return pendingSync;
  }

  function refresh() {
    const { accountId } = state;
    if (!accountId) return Promise.resolve({ status: "skipped" });
    return enqueue(() => loadProfile(accountId)).then(() => requestSync());
  }

  function setAccount(nextAccountId) {
    const accountId = normalizeAccountId(nextAccountId);
    if (state.accountId === accountId) return operationQueue;

    lastPublished = null;
    setState({
      accountId,
      profile: null,
      profileStatus: accountId ? "loading" : "idle",
      stackUpdatedAt: null,
      syncStatus: "idle",
      syncError: null,
    });

    return accountId ? refresh() : operationQueue;
  }

  // Called after the owner changes their profile on this device so the next
  // sync uses the server-confirmed settings.
  function applyProfile(profile) {
    if (!state.accountId || profile?.user_id !== state.accountId) {
      return Promise.resolve({ status: "skipped" });
    }

    const stackIsPublic = isStackShared(profile);
    if (!stackIsPublic) lastPublished = null;
    setState({
      profile,
      profileStatus: "ready",
      ...(stackIsPublic
        ? {}
        : { stackUpdatedAt: null, syncStatus: "idle", syncError: null }),
    });
    return requestSync();
  }

  function subscribe(listener) {
    listeners.add(listener);
    return () => listeners.delete(listener);
  }

  function getState() {
    return state;
  }

  return {
    applyProfile,
    getState,
    refresh,
    requestSync,
    setAccount,
    subscribe,
  };
}
