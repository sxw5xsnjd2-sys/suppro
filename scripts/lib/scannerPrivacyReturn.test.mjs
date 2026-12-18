// A missing product must survive a trip to Privacy Settings: scan a barcode
// SUPPRO doesn't know, tap "Take pictures" with label scanning turned off,
// open Privacy Settings, come back and carry on. The scanner screen, the
// scanner store and the privacy prompt all run for real.
import assert from "node:assert/strict";
import test from "node:test";
import { createComponentHarness } from "./componentHarness.mjs";

const BARCODE = "2000000100111";
const NOT_FOUND_CLOSE = "Close product not found";

function renderScanner({ photoAllowed = false } = {}) {
  const world = {
    focused: true,
    accountId: "first",
    photoAllowed,
    resolved: [],
    released: [],
    sentPhotos: [],
    pushes: [],
    refreshes: 0,
  };
  const account = () => ({ accountId: world.accountId });
  const refreshAccountAccess = async () => {
    world.refreshes += 1;
  };
  const app = createComponentHarness({
    stubs: {
      "@src/lib/supabase": { supabase: {} },
      "expo-router": {
        router: { push: (href) => world.pushes.push(href), back() {}, replace() {}, canGoBack: () => true },
        useLocalSearchParams: () => ({}),
      },
      "@react-navigation/native": { useIsFocused: () => world.focused },
      "expo-camera": {
        CameraView: "CameraView",
        useCameraPermissions: () => [{ granted: true, status: "granted", canAskAgain: true }, async () => {}],
      },
      "@/features/subscriptions/accountAccessStore": {
        useAccountAccessStore: Object.assign((select) => select(account()), { getState: account }),
      },
      "@/features/subscriptions/useSubscriptionAccess": {
        useSubscriptionAccess: () => ({
          openSubscriptionPaywall() {},
          refreshAccountAccess,
          requireSubscriptionAccess: () => true,
          scanAccess: { status: "available" },
        }),
      },
      "features/privacy/privacyChoices.js": {
        PRIVACY_SETTINGS_ROUTE: "/privacy-settings",
        PrivacyChoiceError: class extends Error {},
        loadPrivacyChoices: async () => ({ recorded: { photo: world.photoAllowed } }),
        privacyChoiceTitle: () => "AI-powered label scanning",
        savePrivacyChoices: async () => {},
      },
      "@/features/search/history": { recordScanHistory: async () => {} },
      "@src/data/scanBarcodeApi": {
        createScanOperationId: () => `operation-${world.resolved.length + 1}`,
        resolveBarcodeScan: async ({ operationId }) => {
          world.resolved.push(operationId);
          return { status: "not_found", scan: "recovery", recovery: "recovery" };
        },
        requestScanRecovery: async () => ({ status: "recovery", recoveries: null }),
        releaseBarcodeScan: async (operationId) => {
          if (operationId) world.released.push(operationId);
        },
      },
      "@src/data/scanSupplementPhotos": {
        scanSupplementPhotos: async (request) => {
          world.sentPhotos.push(request);
          throw new Error("stop after sending");
        },
      },
    },
  });
  const { default: ScannerScreen } = app.load("app/scanner/index.jsx");
  const { useScannerStore } = app.load("features/scanner/store.js");
  const view = app.render(app.React.createElement(ScannerScreen));

  const settle = async () => {
    for (let i = 0; i < 8; i += 1) {
      await new Promise((resolve) => setImmediate(resolve));
      view.rerender();
    }
  };
  const focus = async (focused) => {
    world.focused = focused;
    view.rerender();
    await settle();
  };
  return {
    ...world,
    world,
    app,
    view,
    store: useScannerStore,
    settle,
    leave: () => focus(false),
    comeBack: () => focus(true),
    camera: () => view.findAllByType("CameraView")[0],
    async scan() {
      const { onBarcodeScanned } = view.findAllByType("CameraView")[0].props;
      onBarcodeScanned({ type: "ean13", data: BARCODE });
      await settle();
      assert.equal(useScannerStore.getState().status, "not_found");
      view.getByLabel(NOT_FOUND_CLOSE);
    },
    async takePictures() {
      view.press(view.getByLabel("Take pictures"));
      await settle();
    },
    answerPrompt(label) {
      const [, , buttons] = app.calls.alerts.at(-1);
      const button = buttons.find(({ text }) => text === label);
      assert.ok(button, `"${label}" offered`);
      view.act(() => button.onPress?.());
    },
  };
}

async function scanThenOpenPrivacySettings(scanner) {
  await scanner.scan();
  await scanner.takePictures();
  scanner.answerPrompt("Open Privacy Settings");
  assert.deepEqual(scanner.world.pushes, ["/privacy-settings"]);
  await scanner.leave();
}

test("returning from Privacy Settings keeps the missing product and its scan, and photos carry on with it", async () => {
  const scanner = renderScanner();
  const { world, store, view } = scanner;
  await scanThenOpenPrivacySettings(scanner);
  const before = store.getState();

  world.photoAllowed = true;
  const refreshesBefore = world.refreshes;
  await scanner.comeBack();

  const after = store.getState();
  view.getByLabel(NOT_FOUND_CLOSE);
  for (const key of ["status", "barcode", "scanOperationId", "scanSessionId", "recovery"]) {
    assert.deepEqual(after[key], before[key], key);
  }
  assert.deepEqual(world.released, [], "the server still holds the recovery open");
  assert.equal(scanner.camera().props.onBarcodeScanned, undefined, "the camera doesn't scan behind the result");
  assert.equal(world.refreshes, refreshesBefore + 1, "the allowance is still refreshed");

  await scanner.takePictures();
  const opened = world.pushes.at(-1);
  assert.equal(opened.pathname, "/photo-rescue");
  assert.equal(opened.params.entry, "scanner_not_found");
  assert.equal(opened.params.scanSessionId, String(before.scanSessionId));
  assert.equal(scanner.app.calls.alerts.length, 1, "the prompt isn't shown again");

  // The photos belong to the first scan: same operation, no second lookup.
  await store
    .getState()
    .enhanceScanWithPhotos({
      scanSessionId: before.scanSessionId,
      ingredientsPhoto: "data:image/jpeg;base64,AA",
      productPhoto: "data:image/jpeg;base64,BB",
    })
    .catch(() => {});
  assert.deepEqual(world.sentPhotos.map(({ scanOperationId, barcode }) => [scanOperationId, barcode]), [["operation-1", BARCODE]]);
  assert.deepEqual(world.resolved, ["operation-1"]);
});

test("coming back without turning it on also keeps the product, and it can be done again", async () => {
  const scanner = renderScanner();
  await scanThenOpenPrivacySettings(scanner);
  await scanner.comeBack();
  scanner.view.getByLabel(NOT_FOUND_CLOSE);

  await scanner.takePictures();
  scanner.answerPrompt("Open Privacy Settings");
  await scanner.leave();
  await scanner.comeBack();
  scanner.view.getByLabel(NOT_FOUND_CLOSE);
  assert.deepEqual(scanner.world.released, []);
  assert.deepEqual(scanner.world.resolved, ["operation-1"]);
});

test("the product is kept for that one return only: any other return starts a fresh scan", async () => {
  const scanner = renderScanner();
  await scanThenOpenPrivacySettings(scanner);
  await scanner.comeBack();

  // Not now, then another screen: as before, the scan is closed.
  await scanner.takePictures();
  scanner.answerPrompt("Not now");
  await scanner.leave();
  await scanner.comeBack();
  assert.equal(scanner.view.queryByLabel(NOT_FOUND_CLOSE), null);
  assert.equal(scanner.store.getState().status, "idle");
  assert.deepEqual(scanner.world.released, ["operation-1"]);
  assert.equal(typeof scanner.camera().props.onBarcodeScanned, "function", "the camera is live again");
});

test("closing the kept product releases it and lets the next barcode scan", async () => {
  const scanner = renderScanner();
  await scanThenOpenPrivacySettings(scanner);
  await scanner.comeBack();
  scanner.view.press(scanner.view.getByLabel(NOT_FOUND_CLOSE));
  await scanner.settle();
  assert.deepEqual(scanner.world.released, ["operation-1"]);
  await scanner.scan();
  assert.deepEqual(scanner.world.resolved, ["operation-1", "operation-2"]);
});

test("another account never inherits the kept product", async () => {
  const scanner = renderScanner();
  await scanThenOpenPrivacySettings(scanner);
  scanner.world.accountId = "second";
  await scanner.comeBack();
  assert.equal(scanner.view.queryByLabel(NOT_FOUND_CLOSE), null);
  assert.equal(scanner.store.getState().scanOperationId ?? null, null);
});
