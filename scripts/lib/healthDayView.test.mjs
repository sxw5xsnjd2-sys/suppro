// The metric screen's Day view, and opening a day from the longer charts.

import assert from "node:assert/strict";
import test, { mock } from "node:test";
import { createComponentHarness } from "./componentHarness.mjs";

const TODAY = "2026-12-17";
const YESTERDAY = "2026-12-16";

function createApp({ metric = "energy" } = {}) {
  const haptics = [];
  const premium = { allowed: true };
  const access = {
    hasActiveAccess: true,
    isResolved: true,
    openSubscriptionPaywall: () => {},
    requireSubscriptionAccess: () => premium.allowed,
  };
  const router = { push() {}, replace() {}, back() {}, canGoBack: () => true };
  const app = createComponentHarness({
    stubs: {
      "expo-router": {
        __esModule: true, router, useRouter: () => router,
        useLocalSearchParams: () => ({ metric }), useFocusEffect: () => {},
      },
      "@/features/subscriptions/useSubscriptionAccess": {
        __esModule: true, useSubscriptionAccess: () => access,
      },
      "@src/lib/supabase": { __esModule: true, supabase: { auth: {} } },
      "expo-haptics": { __esModule: true, selectionAsync: async () => { haptics.push(1); } },
    },
  });
  const state = () => app.load("features/health/store.js").useHealthStore.getState();
  let count = 0;
  const log = (date, time, value, note) => {
    count += 1;
    state().addEntry({ id: String(1000 + count), type: metric, value, date, time, note });
  };
  const open = () =>
    app.render(app.React.createElement(app.load("app/health/[metric].jsx").default));
  return { app, state, log, open, haptics, premium };
}

function withClock(name, run) {
  test(name, async () => {
    mock.timers.enable({ apis: ["Date"], now: new Date(2026, 11, 17, 20, 0, 0).getTime() });
    try {
      await run();
    } finally {
      mock.timers.reset();
    }
  });
}

const plot = (view) => view.findAll((node) => node.props.accessibilityRole === "adjustable")[0];
const tapAt = (view, x) =>
  view.act(() => plot(view).props.onPress({ nativeEvent: { locationX: x } }));
const chart = (view) => view.findAllByType("DayReadingsChart")[0];
const values = (view) => chart(view).props.readings.map((reading) => reading.value);
const dots = (view) =>
  view.findAllByType("Circle", plot(view)).map((node) => [node.props.cx, node.props.cy]);
const linePath = (view) =>
  view.findAllByType("Path", plot(view)).map((node) => node.props.d);
const selectedTab = (view) =>
  view.findAll((node) => node.props.accessibilityRole === "tab")
    .find((node) => node.props.accessibilityState?.selected).props.accessibilityLabel;
const hasText = (view, pattern) =>
  view.findAll((node) => node.name === "Text" && pattern.test(view.textOf(node))).length > 0;
const editRows = (view) =>
  view.findAll((node) => typeof node.type === "string" && /^Edit /u.test(node.props.accessibilityLabel ?? ""))
    .map((node) => node.props.accessibilityLabel);

withClock("scores open on today, with each reading in time order and the day's average, high and low", () => {
  const app = createApp();
  app.log(TODAY, "13:00", 6);
  app.log(TODAY, "07:30", 4, "Early start");
  app.log(TODAY, "19:20", 8);
  app.log(YESTERDAY, "09:00", 1);
  const view = app.open();

  assert.equal(selectedTab(view), "Show D period");
  assert.deepEqual(values(view), [4, 6, 8]);
  assert.ok(view.queryByText("6.0 /10"));
  assert.ok(view.queryByText("Today, 17 Dec"));
  assert.ok(view.queryByText("Highest 8/10"));
  assert.ok(view.queryByText("Lowest 4/10"));

  // Time runs left to right, scores bottom to top, and nothing is added.
  const points = dots(view);
  assert.equal(points.length, 3);
  assert.ok(points[0][0] < points[1][0] && points[1][0] < points[2][0]);
  assert.ok(points[0][1] > points[1][1] && points[1][1] > points[2][1]);
  // 07:30 to 13:00 is 330 minutes, 13:00 to 19:20 is 380.
  const ratio = (points[1][0] - points[0][0]) / (points[2][0] - points[1][0]);
  assert.ok(Math.abs(ratio - 330 / 380) < 0.001, "spacing follows the clock");
  for (const time of ["06:00", "09:00", "12:00", "15:00", "18:00", "21:00"]) {
    assert.ok(hasText(view, new RegExp(`^${time}$`, "u")), time);
  }
});

withClock("tapping and dragging show the nearest reading's score, time and note, with a light tick", () => {
  const app = createApp();
  app.log(TODAY, "08:00", 4, "Early start");
  app.log(TODAY, "12:00", 9, "After lunch");
  app.log(TODAY, "18:00", 6);
  const view = app.open();
  const readout = () => plot(view).props.accessibilityValue.text;
  const [first, second, third] = dots(view).map(([x]) => x);
  assert.ok(view.queryByText("Tap or drag across the chart to see each reading"));

  tapAt(view, first + 5);
  assert.equal(readout(), "4/10 at 08:00. Early start");
  assert.ok(view.queryByText("Early start"));
  assert.ok(view.queryByText("08:00"));
  assert.equal(app.haptics.length, 1);

  const pan = view.findAll((node) => node.props.onResponderMove)[0].props;
  // Sideways explores; up and down is left to the page.
  assert.equal(pan.onMoveShouldSetResponderCapture({}, { dx: 12, dy: 3 }), true);
  assert.equal(pan.onMoveShouldSetResponderCapture({}, { dx: 8, dy: 20 }), false);
  view.act(() => pan.onResponderGrant({ nativeEvent: { locationX: first + 8 } }, { dx: 8 }));
  assert.equal(app.haptics.length, 1, "no tick while the reading stays the same");
  // Between two readings it shows one of them, never a value in between.
  const middle = (first + second) / 2;
  view.act(() => pan.onResponderMove({}, { dx: middle + 3 - first }));
  assert.equal(readout(), "9/10 at 12:00. After lunch");
  view.act(() => pan.onResponderMove({}, { dx: 5000 }));
  assert.equal(readout(), "6/10 at 18:00");
  assert.equal(app.haptics.length, 3);
  assert.ok(third > second);

  // VoiceOver steps through the same readings.
  const step = (actionName) =>
    view.act(() => plot(view).props.onAccessibilityAction({ nativeEvent: { actionName } }));
  step("decrement");
  assert.equal(readout(), "9/10 at 12:00. After lunch");
  step("increment");
  step("increment");
  assert.equal(readout(), "6/10 at 18:00");
});

withClock("a single reading shows as one point, with its time and note", () => {
  const app = createApp();
  app.log(TODAY, "14:05", 7, "Good");
  const view = app.open();
  assert.ok(view.queryByText("1 READING"));
  assert.ok(view.queryByText("14:05"));
  assert.ok(view.queryByText("Good"));
  assert.deepEqual(linePath(view), []);
  assert.equal(hasText(view, /^Highest/u), false);
  tapAt(view, 0);
  assert.equal(app.haptics.length, 0);
});

withClock("days can be stepped through, and an empty day says so", () => {
  const app = createApp();
  app.log("2026-12-14", "09:00", 3);
  app.log("2026-12-14", "21:00", 5);
  app.log(YESTERDAY, "10:00", 8);
  const view = app.open();
  const back = () => view.press(view.getByLabel("Previous day"));

  assert.ok(view.queryByText("No entries for this day"));
  assert.equal(view.getByLabel("Next day").props.disabled, true);
  back();
  assert.ok(view.queryByText("Yesterday, 16 Dec"));
  assert.deepEqual(values(view), [8]);
  back();
  assert.ok(view.queryByText("No entries for this day"));
  back();
  assert.deepEqual(values(view), [3, 5]);
  // That day's entries are listed, ready to edit.
  assert.ok(view.queryByText("Entries on 14 Dec"));
  assert.deepEqual(editRows(view), [
    "Edit 14 Dec, 21:00 entry, 5/10",
    "Edit 14 Dec, 09:00 entry, 3/10",
  ]);
  view.press(view.getByLabel("Show D period"));
  assert.ok(view.queryByText("Today, 17 Dec"));
  assert.ok(view.queryByText("Recent entries"));
});

const METRICS = [
  "energy", "mood", "stress", "headache_severity", // scores
  "blood_pressure_control", "blood_sugar_control", "weight",
  "sleep", "cardiovascular_health", "cholesterol_support",
];

withClock("the left arrow always works, even when nothing earlier is logged, on every kind of metric", () => {
  for (const metric of METRICS) {
    for (const logged of [true, false]) {
      const app = createApp({ metric });
      const value = metric === "blood_pressure_control" ? { systolic: 120, diastolic: 80 } : 70;
      if (logged) app.log(TODAY, "09:00", value);
      const view = app.open();
      const back = () => view.getByLabel("Previous day");
      const next = () => view.getByLabel("Next day");
      view.press(view.getByLabel("Show D period"));
      const where = `${metric}, ${logged ? "logged today" : "nothing logged"}`;

      assert.ok(view.queryByText("Today, 17 Dec"), where);
      assert.equal(next().props.disabled, true, where);
      for (const label of ["Yesterday, 16 Dec", "15 Dec 2026", "14 Dec 2026"]) {
        assert.ok(!back().props.disabled, where);
        view.press(back());
        assert.ok(view.queryByText(label), `${where}: ${label}`);
        assert.ok(view.queryByText("No entries for this day"), where);
        assert.equal(hasText(view, /^Entries on|^Recent entries$/u), false, "said once, not twice");
        assert.equal(next().props.disabled, false, where);
      }
      for (let i = 0; i < 3; i += 1) view.press(next());
      assert.ok(view.queryByText("Today, 17 Dec"), where);
      assert.equal(next().props.disabled, true, where);
      assert.equal(hasText(view, /^No entries for this day$/u), !logged, where);
    }
  }
});

withClock("day steps cross months and years, and quick taps each count", () => {
  const app = createApp();
  app.log(TODAY, "09:00", 5);
  const view = app.open();
  for (let i = 0; i < 17; i += 1) view.press(view.getByLabel("Previous day"));
  assert.ok(view.queryByText("30 Nov 2026"));
  // Three taps before the screen has redrawn once.
  const { onPress } = view.getByLabel("Previous day").props;
  view.act(() => {
    onPress();
    onPress();
    onPress();
  });
  assert.ok(view.queryByText("27 Nov 2026"));
  for (let i = 0; i < 331; i += 1) view.press(view.getByLabel("Previous day"));
  assert.ok(view.queryByText("31 Dec 2025"));

  // Quick taps forward stop at today.
  view.press(view.getByLabel("Show D period"));
  view.press(view.getByLabel("Previous day"));
  const forward = view.getByLabel("Next day").props.onPress;
  view.act(() => {
    forward();
    forward();
  });
  assert.ok(view.queryByText("Today, 17 Dec"));
});

withClock("the arrows have full-size touch areas, clear of the chart's drag area", () => {
  const app = createApp();
  app.log(TODAY, "09:00", 5);
  app.log(TODAY, "12:00", 7);
  const view = app.open();
  const dragArea = view.findAll((node) => node.props.onResponderMove)[0];
  for (const label of ["Previous day", "Next day"]) {
    const arrow = view.getByLabel(label);
    const style = Object.assign({}, ...[arrow.props.style({ pressed: false })].flat().filter(Boolean));
    assert.ok(style.width >= 44 && style.height >= 44, label);
    assert.equal(view.findAll((node) => node === arrow, dragArea).length, 0, label);
  }
});

withClock("a selection doesn't carry over to another day, and goes when its entry is deleted", () => {
  const app = createApp();
  app.log(TODAY, "08:00", 4);
  app.log(TODAY, "12:00", 9);
  app.log(TODAY, "18:00", 6);
  const view = app.open();
  tapAt(view, 0);
  app.state().updateEntry("1001", { value: 2, note: "Changed" });
  view.rerender();
  assert.equal(plot(view).props.accessibilityValue.text, "2/10 at 08:00. Changed");
  app.state().deleteEntry("1001");
  view.rerender();
  assert.equal(plot(view).props.accessibilityValue.text, "2 readings");
  assert.deepEqual(values(view), [9, 6]);
  assert.ok(view.queryByText("7.5 /10"));
});

withClock("longer charts keep daily averages, and tapping a day opens its readings", () => {
  const app = createApp();
  app.log("2026-12-14", "09:00", 2);
  app.log("2026-12-14", "21:00", 6);
  app.log(YESTERDAY, "10:00", 8);
  app.log(TODAY, "10:00", 5);
  const view = app.open();
  for (const period of ["W", "M", "6M", "Y"]) {
    view.press(view.getByLabel(`Show ${period} period`));
    const long = view.findAllByType("MetricDetailChart")[0];
    assert.deepEqual(long.props.entries.map((entry) => entry.value), [4, 8, 5], period);
    const target = view.findAll((node) => node.type === "Pressable", long)[0];
    view.act(() => target.props.onPress({ nativeEvent: { locationX: 30 } }));
    assert.equal(selectedTab(view), "Show D period");
    assert.ok(view.queryByText("14 Dec 2026"));
    assert.deepEqual(values(view), [2, 6]);
  }
  assert.equal(app.haptics.length, 4);
});

withClock("logging from an earlier day goes back to today", () => {
  const app = createApp();
  app.log(YESTERDAY, "10:00", 8);
  const view = app.open();
  view.press(view.getByLabel("Previous day"));
  view.act(() => view.findAllByType("InlineScoreSlider")[0].props.onChange(6));
  assert.ok(view.queryByText("Today, 17 Dec"));
  assert.deepEqual(values(view), [6]);
  assert.equal(app.state().entries.length, 2);
});

withClock("blood pressure and glucose show individual readings, but open on the week", () => {
  const pressure = createApp({ metric: "blood_pressure_control" });
  pressure.log(TODAY, "08:00", { systolic: 130, diastolic: 85 });
  pressure.log(TODAY, "20:00", { systolic: 120, diastolic: 78 });
  const view = pressure.open();
  assert.equal(selectedTab(view), "Show W period");
  view.press(view.getByLabel("Show D period"));
  assert.ok(view.queryByText("Highest 130/85 mmHg"));
  assert.ok(view.queryByText("Lowest 120/78 mmHg"));
  assert.ok(view.queryByText("Systolic") && view.queryByText("Diastolic"));
  assert.equal(linePath(view).length, 2);
  tapAt(view, 0);
  assert.equal(plot(view).props.accessibilityValue.text, "130/85 mmHg at 08:00");

  const glucose = createApp({ metric: "blood_sugar_control" });
  glucose.log(TODAY, "08:00", 92);
  glucose.log(TODAY, "09:30", 140);
  const sugar = glucose.open();
  sugar.press(sugar.getByLabel("Show D period"));
  assert.deepEqual(values(sugar), [92, 140]);
  assert.ok(sugar.queryByText("116.0 mg/dL"));
});

withClock("a reading without a recorded time counts, but isn't given one", () => {
  const app = createApp({ metric: "weight" });
  app.log(TODAY, "08:00", 70);
  app.log(TODAY, undefined, 72);
  const view = app.open();
  view.press(view.getByLabel("Show D period"));
  assert.deepEqual(values(view), [70]);
  assert.ok(view.queryByText("71.0 kg"));
  assert.ok(view.queryByText("1 reading has no recorded time, so it isn't on the chart."));
});

withClock("a day of sleep is its total, naps included, on every chart and card", () => {
  const app = createApp({ metric: "sleep" });
  app.log("2026-12-15", "07:00", 6);
  app.log(TODAY, "07:00", 7.1);
  app.log(TODAY, "15:00", 0.9);
  // Logged before entries had a time, when logging again was the correction.
  app.log(YESTERDAY, undefined, 7);
  app.log(YESTERDAY, undefined, 8);
  const view = app.open();
  assert.equal(selectedTab(view), "Show W period");
  const week = () => view.findAllByType("MetricDetailChart")[0].props.entries.map((e) => e.value);
  assert.deepEqual(week(), [6, 8, 8]);
  assert.ok(view.queryByText("7 hr 20 min"));

  view.press(view.getByLabel("Show D period"));
  assert.equal(chart(view), undefined, "no line between a night and a nap");
  assert.ok(view.queryByText("TIME ASLEEP"));
  assert.ok(view.queryByText("8 hr"));
  assert.equal(app.state().entries.length, 5, "entries themselves are untouched");

  const { PRESET_METRICS_BY_KEY } = app.app.load("features/health/metricDefinitions.js");
  app.state().addMetric({ ...PRESET_METRICS_BY_KEY.sleep, enabled: true });
  const { HealthContent } = app.app.load("features/health/components/HealthContent.jsx");
  const page = app.app.render(app.app.React.createElement(HealthContent, {
    requireSubscriptionAccess: () => true, onAddMetric: () => {},
  }));
  assert.ok(page.queryByLabel("Sleep, 8 hr. Open details"));
});

test("the curve passes through every reading and never goes above or below its neighbours", () => {
  const { smoothLinePath } = createComponentHarness().load("features/health/dayReadings.js");
  let seed = 7;
  const random = () => (seed = (seed * 16807) % 2147483647) / 2147483647;
  for (let run = 0; run < 300; run += 1) {
    let x = 0;
    const points = Array.from({ length: 2 + Math.floor(random() * 9) }, () => {
      x += random() < 0.1 ? 0 : random() * 80;
      return [x, Math.round(random() * 10) * 16];
    });
    const [start, ...curves] = smoothLinePath(points).split(" C");
    assert.equal(start, `M${points[0][0].toFixed(2)},${points[0][1].toFixed(2)}`);
    assert.equal(curves.length, points.length - 1);
    curves.forEach((curve, i) => {
      const [c1, c2, end] = curve.split(" ").map((pair) => pair.split(",").map(Number));
      const [from, to] = [points[i][1], points[i + 1][1]];
      assert.deepEqual(end, [Number(points[i + 1][0].toFixed(2)), to]);
      // A Bezier stays inside its control points' range.
      for (const [, y] of [c1, c2]) {
        assert.ok(y >= Math.min(from, to) - 0.01 && y <= Math.max(from, to) + 0.01);
      }
    });
  }
});

test("the time axis fits the readings, covers them all and stays readable", () => {
  const { getTimeAxis } = createComponentHarness().load("features/health/dayReadings.js");
  assert.deepEqual(getTimeAxis([845]).ticks.map((tick) => tick.label), [
    "00:00", "06:00", "12:00", "18:00", "24:00",
  ]);
  for (const minutes of [[721, 722.5, 724], [480, 480], [0, 1439], [1438, 1439.9], [450, 1270], [600, 660]]) {
    const { start, end, ticks } = getTimeAxis(minutes);
    assert.ok(start <= Math.min(...minutes) && end >= Math.max(...minutes), String(minutes));
    assert.ok(end > start && end <= 1440);
    assert.ok(ticks.length >= 2 && ticks.length <= 7, `${minutes}: ${ticks.length}`);
  }
});
