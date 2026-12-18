// "Add a nap" and "Edit sleep", on the real Sleep screen and store.

import assert from "node:assert/strict";
import test, { mock } from "node:test";
import { createComponentHarness } from "./componentHarness.mjs";

const TODAY = "2026-12-17";
const YESTERDAY = "2026-12-16";
// 23:00 to 02:00 and 02:30 to 06:30, then a nap from 14:00 to 14:45.
const NIGHT = [[-60, 120], [150, 390]];
const APPLE_NAP = [840, 885];

function createApp() {
  const premium = { allowed: true };
  const access = {
    hasActiveAccess: true, isResolved: true, openSubscriptionPaywall: () => {},
    requireSubscriptionAccess: () => premium.allowed,
  };
  const router = { push() {}, replace() {}, back() {}, canGoBack: () => true };
  const app = createComponentHarness({
    stubs: {
      "expo-router": {
        __esModule: true, router, useRouter: () => router,
        useLocalSearchParams: () => ({ metric: "sleep" }), useFocusEffect: () => {},
      },
      "@/features/subscriptions/useSubscriptionAccess": {
        __esModule: true, useSubscriptionAccess: () => access,
      },
      "@src/lib/supabase": { __esModule: true, supabase: { auth: {} } },
    },
  });
  const state = () => app.load("features/health/store.js").useHealthStore.getState();
  const sync = (days) =>
    state().mergeAppleHealthEntries({
      syncedMetricKeys: ["sleep"],
      entries: Object.entries(days).map(([date, periods]) => ({
        id: `apple_health:sleep:${date}`, externalId: `sleep:${date}`, type: "sleep", date, periods,
        value: periods.reduce((sum, [from, to]) => sum + to - from, 0) / 60,
      })),
      sinceDate: "2026-12-01",
      syncedAt: new Date().toISOString(),
    });
  const apple = () => state().entries.filter((entry) => entry.source === "apple_health");
  const own = () => state().entries.filter((entry) => entry.source !== "apple_health");
  const open = (period = "D") => {
    const view = app.render(app.React.createElement(app.load("app/health/[metric].jsx").default));
    view.press(view.getByLabel(`Show ${period} period`));
    return view;
  };
  return { app, state, sync, apple, own, open, premium };
}

function withClock(name, run) {
  test(name, async () => {
    mock.timers.enable({ apis: ["Date"], now: new Date(2026, 11, 17, 18, 0, 0).getTime() });
    try {
      await run();
    } finally {
      mock.timers.reset();
    }
  });
}

const total = (view) =>
  view.findAllByType("MetricDetailChart")[0]?.props.entries.map((entry) => Number(entry.value.toFixed(4)));
const button = (view, text) =>
  view.findAll((node) => typeof node.type === "string" && node.props.onPress && view.textOf(node) === text)[0];
const add = (view) => view.press(view.getByLabel("Add Sleep entry"));
const type = (view, label, text) => view.act(() => view.getByLabel(label).props.onChangeText(text));
const minutes = (time) => Number(time.slice(0, 2)) * 60 + Number(time.slice(3));
const setNap = (view, start, end) => {
  for (const [field, time] of [["Started", start], ["Ended", end]]) {
    view.press(view.findAll((node) => typeof node.type === "string" && node.props.accessibilityLabel?.startsWith(field))[0]);
    view.act(() => view.findAllByType("DoseTimePicker")[0].props.onChange(minutes(time)));
  }
};
const addNap = (view, start, end) => {
  add(view);
  setNap(view, start, end);
  view.press(button(view, "Add nap"));
};
const says = (view, text) =>
  view.findAll((node) => node.name === "Text" && view.textOf(node).includes(text)).length > 0;
const confirmDelete = (app, view, label) => {
  view.press(view.getByLabel(label));
  view.act(() => app.app.calls.alerts.at(-1)[2][1].onPress());
};

withClock("with sleep recorded, + offers Add a nap and Edit sleep; a nap adds to Apple Health's night", () => {
  const app = createApp();
  app.sync({ [TODAY]: NIGHT });
  const before = structuredClone(app.apple());
  const view = app.open();
  assert.ok(view.queryByText("7 hr"));

  add(view);
  assert.equal(view.getByLabel("Add a nap").props.accessibilityState.selected, true);
  assert.ok(view.getByLabel("Edit sleep"));
  setNap(view, "15:00", "15:45");
  assert.ok(says(view, "Total for the day: 7h 45m"));
  view.press(button(view, "Add nap"));

  assert.deepEqual(total(view), [7.75]);
  assert.ok(view.queryByText("7 hr 45 min"));
  assert.ok(view.queryByText("Sleep 7h") && view.queryByText("Naps 45m"));
  assert.ok(view.queryByText("17 Dec, 15:00–15:45") && view.queryByText("Nap"));
  assert.deepEqual(app.apple(), before, "Apple Health's record is untouched");

  // A later sync keeps the nap.
  app.sync({ [TODAY]: NIGHT });
  view.rerender();
  assert.deepEqual(total(view), [7.75]);
});

withClock("naps that overlap recorded sleep or each other are counted once", () => {
  const app = createApp();
  app.sync({ [TODAY]: [...NIGHT, APPLE_NAP] });
  const view = app.open();
  assert.deepEqual(total(view), [7.75]);

  // Already recorded by Apple Health: nothing to add.
  add(view);
  setNap(view, "14:00", "14:30");
  assert.ok(says(view, "already recorded as sleep, so there's nothing to add"));
  assert.equal(button(view, "Add nap").props.disabled, true);
  // Half of it is new.
  setNap(view, "14:15", "15:15");
  assert.ok(says(view, "30m of this is already recorded as sleep"));
  assert.ok(says(view, "Total for the day: 8h 15m"));
  view.press(button(view, "Add nap"));
  assert.deepEqual(total(view), [8.25]);
  assert.ok(says(view, "30m of nap time overlaps other sleep"));

  // Overlapping the first nap: only 15:15 to 15:30 is new.
  addNap(view, "15:00", "15:30");
  assert.deepEqual(total(view), [8.5]);

  // Apple Health picking up the same nap later doesn't add it again.
  app.sync({ [TODAY]: [...NIGHT, [840, 930]] });
  view.rerender();
  assert.deepEqual(total(view), [8.5]);
  assert.deepEqual(app.own().map((entry) => entry.value).sort(), [0.5, 1], "naps keep their own length");
});

withClock("Edit sleep replaces Apple Health's figure, keeps naps, and leaves Apple Health alone", () => {
  const app = createApp();
  app.sync({ [TODAY]: NIGHT, [YESTERDAY]: NIGHT });
  const before = structuredClone(app.apple());
  const view = app.open();
  addNap(view, "15:00", "15:30");

  const edit = (hours, mins) => {
    add(view);
    view.press(view.getByLabel("Edit sleep"));
    type(view, "Hours", hours);
    type(view, "Minutes", mins);
    view.press(button(view, "Save changes"));
  };
  add(view);
  view.press(view.getByLabel("Edit sleep"));
  assert.equal(view.getByLabel("Hours").props.value, "7");
  assert.equal(view.getByLabel("Minutes").props.value, "0");
  assert.ok(says(view, "Apple Health isn't changed"));
  view.press(view.getByLabel("Close"));

  edit("6", "15");
  assert.deepEqual(total(view), [6.75]);
  assert.ok(view.queryByText("Edited, replaces Apple Health"));
  edit("8", "");
  assert.deepEqual(total(view), [8.5], "a second edit replaces the first");
  assert.equal(app.own().filter((entry) => entry.kind !== "nap").length, 1);
  assert.deepEqual(app.apple(), before);

  // Nor does a sync undo it. Deleting it brings Apple Health's figure back.
  app.sync({ [TODAY]: NIGHT, [YESTERDAY]: NIGHT });
  view.rerender();
  assert.deepEqual(total(view), [8.5]);
  confirmDelete(app, view, "Delete 17 Dec, 18:00 entry");
  assert.deepEqual(total(view), [7.5]);
  confirmDelete(app, view, "Delete 17 Dec, 15:00–15:30 entry");
  assert.deepEqual(total(view), [7]);
});

withClock("a nap inside the periods a correction replaced isn't counted again", () => {
  const app = createApp();
  app.sync({ [TODAY]: [...NIGHT, APPLE_NAP] });
  const view = app.open();
  addNap(view, "14:15", "15:00");
  assert.deepEqual(total(view), [8]);
  add(view);
  view.press(view.getByLabel("Edit sleep"));
  type(view, "Hours", "7");
  type(view, "Minutes", "15");
  view.press(button(view, "Save changes"));
  // 30 minutes less sleep, and still only 15 new minutes of nap.
  assert.deepEqual(total(view), [7.5]);
});

withClock("an Apple Health row can be corrected from an earlier day", () => {
  const app = createApp();
  app.sync({ [YESTERDAY]: NIGHT });
  const view = app.open();
  view.press(view.getByLabel("Previous day"));
  view.press(view.getByLabel("Edit 16 Dec sleep, 7h, from Apple Health"));
  assert.equal(view.queryByLabel("Add a nap"), null, "straight to the correction");
  assert.ok(view.queryByText("Wednesday, 16 December") ?? view.queryByText("Wednesday 16 December"));

  // Saving without a change creates nothing.
  view.press(button(view, "Save changes"));
  assert.deepEqual(app.own(), []);

  view.press(view.getByLabel("Edit 16 Dec sleep, 7h, from Apple Health"));
  type(view, "Hours", "5");
  view.press(button(view, "Save changes"));
  assert.deepEqual(app.own().map(({ date, value }) => [date, value]), [[YESTERDAY, 5]]);
  // + works on the day on screen too.
  addNap(view, "13:00", "13:20");
  assert.ok(view.queryByText("Yesterday, 16 Dec"));
  assert.deepEqual(total(view), [5.3333]);
});

withClock("without Apple Health, sleep and naps can be logged and edited", () => {
  const app = createApp();
  const view = app.open();
  add(view);
  assert.equal(view.getByLabel("Log sleep").props.accessibilityState.selected, true);
  type(view, "Hours", "7");
  type(view, "Minutes", "30");
  view.press(button(view, "Save"));
  addNap(view, "13:00", "14:00");
  assert.deepEqual(total(view), [8.5]);

  add(view);
  view.press(view.getByLabel("Edit sleep"));
  assert.equal(view.getByLabel("Minutes").props.value, "30");
  type(view, "Hours", "6");
  view.press(button(view, "Save changes"));
  assert.deepEqual(total(view), [7.5]);
  assert.equal(app.own().length, 2, "edited in place, not added");

  // A nap's times and note can be changed from its row.
  view.press(view.getByLabel("Edit 17 Dec, 13:00–14:00 entry, 1h"));
  setNap(view, "13:30", "14:00");
  view.act(() => view.findAll((node) => node.props.placeholder === "Add a note…")[0].props.onChangeText("Sofa"));
  view.press(button(view, "Save changes"));
  assert.deepEqual(total(view), [7]);
  const nap = app.own().find((entry) => entry.kind === "nap");
  assert.deepEqual([nap.value, nap.start, nap.end, nap.note], [0.5, "13:30", "14:00", "Sofa"]);
});

withClock("impossible times and durations can't be saved", () => {
  const app = createApp();
  app.sync({ [TODAY]: NIGHT });
  const view = app.open();
  add(view);
  for (const [start, end, message] of [
    ["15:00", "14:00", "needs to end after it starts"],
    ["17:30", "18:30", "hasn't finished yet"],
  ]) {
    setNap(view, start, end);
    assert.ok(says(view, message), message);
    assert.equal(button(view, "Add nap").props.disabled, true);
  }
  view.press(view.getByLabel("Edit sleep"));
  for (const [hours, mins] of [["25", "0"], ["7", "75"], ["", ""], ["x", "0"]]) {
    type(view, "Hours", hours);
    type(view, "Minutes", mins);
    assert.equal(button(view, "Save changes").props.disabled, true, `${hours}:${mins}`);
  }
  assert.deepEqual(app.own(), []);

  app.premium.allowed = false;
  view.press(view.getByLabel("Close"));
  add(view);
  assert.equal(view.findAllByType("SleepEntryModal")[0].props.visible, false);
});

withClock("the week chart, averages, trends and the Health card all use the same total", () => {
  const app = createApp();
  app.sync({ "2026-12-09": [[0, 300]], [YESTERDAY]: [[0, 360]], [TODAY]: NIGHT });
  const view = app.open("W");
  addNap(view, "15:00", "16:00");
  assert.deepEqual(total(view), [5, 6, 8]);
  assert.ok(view.queryByText("6 hr 20 min"));

  const load = (path) => app.app.load(path);
  const { PRESET_METRICS_BY_KEY } = load("features/health/metricDefinitions.js");
  const [trend] = load("features/health/metricTrends.js").computeMetricImprovement(
    [{ ...PRESET_METRICS_BY_KEY.sleep, enabled: true }],
    load("features/health/selectors.js").getEffectiveEntries(app.state()),
    "2026-12-11",
    TODAY,
  ).items;
  assert.equal(trend.recentAverage, 7);
  assert.equal(trend.earlyAverage, 5);

  const page = app.app.render(
    app.app.React.createElement(load("features/health/components/HealthContent.jsx").HealthContent, {
      requireSubscriptionAccess: () => true, onAddMetric: () => {},
    }),
  );
  assert.ok(page.queryByLabel("Sleep, 8 hr. Open details"));

  // Disconnecting Apple Health removes its records, not the member's nap.
  app.state().disconnectAppleHealth();
  view.rerender();
  assert.deepEqual(total(view), [1]);
});

test("overlap sums never exceed the time covered, in any order", () => {
  const { newSleepMinutes } = createComponentHarness().load("features/health/sleep.js");
  let seed = 11;
  const random = (max) => Math.floor(((seed = (seed * 16807) % 2147483647) / 2147483647) * max);
  const some = () =>
    Array.from({ length: random(5) }, () => {
      const from = random(200) - 50;
      return [from, from + 1 + random(60)];
    });
  for (let run = 0; run < 400; run += 1) {
    const [naps, recorded] = [some(), some()];
    const asleep = (list, minute) => list.some(([from, to]) => minute >= from && minute < to);
    let expected = 0;
    for (let minute = -60; minute < 300; minute += 1) {
      if (asleep(naps, minute) && !asleep(recorded, minute)) expected += 1;
    }
    assert.equal(newSleepMinutes(naps, recorded), expected);
  }
});
