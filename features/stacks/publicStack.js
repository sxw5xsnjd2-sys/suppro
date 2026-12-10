import { useSyncExternalStore } from "react";
import { AppState } from "react-native";
import {
  fetchOwnPublicStackState,
  publishStack,
} from "@/features/stacks/publicProfileApi";
import { createPublicStackSyncController } from "@/features/stacks/publicStackSyncController";
import {
  buildPublicStackInput,
  getLocalDateKey,
} from "@/features/stacks/stackPolicy";
import { useSupplementsStore } from "@/features/supplements/store";
import { SUPPLEMENTS_STORAGE_KEY_PREFIX } from "@src/lib/localDataCleanup";

function getExpectedSupplementStoreKey(accountId) {
  return `${SUPPLEMENTS_STORAGE_KEY_PREFIX}:account:${accountId}`;
}

function getSupplementSnapshot() {
  return {
    storeKey: useSupplementsStore.persist.getOptions().name,
    hydrated: useSupplementsStore.persist.hasHydrated(),
    supplements: useSupplementsStore.getState().supplements,
  };
}

const controller = createPublicStackSyncController({
  api: { fetchOwnPublicStackState, publishStack },
  getSupplementSnapshot,
  getExpectedSupplementStoreKey,
  buildStackInput: buildPublicStackInput,
  getToday: () => getLocalDateKey(),
});

/* ----------------------------------------
   Lifecycle
----------------------------------------- */
let initialized = false;

export function initializePublicStackSync() {
  if (initialized) return;
  initialized = true;

  // Reopening the app re-reads the privacy settings (they may have changed on
  // another device) and republishes if today's active supplements differ.
  AppState.addEventListener("change", (nextAppState) => {
    if (nextAppState === "active") {
      controller.refresh();
    }
  });

  // Only the supplement list feeds the public Stack; logging doses does not.
  useSupplementsStore.subscribe((nextState, previousState) => {
    if (nextState.supplements !== previousState.supplements) {
      controller.requestSync();
    }
  });
  useSupplementsStore.persist.onFinishHydration(() => {
    controller.requestSync();
  });
}

export function setPublicStackAccount(accountId) {
  return controller.setAccount(accountId);
}

export function refreshPublicStack() {
  return controller.refresh();
}

export function applyPublicProfile(profile) {
  return controller.applyProfile(profile);
}

export function usePublicStackState() {
  return useSyncExternalStore(controller.subscribe, controller.getState);
}
