import {
  aiPermissionOffCopy,
  ensureAiPermission,
  loadAiPermissions,
  openPrivacySettings,
  useAiPermissionChanges,
} from "@/features/privacy/aiPermissions";
import { useAccountAccessStore } from "@/features/subscriptions/accountAccessStore";
import React, { useEffect, useMemo, useRef, useState } from "react";
import {
  ActivityIndicator,
  Alert,
  Animated,
  Linking,
  Pressable,
  StyleSheet,
  useWindowDimensions,
  View,
} from "react-native";
import { Text } from "@/components/common/ui/AppText";
import { router, useLocalSearchParams } from "expo-router";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { AppButton, PrimaryCard } from "@/components/common/ui";
import { leaveScannerScreen } from "@/features/scanner/navigation";
import { useSubscriptionAccess } from "@/features/subscriptions/useSubscriptionAccess";
import {
  describeProductAddition,
  METERED_FEATURES,
} from "@/features/subscriptions/featureAccess";
import { useScannerStore } from "@/features/scanner/store";
import { appTheme, spacing, typography } from "@/theme";
import {
  getPhotoRescueFailurePresentation,
  getScannerFailureCategory,
  SCANNER_FAILURE_CATEGORIES,
  isScanQuotaExceededFailure,
  isScanRecoveryLimitFailure,
} from "@src/lib/scannerFailure";
import {
  createLatencyTrace,
  createLatencyTraceId,
} from "@src/lib/latencyTelemetry";
import { analyzeIngredientPhoto } from "@src/lib/analyzeIngredientPhoto";
import {
  getIngredientCaptureGuideDimensions,
  getPhotoCaptureCameraConfig,
  getPhotoQualityRetakeMessage,
} from "@src/lib/photoCaptureQuality";

const cameraModule = (() => {
  try {
    return require("expo-camera");
  } catch (error) {
    return { error };
  }
})();

const CameraView = cameraModule.CameraView ?? null;
const useCameraPermissions =
  cameraModule.useCameraPermissions ??
  (() => [
    {
      granted: false,
      status: "unavailable",
      canAskAgain: false,
    },
    async () => false,
  ]);
const cameraModuleError = cameraModule.error ?? null;

function normalizeIntegerParam(value) {
  if (Array.isArray(value)) {
    return normalizeIntegerParam(value[0]);
  }

  const parsed = Number.parseInt(
    typeof value === "string" ? value : String(value ?? ""),
    10,
  );

  return Number.isFinite(parsed) ? parsed : null;
}

function normalizeStringParam(value) {
  if (Array.isArray(value)) return normalizeStringParam(value[0]);
  return typeof value === "string" ? value.trim() : "";
}

function buildPhotoDataUrl(photo) {
  const base64 = typeof photo?.base64 === "string" ? photo.base64.trim() : "";

  return base64 ? `data:image/jpeg;base64,${base64}` : "";
}

function goBackOrLeaveScanner() {
  if (typeof router.canGoBack === "function" && router.canGoBack()) {
    router.back();
    return;
  }

  leaveScannerScreen();
}

function normalizeOriginParam(value) {
  if (Array.isArray(value)) {
    return normalizeOriginParam(value[0]);
  }

  return value === "onboarding" ? "onboarding" : "";
}

function normalizeEntryParam(value) {
  if (Array.isArray(value)) {
    return normalizeEntryParam(value[0]);
  }

  if (value === "scanner_not_found" || value === "supplement_info") {
    return value;
  }

  return "";
}

function PhotoRescueFallback({
  title,
  description,
  primaryLabel,
  onPrimaryPress,
  secondaryLabel = "Back",
}) {
  return (
    <View style={styles.fallbackScreen}>
      <PrimaryCard style={styles.fallbackCard}>
        <Text style={styles.fallbackTitle}>{title}</Text>
        <Text style={styles.fallbackDescription}>{description}</Text>
        <View style={styles.fallbackActions}>
          <AppButton
            label={primaryLabel}
            variant="primary"
            onPress={onPrimaryPress}
          />
          <AppButton
            label={secondaryLabel}
            variant="ghost"
            onPress={goBackOrLeaveScanner}
          />
        </View>
      </PrimaryCard>
    </View>
  );
}

// The words share one screen with the camera guide and can't scroll, so they
// grow to 1.6 times their size. The guide itself never changes.
const LARGEST_OVERLAY_SCALE = 1.6;

export function ScannerPhotoRescueScreen() {
  const {
    openSubscriptionPaywall,
    requireMeteredAccess,
    requireSubscriptionAccess,
  } = useSubscriptionAccess();
  const params = useLocalSearchParams();
  const requestedScanSessionId = normalizeIntegerParam(params.scanSessionId);
  const originParam = normalizeOriginParam(params.origin);
  const entryParam = normalizeEntryParam(params.entry);
  const latencyStartedAt = normalizeIntegerParam(params.latencyStartedAt);
  const latencyTraceRef = useRef(null);
  if (!latencyTraceRef.current) {
    latencyTraceRef.current = createLatencyTrace({
      traceId:
        normalizeStringParam(params.latencyTraceId) ||
        createLatencyTraceId("photo_improvement"),
      flow: "photo_improvement",
      action:
        entryParam === "scanner_not_found"
          ? "add_with_photos"
          : "improve_with_photos",
    });
  }
  const latencyTrace = latencyTraceRef.current;
  const [permission, requestPermission] = useCameraPermissions();
  const [isRequestingPermission, setIsRequestingPermission] = useState(false);
  const [step, setStep] = useState("ingredients");
  const [ingredientsPhoto, setIngredientsPhoto] = useState("");
  const [captureError, setCaptureError] = useState("");
  const [qualityMessage, setQualityMessage] = useState("");
  const [isCapturing, setIsCapturing] = useState(false);
  const cameraRef = useRef(null);

  const [captureFlashVisible, setCaptureFlashVisible] = useState(false);
  const flashOpacity = useRef(new Animated.Value(0)).current;
  const flashScale = useRef(new Animated.Value(0.85)).current;
  const buttonScale = useRef(new Animated.Value(1)).current;
  const { height: windowHeight, width: windowWidth } = useWindowDimensions();
  const safeAreaInsets = useSafeAreaInsets();

  const currentScanSessionId = useScannerStore((state) => state.scanSessionId);
  const photoRescueStatus = useScannerStore((state) => state.photoRescueStatus);
  const photoRescueError = useScannerStore((state) => state.photoRescueError);
  const scanRecovery = useScannerStore((state) => state.recovery);
  const enhanceScanWithPhotos = useScannerStore(
    (state) => state.enhanceScanWithPhotos,
  );
  const resetPhotoRescueState = useScannerStore(
    (state) => state.resetPhotoRescueState,
  );

  useEffect(() => {
    resetPhotoRescueState();
  }, [resetPhotoRescueState]);

  // The camera opens only once this account has allowed AI-powered label
  // scanning: the entry buttons check first, and this covers opening the
  // screen directly or turning the choice off meanwhile. Checked again when
  // the account or a privacy choice changes (for example after Open Privacy
  // Settings). "checking" | "allowed" | "off" | "unavailable".
  const accountId = useAccountAccessStore((state) => state.accountId);
  const privacyRevision = useAiPermissionChanges((state) => state.revision);
  const [photoPermission, setPhotoPermission] = useState("checking");
  const [permissionCheck, setPermissionCheck] = useState(0);
  useEffect(() => {
    let active = true;
    if (!accountId) {
      setPhotoPermission("off");
      return undefined;
    }
    setPhotoPermission((current) => (current === "allowed" ? current : "checking"));
    loadAiPermissions(accountId).then(
      (permissions) => {
        if (active) setPhotoPermission(permissions.has("photo") ? "allowed" : "off");
      },
      () => {
        if (active) setPhotoPermission("unavailable");
      },
    );
    return () => {
      active = false;
    };
  }, [accountId, permissionCheck, privacyRevision]);

  useEffect(() => {
    if (!cameraModuleError) return;
    console.warn(
      "[scanner-photo-rescue] expo-camera native module is unavailable",
      cameraModuleError,
    );
  }, []);

  // Photo scans share the free monthly allowance. Continuing a barcode scan
  // of the same product is not another scan; anything else needs one left.
  // The server makes the final call and reports scan_quota_exceeded.
  useEffect(() => {
    if (isScanQuotaExceededFailure(photoRescueError)) {
      openSubscriptionPaywall();
    }
  }, [openSubscriptionPaywall, photoRescueError]);

  // This month's free photo additions ran out while on this screen (the
  // server answered when the photos were about to be sent): the same alert
  // as the scanner's "Take pictures", once per refusal, worded by
  // describeProductAddition from the server's answer. No photos were sent
  // and nothing was charged.
  const recoveryLimit = useMemo(
    () =>
      isScanRecoveryLimitFailure(photoRescueError)
        ? describeProductAddition({
            recovery: { ...scanRecovery, status: "recovery_limit" },
          })
        : null,
    [photoRescueError, scanRecovery],
  );
  const recoveryLimitAlertedRef = useRef(null);
  useEffect(() => {
    if (!recoveryLimit || recoveryLimitAlertedRef.current === photoRescueError) {
      return;
    }
    recoveryLimitAlertedRef.current = photoRescueError;
    Alert.alert(recoveryLimit.title, recoveryLimit.message, [
      { text: "Not now", style: "cancel" },
      { text: "See SUPPRO Premium", onPress: () => openSubscriptionPaywall() },
    ]);
  }, [openSubscriptionPaywall, photoRescueError, recoveryLimit]);

  const permissionDenied = useMemo(() => {
    return (
      permission && !permission.granted && permission.status !== "undetermined"
    );
  }, [permission]);

  const effectiveScanSessionId = Number.isFinite(requestedScanSessionId)
    ? requestedScanSessionId
    : currentScanSessionId;
  const isActiveSession =
    Number.isFinite(effectiveScanSessionId) &&
    effectiveScanSessionId === currentScanSessionId;
  const submitting = photoRescueStatus === "processing";
  const captureBusy = submitting || isCapturing;
  const visibleError = photoRescueError || captureError;
  const errorPresentation = recoveryLimit
    ? {
        title: recoveryLimit.title,
        message: recoveryLimit.message,
        primaryLabel: "See SUPPRO Premium",
        secondaryLabel: "Back",
      }
    : photoRescueError && typeof photoRescueError === "object"
      ? getPhotoRescueFailurePresentation(photoRescueError)
      : null;
  const visibleErrorMessage =
    errorPresentation?.message ||
    (typeof photoRescueError?.message === "string"
      ? photoRescueError.message
      : "") ||
    captureError;

  const stepLabel = step === "ingredients" ? "Step 1 of 2" : "Step 2 of 2";
  const isIngredientsStep = step === "ingredients";
  const cameraConfig = getPhotoCaptureCameraConfig(step);
  const ingredientGuideDimensions = getIngredientCaptureGuideDimensions({
    windowWidth,
    windowHeight,
    safeAreaTop: safeAreaInsets.top,
    safeAreaBottom: safeAreaInsets.bottom,
  });
  const stepTitle = isIngredientsStep
    ? "Capture the ingredients panel"
    : "Capture the product front";
  const stepDescription = isIngredientsStep
    ? ""
    : "Now capture the front label or product name.";
  const captureLabel = isIngredientsStep
    ? "Capture ingredients photo"
    : "Capture product photo";

  useEffect(() => {
    latencyTrace.record("camera_zoom_strategy", 0, {
      mode: isIngredientsStep ? "ingredients" : "product",
      provider: "expo_camera",
      resultStatus: "configured",
      source: cameraConfig.zoomStrategy,
    });
  }, [cameraConfig.zoomStrategy, isIngredientsStep, latencyTrace]);

  const showCaptureFlash = (onDone) => {
    setCaptureFlashVisible(true);
    flashScale.setValue(0.85);
    flashOpacity.setValue(0);
    Animated.parallel([
      Animated.spring(flashScale, {
        toValue: 1,
        friction: 6,
        useNativeDriver: true,
      }),
      Animated.timing(flashOpacity, {
        toValue: 1,
        duration: 150,
        useNativeDriver: true,
      }),
    ]).start(() => {
      setTimeout(() => {
        Animated.timing(flashOpacity, {
          toValue: 0,
          duration: 250,
          useNativeDriver: true,
        }).start(() => {
          setCaptureFlashVisible(false);
          onDone?.();
        });
      }, 700);
    });
  };

  const animateCaptureButton = () => {
    buttonScale.setValue(1);
    Animated.sequence([
      Animated.spring(buttonScale, {
        toValue: 0.88,
        friction: 8,
        useNativeDriver: true,
      }),
      Animated.spring(buttonScale, {
        toValue: 1,
        friction: 5,
        useNativeDriver: true,
      }),
    ]).start();
  };

  const restartFlow = () => {
    setStep("ingredients");
    setIngredientsPhoto("");
    setCaptureError("");
    setQualityMessage("");
    resetPhotoRescueState();
  };

  const restartScannerFlow = () => {
    resetPhotoRescueState();
    router.replace({
      pathname: "/scanner",
      params: originParam ? { origin: originParam } : undefined,
    });
  };

  const handleCapture = async () => {
    const continuesBarcodeScan = Boolean(
      useScannerStore.getState().scanOperationId,
    );
    if (
      !requireSubscriptionAccess("photo_rescue") ||
      (!continuesBarcodeScan && !requireMeteredAccess(METERED_FEATURES.SCAN))
    ) {
      return;
    }

    if (captureBusy) return;

    setCaptureError("");
    setQualityMessage("");
    setIsCapturing(true);
    animateCaptureButton();

    const captureStep = step === "ingredients" ? "ingredients" : "product";
    let keepCaptureLocked = false;
    try {
      const photo = await latencyTrace.measure(
        "base64_capture_conversion",
        () =>
          cameraRef.current?.takePictureAsync({
            base64: true,
            quality: 0.9,
          }),
        { mode: captureStep },
      );

      if (__DEV__) {
        console.log("[scanner-photo-rescue] captured photo", {
          step: captureStep,
          width: photo?.width ?? null,
          height: photo?.height ?? null,
          format: photo?.format ?? null,
        });
      }

      if (captureStep === "ingredients") {
        const finishQualityCheck = latencyTrace.start(
          "ingredient_photo_quality_check",
          { mode: captureStep },
        );
        try {
          const qualityResult = await analyzeIngredientPhoto(photo);
          const resultStatus = qualityResult.accepted
            ? "accepted"
            : `rejected_${qualityResult.rejectionCategory}`;
          finishQualityCheck({ resultStatus, success: true });

          if (!qualityResult.accepted) {
            setQualityMessage(
              getPhotoQualityRetakeMessage(qualityResult.rejectionCategory),
            );
            return;
          }
        } catch (qualityError) {
          finishQualityCheck({
            error: qualityError,
            resultStatus: "analysis_unavailable_fail_open",
            success: false,
          });
          if (__DEV__) {
            console.warn(
              "[scanner-photo-rescue] quality analysis unavailable; accepting photo",
              { message: qualityError?.message },
            );
          }
        }
      }

      const finishImagePreparation = latencyTrace.start(
        "client_image_preparation",
        { mode: captureStep },
      );
      const nextPhoto = buildPhotoDataUrl(photo);
      finishImagePreparation({ success: Boolean(nextPhoto) });
      if (!nextPhoto) {
        throw new Error("We could not capture that photo. Please try again.");
      }

      if (step === "ingredients") {
        setIngredientsPhoto(nextPhoto);
        keepCaptureLocked = true;
        showCaptureFlash(() => {
          setStep("product");
          setIsCapturing(false);
        });
        return;
      }

      const accountId = useAccountAccessStore.getState().accountId;
      if (!await ensureAiPermission(accountId, "photo") ||
          useAccountAccessStore.getState().accountId !== accountId) return;
      await enhanceScanWithPhotos({
        expectedAccountId: accountId,
        scanSessionId: effectiveScanSessionId,
        ingredientsPhoto,
        latencyTraceId: latencyTrace.traceId,
        productPhoto: nextPhoto,
      });

      const finishClientProcessing = latencyTrace.start(
        "client_navigation_after_edge_return",
      );
      if (entryParam === "scanner_not_found") {
        const nextScanState = useScannerStore.getState();
        const nextScanSessionId = Number.isFinite(nextScanState.scanSessionId)
          ? nextScanState.scanSessionId
          : effectiveScanSessionId;

        router.replace({
          pathname: "/modal/supplement-info",
          params: {
            source: "scanned",
            origin: originParam || undefined,
            scanSessionId: String(nextScanSessionId),
            latencyTraceId: latencyTrace.traceId,
            name:
              nextScanState.product?.productName ||
              nextScanState.product?.name ||
              nextScanState.product?.displayName ||
              "Scanned supplement",
          },
        });
        finishClientProcessing({ resultStatus: "navigated", success: true });
        latencyTrace.finishSince(
          "photo_improvement_total",
          latencyStartedAt,
          { resultStatus: "usable", success: true },
        );
        return;
      }

      router.back();
      finishClientProcessing({ resultStatus: "navigated", success: true });
      latencyTrace.finishSince(
        "photo_improvement_total",
        latencyStartedAt,
        { resultStatus: "usable", success: true },
      );
    } catch (error) {
      if (captureStep === "product") {
        latencyTrace.finishSince(
          "photo_improvement_total",
          latencyStartedAt,
          { resultStatus: "failed", success: false, error },
        );
      }
      console.warn("[scanner-photo-rescue] screen submit failed", {
        message: error?.message,
        code: error?.code,
        category: error?.category,
        status: error?.status,
        isQuotaLimited: error?.isQuotaLimited,
        retryAfterSeconds: error?.retryAfterSeconds,
      });

      setCaptureError(
        typeof error?.message === "string" && error.message.trim()
          ? error.message
          : "We could not improve that scan with those photos.",
      );
    } finally {
      if (!keepCaptureLocked) {
        setIsCapturing(false);
      }
    }
  };

  if (!CameraView) {
    return (
      <PhotoRescueFallback
        title="Camera unavailable"
        description="Photo rescue needs camera support in this build. Restart Expo from the suppro folder and rebuild the app after installing native modules."
        primaryLabel="Back"
        onPrimaryPress={goBackOrLeaveScanner}
      />
    );
  }

  if (photoPermission !== "allowed" && !submitting) {
    if (photoPermission === "checking") {
      return (
        <View style={styles.fallbackScreen}>
          <ActivityIndicator
            accessibilityLabel="Checking your privacy settings"
            color={appTheme.colors.accentInk}
          />
        </View>
      );
    }
    if (photoPermission === "unavailable") {
      return (
        <PhotoRescueFallback
          title="Couldn't check your privacy settings"
          description="Check your connection and try again. Nothing has been sent."
          primaryLabel="Try again"
          onPrimaryPress={() => setPermissionCheck((count) => count + 1)}
        />
      );
    }
    const offCopy = aiPermissionOffCopy("photo");
    return (
      <PhotoRescueFallback
        title={offCopy.title}
        description={offCopy.message}
        primaryLabel={offCopy.openLabel}
        onPrimaryPress={openPrivacySettings}
        secondaryLabel={offCopy.dismissLabel}
      />
    );
  }

  if (!isActiveSession) {
    return (
      <PhotoRescueFallback
        title="Scan expired"
        description="That barcode scan is no longer active. Rescan the barcode, then try photo rescue again."
        primaryLabel="Rescan barcode"
        onPrimaryPress={restartScannerFlow}
      />
    );
  }

  if (
    !permission ||
    isRequestingPermission ||
    (permissionDenied && permission.canAskAgain)
  ) {
    return (
      <PhotoRescueFallback
        title="Camera access needed"
        description="We use your camera to capture the ingredient panel and front label for photo rescue."
        primaryLabel="Allow camera"
        onPrimaryPress={async () => {
          setIsRequestingPermission(true);
          try {
            await requestPermission();
          } finally {
            setIsRequestingPermission(false);
          }
        }}
      />
    );
  }

  if (permissionDenied && !permission.canAskAgain) {
    return (
      <PhotoRescueFallback
        title="Camera access blocked"
        description="Camera access is turned off for Suppro. Open system settings to capture ingredient photos."
        primaryLabel="Open settings"
        onPrimaryPress={() => Linking.openSettings()}
      />
    );
  }

  return (
    <View style={styles.screen}>
      <CameraView
        ref={cameraRef}
        style={StyleSheet.absoluteFill}
        facing={cameraConfig.facing}
        zoom={cameraConfig.zoom}
      />

      <View
        style={[
          styles.overlay,
          {
            paddingTop: safeAreaInsets.top,
            paddingBottom: safeAreaInsets.bottom + spacing.xl,
          },
        ]}
      >
        <View style={styles.topBar}>
          <AppButton
            label="Cancel"
            variant="overlay"
            size="md"
            onPress={goBackOrLeaveScanner}
            maxFontSizeMultiplier={LARGEST_OVERLAY_SCALE}
            style={styles.topButton}
            textStyle={styles.topButtonText}
          />
        </View>

        <View style={styles.centerContent}>
          <View
            style={[
              styles.stepPill,
              captureFlashVisible && styles.stepPillSuccess,
            ]}
          >
            <Text
              maxFontSizeMultiplier={LARGEST_OVERLAY_SCALE}
              style={[
                styles.stepPillText,
                captureFlashVisible && styles.stepPillTextSuccess,
              ]}
            >
              {captureFlashVisible ? "✓ Step 1 done" : stepLabel}
            </Text>
          </View>
          <View
            style={[
              styles.captureFrame,
              isIngredientsStep && {
                width: ingredientGuideDimensions.width,
                height: ingredientGuideDimensions.height,
                borderRadius: 32,
              },
              captureFlashVisible && styles.captureFrameSuccess,
            ]}
          >
            {qualityMessage ? (
              <View style={styles.qualityWarning}>
                <Text
                  maxFontSizeMultiplier={LARGEST_OVERLAY_SCALE}
                  style={styles.qualityWarningText}
                >{qualityMessage}</Text>
              </View>
            ) : null}
            {captureFlashVisible ? (
              <Animated.View
                style={[
                  styles.captureSuccessOverlay,
                  { opacity: flashOpacity, transform: [{ scale: flashScale }] },
                ]}
              >
                <Text allowFontScaling={false} style={styles.captureSuccessCheck}>✓</Text>
                <Text style={styles.captureSuccessLabel}>
                  Ingredients captured
                </Text>
              </Animated.View>
            ) : null}
          </View>
          <Text
            // Already fills the line between the guide and the shutter.
            maxFontSizeMultiplier={1}
            style={styles.title}
            numberOfLines={1}
            adjustsFontSizeToFit
            minimumFontScale={0.78}
          >
            {stepTitle}
          </Text>
          {stepDescription ? (
            <Text
              maxFontSizeMultiplier={LARGEST_OVERLAY_SCALE}
              style={styles.description}
            >
              {stepDescription}
            </Text>
          ) : null}
        </View>

        <View style={styles.bottomBar}>
          {step === "product" ? (
            <AppButton
              label="Restart photos"
              variant="ghost"
              onPress={restartFlow}
              disabled={captureBusy}
              style={styles.restartButton}
              textStyle={styles.restartButtonText}
            />
          ) : (
            <View style={styles.restartSpacer} />
          )}

          <Animated.View style={{ transform: [{ scale: buttonScale }] }}>
            <Pressable
              accessibilityRole="button"
              accessibilityLabel={captureLabel}
              onPress={handleCapture}
              disabled={captureBusy}
              style={({ pressed }) => [
                styles.captureButton,
                pressed && styles.captureButtonPressed,
                captureBusy && styles.captureButtonDisabled,
              ]}
            >
              <View style={styles.captureButtonInner} />
            </Pressable>
          </Animated.View>

          <View style={styles.restartSpacer} />
        </View>
      </View>

      {submitting ? (
        <View style={styles.feedbackOverlay}>
          <PrimaryCard style={styles.feedbackCard}>
            <ActivityIndicator color={appTheme.colors.textStrong} />
            <Text style={styles.feedbackTitle}>Improving scan...</Text>
            <Text style={styles.feedbackBody}>
              We&apos;re extracting the ingredient panel and product name from
              your photos now.
            </Text>
          </PrimaryCard>
        </View>
      ) : null}

      {visibleError ? (
        <View style={styles.feedbackOverlay}>
          <PrimaryCard style={styles.feedbackCard}>
            <Text style={styles.feedbackTitle}>
              {errorPresentation?.title || "Photo rescue failed"}
            </Text>
            <Text style={styles.feedbackBody}>{visibleErrorMessage}</Text>
            <View style={styles.feedbackActions}>
              <AppButton
                label={errorPresentation?.primaryLabel || "Retake photos"}
                variant="primary"
                onPress={
                  recoveryLimit
                    ? () => openSubscriptionPaywall()
                    : getScannerFailureCategory(photoRescueError) ===
                        SCANNER_FAILURE_CATEGORIES.expiredScanSession
                      ? restartScannerFlow
                      : restartFlow
                }
              />
              <AppButton
                label={errorPresentation?.secondaryLabel || "Cancel"}
                variant="ghost"
                onPress={goBackOrLeaveScanner}
              />
            </View>
          </PrimaryCard>
        </View>
      ) : null}
    </View>
  );
}

export default ScannerPhotoRescueScreen;

const styles = StyleSheet.create({
  screen: {
    flex: 1,
    backgroundColor: "#050505",
  },
  overlay: {
    flex: 1,
    justifyContent: "space-between",
    backgroundColor: "rgba(5,5,5,0.28)",
    paddingHorizontal: spacing.md,
  },
  topBar: {
    alignItems: "flex-start",
  },
  topButton: {
    backgroundColor: "rgba(255,255,255,0.18)",
  },
  topButtonText: {
    color: "#FFFFFF",
  },
  centerContent: {
    alignItems: "center",
    gap: spacing.sm,
  },
  stepPill: {
    borderRadius: 999,
    backgroundColor: "rgba(255,255,255,0.2)",
    paddingHorizontal: 12,
    paddingVertical: 6,
  },
  stepPillText: {
    fontSize: 12,
    lineHeight: 14,
    fontFamily: typography.fontFamily.bodySemiBold,
    color: "#FFFFFF",
  },
  captureFrame: {
    width: 286,
    height: 360,
    borderRadius: 28,
    borderWidth: 2,
    borderColor: "rgba(255,255,255,0.95)",
    backgroundColor: "rgba(255,255,255,0.05)",
    alignItems: "center",
    justifyContent: "center",
    overflow: "hidden",
  },
  qualityWarning: {
    position: "absolute",
    left: 12,
    right: 12,
    bottom: 12,
    borderRadius: 14,
    paddingHorizontal: 12,
    paddingVertical: 9,
    backgroundColor: "rgba(5,5,5,0.82)",
  },
  qualityWarningText: {
    textAlign: "center",
    fontSize: 14,
    lineHeight: 18,
    fontFamily: typography.fontFamily.bodySemiBold,
    color: "#FFFFFF",
  },
  captureFrameSuccess: {
    borderColor: "#4ADE80",
    borderWidth: 3,
    backgroundColor: "rgba(74,222,128,0.08)",
  },
  captureSuccessOverlay: {
    alignItems: "center",
    justifyContent: "center",
    gap: 8,
  },
  captureSuccessCheck: {
    fontSize: 72,
    lineHeight: 80,
    color: "#4ADE80",
    fontFamily: typography.fontFamily.heading,
  },
  captureSuccessLabel: {
    fontSize: 16,
    lineHeight: 20,
    fontFamily: typography.fontFamily.bodySemiBold,
    color: "#FFFFFF",
    textAlign: "center",
  },
  stepPillSuccess: {
    backgroundColor: "rgba(74,222,128,0.25)",
  },
  stepPillTextSuccess: {
    color: "#4ADE80",
  },
  title: {
    textAlign: "center",
    fontSize: 28,
    lineHeight: 32,
    fontFamily: typography.fontFamily.heading,
    color: "#FFFFFF",
    letterSpacing: -0.8,
  },
  description: {
    textAlign: "center",
    maxWidth: 320,
    fontSize: 15,
    lineHeight: 22,
    fontFamily: typography.fontFamily.body,
    color: "rgba(255,255,255,0.82)",
  },
  bottomBar: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
  },
  restartButton: {
    flexShrink: 1,
    backgroundColor: "rgba(255,255,255,0.14)",
  },
  restartButtonText: {
    color: "#FFFFFF",
  },
  restartSpacer: {
    width: 108,
  },
  captureButton: {
    width: 88,
    height: 88,
    borderRadius: 44,
    borderWidth: 4,
    borderColor: "#FFFFFF",
    alignItems: "center",
    justifyContent: "center",
    backgroundColor: "rgba(255,255,255,0.14)",
  },
  captureButtonPressed: {
    transform: [{ scale: 0.98 }],
  },
  captureButtonDisabled: {
    opacity: 0.5,
  },
  captureButtonInner: {
    width: 66,
    height: 66,
    borderRadius: 33,
    backgroundColor: "#FFFFFF",
  },
  feedbackOverlay: {
    ...StyleSheet.absoluteFillObject,
    alignItems: "center",
    justifyContent: "center",
    paddingHorizontal: spacing.md,
    backgroundColor: "rgba(5,5,5,0.42)",
  },
  feedbackCard: {
    width: "100%",
    maxWidth: 360,
    gap: 14,
    paddingVertical: 20,
    paddingHorizontal: 18,
  },
  feedbackTitle: {
    fontSize: 18,
    lineHeight: 22,
    fontFamily: typography.fontFamily.headingSemiBold,
    color: appTheme.colors.textStrong,
  },
  feedbackBody: {
    fontSize: 14,
    lineHeight: 20,
    fontFamily: typography.fontFamily.body,
    color: appTheme.colors.textSecondary,
  },
  feedbackActions: {
    flexDirection: "row",
    flexWrap: "wrap",
    gap: 10,
  },
  fallbackScreen: {
    flex: 1,
    justifyContent: "center",
    paddingHorizontal: spacing.lg,
    backgroundColor: appTheme.screen.background,
  },
  fallbackCard: {
    gap: spacing.md,
    paddingVertical: spacing.xl,
    paddingHorizontal: spacing.lg,
  },
  fallbackTitle: {
    fontSize: 24,
    lineHeight: 28,
    fontFamily: typography.fontFamily.heading,
    color: appTheme.colors.textStrong,
  },
  fallbackDescription: {
    fontSize: 15,
    lineHeight: 22,
    fontFamily: typography.fontFamily.body,
    color: appTheme.colors.textSecondary,
  },
  fallbackActions: {
    flexDirection: "row",
    flexWrap: "wrap",
    gap: 10,
  },
});
