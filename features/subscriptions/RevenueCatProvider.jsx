import React, {
  createContext,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { AppState } from "react-native";
import AsyncStorage from "@react-native-async-storage/async-storage";
import { supabase } from "@src/lib/supabase";
import {
  countTapTimingEvent,
  finishTapTiming,
  markTapTiming,
  markTapTimingFollowUp,
} from "@src/lib/tapTiming";
import { hasNonAnonymousUser } from "@src/lib/authState";
import { getUserAuthProvider, getUserDisplayName } from "@src/lib/account";
import {
  IS_DEVELOPMENT_BUILD,
  logBuildAwareDiagnostic,
  logDevelopmentDiagnostic,
} from "@src/lib/runtimeConfig";
import {
  getRevenueCatApiKeySelection,
  REVENUECAT_ENTITLEMENT_ID,
  REVENUECAT_LAPSED_OFFERING_ID,
  REVENUECAT_YEARLY_IDENTIFIER,
} from "./revenueCatConfig";
import {
  resolveRevenueCatAccessState,
  resolveRevenueCatIdentityAction,
} from "./accessPolicy";
import {
  getRevenueCatSdk,
  getRevenueCatUnavailableMessage,
  safelyConfigureRevenueCatLogging,
} from "./revenueCatSdk";

const RevenueCatContext = createContext(null);
const REVENUECAT_DEBUG_LOGS_ENABLED = IS_DEVELOPMENT_BUILD;
const SUBSCRIPTION_STATUS_CHECK_ERROR_MESSAGE =
  "Unable to check subscription status. Please try again.";
const EXISTING_SUBSCRIPTION_RESTORED_MESSAGE =
  "Subscription already active — premium restored.";
const EXISTING_SUBSCRIPTION_RETRY_MESSAGE =
  "We couldn't confirm your subscription yet. Use Restore access to try again.";
const REVENUECAT_REFRESH_TIMEOUT_MS = 12000;
const REVENUECAT_IDENTITY_TIMEOUT_MS = 12000;
const REVENUECAT_RESTORE_TIMEOUT_MS = 15000;
const REVENUECAT_STATUS_RETRY_DELAY_MS = 4000;
const REVENUECAT_SUBSCRIBER_ATTRIBUTES_CACHE_KEY =
  "suppro:revenuecat:subscriber-attributes:v1";
const EXISTING_SUBSCRIPTION_MESSAGE_PATTERNS = [
  /\balready subscribed\b/i,
  /\balready purchased\b/i,
  /\balready own(?:s|ed)?\b/i,
  /\bcurrently subscribed\b/i,
  /\bactive subscription\b/i,
  /\bsubscription .* active\b/i,
  /\byou(?:'re| are) currently subscribed\b/i,
];

function getRevenueCatAppUserId(user) {
  return hasNonAnonymousUser(user) ? user.id : null;
}

function getPremiumEntitlement(customerInfo) {
  return customerInfo?.entitlements?.all?.[REVENUECAT_ENTITLEMENT_ID] ?? null;
}

function isPremiumActive(customerInfo) {
  return Boolean(
    customerInfo?.entitlements?.active?.[REVENUECAT_ENTITLEMENT_ID],
  );
}

function findYearlyPackage(offering) {
  if (!offering) return null;

  const exactMatch = offering.availablePackages?.find(
    (pkg) =>
      pkg.identifier === REVENUECAT_YEARLY_IDENTIFIER ||
      pkg.product?.identifier === REVENUECAT_YEARLY_IDENTIFIER,
  );

  return exactMatch ?? offering.annual ?? null;
}

function getPreferredOffering(offerings) {
  if (!offerings) return null;

  const orderedOfferings = [];

  if (offerings.current) {
    orderedOfferings.push(offerings.current);
  }

  for (const offering of Object.values(offerings.all ?? {})) {
    if (
      !orderedOfferings.some((item) => item.identifier === offering.identifier)
    ) {
      orderedOfferings.push(offering);
    }
  }

  return (
    orderedOfferings.find((offering) => Boolean(findYearlyPackage(offering))) ??
    orderedOfferings[0] ??
    null
  );
}

function getOfferingByIdentifier(offerings, identifier) {
  if (!offerings || typeof identifier !== "string") {
    return null;
  }

  const normalizedIdentifier = identifier.trim();
  if (!normalizedIdentifier) {
    return null;
  }

  return offerings.all?.[normalizedIdentifier] ?? null;
}

function resolvePaywallOffering({
  offerings,
  preferredOfferingIdentifier = "",
  fallbackOffering = null,
}) {
  return (
    getOfferingByIdentifier(offerings, preferredOfferingIdentifier) ??
    fallbackOffering ??
    null
  );
}

function isPurchaseCancelled(error) {
  const sdk = getRevenueCatSdk();
  const cancelledCode =
    sdk.Purchases?.PURCHASES_ERROR_CODE?.PURCHASE_CANCELLED_ERROR ?? null;

  return (
    (cancelledCode && error?.code === cancelledCode) ||
    error?.userCancelled === true
  );
}

function normalizeRevenueCatSignal(value) {
  if (typeof value === "number" && Number.isFinite(value)) {
    return String(value);
  }

  return typeof value === "string" ? value.trim().toLowerCase() : "";
}

function getRevenueCatErrorSignals(error) {
  return [
    error?.code,
    error?.readableErrorCode,
    error?.userInfo?.code,
    error?.userInfo?.readable_error_code,
    error?.userInfo?.rc_code_name,
    error?.userInfo?.underlyingErrorMessage,
  ]
    .map(normalizeRevenueCatSignal)
    .filter(Boolean);
}

function isAlreadySubscribedError(error) {
  const sdk = getRevenueCatSdk();
  const alreadyPurchasedCode =
    sdk.Purchases?.PURCHASES_ERROR_CODE?.PRODUCT_ALREADY_PURCHASED_ERROR ?? null;
  const normalizedMessage = normalizeRevenueCatSignal(error?.message);

  if (alreadyPurchasedCode && error?.code === alreadyPurchasedCode) {
    return true;
  }

  const hasKnownSignal = getRevenueCatErrorSignals(error).some((signal) =>
    [
      "product_already_purchased_error",
      "product_already_purchased",
      "already_purchased",
      "already_subscribed",
      "already_owned",
      "active_subscription",
    ].some((candidate) => signal.includes(candidate))
  );

  if (hasKnownSignal) {
    return true;
  }

  return EXISTING_SUBSCRIPTION_MESSAGE_PATTERNS.some((pattern) =>
    pattern.test(normalizedMessage)
  );
}

function toRevenueCatErrorMessage(error, fallbackMessage) {
  if (typeof error?.message === "string" && error.message.trim()) {
    return error.message.trim();
  }

  return fallbackMessage;
}

function createRevenueCatTimeoutError(message) {
  const error = new Error(message);
  error.name = "RevenueCatTimeoutError";
  return error;
}

function normalizeSubscriberAttributeValue(value) {
  if (typeof value !== "string") {
    return null;
  }

  const trimmed = value.trim();
  return trimmed || null;
}

function buildSubscriberAttributesSnapshot(user) {
  if (!hasNonAnonymousUser(user)) {
    return null;
  }

  const appUserId = normalizeSubscriberAttributeValue(user.id);
  if (!appUserId) {
    return null;
  }

  const displayName =
    normalizeSubscriberAttributeValue(getUserDisplayName({ user })) ?? null;
  const email = normalizeSubscriberAttributeValue(user?.email) ?? null;
  const authProvider = normalizeSubscriberAttributeValue(
    getUserAuthProvider(user),
  );

  return {
    appUserId,
    email,
    displayName,
    attributes: {
      auth_provider: authProvider ?? "",
      suppro_user_id: appUserId,
    },
  };
}

function withRevenueCatTimeout(
  operation,
  message,
  timeoutMs = REVENUECAT_REFRESH_TIMEOUT_MS,
) {
  return new Promise((resolve, reject) => {
    let settled = false;
    const timeoutId = setTimeout(() => {
      if (settled) return;
      settled = true;
      reject(createRevenueCatTimeoutError(message));
    }, timeoutMs);

    Promise.resolve(operation).then(
      (value) => {
        if (settled) return;
        settled = true;
        clearTimeout(timeoutId);
        resolve(value);
      },
      (error) => {
        if (settled) return;
        settled = true;
        clearTimeout(timeoutId);
        reject(error);
      },
    );
  });
}

function resolveRecoveredPurchaseResult(customerInfo) {
  const hasPremiumAccess = isPremiumActive(customerInfo);

  return {
    didRecover: hasPremiumAccess,
    hasPremiumAccess,
    message: hasPremiumAccess ? EXISTING_SUBSCRIPTION_RESTORED_MESSAGE : "",
    error: hasPremiumAccess ? "" : EXISTING_SUBSCRIPTION_RETRY_MESSAGE,
  };
}

function resolveRestorePurchasesResult(customerInfo) {
  const hasPremiumAccess = isPremiumActive(customerInfo);
  const message = hasPremiumAccess
    ? "Purchases restored and Suppro Premium is active."
    : "Restore completed, but no active Suppro Premium entitlement was found.";

  return {
    didRestore: true,
    hasPremiumAccess,
    message,
    error: "",
  };
}

function resolveExistingSubscriptionCheckResult({
  preparedCustomerInfo = null,
  restoredCustomerInfo = null,
  error = null,
} = {}) {
  if (error) {
    return {
      logKey: "subscription_check_failed",
      hasPremiumAccess: false,
      shouldPresentPaywall: false,
      errorMessage: SUBSCRIPTION_STATUS_CHECK_ERROR_MESSAGE,
    };
  }

  if (
    isPremiumActive(restoredCustomerInfo) ||
    isPremiumActive(preparedCustomerInfo)
  ) {
    return {
      logKey: "existing_subscription_found_skip_paywall",
      hasPremiumAccess: true,
      shouldPresentPaywall: false,
      errorMessage: "",
    };
  }

  return {
    logKey: "no_existing_subscription_present_paywall",
    hasPremiumAccess: false,
    shouldPresentPaywall: true,
    errorMessage: "",
  };
}

export function RevenueCatProvider({ children }) {
  countTapTimingEvent("revenueCatProviderRenders");
  const revenueCatSdk = useMemo(() => getRevenueCatSdk(), []);
  const [isReady, setIsReady] = useState(false);
  const [isLoading, setIsLoading] = useState(true);
  const [configurationError, setConfigurationError] = useState("");
  // RevenueCat is set up but the last status check failed (network, timeout).
  // Unlike configurationError this clears on the next successful check.
  const [statusCheckError, setStatusCheckError] = useState("");
  const [actionError, setActionError] = useState("");
  const [actionMessage, setActionMessage] = useState("");
  const [configurationMode, setConfigurationMode] = useState("missing");
  // This build can't sell Premium at all: no RevenueCat API key for the
  // platform, or no native purchases module (e.g. Expo Go). Retrying can't
  // change that, so the paywall screen explains it at once instead of
  // waiting. A key that is present but fails to configure is a
  // configurationError only, and can be retried (retryConfiguration).
  const [purchasesUnavailable, setPurchasesUnavailable] = useState(false);
  const [customerInfo, setCustomerInfo] = useState(null);
  const [offerings, setOfferings] = useState(null);
  const [appUserId, setAppUserId] = useState("");
  const [isIdentitySyncing, setIsIdentitySyncing] = useState(false);
  const [isRefreshing, setIsRefreshing] = useState(false);
  const [isPurchasing, setIsPurchasing] = useState(false);
  const [isRestoring, setIsRestoring] = useState(false);
  const [isPresentingPaywall, setIsPresentingPaywall] = useState(false);
  const [isOpeningCustomerCenter, setIsOpeningCustomerCenter] = useState(false);

  const hasConfiguredRef = useRef(false);
  const configureRevenueCatRef = useRef(null);
  const configurationPromiseRef = useRef(null);
  const latestCustomerInfoRef = useRef(null);
  const currentIdentifiedAppUserIdRef = useRef(null);
  const identitySyncPromiseRef = useRef(null);
  const identitySyncTargetRef = useRef("");
  const cachedSubscriberAttributesRef = useRef("");
  const hasLoadedSubscriberAttributesCacheRef = useRef(false);
  const subscriberAttributesSyncPromiseRef = useRef(null);
  const subscriberAttributesSyncTargetRef = useRef("");
  const isMountedRef = useRef(false);

  const currentOffering = useMemo(
    () => getPreferredOffering(offerings),
    [offerings],
  );
  const lapsedOffering = useMemo(
    () =>
      resolvePaywallOffering({
        offerings,
        preferredOfferingIdentifier: REVENUECAT_LAPSED_OFFERING_ID,
        fallbackOffering: currentOffering,
      }),
    [currentOffering, offerings],
  );
  const yearlyPackage = useMemo(
    () => findYearlyPackage(currentOffering),
    [currentOffering],
  );
  const premiumEntitlement = useMemo(
    () => getPremiumEntitlement(customerInfo),
    [customerInfo],
  );
  const premiumActive = useMemo(
    () => isPremiumActive(customerInfo),
    [customerInfo],
  );
  const accessState = useMemo(
    () =>
      resolveRevenueCatAccessState({
        isReady,
        isLoading,
        isIdentitySyncing,
        configurationError,
        statusCheckError,
        premiumActive,
      }),
    [
      configurationError,
      isIdentitySyncing,
      isLoading,
      isReady,
      premiumActive,
      statusCheckError,
    ],
  );

  useEffect(() => {
    latestCustomerInfoRef.current = customerInfo;
  }, [customerInfo]);

  const syncSubscriberAttributes = async (user) => {
    if (!hasConfiguredRef.current) return null;
    if (!revenueCatSdk.Purchases) return null;
    const snapshot = buildSubscriberAttributesSnapshot(user);

    if (!snapshot) return null;

    if (!hasLoadedSubscriberAttributesCacheRef.current) {
      try {
        cachedSubscriberAttributesRef.current =
          (await AsyncStorage.getItem(
            REVENUECAT_SUBSCRIBER_ATTRIBUTES_CACHE_KEY,
          )) ?? "";
      } catch (error) {
        logBuildAwareDiagnostic(
          "warn",
          "[revenuecat] Failed to load subscriber attribute cache",
          {
            developmentDetails: {
              message:
                typeof error?.message === "string"
                  ? error.message
                  : "Unknown error",
            },
          },
        );
      } finally {
        hasLoadedSubscriberAttributesCacheRef.current = true;
      }
    }

    const snapshotKey = JSON.stringify(snapshot);
    if (cachedSubscriberAttributesRef.current === snapshotKey) {
      return null;
    }

    if (
      subscriberAttributesSyncPromiseRef.current &&
      subscriberAttributesSyncTargetRef.current === snapshotKey
    ) {
      return subscriberAttributesSyncPromiseRef.current;
    }

    let syncPromise = null;
    try {
      syncPromise = (async () => {
        try {
          const currentAppUserIdBeforeSet =
            typeof revenueCatSdk.Purchases.getAppUserID === "function"
              ? await revenueCatSdk.Purchases
                  .getAppUserID()
                  .catch(() => snapshot.appUserId)
              : snapshot.appUserId;

          if (currentAppUserIdBeforeSet !== snapshot.appUserId) {
            return null;
          }

          await Promise.all([
            revenueCatSdk.Purchases.setEmail(snapshot.email),
            revenueCatSdk.Purchases.setDisplayName(snapshot.displayName),
            revenueCatSdk.Purchases.setAttributes(snapshot.attributes),
          ]);

          const currentAppUserId =
            typeof revenueCatSdk.Purchases.getAppUserID === "function"
              ? await revenueCatSdk.Purchases
                  .getAppUserID()
                  .catch(() => snapshot.appUserId)
              : snapshot.appUserId;

          if (currentAppUserId !== snapshot.appUserId) {
            return null;
          }

          await withRevenueCatTimeout(
            revenueCatSdk.Purchases.syncAttributesAndOfferingsIfNeeded(),
            "RevenueCat took too long to sync your account details.",
            REVENUECAT_IDENTITY_TIMEOUT_MS,
          );

          cachedSubscriberAttributesRef.current = snapshotKey;

          try {
            await AsyncStorage.setItem(
              REVENUECAT_SUBSCRIBER_ATTRIBUTES_CACHE_KEY,
              snapshotKey,
            );
          } catch (error) {
            logBuildAwareDiagnostic(
              "warn",
              "[revenuecat] Failed to persist subscriber attribute cache",
              {
                developmentDetails: {
                  message:
                    typeof error?.message === "string"
                      ? error.message
                      : "Unknown error",
                },
              },
            );
          }

          return true;
        } catch (error) {
          logBuildAwareDiagnostic(
            "warn",
            "[revenuecat] Failed to sync subscriber attributes",
            {
              developmentDetails: {
                message:
                  typeof error?.message === "string"
                    ? error.message
                    : "Unknown error",
              },
            },
          );
          return null;
        } finally {
          if (subscriberAttributesSyncPromiseRef.current === syncPromise) {
            subscriberAttributesSyncPromiseRef.current = null;
            subscriberAttributesSyncTargetRef.current = "";
          }
        }
      })();

      subscriberAttributesSyncPromiseRef.current = syncPromise;
      subscriberAttributesSyncTargetRef.current = snapshotKey;

      return syncPromise;
    } catch (error) {
      logBuildAwareDiagnostic(
        "warn",
        "[revenuecat] Failed to sync subscriber attributes",
        {
          developmentDetails: {
            message:
              typeof error?.message === "string"
                ? error.message
                : "Unknown error",
          },
        },
      );
      return null;
    }
  };

  const syncSubscriberAttributesInBackground = (user) => {
    void syncSubscriberAttributes(user);
  };

  const refreshState = async ({
    silent = false,
    invalidateCustomerInfo = false,
    syncPurchases = false,
    throwOnError = false,
  } = {}) => {
    if (!hasConfiguredRef.current) return null;
    if (!revenueCatSdk.Purchases) return null;

    if (!silent && isMountedRef.current) {
      setIsRefreshing(true);
      setActionError("");
    }

    try {
      if (
        invalidateCustomerInfo &&
        typeof revenueCatSdk.Purchases.invalidateCustomerInfoCache === "function"
      ) {
        countTapTimingEvent("rcInvalidateCustomerInfo");
        await withRevenueCatTimeout(
          Promise.resolve(revenueCatSdk.Purchases.invalidateCustomerInfoCache()),
          "RevenueCat took too long to refresh cached customer info.",
          REVENUECAT_REFRESH_TIMEOUT_MS,
        ).catch(() => null);
      }

      if (syncPurchases) {
        countTapTimingEvent("rcSyncPurchases");
        try {
          if (
            typeof revenueCatSdk.Purchases.syncPurchasesForResult === "function"
          ) {
            await withRevenueCatTimeout(
              revenueCatSdk.Purchases.syncPurchasesForResult(),
              "RevenueCat took too long to sync purchases.",
              REVENUECAT_REFRESH_TIMEOUT_MS,
            );
          } else if (typeof revenueCatSdk.Purchases.syncPurchases === "function") {
            await withRevenueCatTimeout(
              Promise.resolve(revenueCatSdk.Purchases.syncPurchases()),
              "RevenueCat took too long to sync purchases.",
              REVENUECAT_REFRESH_TIMEOUT_MS,
            );
          }
        } catch (error) {
          logBuildAwareDiagnostic(
            "warn",
            "[revenuecat] Failed to sync purchases",
            {
              developmentDetails: {
                message:
                  typeof error?.message === "string"
                    ? error.message
                    : "Unknown error",
              },
            },
          );
        }
      }

      logDevelopmentDiagnostic("log", "[revenuecat] Getting offerings...");

      // Offerings (the paywall's products, fetched from the App Store) can be
      // slow or fail in development and sandbox builds. They have their own
      // timeout so they can never make the subscription status look
      // unknown.
      countTapTimingEvent("rcGetOfferings");
      countTapTimingEvent("rcGetCustomerInfo");
      const offeringsPromise = withRevenueCatTimeout(
        revenueCatSdk.Purchases.getOfferings(),
        "RevenueCat took too long to load offerings.",
        REVENUECAT_REFRESH_TIMEOUT_MS,
      ).catch((error) => {
        logBuildAwareDiagnostic(
          "warn",
          "[revenuecat] Failed to fetch offerings",
          {
            developmentDetails: {
              message:
                typeof error?.message === "string"
                  ? error.message
                  : "Unknown error",
            },
          },
        );
        return null;
      });

      const [nextCustomerInfo, nextAppUserId] = await withRevenueCatTimeout(
        Promise.all([
          revenueCatSdk.Purchases.getCustomerInfo(),
          revenueCatSdk.Purchases.getAppUserID(),
        ]),
        "RevenueCat took too long to refresh subscription status.",
        REVENUECAT_REFRESH_TIMEOUT_MS,
      );

      if (isMountedRef.current) {
        setCustomerInfo(nextCustomerInfo);
        setAppUserId(nextAppUserId);
        // A status check that failed earlier (e.g. a slow first launch) has
        // now succeeded: the account is checked, so clear the warning.
        setStatusCheckError("");
        if (hasConfiguredRef.current) setIsReady(true);
      }

      const nextOfferings = await offeringsPromise;
      if (nextOfferings) {
        logDevelopmentDiagnostic("log", "[revenuecat] Offerings loaded", {
          currentOfferingId: nextOfferings.current?.identifier ?? null,
          offeringIds: Object.keys(nextOfferings.all ?? {}),
        });
        if (isMountedRef.current) {
          setOfferings(nextOfferings);
        }
      }

      return {
        customerInfo: nextCustomerInfo,
        offerings: nextOfferings,
        appUserId: nextAppUserId,
      };
    } catch (error) {
      logBuildAwareDiagnostic(
        "warn",
        "[revenuecat] Subscription status check failed",
        {
          developmentDetails: {
            name: typeof error?.name === "string" ? error.name : null,
            code: error?.code ?? null,
            message:
              typeof error?.message === "string" ? error.message : "Unknown error",
          },
        },
      );
      if (isMountedRef.current) {
        setActionError(
          toRevenueCatErrorMessage(
            error,
            "Could not refresh Suppro Premium status.",
          ),
        );
      }
      if (throwOnError) {
        throw error;
      }
      return null;
    } finally {
      if (!silent && isMountedRef.current) {
        setIsRefreshing(false);
      }
    }
  };

  const syncPurchasesQuietly = async () => {
    try {
      if (typeof revenueCatSdk.Purchases.syncPurchasesForResult === "function") {
        await withRevenueCatTimeout(
          revenueCatSdk.Purchases.syncPurchasesForResult(),
          "RevenueCat took too long to sync purchases.",
          REVENUECAT_REFRESH_TIMEOUT_MS,
        );
      } else if (typeof revenueCatSdk.Purchases.syncPurchases === "function") {
        await withRevenueCatTimeout(
          Promise.resolve(revenueCatSdk.Purchases.syncPurchases()),
          "RevenueCat took too long to sync purchases.",
          REVENUECAT_REFRESH_TIMEOUT_MS,
        );
      }
    } catch (error) {
      logBuildAwareDiagnostic(
        "warn",
        "[revenuecat] Failed to move an earlier purchase to this account",
        {
          developmentDetails: {
            message:
              typeof error?.message === "string" ? error.message : "Unknown error",
          },
        },
      );
    }
  };

  const syncIdentityForUser = async (user) => {
    if (!hasConfiguredRef.current) return null;
    if (!revenueCatSdk.Purchases) return null;

    const nextIdentifiedAppUserId = getRevenueCatAppUserId(user);
    const identityTarget = nextIdentifiedAppUserId ?? "";
    const identityAction = resolveRevenueCatIdentityAction({
      hasConfigured: hasConfiguredRef.current,
      sessionAppUserId: identityTarget,
      currentIdentifiedAppUserId: currentIdentifiedAppUserIdRef.current ?? "",
    });

    if (identityAction === "skip") {
      syncSubscriberAttributesInBackground(user);
      return null;
    }

    if (
      identitySyncPromiseRef.current &&
      identitySyncTargetRef.current === identityTarget
    ) {
      return identitySyncPromiseRef.current;
    }

    const syncPromise = (async () => {
      if (isMountedRef.current) {
        setIsIdentitySyncing(true);
        setActionError("");
      }

      try {
        if (identityAction === "log_in" && nextIdentifiedAppUserId) {
          // A purchase made on the onboarding paywall, before the account
          // existed, belongs to RevenueCat's anonymous customer. logIn()
          // merges it into a new account; if it didn't (the account already
          // had a RevenueCat record), syncing the receipt moves it across.
          const purchasedBeforeSignIn =
            !currentIdentifiedAppUserIdRef.current &&
            isPremiumActive(latestCustomerInfoRef.current);
          countTapTimingEvent("rcLogIn");
          const result = await withRevenueCatTimeout(
            revenueCatSdk.Purchases.logIn(nextIdentifiedAppUserId),
            "RevenueCat took too long to sync your account.",
            REVENUECAT_IDENTITY_TIMEOUT_MS,
          );
          currentIdentifiedAppUserIdRef.current = nextIdentifiedAppUserId;

          if (isMountedRef.current) {
            setCustomerInfo(result.customerInfo);
          }

          if (purchasedBeforeSignIn && !isPremiumActive(result.customerInfo)) {
            await syncPurchasesQuietly();
          }
        } else if (identityAction === "log_out") {
          const nextCustomerInfo = await withRevenueCatTimeout(
            revenueCatSdk.Purchases.logOut(),
            "RevenueCat took too long to sign out.",
            REVENUECAT_IDENTITY_TIMEOUT_MS,
          );
          currentIdentifiedAppUserIdRef.current = null;

          if (isMountedRef.current) {
            setCustomerInfo(nextCustomerInfo);
          }
        }

        syncSubscriberAttributesInBackground(user);
        return await refreshState({
          silent: true,
          invalidateCustomerInfo: true,
        });
      } catch (error) {
        if (isMountedRef.current) {
          setActionError(
            toRevenueCatErrorMessage(
              error,
              "Could not sync your account with RevenueCat.",
            ),
          );
        }
        return null;
      } finally {
        if (identitySyncPromiseRef.current === syncPromise) {
          identitySyncPromiseRef.current = null;
          identitySyncTargetRef.current = "";
        }
        if (isMountedRef.current) {
          setIsIdentitySyncing(false);
        }
      }
    })();

    identitySyncPromiseRef.current = syncPromise;
    identitySyncTargetRef.current = identityTarget;

    return syncPromise;
  };

  const syncIdentityForCurrentSession = async () => {
    const {
      data: { session },
    } = await supabase.auth.getSession();

    return syncIdentityForUser(session?.user ?? null);
  };

  const prepareSubscriptionAccess = async ({ syncPurchases = false } = {}) => {
    await syncIdentityForCurrentSession();
    return refreshState({
      silent: true,
      invalidateCustomerInfo: true,
      syncPurchases,
      throwOnError: true,
    });
  };

  const recoverExistingSubscription = async () => {
    const refreshedState = await prepareSubscriptionAccess({
      syncPurchases: true,
    });
    const recoveryResult = resolveRecoveredPurchaseResult(
      refreshedState?.customerInfo ?? null,
    );

    if (isMountedRef.current) {
      if (recoveryResult.hasPremiumAccess) {
        setActionError("");
        setActionMessage(recoveryResult.message);
      } else {
        setActionError(recoveryResult.error);
      }
    }

    return recoveryResult;
  };

  const checkExistingSubscriptionBeforePaywall = async ({
    shouldRestore = false,
  } = {}) => {
    logBuildAwareDiagnostic(
      "log",
      "checking_existing_subscription_before_paywall",
      {
        developmentDetails: {
          shouldRestore,
        },
      },
    );

    try {
      const preparedState = await prepareSubscriptionAccess({
        syncPurchases: true,
      });
      const preparedCustomerInfo = preparedState?.customerInfo ?? null;
      let decision = resolveExistingSubscriptionCheckResult({
        preparedCustomerInfo,
      });

      if (decision.hasPremiumAccess) {
        logBuildAwareDiagnostic("log", decision.logKey, {
          developmentDetails: {
            source: "prepared_customer_info",
          },
        });
        if (isMountedRef.current) {
          setActionError("");
          setActionMessage(EXISTING_SUBSCRIPTION_RESTORED_MESSAGE);
        }
        return decision;
      }

      if (shouldRestore && typeof revenueCatSdk.Purchases?.restorePurchases === "function") {
        const restoredCustomerInfo =
          await withRevenueCatTimeout(
            revenueCatSdk.Purchases.restorePurchases(),
            "Restoring access took too long. Please try again.",
            REVENUECAT_RESTORE_TIMEOUT_MS,
          );

        if (isMountedRef.current) {
          setCustomerInfo(restoredCustomerInfo);
        }

        const refreshedState = await refreshState({
          silent: true,
          invalidateCustomerInfo: true,
          syncPurchases: true,
        });

        decision = resolveExistingSubscriptionCheckResult({
          preparedCustomerInfo,
          restoredCustomerInfo:
            refreshedState?.customerInfo ?? restoredCustomerInfo,
        });

        if (decision.hasPremiumAccess) {
          logBuildAwareDiagnostic("log", decision.logKey, {
            developmentDetails: {
              source: "restore_purchases",
            },
          });
          if (isMountedRef.current) {
            setActionError("");
            setActionMessage(EXISTING_SUBSCRIPTION_RESTORED_MESSAGE);
          }
          return decision;
        }
      }

      logBuildAwareDiagnostic("log", decision.logKey, {
        developmentDetails: {
          shouldRestore,
        },
      });
      return decision;
    } catch (error) {
      const decision = resolveExistingSubscriptionCheckResult({ error });

      logBuildAwareDiagnostic("warn", decision.logKey, {
        developmentDetails: {
          shouldRestore,
          message:
            typeof error?.message === "string" ? error.message : "Unknown error",
        },
      });

      if (isMountedRef.current) {
        setActionError(decision.errorMessage);
        setActionMessage("");
      }

      return decision;
    }
  };

  useEffect(() => {
    isMountedRef.current = true;
    let customerInfoListener = null;

    const configureRevenueCat = async () => {
      setIsLoading(true);
      setConfigurationError("");
      setActionError("");

      const selection = getRevenueCatApiKeySelection();
      setConfigurationMode(selection.mode);
      setPurchasesUnavailable(
        !revenueCatSdk.purchasesAvailable || !selection.apiKey,
      );

      if (!revenueCatSdk.purchasesAvailable) {
        if (isMountedRef.current) {
          setConfigurationError(
            getRevenueCatUnavailableMessage(revenueCatSdk.error),
          );
          setIsLoading(false);
        }
        return;
      }

      if (!selection.apiKey) {
        if (isMountedRef.current) {
          setConfigurationError(selection.error);
          setIsLoading(false);
        }
        return;
      }

      try {
        const {
          data: { session },
        } = await supabase.auth.getSession();
        const initialUser = session?.user ?? null;
        const initialAppUserId = getRevenueCatAppUserId(initialUser);
        await safelyConfigureRevenueCatLogging(revenueCatSdk.Purchases, {
          debugLogsEnabled: REVENUECAT_DEBUG_LOGS_ENABLED,
        });

        const configuration = {
          apiKey: selection.apiKey,
          diagnosticsEnabled: REVENUECAT_DEBUG_LOGS_ENABLED,
          ...(initialAppUserId ? { appUserID: initialAppUserId } : {}),
        };
        const storeKitVersion =
          revenueCatSdk.Purchases.STOREKIT_VERSION?.STOREKIT_2;

        if (storeKitVersion) {
          configuration.storeKitVersion = storeKitVersion;
        }

        revenueCatSdk.Purchases.configure(configuration);

        hasConfiguredRef.current = true;
        currentIdentifiedAppUserIdRef.current = initialAppUserId ?? null;

        customerInfoListener = (nextCustomerInfo) => {
          // Set now, not after the next render: a purchase is verified from
          // it if the status check after the paywall fails.
          latestCustomerInfoRef.current = nextCustomerInfo;
          if (isMountedRef.current) {
            setCustomerInfo(nextCustomerInfo);
          }
        };

        revenueCatSdk.Purchases.addCustomerInfoUpdateListener(
          customerInfoListener,
        );

        syncSubscriberAttributesInBackground(initialUser);
        await refreshState({
          silent: true,
          invalidateCustomerInfo: true,
          throwOnError: true,
        });

        if (isMountedRef.current) {
          setIsReady(true);
        }
      } catch (error) {
        if (isMountedRef.current) {
          const message = toRevenueCatErrorMessage(
            error,
            "RevenueCat failed to initialize.",
          );
          // Once configured, a failed first status check is temporary: it's
          // retried rather than reported as a configuration problem.
          if (hasConfiguredRef.current) {
            setStatusCheckError(message);
          } else {
            setConfigurationError(message);
          }
        }
      } finally {
        if (isMountedRef.current) {
          setIsLoading(false);
        }
      }
    };

    // Kept so a failed setup can be retried from the paywall screen
    // (retryConfiguration) without restarting the app.
    configureRevenueCatRef.current = configureRevenueCat;
    configurationPromiseRef.current = configureRevenueCat().finally(() => {
      configurationPromiseRef.current = null;
    });

    const {
      data: { subscription },
    } = supabase.auth.onAuthStateChange((_event, session) => {
      const nextUser = session?.user ?? null;
      syncIdentityForUser(nextUser);
    });

    return () => {
      isMountedRef.current = false;
      subscription.unsubscribe();
      if (customerInfoListener) {
        revenueCatSdk.Purchases.removeCustomerInfoUpdateListener(
          customerInfoListener,
        );
      }
    };
  }, [revenueCatSdk]);

  // "Try again" on the paywall screen. If RevenueCat's setup failed (it was
  // never configured) the setup runs again; once configured, the status is
  // re-checked as before. A build without purchases has nothing to retry.
  // Reads only refs, so the copy held by the context value stays correct.
  const retryConfiguration = async () => {
    if (hasConfiguredRef.current) {
      return refreshState({
        silent: false,
        invalidateCustomerInfo: true,
        syncPurchases: true,
      }).catch(() => null);
    }
    if (
      !revenueCatSdk.purchasesAvailable ||
      !getRevenueCatApiKeySelection().apiKey
    ) {
      return null;
    }
    if (configurationPromiseRef.current) return configurationPromiseRef.current;
    const configure = configureRevenueCatRef.current;
    if (typeof configure !== "function") return null;
    configurationPromiseRef.current = configure().finally(() => {
      configurationPromiseRef.current = null;
    });
    return configurationPromiseRef.current;
  };

  const restorePurchases = async () => {
    const unavailableMessage = getRevenueCatUnavailableMessage(
      revenueCatSdk.error,
    );

    if (!hasConfiguredRef.current || !revenueCatSdk.Purchases) {
      if (isMountedRef.current) {
        setActionError(unavailableMessage);
      }
      return {
        didRestore: false,
        hasPremiumAccess: false,
        message: "",
        error: unavailableMessage,
      };
    }

    setIsRestoring(true);
    setActionError("");
    setActionMessage("");

    try {
      const preparedState = await prepareSubscriptionAccess({
        syncPurchases: true,
      });

      if (isPremiumActive(preparedState?.customerInfo)) {
        const recoveryResult = resolveRecoveredPurchaseResult(
          preparedState?.customerInfo,
        );

        if (isMountedRef.current) {
          setActionMessage(recoveryResult.message);
        }

        return {
          didRestore: true,
          hasPremiumAccess: true,
          message: recoveryResult.message,
          error: "",
        };
      }

      const nextCustomerInfo = await withRevenueCatTimeout(
        revenueCatSdk.Purchases.restorePurchases(),
        "Restoring access took too long. Please try again.",
        REVENUECAT_RESTORE_TIMEOUT_MS,
      );
      const restoreResult = resolveRestorePurchasesResult(nextCustomerInfo);

      if (isMountedRef.current) {
        setCustomerInfo(nextCustomerInfo);
        setActionMessage(restoreResult.message);
      }
      await prepareSubscriptionAccess({ syncPurchases: true });
      return restoreResult;
    } catch (error) {
      const message = toRevenueCatErrorMessage(
        error,
        "Could not restore purchases.",
      );
      if (isMountedRef.current) {
        setActionError(message);
      }
      return {
        didRestore: false,
        hasPremiumAccess: false,
        message: "",
        error: message,
      };
    } finally {
      if (isMountedRef.current) {
        setIsRestoring(false);
      }
    }
  };

  const openManageSubscription = async () => {
    const unavailableMessage = getRevenueCatUnavailableMessage(
      revenueCatSdk.error,
    );

    if (
      !hasConfiguredRef.current ||
      !revenueCatSdk.Purchases?.showManageSubscriptions
    ) {
      if (isMountedRef.current) {
        setActionError(unavailableMessage);
      }
      return {
        opened: false,
        error: unavailableMessage,
      };
    }

    setActionError("");
    setActionMessage("");

    try {
      await revenueCatSdk.Purchases.showManageSubscriptions();
      return {
        opened: true,
        error: "",
      };
    } catch (error) {
      const message = toRevenueCatErrorMessage(
        error,
        "Could not open subscription management.",
      );
      if (isMountedRef.current) {
        setActionError(message);
      }
      return {
        opened: false,
        error: message,
      };
    }
  };

  const purchaseYearly = async () => {
    if (!hasConfiguredRef.current) return false;
    if (!revenueCatSdk.Purchases) return false;

    const preparedState = await prepareSubscriptionAccess();
    if (isPremiumActive(preparedState?.customerInfo)) {
      if (isMountedRef.current) {
        setActionError("");
        setActionMessage(EXISTING_SUBSCRIPTION_RESTORED_MESSAGE);
      }
      return true;
    }

    if (!yearlyPackage) {
      setActionError(
        "No yearly package is available. Confirm your current RevenueCat offering includes the yearly product.",
      );
      return false;
    }

    setIsPurchasing(true);
    setActionError("");
    setActionMessage("");

    try {
      const result =
        await revenueCatSdk.Purchases.purchasePackage(yearlyPackage);
      if (isMountedRef.current) {
        setCustomerInfo(result.customerInfo);
        setActionMessage("Suppro Premium unlocked.");
      }
      await refreshState({
        silent: true,
        invalidateCustomerInfo: true,
      });
      return true;
    } catch (error) {
      if (!isPurchaseCancelled(error)) {
        const recoveryResult = await recoverExistingSubscription();
        if (recoveryResult.hasPremiumAccess) {
          return true;
        }
      }

      if (isMountedRef.current) {
        if (isPurchaseCancelled(error)) {
          setActionMessage("Purchase cancelled.");
        } else if (isAlreadySubscribedError(error)) {
          setActionError(EXISTING_SUBSCRIPTION_RETRY_MESSAGE);
        } else {
          setActionError(
            toRevenueCatErrorMessage(error, "Could not complete the purchase."),
          );
        }
      }
      return false;
    } finally {
      if (isMountedRef.current) {
        setIsPurchasing(false);
      }
    }
  };

  // refreshBeforePresenting false opens the paywall from the status already
  // held (see openSubscriptionPaywall), waiting only for an account switch
  // still in progress so a purchase goes to the signed-in account.
  const presentPremiumPaywall = async ({
    ifNeeded = true,
    offering = currentOffering,
    checkExistingSubscription = false,
    refreshBeforePresenting = true,
    restoreExistingSubscription = false,
  } = {}) => {
    if (!hasConfiguredRef.current) return false;

    setIsPresentingPaywall(true);
    setActionError("");
    setActionMessage("");

    try {
      if (checkExistingSubscription) {
        markTapTiming("checking existing subscription with RevenueCat");
        const decision = await checkExistingSubscriptionBeforePaywall({
          shouldRestore: restoreExistingSubscription,
        });

        if (decision.hasPremiumAccess) {
          return true;
        }

        if (!decision.shouldPresentPaywall) {
          return false;
        }
      } else if (refreshBeforePresenting) {
        const preparedState = await prepareSubscriptionAccess();
        if (isPremiumActive(preparedState?.customerInfo)) {
          if (isMountedRef.current) {
            setActionError("");
            setActionMessage(EXISTING_SUBSCRIPTION_RESTORED_MESSAGE);
          }
          return true;
        }
      } else if (identitySyncPromiseRef.current) {
        markTapTiming("waiting for RevenueCat account switch");
        await identitySyncPromiseRef.current;
        if (isPremiumActive(latestCustomerInfoRef.current)) {
          finishTapTiming("already Premium after account switch");
          return true;
        }
      }

      if (!revenueCatSdk.uiAvailable || !revenueCatSdk.RevenueCatUI) {
        if (isMountedRef.current) {
          setActionError("The RevenueCat paywall could not be presented.");
        }
        return false;
      }

      const options = offering ? { offering } : {};
      // Prices come with the offering: when it was loaded at launch the
      // paywall can show them at once; otherwise it fetches them itself.
      // RevenueCat doesn't tell the app when the paywall is on screen, only
      // when it closes, so "requested" is the last moment the app can time.
      const paywallTrace = finishTapTiming("paywall presentation requested", {
        offeringLoaded: Boolean(offering),
        pricesLoaded: Boolean(
          offering?.availablePackages?.some((pkg) => pkg?.product?.priceString),
        ),
      });
      // No timeout: RevenueCat resolves this only when the paywall closes
      // (purchase, restore or dismissal), however long the customer takes.
      const paywallResult = ifNeeded
        ? await revenueCatSdk.RevenueCatUI.presentPaywallIfNeeded({
            requiredEntitlementIdentifier: REVENUECAT_ENTITLEMENT_ID,
            ...options,
          })
        : await revenueCatSdk.RevenueCatUI.presentPaywall(options);
      markTapTimingFollowUp(paywallTrace, "paywall closed", {
        result: paywallResult,
      });

      if (
        paywallResult === revenueCatSdk.PAYWALL_RESULT.PURCHASED ||
        paywallResult === revenueCatSdk.PAYWALL_RESULT.RESTORED
      ) {
        const nextCustomerState = await refreshState({
          silent: true,
          invalidateCustomerInfo: true,
          syncPurchases: paywallResult === revenueCatSdk.PAYWALL_RESULT.RESTORED,
        });
        // If that check fails, the customer info RevenueCat sent with the
        // purchase or restore (through the listener) still verifies it.
        const nextCustomerInfo =
          nextCustomerState?.customerInfo ?? latestCustomerInfoRef.current;
        markTapTimingFollowUp(paywallTrace, "purchase checked", {
          premium: isPremiumActive(nextCustomerInfo),
        });
        if (isMountedRef.current) {
          setCustomerInfo(nextCustomerInfo);
          setActionMessage(
            paywallResult === revenueCatSdk.PAYWALL_RESULT.PURCHASED
              ? "Suppro Premium unlocked."
              : "Purchases restored.",
          );
        }
        return isPremiumActive(nextCustomerInfo);
      }

      if (
        paywallResult === revenueCatSdk.PAYWALL_RESULT.NOT_PRESENTED &&
        ifNeeded
      ) {
        const nextCustomerState = await refreshState({
          silent: true,
          invalidateCustomerInfo: true,
          syncPurchases: true,
        });
        const nextCustomerInfo = nextCustomerState?.customerInfo ?? null;
        const alreadyPremium = isPremiumActive(nextCustomerInfo);
        if (isMountedRef.current) {
          setCustomerInfo(nextCustomerInfo);
          if (alreadyPremium) {
            setActionMessage(EXISTING_SUBSCRIPTION_RESTORED_MESSAGE);
          }
        }
        return alreadyPremium;
      }

      if (paywallResult === revenueCatSdk.PAYWALL_RESULT.ERROR) {
        const recoveryResult = await recoverExistingSubscription();
        if (recoveryResult.hasPremiumAccess) {
          return true;
        }
      }

      if (isMountedRef.current) {
        if (paywallResult === revenueCatSdk.PAYWALL_RESULT.CANCELLED) {
          setActionMessage("Purchase cancelled.");
        } else if (paywallResult === revenueCatSdk.PAYWALL_RESULT.ERROR) {
          setActionError("The RevenueCat paywall could not be presented.");
        }
      }

      return false;
    } catch (error) {
      if (!isPurchaseCancelled(error)) {
        const recoveryResult = await recoverExistingSubscription();
        if (recoveryResult.hasPremiumAccess) {
          return true;
        }
      }

      if (isMountedRef.current) {
        setActionError(
          toRevenueCatErrorMessage(error, "Could not present the paywall."),
        );
      }
      return false;
    } finally {
      if (isMountedRef.current) {
        setIsPresentingPaywall(false);
      }
    }
  };

  const ensurePremiumAccess = async () => {
    if (accessState.hasActiveAccess) return true;
    if (!isReady || isLoading || isIdentitySyncing || configurationError) {
      return false;
    }
    return presentPremiumPaywall({ ifNeeded: true });
  };

  const openCustomerCenter = async () => {
    if (!hasConfiguredRef.current) return false;
    if (!revenueCatSdk.uiAvailable || !revenueCatSdk.RevenueCatUI) {
      if (isMountedRef.current) {
        setActionError("Could not open Customer Center.");
      }
      return false;
    }

    setIsOpeningCustomerCenter(true);
    setActionError("");
    setActionMessage("");

    try {
      await revenueCatSdk.RevenueCatUI.presentCustomerCenter({
        callbacks: {
          onRestoreCompleted: ({ customerInfo: nextCustomerInfo }) => {
            if (isMountedRef.current) {
              setCustomerInfo(nextCustomerInfo);
              setActionMessage("Purchases restored from Customer Center.");
            }
          },
          onRestoreFailed: ({ error }) => {
            if (isMountedRef.current) {
              setActionError(
                toRevenueCatErrorMessage(
                  error,
                  "Customer Center restore failed.",
                ),
              );
            }
          },
        },
      });

      await refreshState({ silent: true });
      return true;
    } catch (error) {
      if (isMountedRef.current) {
        setActionError(
          toRevenueCatErrorMessage(error, "Could not open Customer Center."),
        );
      }
      return false;
    } finally {
      if (isMountedRef.current) {
        setIsOpeningCustomerCenter(false);
      }
    }
  };

  // A failed status check is retried once shortly afterwards and whenever the
  // app returns to the foreground, so a slow first launch doesn't leave the
  // status unknown for the rest of the session.
  useEffect(() => {
    if (!statusCheckError) return undefined;

    const retry = () => {
      refreshState({ silent: true, invalidateCustomerInfo: true }).catch(
        () => null,
      );
    };
    const timer = setTimeout(retry, REVENUECAT_STATUS_RETRY_DELAY_MS);
    const subscription = AppState.addEventListener("change", (nextState) => {
      if (nextState === "active") retry();
    });

    return () => {
      clearTimeout(timer);
      subscription.remove();
    };
    // refreshState only reads refs and setters.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [statusCheckError]);

  const value = useMemo(
    () => ({
      isReady,
      isLoading,
      configurationMode,
      configurationError,
      purchasesUnavailable,
      statusCheckError,
      actionError,
      actionMessage,
      customerInfo,
      offerings,
      currentOffering,
      lapsedOffering,
      yearlyPackage,
      premiumEntitlement,
      premiumActive,
      accessState,
      hasActiveAccess: accessState.hasActiveAccess,
      isIdentitySyncing,
      sdkAvailable: revenueCatSdk.available,
      uiAvailable: revenueCatSdk.uiAvailable,
      appUserId,
      entitlementId: REVENUECAT_ENTITLEMENT_ID,
      yearlyIdentifier: REVENUECAT_YEARLY_IDENTIFIER,
      isRefreshing,
      isPurchasing,
      isRestoring,
      isPresentingPaywall,
      isOpeningCustomerCenter,
      refreshState,
      retryConfiguration,
      syncIdentityForCurrentSession,
      ensurePremiumAccess,
      purchaseYearly,
      presentPremiumPaywall,
      restorePurchases,
      openManageSubscription,
      openCustomerCenter,
    }),
    [
      actionError,
      actionMessage,
      appUserId,
      configurationError,
      configurationMode,
      purchasesUnavailable,
      statusCheckError,
      currentOffering,
      customerInfo,
      lapsedOffering,
      isIdentitySyncing,
      isLoading,
      isOpeningCustomerCenter,
      isPresentingPaywall,
      isPurchasing,
      isReady,
      isRefreshing,
      isRestoring,
      offerings,
      openManageSubscription,
      premiumActive,
      premiumEntitlement,
      accessState,
      syncIdentityForCurrentSession,
      revenueCatSdk.available,
      revenueCatSdk.uiAvailable,
      yearlyPackage,
    ],
  );

  return (
    <RevenueCatContext.Provider value={value}>
      {children}
    </RevenueCatContext.Provider>
  );
}

export function useRevenueCat() {
  const context = useContext(RevenueCatContext);

  if (!context) {
    throw new Error("useRevenueCat must be used inside RevenueCatProvider.");
  }

  return context;
}
