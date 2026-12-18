import assert from "node:assert/strict";
import { Buffer } from "node:buffer";
import { readFileSync } from "node:fs";
import test from "node:test";
import { createComponentHarness } from "./componentHarness.mjs";

function source(relativePath) {
  return readFileSync(new URL(relativePath, import.meta.url), "utf8");
}

function localDateKey(date = new Date()) {
  const year = date.getFullYear();
  const month = String(date.getMonth() + 1).padStart(2, "0");
  const day = String(date.getDate()).padStart(2, "0");
  return `${year}-${month}-${day}`;
}

// Entry ids start with Date.now() and the store orders a day's entries by
// id, so two edits made in the same millisecond have no defined order. A
// person can't edit twice within a millisecond; the test waits for the
// clock to move on instead.
function nextMillisecond() {
  const start = Date.now();
  while (Date.now() === start) {
    // wait
  }
}

function daysAgo(days) {
  const date = new Date();
  date.setDate(date.getDate() - days);
  return localDateKey(date);
}

// Renders Me screens for real (screen, content, shared UI and the health
// store), with Premium status, the router and Supabase replaced. `log`
// records Premium checks, paywalls and navigation; `premium.allowActions`
// decides what requireSubscriptionAccess answers (false: the entitlement
// lapsed after the screen opened, so the action opens the paywall instead).
function createMeApp({
  hasActiveAccess = true,
  isResolved = true,
  canGoBack = false,
  params = {},
  subscriptionHook,
} = {}) {
  const log = { premiumChecks: [], paywalls: [], navigation: [] };
  const premium = { allowActions: true };
  const router = {
    push: (href) => log.navigation.push(["push", href]),
    navigate: (href) => log.navigation.push(["navigate", href]),
    replace: (href) => log.navigation.push(["replace", href]),
    back: () => log.navigation.push(["back"]),
    canGoBack: () => canGoBack,
  };
  const access = {
    hasActiveAccess,
    isResolved,
    openSubscriptionPaywall: (options) => {
      log.paywalls.push(options ?? null);
    },
    requireSubscriptionAccess: (actionName) => {
      log.premiumChecks.push(actionName);
      if (!premium.allowActions) log.paywalls.push({ actionName });
      return premium.allowActions;
    },
    runWithSubscriptionAccess: (actionName, action) => {
      if (access.requireSubscriptionAccess(actionName)) action();
    },
  };
  const app = createComponentHarness({
    stubs: {
      "expo-router": {
        __esModule: true,
        router,
        useRouter: () => router,
        useLocalSearchParams: () => params,
        useFocusEffect: () => {},
        Link: "Link",
      },
      "@/features/subscriptions/useSubscriptionAccess": {
        __esModule: true,
        useSubscriptionAccess: subscriptionHook ?? (() => access),
      },
      "@src/lib/supabase": {
        __esModule: true,
        supabase: {
          auth: {
            getSession: async () => ({ data: { session: null }, error: null }),
            onAuthStateChange: () => ({ data: { subscription: { unsubscribe() {} } } }),
          },
        },
      },
    },
  });
  const { useHealthStore } = app.load("features/health/store.js");
  const render = (Component, props = {}) =>
    app.render(app.React.createElement(Component, props));

  return {
    app,
    log,
    premium,
    access,
    health: useHealthStore,
    render,
    renderScreen: (path, props) => render(app.load(path).default, props),
  };
}

function findPressableWithText(view, text) {
  const node = view.findAll(
    (candidate) =>
      typeof candidate.type === "string" &&
      typeof candidate.props.onPress === "function" &&
      view.textOf(candidate) === text,
  )[0];
  if (!node) throw new Error(`No button showing "${text}"`);
  return node;
}

async function loadRouteCompatibility() {
  const moduleSource = source("../../src/lib/routeCompatibility.js");
  return import(
    `data:text/javascript;base64,${Buffer.from(moduleSource).toString("base64")}`
  );
}

test("Me segment contract defaults safely and maps legacy links to Me sub-pages", async () => {
  const {
    ME_ROUTES,
    ME_SEGMENTS,
    getMeCompatibilityHref,
    resolveMeSegment,
  } = await loadRouteCompatibility();

  assert.deepEqual(ME_SEGMENTS, {
    STATS: "stats",
    HEALTH: "health",
  });
  assert.deepEqual(ME_ROUTES, {
    HOME: "/profile",
    STACK: "/me/stack",
    ADHERENCE: "/me/adherence",
    HEALTH: "/me/health",
    PRIVACY: "/me/privacy",
    BLOCKED: "/me/blocked",
    COMMUNITY: "/me/community",
    PEOPLE: "/people",
  });
  assert.equal(resolveMeSegment(), "stats");
  assert.equal(resolveMeSegment("unknown"), "stats");
  assert.equal(resolveMeSegment(["health", "stats"]), "health");
  assert.equal(resolveMeSegment(" HEALTH "), "health");
  assert.equal(getMeCompatibilityHref("stats"), "/me/adherence");
  assert.equal(getMeCompatibilityHref("health"), "/me/health");
  assert.equal(getMeCompatibilityHref("unknown"), "/me/adherence");
});

test("Me is a profile homepage with one screen shell and the agreed menu", () => {
  const profile = source("../../app/(tabs)/profile.jsx");

  assert.equal((profile.match(/<BackdropScreen/gu) ?? []).length, 1);
  assert.equal((profile.match(/<AppHeader/gu) ?? []).length, 1);
  assert.equal((profile.match(/<ChatFloatingButton/gu) ?? []).length, 1);
  assert.match(profile, /<ProfileHeader /u);
  assert.match(profile, /<ProfileAvatar/u);
  for (const label of [
    "My Stack",
    "Adherence",
    "Health",
    "Profile & Privacy",
    "Settings",
  ]) {
    assert.match(profile, new RegExp(`label: "${label}"`, "u"));
  }
  assert.doesNotMatch(profile, /accessibilityRole="tablist"/u);
  assert.doesNotMatch(profile, /<StatsContent/u);
  assert.doesNotMatch(profile, /<HealthContent/u);
  assert.match(profile, /router\.push\(getMeCompatibilityHref\(legacySegment\)\)/u);
});

test("Profile and Stack stay free while Adherence and Health keep the Premium gate", () => {
  const profile = source("../../app/(tabs)/profile.jsx");
  const stack = source("../../app/me/stack.jsx");
  const privacy = source("../../app/me/privacy.jsx");

  assert.match(
    profile,
    /openPremiumRoute\("me_adherence", ME_ROUTES\.ADHERENCE\)/u,
  );
  assert.match(profile, /openPremiumRoute\("me_health", ME_ROUTES\.HEALTH\)/u);
  assert.match(profile, /runWithSubscriptionAccess\(actionName, \(\) => router\.push\(href\)\)/u);
  assert.match(profile, /onPress: \(\) => router\.push\(ME_ROUTES\.STACK\)/u);
  assert.match(profile, /onPress: \(\) => router\.push\(ME_ROUTES\.PRIVACY\)/u);

  for (const content of [stack, privacy]) {
    assert.doesNotMatch(content, /useSubscriptionAccess/u);
    assert.doesNotMatch(content, /PremiumLockedCard/u);
  }

  // Adherence and Health render their content only for Premium members;
  // everyone else gets the locked card, whose button opens the paywall.
  for (const screen of [
    { path: "app/me/adherence.jsx", content: "StatsContent" },
    { path: "app/me/health.jsx", content: "HealthContent" },
  ]) {
    const free = createMeApp({ hasActiveAccess: false });
    const locked = free.renderScreen(screen.path);
    assert.equal(locked.findAllByType("PremiumLockedCard").length, 1, screen.path);
    assert.equal(locked.findAllByType(screen.content).length, 0, screen.path);
    assert.equal(locked.findAllByType("AddMetricModal").length, 0, screen.path);
    assert.equal(locked.findAllByType("ChatFloatingButton").length, 0, screen.path);
    assert.equal(locked.queryByLabel("Add health metric"), null, screen.path);
    locked.press(locked.getByLabel("Open Premium"));
    assert.deepEqual(free.log.paywalls, [null], screen.path);

    const member = createMeApp();
    const unlocked = member.renderScreen(screen.path);
    assert.equal(unlocked.findAllByType(screen.content).length, 1, screen.path);
    assert.equal(unlocked.findAllByType("PremiumLockedCard").length, 0, screen.path);
    assert.deepEqual(member.log.paywalls, [], screen.path);
  }

  // Health's metric picker opens only after the Premium check passes, from
  // the header button and from the empty state alike.
  const member = createMeApp();
  const health = member.renderScreen("app/me/health.jsx");
  const pickerVisible = () => health.findAllByType("AddMetricModal")[0].props.visible;
  const openModals = () =>
    health.findAll((node) => node.name === "Modal" && node.props.visible === true).length;

  assert.equal(pickerVisible(), false);
  assert.equal(openModals(), 0);
  health.press(health.getByLabel("Add health metric"));
  assert.deepEqual(member.log.premiumChecks, ["health_metrics"]);
  assert.equal(pickerVisible(), true);
  assert.equal(openModals(), 1);
  health.press(health.getByLabel("Close metric picker"));
  assert.equal(pickerVisible(), false);
  health.press(health.getByLabel("Pick metrics to track"));
  assert.deepEqual(member.log.premiumChecks, ["health_metrics", "health_metrics"]);
  assert.equal(pickerVisible(), true);

  // Premium lapsed while the screen was open: the check opens the paywall
  // and the picker stays closed.
  const lapsed = createMeApp();
  lapsed.premium.allowActions = false;
  const lapsedHealth = lapsed.renderScreen("app/me/health.jsx");
  lapsedHealth.press(lapsedHealth.getByLabel("Add health metric"));
  lapsedHealth.press(lapsedHealth.getByLabel("Pick metrics to track"));
  assert.deepEqual(lapsed.log.paywalls, [
    { actionName: "health_metrics" },
    { actionName: "health_metrics" },
  ]);
  assert.equal(lapsedHealth.findAllByType("AddMetricModal")[0].props.visible, false);
});

test("Stats and Health feature content do not duplicate routed screen concerns", () => {
  // Content is embedded by its Me screen: it never reads Premium status
  // itself (the screen passes requireSubscriptionAccess down) and never
  // draws a screen shell of its own.
  const embedded = createMeApp({
    subscriptionHook: () => {
      throw new Error("Feature content must not read subscription status itself");
    },
  });
  const { StatsContent } = embedded.app.load("features/stats/components/StatsContent.jsx");
  const { HealthContent } = embedded.app.load(
    "features/health/components/HealthContent.jsx",
  );
  const stats = embedded.render(StatsContent);
  const healthOnly = embedded.render(HealthContent, {
    requireSubscriptionAccess: embedded.access.requireSubscriptionAccess,
    onAddMetric: () => {},
  });
  for (const view of [stats, healthOnly]) {
    for (const shell of ["BackdropScreen", "AppHeader", "ChatFloatingButton", "PremiumLockedCard"]) {
      assert.equal(view.findAllByType(shell).length, 0, shell);
    }
  }
  for (const content of [
    source("../../features/stats/components/StatsContent.jsx"),
    source("../../features/health/components/HealthContent.jsx"),
  ]) {
    assert.doesNotMatch(content, /useSafeAreaInsets/u);
  }

  // Adding, logging and removing metrics, with the real health store.
  const member = createMeApp();
  const { AddMetricModal } = member.app.load("features/health/components/AddMetricModal.jsx");
  const { MANUAL_ENTRY_SOURCE } = member.app.load("features/health/metricDefinitions.js");
  let addMetricRequests = 0;
  const content = member.render(
    member.app.load("features/health/components/HealthContent.jsx").HealthContent,
    {
      requireSubscriptionAccess: member.access.requireSubscriptionAccess,
      onAddMetric: () => {
        addMetricRequests += 1;
      },
    },
  );
  const picker = member.render(AddMetricModal, { visible: true, onClose: () => {} });
  const pickerRow = (label) =>
    picker.findAll(
      (node) =>
        node.name === "Pressable" &&
        node.props.accessibilityLabel?.startsWith(`${label}. `),
    )[0];
  const card = (shortLabel) =>
    content.findAll(
      (node) =>
        typeof node.type === "string" &&
        node.props.onPress &&
        node.props.accessibilityLabel?.startsWith(`${shortLabel}, `),
    )[0];
  const slider = (key) =>
    content.findAll(
      (node) => node.name === "InlineScoreSlider" && node.props.metric?.key === key,
    )[0];
  const todaysEntries = (key) =>
    member.health
      .getState()
      .entries.filter((entry) => entry.type === key && entry.date === localDateKey());

  // Nothing tracked yet: the empty state asks the screen to open the picker.
  content.press(content.getByLabel("Pick metrics to track"));
  assert.equal(addMetricRequests, 1);

  // Add: tapping a metric in the picker puts it on Health.
  assert.equal(pickerRow("Sleep duration").props.accessibilityState.selected, false);
  picker.press(pickerRow("Sleep duration"));
  picker.press(pickerRow("Energy levels"));
  assert.equal(pickerRow("Sleep duration").props.accessibilityState.selected, true);
  assert.equal(pickerRow("Energy levels").props.accessibilityState.selected, true);
  content.rerender();
  assert.ok(card("Sleep"));
  assert.ok(slider("energy"));
  assert.ok(
    content.queryByLabel("0 of 2 metrics logged today"),
    "today's progress counts both metrics",
  );
  content.press(content.getByLabel("Add health metric"));
  assert.equal(addMetricRequests, 2);

  // Details open only after the Premium check.
  content.press(card("Sleep"));
  assert.deepEqual(member.log.premiumChecks, ["health_metric_detail"]);
  assert.deepEqual(member.log.navigation, [["push", "/health/sleep"]]);

  // Log, then change, today's score: the latest value is the one shown.
  content.act(() => slider("energy").props.onChange(7));
  nextMillisecond();
  content.act(() => slider("energy").props.onChange(8));
  assert.equal(slider("energy").props.value, 8);
  const energyToday = todaysEntries("energy");
  assert.deepEqual(energyToday.map((entry) => entry.value), [8]);
  assert.ok(energyToday.every((entry) => entry.source === MANUAL_ENTRY_SOURCE));
  assert.ok(content.queryByLabel("1 of 2 metrics logged today"));

  // Without Premium, logging and details are refused.
  member.premium.allowActions = false;
  const entriesBefore = member.health.getState().entries.length;
  content.act(() => slider("energy").props.onChange(3));
  content.press(card("Sleep"));
  assert.equal(member.health.getState().entries.length, entriesBefore);
  assert.equal(slider("energy").props.value, 8);
  assert.deepEqual(member.log.navigation, [["push", "/health/sleep"]]);
  assert.deepEqual(member.log.paywalls, [
    { actionName: "health_metric_entry" },
    { actionName: "health_metric_detail" },
  ]);
  member.premium.allowActions = true;

  // Remove: tapping it again takes it off Health but keeps its history,
  // so adding it back restores the logged values.
  picker.press(pickerRow("Energy levels"));
  assert.equal(pickerRow("Energy levels").props.accessibilityState.selected, false);
  content.rerender();
  assert.equal(slider("energy"), undefined);
  assert.ok(card("Sleep"));
  assert.equal(todaysEntries("energy").at(-1).value, 8);
  picker.press(pickerRow("Energy levels"));
  content.rerender();
  assert.equal(slider("energy").props.value, 8);
});

test("Health keeps Apple-only modules behind a platform guard and Android manual state", () => {
  const health = source("../../features/health/components/HealthContent.jsx");
  const platform = source("../../features/health/platform.js");
  const appleHealth = source("../../features/health/appleHealth.js");

  assert.match(platform, /Platform\.OS === "ios"/u);
  assert.match(
    health,
    /IS_APPLE_HEALTH_SUPPORTED_PLATFORM \? \([\s\S]*IOSHealthConnectionCtaSlot/u,
  );
  assert.match(health, /require\([\s\S]*IOSHealthConnectionCta/u);
  assert.match(health, /Manual tracking/u);
  assert.match(appleHealth, /if \(Platform\.OS !== "ios"\) return null/u);
});

test("metric detail preserves its route, period tabs and a safe direct-link fallback to Health in Me", () => {
  const detailPath = "app/health/[metric].jsx";
  assert.equal(createMeApp().app.load(detailPath).default.name, "MetricDetailScreen");

  // Back returns to Health: through history when there is some, otherwise
  // (a direct link) by replacing the screen with Health in Me. The same
  // holds for an unknown metric.
  for (const [canGoBack, expected] of [
    [true, [["back"]]],
    [false, [["replace", "/me/health"]]],
  ]) {
    for (const metric of ["sleep", "not-a-metric"]) {
      const app = createMeApp({ canGoBack, params: { metric } });
      const view = app.renderScreen(detailPath);
      view.press(view.getByLabel("Go back to Health"));
      assert.deepEqual(app.log.navigation, expected, `${metric}, canGoBack ${canGoBack}`);
    }
  }

  // Period picker: an accessible tab list whose selection drives the chart.
  const member = createMeApp({ params: { metric: "sleep" } });
  for (let day = 39; day >= 1; day -= 1) {
    member.health.getState().addEntry({
      id: `sleep-${day}`,
      type: "sleep",
      value: 7,
      date: daysAgo(day),
    });
  }
  const detail = member.renderScreen(detailPath);
  const periodList = detail.getByLabel("Chart period");
  assert.equal(periodList.props.accessibilityRole, "tablist");
  const tabs = () =>
    detail.findAll((node) => node.props.accessibilityRole === "tab", periodList);
  const selectedTabs = () =>
    detail
      .findAll((node) => node.props.accessibilityRole === "tab")
      .filter((node) => node.props.accessibilityState?.selected === true)
      .map((node) => node.props.accessibilityLabel);
  const chart = () => detail.findAllByType("MetricDetailChart")[0].props;

  assert.deepEqual(
    tabs().map((node) => node.props.accessibilityLabel),
    ["D", "W", "M", "6M", "Y"].map((period) => `Show ${period} period`),
  );
  assert.ok(tabs().every((node) => detail.textOf(node).length > 0));
  assert.deepEqual(selectedTabs(), ["Show W period"]);
  assert.equal(chart().period, "W");
  assert.equal(chart().entries.length, 7);
  detail.press(detail.getByLabel("Show M period"));
  assert.deepEqual(selectedTabs(), ["Show M period"]);
  assert.equal(chart().period, "M");
  assert.equal(chart().entries.length, 30);
  // D is one day, starting with today, where nothing is logged yet.
  detail.press(detail.getByLabel("Show D period"));
  assert.deepEqual(selectedTabs(), ["Show D period"]);
  assert.ok(detail.queryByText("No entries for this day"));
  detail.press(detail.getByLabel("Previous day"));
  assert.equal(chart().entries.length, 1);
  detail.press(detail.getByLabel("Show D period"));
  assert.deepEqual(selectedTabs(), ["Show D period"]);

  // Add today's entry through the entry sheet, then edit it from its row.
  const entrySheet = () => detail.findAllByType("SleepEntryModal")[0];
  const type = (label, text) =>
    detail.act(() => detail.getByLabel(label).props.onChangeText(text));
  const sleepToday = () =>
    member.health
      .getState()
      .entries.filter((entry) => entry.type === "sleep" && entry.date === localDateKey());

  assert.equal(entrySheet().props.visible, false);
  detail.press(detail.getByLabel("Add Sleep entry"));
  assert.deepEqual(member.log.premiumChecks, ["health_metrics"]);
  assert.equal(entrySheet().props.visible, true);
  type("Hours", "7");
  type("Minutes", "30");
  detail.press(findPressableWithText(detail, "Save"));
  assert.equal(entrySheet().props.visible, false);
  assert.equal(sleepToday().at(-1).value, 7.5);

  nextMillisecond();
  detail.press(
    detail.findAll((node) => /^Edit .+, 7h 30m$/u.test(node.props.accessibilityLabel ?? ""))[0],
  );
  assert.equal(detail.getByLabel("Hours").props.value, "7");
  assert.equal(detail.getByLabel("Minutes").props.value, "30");
  type("Hours", "8");
  type("Minutes", "0");
  detail.press(findPressableWithText(detail, "Save changes"));
  assert.deepEqual(sleepToday().map((entry) => entry.value), [8]);

  // Delete asks first; only "Delete" removes the entry.
  const deleteButtons = () =>
    detail.findAll((node) => /^Delete .+ entry$/u.test(node.props.accessibilityLabel ?? ""));
  const countBefore = member.health.getState().entries.length;
  const firstDelete = deleteButtons()[0];
  detail.press(firstDelete);
  const [title, , buttons] = member.app.calls.alerts.at(-1);
  assert.equal(title, "Delete entry");
  const cancel = buttons.find((button) => button.style === "cancel");
  const destroy = buttons.find((button) => button.style === "destructive");
  detail.act(() => cancel.onPress?.());
  assert.equal(member.health.getState().entries.length, countBefore);
  detail.act(() => destroy.onPress());
  assert.equal(member.health.getState().entries.length, countBefore - 1);
  assert.equal(deleteButtons().length, Math.min(5, countBefore - 1));

  // Premium lapsed on the screen: adding is refused and the sheet stays shut.
  member.premium.allowActions = false;
  detail.press(detail.getByLabel("Add Sleep entry"));
  assert.equal(entrySheet().props.visible, false);
  assert.deepEqual(member.log.paywalls, [{ actionName: "health_metrics" }]);

  // Score metrics log today's value from the detail screen, behind the check.
  const scored = createMeApp({ params: { metric: "energy" } });
  const energy = scored.renderScreen(detailPath);
  const energySlider = () => energy.findAllByType("InlineScoreSlider")[0].props;
  energy.act(() => energySlider().onChange(6));
  assert.deepEqual(scored.log.premiumChecks, ["health_metric_entry"]);
  assert.equal(energySlider().value, 6);
  assert.equal(
    scored.health.getState().entries.filter((entry) => entry.type === "energy").at(-1).value,
    6,
  );

  // A direct link without Premium shows nothing and replaces itself with
  // the paywall once the status is known.
  const pending = createMeApp({ hasActiveAccess: false, isResolved: false, params: { metric: "sleep" } });
  const pendingView = pending.renderScreen(detailPath);
  assert.deepEqual(pending.log.paywalls, []);
  assert.equal(pendingView.queryByLabel("Chart period"), null);
  const free = createMeApp({ hasActiveAccess: false, params: { metric: "sleep" } });
  const freeView = free.renderScreen(detailPath);
  assert.deepEqual(free.log.paywalls, [{ replace: true }]);
  assert.equal(freeView.queryByLabel("Chart period"), null);
  assert.equal(freeView.queryByLabel("Add Sleep entry"), null);

  // The shared SegmentedControl itself: tab roles, selected state, label
  // fallback, and selection controlled by `value` rather than by the tap.
  const controlApp = createMeApp();
  const { SegmentedControl } = controlApp.app.load("components/common/ui/SegmentedControl.jsx");
  const controlChanges = [];
  const control = controlApp.render(SegmentedControl, {
    options: [
      { key: "week", label: "Week" },
      { key: "month", label: "Month", accessibilityLabel: "Show this month" },
    ],
    value: "week",
    onChange: (key) => controlChanges.push(key),
    accessibilityLabel: "Range",
  });
  const controlList = control.getByLabel("Range");
  assert.equal(controlList.props.accessibilityRole, "tablist");
  const controlTabs = control.findAll(
    (node) => node.props.accessibilityRole === "tab",
    controlList,
  );
  assert.deepEqual(
    controlTabs.map((tab) => [
      tab.props.accessibilityLabel,
      tab.props.accessibilityState.selected,
    ]),
    [
      ["Week", true],
      ["Show this month", false],
    ],
  );
  assert.deepEqual(controlTabs.map((tab) => control.textOf(tab)), ["Week", "Month"]);
  control.press(control.getByLabel("Show this month"));
  assert.deepEqual(controlChanges, ["month"]);
  assert.equal(control.getByLabel("Week").props.accessibilityState.selected, true);
});
