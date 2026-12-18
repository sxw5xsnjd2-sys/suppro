// Editing, updating and deleting Health entries, on the real screens and store.

import assert from "node:assert/strict";
import test, { mock } from "node:test";
import { createComponentHarness } from "./componentHarness.mjs";

const DETAIL = "app/health/[metric].jsx";
const NOON = new Date(2026, 11, 17, 12, 0, 0).getTime();
const TODAY = "2026-12-17";

function createApp({ metric = "energy", stubs = {} } = {}) {
  const premium = { allowed: true, checks: [] };
  const access = {
    hasActiveAccess: true,
    isResolved: true,
    openSubscriptionPaywall: () => {},
    requireSubscriptionAccess: (name) => {
      premium.checks.push(name);
      return premium.allowed;
    },
  };
  const router = { push() {}, replace() {}, back() {}, canGoBack: () => true };
  const app = createComponentHarness({
    stubs: {
      "expo-router": {
        __esModule: true,
        router,
        useRouter: () => router,
        useLocalSearchParams: () => ({ metric }),
        useFocusEffect: () => {},
      },
      "@/features/subscriptions/useSubscriptionAccess": {
        __esModule: true,
        useSubscriptionAccess: () => access,
      },
      "@src/lib/supabase": { __esModule: true, supabase: { auth: {} } },
      ...stubs,
    },
  });
  const health = app.load("features/health/store.js").useHealthStore;
  const state = () => health.getState();
  // The week chart: healthDayView.test.mjs covers the Day view.
  const detail = () => {
    const view = app.render(app.React.createElement(app.load(DETAIL).default));
    view.press(view.getByLabel("Show W period"));
    return view;
  };
  const healthPage = () =>
    app.render(
      app.React.createElement(
        app.load("features/health/components/HealthContent.jsx").HealthContent,
        { requireSubscriptionAccess: access.requireSubscriptionAccess, onAddMetric: () => {} },
      ),
    );
  return { app, premium, state, detail, healthPage, entries: () => state().entries };
}

// Fixed clock for every test; each step moves it on, as a person would.
function withClock(name, run) {
  test(name, async () => {
    mock.timers.enable({ apis: ["Date"], now: NOON });
    try {
      await run();
    } finally {
      mock.timers.reset();
    }
  });
}
const later = (ms = 1000) => mock.timers.tick(ms);

const button = (view, text) =>
  view.findAll(
    (node) =>
      typeof node.type === "string" &&
      typeof node.props.onPress === "function" &&
      view.textOf(node) === text,
  )[0];
const sheet = (view) => view.findAllByType("HealthEntryModal")[0];
const noteInput = (view) =>
  view.findAll((node) => node.name === "TextInput" && node.props.placeholder === "Add a note…")[0];
const valueInput = (view) =>
  view.findAll((node) => node.name === "TextInput" && node.props.keyboardType === "decimal-pad")[0];
const slider = (view) => view.findAllByType("InlineScoreSlider")[0].props;
const chartValues = (view) =>
  view.findAllByType("MetricDetailChart")[0].props.entries.map((entry) => entry.value);
const rows = (view) =>
  view
    .findAll((node) => typeof node.type === "string" && /^Edit /u.test(node.props.accessibilityLabel ?? ""))
    .map((node) => node.props.accessibilityLabel);
const add = (app, id, type, value, date, extra = {}) =>
  app.state().addEntry({ id, type, value, date, ...extra });

const track = (app) => {
  const { PRESET_METRICS_BY_KEY } = app.app.load("features/health/metricDefinitions.js");
  app.state().addMetric({ ...PRESET_METRICS_BY_KEY.energy, enabled: true });
};

withClock("+ always adds a new entry, even when a score was already logged today", () => {
  const app = createApp();
  const view = app.detail();
  view.act(() => slider(view).onChange(6));
  assert.ok(view.queryByText("Update today's latest score"));

  for (const [score, note] of [[9, "After lunch"], [2, ""]]) {
    later(60 * 60 * 1000);
    view.press(view.getByLabel("Add Energy entry"));
    assert.equal(noteInput(view).props.value, "", "a new form, not the last entry");
    assert.deepEqual(view.getByLabel("5 out of 10").props.accessibilityState, { selected: true });
    assert.equal(button(view, "Save changes"), undefined);
    view.press(view.getByLabel(`${score} out of 10`));
    view.act(() => noteInput(view).props.onChangeText(note));
    view.press(button(view, "Save"));
  }

  assert.deepEqual(
    app.entries().map(({ value, date, time, note }) => [value, date, time, note]),
    [
      [6, TODAY, "12:00", undefined],
      [9, TODAY, "13:00", "After lunch"],
      [2, TODAY, "14:00", undefined],
    ],
  );
  // The rows tell them apart, newest first.
  assert.deepEqual(rows(view), [
    "Edit 17 Dec, 14:00 entry, 2/10",
    "Edit 17 Dec, 13:00 entry, 9/10",
    "Edit 17 Dec, 12:00 entry, 6/10",
  ]);
  for (const time of ["12:00", "13:00", "14:00"]) assert.ok(view.queryByText(`17 Dec, ${time}`));
});

withClock("the sliders update today's most recent entry and keep its note and time", () => {
  const app = createApp();
  track(app);
  const view = app.detail();
  const page = app.healthPage();
  add(app, `${NOON - 7_200_000}-a`, "energy", 4, TODAY, { note: "Morning" });
  add(app, `${NOON - 3_600_000}-b`, "energy", 6, TODAY, { note: "Slept well" });
  later();
  view.rerender();
  view.act(() => slider(view).onChange(7));
  later();
  page.act(() => slider(page).onChange(8));
  view.rerender();

  assert.deepEqual(
    app.entries().map(({ value, note }) => [value, note]),
    [[4, "Morning"], [8, "Slept well"]],
  );
  assert.deepEqual(rows(view), [
    "Edit 17 Dec, 11:00 entry, 8/10",
    "Edit 17 Dec, 10:00 entry, 4/10",
  ]);
  assert.equal(slider(view).value, 8);
  assert.equal(slider(page).value, 8);
});

withClock("with nothing logged today, the slider creates today's entry", () => {
  const app = createApp();
  add(app, "1", "energy", 4, "2026-12-16", { note: "Yesterday" });
  const view = app.detail();
  assert.ok(view.queryByText("Log today"));
  view.act(() => slider(view).onChange(7));
  view.act(() => slider(view).onChange(8));
  assert.deepEqual(
    app.entries().map(({ value, date, time, note }) => [value, date, time, note]),
    [[4, "2026-12-16", undefined, "Yesterday"], [8, TODAY, "12:00", undefined]],
  );
});

withClock("a day with several scores counts once, as its average", () => {
  const app = createApp();
  track(app);
  add(app, "1", "energy", 2, "2026-12-15");
  add(app, "2", "energy", 8, "2026-12-16");
  add(app, "3", "energy", 10, "2026-12-16");
  add(app, "4", "energy", 9, "2026-12-16");
  const view = app.detail();
  // By entry this would be 7.3; by day it is (2 + 9) / 2.
  assert.deepEqual(chartValues(view), [2, 9]);
  assert.ok(view.queryByText("5.5 /10"));
  assert.equal(rows(view).length, 4, "every entry is still listed");

  // The Health card's small chart counts days too.
  const page = app.healthPage();
  const bars = page
    .findAllByType("CardSparkline")
    .find((node) => node.props.id === "energy").props.values;
  assert.deepEqual(bars, [2, 9]);

  // Editing and deleting one of the day's entries moves that day's average.
  view.press(view.getByLabel("Edit 16 Dec entry, 10/10"));
  view.press(view.getByLabel("7 out of 10"));
  view.press(button(view, "Save changes"));
  assert.deepEqual(chartValues(view), [2, 8]);
  assert.ok(view.queryByText("5.0 /10"));
  view.press(view.getByLabel("Delete 16 Dec entry"));
  view.act(() => app.app.calls.alerts.at(-1)[2][1].onPress());
  assert.deepEqual(chartValues(view), [2, 7.5]);
});

withClock("tapping an entry edits its score and note, and the average and chart follow", () => {
  const app = createApp();
  add(app, "1", "energy", 4, "2026-12-15", { note: "Tired" });
  add(app, "2", "energy", 6, "2026-12-16");
  const view = app.detail();
  assert.ok(view.queryByText("5.0 /10"));

  view.press(view.getByLabel("Edit 15 Dec entry, 4/10"));
  assert.deepEqual(app.premium.checks, ["health_metric_entry"]);
  assert.equal(noteInput(view).props.value, "Tired");
  assert.deepEqual(view.getByLabel("4 out of 10").props.accessibilityState, { selected: true });
  assert.ok(view.queryByText("Tuesday, 15 December") ?? view.queryByText("Tuesday 15 December"));
  view.press(view.getByLabel("8 out of 10"));
  view.act(() => noteInput(view).props.onChangeText(""));
  view.press(button(view, "Save changes"));

  const edited = app.entries().find((entry) => entry.id === "1");
  assert.equal(edited.value, 8);
  assert.equal(edited.date, "2026-12-15");
  assert.equal("note" in edited, false);
  assert.equal(app.entries().length, 2);
  assert.ok(view.queryByText("7.0 /10"), "average updates at once");
  assert.deepEqual(chartValues(view), [8, 6]);
});

withClock("deleting asks first, then updates the list, average, chart and slider", () => {
  const app = createApp();
  add(app, "1", "energy", 4, "2026-12-16");
  add(app, "2", "energy", 8, TODAY);
  const view = app.detail();
  assert.equal(slider(view).value, 8);

  view.press(view.getByLabel("Delete 17 Dec entry"));
  const [title, message, buttons] = app.app.calls.alerts.at(-1);
  assert.equal(title, "Delete entry");
  assert.match(message, /8\/10 logged on 17 Dec/u);
  assert.equal(app.entries().length, 2, "nothing is removed until it's confirmed");
  view.act(() => buttons.find((item) => item.style === "destructive").onPress());

  assert.deepEqual(app.entries().map((entry) => entry.id), ["1"]);
  assert.deepEqual(rows(view), ["Edit 16 Dec entry, 4/10"]);
  assert.ok(view.queryByText("4.0 /10"));
  assert.deepEqual(chartValues(view), [4]);
  assert.equal(slider(view).value, 5, "the slider goes back to its starting point");
  assert.ok(view.queryByText("Log today"));
});

withClock("same-day scores saved by older versions stay, show their time and can be edited", () => {
  const app = createApp();
  // Older entries have no `time`; their id starts with the moment they were saved.
  add(app, `${NOON - 120_000}-a`, "energy", 3, TODAY);
  add(app, `${NOON - 60_000}-b`, "energy", 5, TODAY);
  const before = structuredClone(app.entries());
  const view = app.detail();
  assert.deepEqual(app.entries(), before, "opening the screen changes nothing");
  view.press(view.getByLabel("Edit 17 Dec, 11:58 entry, 3/10"));
  assert.ok(
    view.findAll((node) => node.name === "Text" && /17 December, 11:58$/u.test(view.textOf(node)))[0],
    "the sheet shows which entry is open",
  );
  view.press(view.getByLabel("4 out of 10"));
  view.press(button(view, "Save changes"));
  assert.deepEqual(app.entries().map((entry) => entry.value), [4, 5]);
  assert.deepEqual(rows(view), [
    "Edit 17 Dec, 11:59 entry, 5/10",
    "Edit 17 Dec, 11:58 entry, 4/10",
  ]);
});

withClock("a severity score of 0 is shown as 0", () => {
  const app = createApp({ metric: "headache_severity" });
  add(app, "1", "headache_severity", 0, TODAY);
  const view = app.detail();
  assert.equal(slider(view).value, 0);
  view.press(view.getByLabel("Edit 17 Dec entry, 0/10"));
  assert.deepEqual(view.getByLabel("0 out of 10").props.accessibilityState, { selected: true });
});

withClock("metrics with several readings a day keep each reading", () => {
  for (const [metric, short, first, second, edited] of [
    ["blood_sugar_control", "Blood glucose", "95", "120", "99"],
    ["weight", "Body weight", "70", "70.4", "71"],
    ["cardiovascular_health", "Cardio", "30", "20", "45"],
  ]) {
    const app = createApp({ metric });
    const view = app.detail();
    for (const value of [first, second]) {
      later();
      view.press(view.getByLabel(`Add ${short} entry`));
      assert.equal(noteInput(view).props.value, "", "a new reading starts without the last note");
      view.act(() => valueInput(view).props.onChangeText(value));
      view.act(() => noteInput(view).props.onChangeText(`Reading ${value}`));
      view.press(button(view, "Save"));
    }
    assert.deepEqual(app.entries().map((entry) => String(entry.value)), [first, second], metric);
    assert.deepEqual(chartValues(view).map(String), [first, second], `${metric} keeps every reading`);

    view.press(view.findAll((node) => /^Edit /u.test(node.props.accessibilityLabel ?? "")).at(-1));
    assert.equal(valueInput(view).props.value, first);
    view.act(() => valueInput(view).props.onChangeText(edited));
    view.press(button(view, "Save changes"));
    assert.deepEqual(app.entries().map((entry) => String(entry.value)), [edited, second], metric);
  }
});

withClock("blood pressure readings are kept apart and can be edited", () => {
  const app = createApp({ metric: "blood_pressure_control" });
  add(app, "1", "blood_pressure_control", { systolic: 120, diastolic: 80 }, TODAY);
  add(app, "2", "blood_pressure_control", { systolic: 130, diastolic: 85 }, TODAY);
  const view = app.detail();
  view.press(view.getByLabel("Edit 17 Dec entry, 120/80 mmHg"));
  view.act(() => valueInput(view).props.onChangeText("118"));
  view.press(button(view, "Save changes"));
  assert.deepEqual(app.entries().map((entry) => entry.value), [
    { systolic: 118, diastolic: 80 },
    { systolic: 130, diastolic: 85 },
  ]);
});

withClock("Apple Health readings are read-only and survive logging, editing and deleting", () => {
  const app = createApp({ metric: "weight" });
  app.state().mergeAppleHealthEntries({
    syncedMetricKeys: ["weight"],
    entries: ["2026-12-16", TODAY].map((date) => ({
      id: `apple_health:weight:${date}`, externalId: `weight:${date}`, type: "weight", value: 70, date,
    })),
    sinceDate: "2026-06-01",
    syncedAt: new Date().toISOString(),
  });
  const apple = () => app.entries().filter((entry) => entry.source === "apple_health");
  const before = structuredClone(apple());
  const view = app.detail();
  assert.equal(view.findAll((node) => /^(Edit|Delete) /u.test(node.props.accessibilityLabel ?? "")).length, 0);
  assert.ok(view.queryByText("From Apple Health"));

  view.press(view.getByLabel("Add Body weight entry"));
  view.act(() => valueInput(view).props.onChangeText("72"));
  view.press(button(view, "Save"));
  view.press(view.getByLabel("Edit 17 Dec, 12:00 entry, 72 kg"));
  view.act(() => valueInput(view).props.onChangeText("73"));
  view.press(button(view, "Save changes"));
  assert.deepEqual(chartValues(view), [70, 73]);
  app.state().updateEntry(before[0].id, { value: 1 });
  assert.deepEqual(apple(), before);

  // Deleting the member's own entry brings the Apple Health value back.
  view.press(view.getByLabel("Delete 17 Dec, 12:00 entry"));
  view.act(() => app.app.calls.alerts.at(-1)[2][1].onPress());
  assert.deepEqual(chartValues(view), [70, 70]);
  assert.deepEqual(apple(), before);
});

withClock("a screen left open past midnight starts a new day instead of changing yesterday", () => {
  const app = createApp();
  track(app);
  const view = app.detail();
  const page = app.healthPage();
  view.act(() => slider(view).onChange(3));
  const detailHandler = slider(view).onChange;
  const pageHandler = slider(page).onChange;
  later(13 * 60 * 60 * 1000);
  view.act(() => detailHandler(9));
  page.act(() => pageHandler(8));
  assert.deepEqual(app.entries().map((entry) => [entry.date, entry.value]), [
    [TODAY, 3],
    ["2026-12-18", 8],
  ]);
});

withClock("an Apple Health sync doesn't replace what's being typed", () => {
  const app = createApp({ metric: "weight" });
  add(app, "1", "weight", 70, TODAY);
  const view = app.detail();
  view.press(view.getByLabel("Edit 17 Dec entry, 70 kg"));
  view.act(() => valueInput(view).props.onChangeText("71.5"));
  view.act(() => app.state().mergeAppleHealthEntries({ syncedMetricKeys: ["weight"], entries: [] }));
  assert.equal(valueInput(view).props.value, "71.5");
});

withClock("without Premium, editing and logging change nothing", () => {
  const app = createApp();
  add(app, "1", "energy", 4, TODAY);
  const view = app.detail();
  app.premium.allowed = false;
  view.press(view.getByLabel("Edit 17 Dec entry, 4/10"));
  assert.equal(sheet(view).props.visible, false);
  view.act(() => slider(view).onChange(9));
  assert.equal(slider(view).value, 4);
  assert.equal(app.entries()[0].value, 4);
});

withClock("older entries can be reached and edited", () => {
  const app = createApp();
  for (let day = 1; day <= 8; day += 1) add(app, String(day), "energy", day, `2026-12-0${day}`);
  const view = app.detail();
  assert.equal(rows(view).length, 5);
  view.press(view.getByLabel("Show older entries"));
  assert.equal(rows(view).length, 8);
  assert.equal(view.queryByLabel("Show older entries"), null);
  view.press(view.getByLabel("Edit 1 Dec entry, 1/10"));
  view.press(view.getByLabel("2 out of 10"));
  view.press(button(view, "Save changes"));
  assert.equal(app.entries()[0].value, 2);
});

withClock("a sheet opened before midnight saves to the day it shows", () => {
  const app = createApp();
  later(11 * 60 * 60 * 1000 + 59 * 60 * 1000); // 23:59
  const view = app.detail();
  view.press(view.getByLabel("Add Energy entry"));
  later(2 * 60 * 1000);
  view.press(button(view, "Save"));
  assert.deepEqual(app.entries().map(({ date, time }) => [date, time]), [[TODAY, "23:59"]]);
});

withClock("trends weigh each day of scores once, but keep every measurement", () => {
  const app = createApp();
  const { computeMetricImprovement } = app.app.load("features/health/metricTrends.js");
  const { PRESET_METRICS_BY_KEY } = app.app.load("features/health/metricDefinitions.js");
  const trend = (key) =>
    computeMetricImprovement(
      [{ ...PRESET_METRICS_BY_KEY[key], enabled: true }],
      app.entries(),
      "2026-12-11",
      TODAY,
    ).items[0];
  const values = [["2026-12-08", 5], ["2026-12-15", 8], ["2026-12-16", 2], ["2026-12-16", 2], ["2026-12-16", 2]];
  for (const key of ["energy", "blood_sugar_control"]) {
    values.forEach(([date, value], i) => add(app, `${key}-${i}`, key, value, date));
  }
  // Energy by day: (8 + 2) / 2. Glucose by reading: (8 + 2 + 2 + 2) / 4.
  assert.equal(trend("energy").recentAverage, 5);
  assert.equal(trend("energy").trend, "stable");
  assert.equal(trend("blood_sugar_control").recentAverage, 3.5);
  // Stats says "over N entries", so the count is still of entries.
  assert.equal(trend("energy").sampleSize, 5);

  // Two scores on one day aren't a trend.
  const oneDay = createApp();
  add(oneDay, "1", "energy", 2, TODAY);
  add(oneDay, "2", "energy", 9, TODAY);
  const { items } = computeMetricImprovement(
    [{ ...PRESET_METRICS_BY_KEY.energy, enabled: true }], oneDay.entries(), "2026-12-11", TODAY,
  );
  assert.equal(items[0].trend, "insufficient");
  assert.equal(items[0].recentAverage, 5.5);
});

withClock("the weight from onboarding stays edited or deleted at the next launch", async () => {
  const launch = {
    "@src/lib/account": { __esModule: true, questionnaireWeightKg: (answers) => answers.weightKg },
    "@src/lib/onboarding": {
      __esModule: true,
      getQuestionnaireAnswers: async () => ({ completedAt: "2026-12-01T09:00:00.000Z", weightKg: 80 }),
    },
    "@src/lib/authState": { __esModule: true, hasNonAnonymousUser: () => true },
    "@src/data/matchSupplementCatalog": { __esModule: true, matchSupplementCatalogName: async () => null },
    "@src/data/getSupplement": { __esModule: true, getSupplementById: async () => null },
    "@/features/supplements/store": {
      __esModule: true,
      useSupplementsStore: { getState: () => ({ supplements: [], addSupplement() {} }) },
    },
  };
  const app = createApp({ metric: "weight", stubs: launch });
  const { provisionOnboardingSelections } = app.app.load("src/lib/onboardingProvisioning.js");
  const start = () => provisionOnboardingSelections({ id: "member" });

  await start();
  await start();
  assert.deepEqual(app.entries().map((entry) => entry.value), [80]);
  app.state().updateEntry(app.entries()[0].id, { value: 78 });
  await start();
  assert.deepEqual(app.entries().map((entry) => entry.value), [78]);
  app.state().deleteEntry(app.entries()[0].id);
  await start();
  assert.deepEqual(app.entries(), []);

  // The deletion is saved on the phone too.
  const saved = JSON.parse(await app.app.asyncStorage.getItem("health-store"));
  assert.equal(saved.state.dismissedEntryIds.length, 1);
});

withClock("the slider uses the current Premium check, not the one from when it appeared", () => {
  const { app } = createApp();
  const { InlineScoreSlider } = app.load("features/health/components/InlineScoreSlider.jsx");
  const saved = [];
  const element = (name) =>
    app.React.createElement(InlineScoreSlider, {
      metric: { min: 1, max: 10 }, value: 5, color: "#112233", onChange: () => saved.push(name),
    });
  const view = app.render(element("first"));
  view.rerender(element("current"));
  const track = view.findAll((node) => node.props.onResponderRelease)[0];
  view.act(() => track.props.onResponderRelease({ nativeEvent: { locationX: 0 } }));
  assert.deepEqual(saved, ["current"]);
});
