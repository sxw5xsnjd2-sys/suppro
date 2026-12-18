// Regression tests for the December 2026 iPhone findings that are about what a
// screen shows: the Rankings retry, the sleep chart's naps, counted words, the
// "Stack shared" badge and the retired questionnaire.

import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { createComponentHarness } from "./componentHarness.mjs";

const read = (path) => readFileSync(new URL(`../../${path}`, import.meta.url), "utf8");
const flat = (style) =>
  Array.isArray(style) ? Object.assign({}, ...style.map(flat)) : style || {};
const says = (view, text) => view.textOf(view.tree).includes(text);
const router = { push() {}, replace() {}, back() {}, canGoBack: () => true };

async function settle(view) {
  for (let i = 0; i < 8; i += 1) await new Promise((resolve) => setImmediate(resolve));
  view.rerender();
}

// ─── Rankings ────────────────────────────────────────────────────────────────

function rankingsHarness(answers, params = { label: "Sleep support" }) {
  const requests = [];
  const app = createComponentHarness({
    stubs: {
      "expo-router": {
        __esModule: true, router, useRouter: () => router,
        useLocalSearchParams: () => params, useFocusEffect: () => {},
      },
      "@/features/subscriptions/useSubscriptionAccess": {
        __esModule: true,
        useSubscriptionAccess: () => ACCESS,
      },
      "@src/lib/invokeAccountFunction": {
        __esModule: true,
        invokeAccountFunction: async (_name, body) => {
          requests.push(body.action);
          const answer = answers.shift();
          if (answer instanceof Error) throw answer;
          return answer;
        },
      },
      "@src/lib/supabase": { __esModule: true, supabase: { auth: {} } },
    },
  });
  return { app, requests };
}
const ACCESS = {
  hasActiveAccess: true, isResolved: true, openSubscriptionPaywall() {},
  requireSubscriptionAccess: () => true,
};

test("Rankings: Try again asks again, and loading, failed, empty and loaded stay distinct", async () => {
  const quiet = console.error;
  console.error = () => {};
  try {
    const { app, requests } = rankingsHarness([
      new Error("offline"), new Error("offline"), { data: [] },
    ]);
    const view = app.render(app.React.createElement(app.load("app/(tabs)/rankings.jsx").default));
    assert.ok(says(view, "Loading ranked"));
    assert.equal(view.queryByLabel("Try again"), null);
    await settle(view);
    assert.ok(says(view, "Rankings unavailable") && !says(view, "Loading ranked"));
    assert.ok(!says(view, "No ranked benefits"), "a failure isn't shown as empty");

    view.press(view.getByLabel("Try again"));
    view.rerender();
    assert.ok(says(view, "Loading ranked") && !says(view, "Rankings unavailable"));
    await settle(view);
    assert.equal(requests.length, 2, "each tap makes one new request");
    assert.ok(says(view, "Rankings unavailable"));

    view.press(view.getByLabel("Try again"));
    await settle(view);
    assert.ok(says(view, "No ranked benefits") && !says(view, "Rankings unavailable"));

    const loaded = rankingsHarness([new Error("offline"), { data: [{ supplement_benefits: [{ label: "Sleep support" }] }] }]);
    const second = loaded.app.render(loaded.app.React.createElement(loaded.app.load("app/(tabs)/rankings.jsx").default));
    await settle(second);
    second.press(second.getByLabel("Try again"));
    await settle(second);
    assert.ok(says(second, "Sleep support") && !says(second, "Rankings unavailable"));
  } finally {
    console.error = quiet;
  }
});

test("one benefit's ranking can be retried too, and an answer without rows is a failure, not 'none'", async () => {
  const quiet = console.error;
  console.error = () => {};
  try {
    const { app, requests } = rankingsHarness([{ unexpected: true }, { data: [] }]);
    const view = app.render(app.React.createElement(app.load("app/benefit-ranking.jsx").default));
    await settle(view);
    assert.ok(says(view, "Ranking unavailable"));
    view.press(view.getByLabel("Try again"));
    await settle(view);
    assert.deepEqual(requests, ["benefit_ranking", "benefit_ranking"]);
    assert.ok(says(view, "No ranked supplements") && !says(view, "Ranking unavailable"));
  } finally {
    console.error = quiet;
  }
});

// ─── Sleep chart ─────────────────────────────────────────────────────────────

test("naps stack on the night in their own colour without changing the day's height", () => {
  const app = createComponentHarness({});
  const { MetricDetailChart } = app.load("features/health/components/MetricDetailChart.jsx");
  const { PRESET_METRICS_BY_KEY, normalizeMetric } = app.load("features/health/metricDefinitions.js");
  const { NAP_TINT, accentForMetric } = app.load("features/health/groupAccents.js");
  const metric = normalizeMetric(PRESET_METRICS_BY_KEY.sleep);
  const draw = (entries, period = "W") =>
    app.render(app.React.createElement(MetricDetailChart, { metric, entries, period, width: 360 }))
      .findAllByType("Rect").map((bar) => bar.props);
  const night = accentForMetric(metric).tint;
  const date = "2026-12-17";

  const [plain] = draw([{ date, value: 8 }]);
  assert.equal(plain.fill, night);

  const stacked = draw([{ date, value: 8, napHours: 1 }]);
  assert.deepEqual(stacked.map((bar) => bar.fill), [night, NAP_TINT]);
  const [main, nap] = stacked;
  assert.equal(nap.y, plain.y, "the top is still the day's total");
  assert.equal(main.y + main.height, plain.y + plain.height, "and it still starts at zero");
  assert.equal(main.y - (nap.y + nap.height), 2, "with a thin gap between the two");

  assert.deepEqual(draw([{ date, value: 1, napHours: 1 }]).map((bar) => bar.fill), [NAP_TINT]);
  assert.ok(draw([{ date, value: 8, napHours: 0.05 }])[1].height >= 3, "a short nap can be seen");

  const month = draw(Array.from({ length: 30 }, () => ({ date, value: 8, napHours: 1 })), "M");
  const nights = month.filter((bar) => bar.fill === night);
  assert.ok(nights[0].x + nights[0].width < nights[1].x, "days don't overlap on the month chart");
});

test("a sleep day's total stays the same when a screen totals it a second time", () => {
  const app = createComponentHarness({});
  const { getCalculationEntries } = app.load("features/health/entries.js");
  const metric = { key: "sleep" };
  const once = getCalculationEntries(metric, [
    { id: "night", date: "2026-12-17", value: 7 },
    { id: "nap", date: "2026-12-17", value: 0.75, kind: "nap", start: "14:00", end: "14:45" },
  ]);
  assert.deepEqual(once.map(({ value, napHours }) => [value, napHours]), [[7.75, 0.75]]);
  // The Health page's small chart did this, and drew only the nap.
  assert.deepEqual(getCalculationEntries(metric, once), once);
});

// ─── Counted words ───────────────────────────────────────────────────────────

test("one of something is never written as several", () => {
  const app = createComponentHarness({});
  const { pluralise } = app.load("src/lib/pluralise.js");
  assert.equal(pluralise(0, "day"), "0 days");
  assert.equal(pluralise(1, "day"), "1 day");
  assert.equal(pluralise(2, "day"), "2 days");
  assert.equal(pluralise(1, "entry", "entries"), "1 entry");
  assert.equal(pluralise(3, "entry", "entries"), "3 entries");

  const stats = read("features/stats/components/StatsContent.jsx");
  assert.match(stats, /pluralise\(streakStats\.currentStreak, "day"\)/u);
  assert.match(stats, /pluralise\(streakStats\.longestStreak, "day"\)/u);
  assert.doesNotMatch(stats, /\} (days|doses|entries)`/u);

  const { normalizeSupplementSchedule } = app.load("features/supplements/schedule.js");
  const daily = normalizeSupplementSchedule({ scheduleType: "interval", intervalDays: 1 });
  assert.equal(daily.frequencyLabel, "Every day");
});

// ─── "Stack shared" ──────────────────────────────────────────────────────────

test("the Stack shared badge is level with the username, and moves under it at large text sizes", async () => {
  const search = (fontScale) => {
    const app = createComponentHarness({
      stubs: {
        "expo-router": { __esModule: true, router, useFocusEffect() {} },
        "@/components/common/layout/useLargeText": {
          __esModule: true, useLargeText: () => fontScale > 1.35,
        },
        "@/features/subscriptions/useSubscriptionAccess": {
          __esModule: true, useSubscriptionAccess: () => ({ ...ACCESS, stackViewAccess: {} }),
        },
        "@/features/stacks/discoveryApi": {
          __esModule: true,
          searchPeople: async () => [
            { publicId: "p1", username: "a_rather_long_username_here", hasPublicStack: true },
          ],
        },
        "@src/lib/supabase": { __esModule: true, supabase: { auth: {} } },
      },
    });
    return app.render(app.React.createElement(app.load("app/people/index.jsx").default));
  };
  for (const fontScale of [1, 3]) {
    const view = search(fontScale);
    view.act(() => view.getByLabel("Search usernames").props.onChangeText("a_rather"));
    await new Promise((resolve) => setTimeout(resolve, 700));
    await settle(view);
    const [badge] = view.findAllByType("StatusPill");
    const box = flat(badge.children[0].props.style);
    const label = flat(badge.children[0].children[0].props.style);
    assert.equal(box.alignSelf, fontScale === 1 ? "center" : "flex-start");
    assert.equal(box.alignItems, "center");
    assert.equal(box.justifyContent, "center");
    assert.equal(label.textAlign, "center");
    assert.equal(box.height, undefined, "the badge grows with its text");
    assert.ok(label.lineHeight <= label.fontSize * 1.4, "no spare line height to push the text down");
    const [handle] = view.findAll((node) => node.name === "Text" && view.textOf(node) === "@a_rather_long_username_here");
    // One unbroken word: it shrinks to fit instead of being split or cut.
    assert.equal(handle.props.numberOfLines, 1);
    assert.equal(Boolean(handle.props.adjustsFontSizeToFit), fontScale !== 1);
  }
});

// ─── The retired questionnaire ───────────────────────────────────────────────

test("nothing in the app opens the old questionnaire, and an old link goes to the root", () => {
  assert.doesNotMatch(read("app/(modals)/modal/settings.jsx"), /questionnaire|mode=retake/iu);

  let params = {};
  const app = createComponentHarness({
    stubs: {
      "expo-router": {
        __esModule: true, router, useLocalSearchParams: () => params,
        Redirect: "Redirect", Stack: { Screen: "StackScreen" },
      },
      "@src/features/onboarding/QuestionnaireScreen": { __esModule: true, default: "Questionnaire" },
      "@/features/reminders/supplementReminders": {
        __esModule: true, IS_SUPPLEMENT_REMINDERS_SUPPORTED: true,
      },
    },
  });
  const Onboarding = app.load("app/onboarding.jsx").default;
  const open = (next) => {
    params = next;
    return app.render(app.React.createElement(Onboarding));
  };
  for (const old of [{ mode: "retake" }, { mode: "retake", step: "building" }, { step: "building" }]) {
    const view = open(old);
    assert.equal(view.findAllByType("Redirect")[0]?.props.href, "/", JSON.stringify(old));
    assert.equal(view.findAllByType("Questionnaire").length, 0);
  }
  // First run is untouched.
  assert.equal(open({ mode: "first_run" }).findAllByType("Questionnaire").length, 1);
  assert.match(
    read("src/features/onboarding/QuestionnaireScreen.jsx"),
    /const nextMode = requestedMode \?\? "first_run";/u,
    "saved answers or a half-finished draft don't reopen it",
  );
});

// ─── Search ──────────────────────────────────────────────────────────────────

test("search shows ingredients, then products, and loads more products on request", async () => {
  const pages = [];
  let failNext = true;
  const item = (id) => ({ id: `product:${id}`, canonicalProductId: id, name: `Product ${id}`, catalogType: "supplement_product", sources: [] });
  const { buildMobileSearchSections } = createComponentHarness({}).load("features/search/searchPolicy.js");
  const app = createComponentHarness({
    stubs: {
      "expo-router": { __esModule: true, router, useFocusEffect() {} },
      "@/features/subscriptions/useSubscriptionAccess": { __esModule: true, useSubscriptionAccess: () => ACCESS },
      "@/features/search/history": {
        __esModule: true, loadSearchHistory: async () => [], getUnifiedSearchHistoryItems: () => [],
        historyItemToSearchResult: () => null, recordSearchSelectionHistory: async () => [],
      },
      "@src/lib/supabase": { __esModule: true, supabase: { auth: {} } },
      "@src/data/searchSupplementCatalog": { __esModule: true },
      "@src/data/searchSupplementProducts": {
        __esModule: true,
        searchSupplementProducts: async (_query, { requestId }) => ({
          requestId, state: "success", nextOffset: 12,
          sections: buildMobileSearchSections({
            products: [item("1")], activeIngredients: [{ id: "m", name: "Magnesium", catalogType: "active_ingredient" }],
          }),
        }),
        searchMoreSupplementProducts: async (_query, offset) => {
          pages.push(offset);
          if (failNext) {
            failNext = false;
            throw new Error("offline");
          }
          return { products: [item("1"), item("2")], nextOffset: null };
        },
      },
    },
  });
  const { SupplementSearchContent } = app.load("features/search/components/SupplementSearchContent.jsx");
  const view = app.render(app.React.createElement(SupplementSearchContent, { initialQuery: "magnesium" }));
  await new Promise((resolve) => setTimeout(resolve, 450));
  await settle(view);
  const list = () => view.findAllByType("SectionList")[0].props;
  const names = () => list().sections.map((section) => [section.title, section.data.length]);
  const footer = () => list().renderSectionFooter({ section: list().sections[1] });
  const button = () => {
    const found = app.render(footer()).findAllByType("AppButton");
    return found[0].props;
  };
  assert.deepEqual(names(), [["Active ingredients", 1], ["Products", 1]]);
  assert.equal(list().renderSectionFooter({ section: list().sections[0] }), null);
  assert.equal(button().label, "Show more products");

  button().onPress();
  await settle(view);
  assert.ok(app.render(footer()).textOf(app.render(footer()).tree).includes("couldn't load more"));
  assert.deepEqual(names(), [["Active ingredients", 1], ["Products", 1]], "a failed page keeps what is shown");

  button().onPress();
  await settle(view);
  assert.deepEqual(pages, [12, 12]);
  assert.deepEqual(names(), [["Active ingredients", 1], ["Products", 2]]);
  assert.equal(footer(), null, "nothing more to load");
});
