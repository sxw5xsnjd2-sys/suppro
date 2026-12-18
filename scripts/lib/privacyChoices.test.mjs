// The privacy choices UX: onboarding's "Your privacy, your choice" step, the
// Settings → Privacy screen, and the "turned off" prompt. Components are
// rendered for real with a fake Supabase that records every write.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { createComponentHarness } from "./componentHarness.mjs";

function createFakeSupabase({ userId = "first" } = {}) {
  const state = {
    userId,
    anonymous: false,
    ai: new Map(), // `${user}/${feature}` -> { policy_version, allowed }
    measurement: new Map(), // user -> enabled
    writes: [],
    failWrites: new Set(), // feature keys ("chat", "measurement", ...) or "*"
    failReads: false,
    measurementMissing: false,
    failMeasurementRead: false,
    measurementVersion: new Map(),
    onWrite: null,
    retries: [],
    hangReads: false,
  };
  const supabase = {
    auth: {
      async getSession() {
        if (!state.userId) return { data: { session: null }, error: null };
        return { data: { session: { user: { id: state.userId, is_anonymous: state.anonymous } } }, error: null };
      },
    },
    from(table) {
      const filters = {};
      const query = {
        select: () => query,
        eq(key, value) {
          filters[key] = value;
          return query;
        },
        retry(enabled) {
          state.retries.push(enabled);
          return query;
        },
        async maybeSingle() {
          assert.equal(table, "measurement_preferences");
          if (state.measurementMissing) return { data: null, error: { code: "42P01" } };
          if (state.failReads || state.failMeasurementRead) return { data: null, error: { message: "offline" } };
          const enabled = state.measurement.get(filters.user_id);
          const policyVersion = state.measurementVersion.get(filters.user_id) ?? 1;
          return { data: enabled === undefined ? null : { enabled, policy_version: policyVersion }, error: null };
        },
        then(resolve, reject) {
          assert.equal(table, "ai_permissions");
          if (state.hangReads) return new Promise(() => {});
          const result = state.failReads
            ? { data: null, error: { message: "offline" } }
            : {
                data: [...state.ai]
                  .filter(([key]) => key.startsWith(`${filters.user_id}/`))
                  .map(([key, row]) => ({ feature: key.split("/")[1], ...row })),
                error: null,
              };
          return Promise.resolve(result).then(resolve, reject);
        },
      };
      return query;
    },
    async rpc(name, args) {
      const key = name === "set_measurement_preference" ? "measurement" : args.p_feature;
      const allowed = name === "set_measurement_preference" ? args.p_enabled : args.p_allowed;
      state.onWrite?.(key);
      if (state.failWrites.has("*") || state.failWrites.has(key)) return { error: { message: "offline" } };
      // Row-level security: only the signed-in account's own row.
      if (args.p_user_id !== state.userId) return { error: { code: "42501" } };
      state.writes.push({ user: args.p_user_id, key, allowed });
      if (key === "measurement") state.measurement.set(args.p_user_id, allowed);
      else {
        assert.equal(name, "set_ai_permission");
        assert.equal(args.p_policy_version, 1);
        state.ai.set(`${args.p_user_id}/${key}`, { policy_version: 1, allowed });
      }
      return { error: null };
    },
  };
  return { supabase, state };
}

async function settle(view, rounds = 6) {
  for (let i = 0; i < rounds; i += 1) {
    await new Promise((resolve) => setImmediate(resolve));
    view?.rerender();
  }
}

function harness(fake, extra = {}) {
  const offered = [];
  const pushes = [];
  const app = createComponentHarness({
    stubs: {
      "@src/lib/supabase": { supabase: fake.supabase },
      "@src/lib/onboarding": {
        markOnboardingPrivacyOffered: async (userId) => {
          offered.push(userId);
        },
      },
      "expo-router": {
        router: { push: (href) => pushes.push(href), back() {}, replace() {} },
        useRouter: () => ({ push: (href) => pushes.push(href), back() {}, replace() {} }),
        useLocalSearchParams: () => ({}),
      },
      ...extra,
    },
  });
  return { app, offered, pushes };
}

const SWITCHES = ["AI Chat", "Personalised AI summaries", "AI-powered label scanning", "Service measurement"];
const switchValues = (view) => SWITCHES.map((label) => view.getByLabel(label).props.value);

// ─── Saving ───────────────────────────────────────────────────────────────────

test("saving writes choices that turn something off first, and reports exactly what failed", async () => {
  const fake = createFakeSupabase();
  const { app } = harness(fake);
  const { savePrivacyChoices, loadPrivacyChoices, hasRecordedEveryChoice, PrivacyChoiceError } =
    app.load("features/privacy/privacyChoices.js");

  await savePrivacyChoices("first", { chat: true, summary: false, photo: true, measurement: false });
  assert.deepEqual(fake.state.writes.map(({ key, allowed }) => `${key}:${allowed}`),
    ["summary:false", "measurement:false", "chat:true", "photo:true"]);

  fake.state.writes.length = 0;
  fake.state.failWrites.add("photo");
  await assert.rejects(
    savePrivacyChoices("first", { chat: false, photo: false }),
    (error) => error instanceof PrivacyChoiceError && error.failed.join() === "photo" &&
      /AI-powered label scanning/.test(error.message)
  );
  // Chat was still withdrawn; the photo choice is unchanged on the server.
  const { recorded } = await loadPrivacyChoices("first");
  assert.deepEqual(recorded, { chat: false, summary: false, photo: true, measurement: false });
  assert.equal(hasRecordedEveryChoice({ recorded, measurementAvailable: true }), true);
  assert.equal(hasRecordedEveryChoice({ recorded: { ...recorded, summary: null }, measurementAvailable: true }), false);
});

test("choices are read and written only for the signed-in account", async () => {
  const fake = createFakeSupabase({ userId: "first" });
  const { app } = harness(fake);
  const { savePrivacyChoices, loadPrivacyChoices } = app.load("features/privacy/privacyChoices.js");
  await savePrivacyChoices("first", { chat: true });

  fake.state.userId = "second";
  await assert.rejects(loadPrivacyChoices("first"), /Sign in again/);
  await assert.rejects(savePrivacyChoices("first", { photo: true }), /Sign in again/);
  assert.deepEqual((await loadPrivacyChoices("second")).recorded,
    { chat: null, summary: null, photo: null, measurement: null });

  // The account changes while a save is in flight: the caller is told.
  fake.state.userId = "first";
  fake.state.onWrite = () => { fake.state.userId = "second"; };
  await assert.rejects(savePrivacyChoices("first", { summary: true }));
  fake.state.onWrite = null;

  fake.state.userId = "first";
  fake.state.anonymous = true;
  await assert.rejects(loadPrivacyChoices("first"), /Sign in again/);
});

test("an older AI policy version or a missing measurement table never counts as a choice", async () => {
  const fake = createFakeSupabase();
  fake.state.ai.set("first/chat", { policy_version: 0, allowed: true });
  fake.state.measurementMissing = true;
  const { app } = harness(fake);
  const { loadPrivacyChoices, hasRecordedEveryChoice } = app.load("features/privacy/privacyChoices.js");
  const loaded = await loadPrivacyChoices("first");
  assert.equal(loaded.recorded.chat, null);
  assert.equal(loaded.measurementAvailable, false);
  assert.equal(hasRecordedEveryChoice(loaded), false);
  assert.equal(hasRecordedEveryChoice({ ...loaded, recorded: { ...loaded.recorded, chat: false, summary: false, photo: false } }), true);
});

// ─── Onboarding ───────────────────────────────────────────────────────────────

function renderOnboarding(fake) {
  const parts = harness(fake);
  const { default: Screen } = parts.app.load("src/features/onboarding/OnboardingPrivacyScreen.jsx");
  const view = parts.app.render(parts.app.React.createElement(Screen));
  return { ...parts, view };
}

test("onboarding shows the agreed copy with every feature off, and Decline all is one tap", async () => {
  const fake = createFakeSupabase();
  const { view, offered } = renderOnboarding(fake);
  await settle(view);
  view.getByText("Your privacy, your choice");
  view.getByText("Choose which features you'd like to use. You can change your preferences at any time in Settings.");
  assert.deepEqual(switchValues(view), [false, false, false, false]);
  view.getByLabel("Privacy Policy");
  view.getByLabel("Save preferences");

  view.press(view.getByLabel("Decline all"));
  await settle(view);
  assert.deepEqual(fake.state.writes.map(({ key, allowed }) => `${key}:${allowed}`),
    ["chat:false", "summary:false", "photo:false", "measurement:false"]);
  assert.match(view.textOf(view.tree),
    /Your optional privacy settings are turned off\. You can enable them at any time in Profile → Settings → Privacy\./);
  assert.deepEqual(offered, []);
  view.press(view.getByLabel("Continue"));
  await settle(view);
  assert.deepEqual(offered, ["first"]);
});

test("the onboarding copy is short but still names the information used and everyone who receives it", async () => {
  const { app, view } = renderOnboarding(createFakeSupabase());
  await settle(view);
  const { PRIVACY_CHOICES } = app.load("features/privacy/privacyChoices.js");
  const copy = Object.fromEntries(PRIVACY_CHOICES.map((choice) => [choice.key, choice.shortDescription]));
  assert.match(copy.chat, /questions, recent messages and supplement routine .*OpenAI/u);
  assert.match(copy.summary, /adherence and evidence .*OpenAI/u);
  assert.match(copy.photo, /Label photos and text .*Microsoft Azure and OpenAI/u);
  assert.match(copy.measurement, /Totals only, in our Supabase database/u);
  for (const choice of PRIVACY_CHOICES) {
    view.getByText(choice.shortDescription);
    assert.ok(choice.shortDescription.length <= 92, `${choice.key} stays about two lines`);
    assert.ok(choice.description.length > choice.shortDescription.length, "Settings keeps the full wording");
    // The short title is part of the spoken name (Voice Control).
    assert.ok(choice.title.includes(choice.shortTitle ?? choice.title));
  }
  assert.deepEqual(PRIVACY_CHOICES.filter((choice) => choice.premium).map((choice) => choice.key), ["chat", "summary"]);
});

test("Allow all records all four only when tapped, in one action, then continues", async () => {
  const fake = createFakeSupabase();
  const { view, offered } = renderOnboarding(fake);
  await settle(view);
  assert.deepEqual(switchValues(view), [false, false, false, false]);
  assert.deepEqual(fake.state.writes, [], "opening the screen records nothing");
  assert.deepEqual(offered, []);

  view.press(view.getByLabel("Allow all"));
  await settle(view);
  assert.deepEqual(fake.state.writes.map(({ user, key, allowed }) => `${user}:${key}:${allowed}`),
    ["first:chat:true", "first:summary:true", "first:photo:true", "first:measurement:true"]);
  assert.deepEqual(offered, ["first"]);
});

test("Decline all is as easy to tap as Allow all: the same size, enabled, and beside it", async () => {
  const { view } = renderOnboarding(createFakeSupabase());
  await settle(view);
  const size = (label) => {
    const { style, accessibilityRole, disabled } = view.getByLabel(label).props;
    const { height, flexGrow, flexBasis } = Object.assign({}, ...[style({ pressed: false })].flat(Infinity).filter(Boolean));
    return { height, flexGrow, flexBasis, accessibilityRole, disabled };
  };
  assert.deepEqual(size("Decline all"), size("Allow all"));
  assert.ok(size("Decline all").height >= 44);
  assert.equal(size("Decline all").flexBasis, "45%", "a percentage basis, so padding can't make one wider");
  const text = view.textOf(view.tree);
  assert.ok(text.indexOf("Decline all") < text.indexOf("Allow all"));
  assert.ok(text.indexOf("Allow all") < text.indexOf("Save preferences"));
});

test("two quick taps save only the first answer", async () => {
  for (const [first, second, expected] of [["Decline all", "Allow all", false], ["Allow all", "Decline all", true]]) {
    const fake = createFakeSupabase();
    const { view } = renderOnboarding(fake);
    await settle(view);
    const [one, two] = [view.getByLabel(first), view.getByLabel(second)];
    one.props.onPress();
    two.props.onPress();
    await settle(view);
    assert.deepEqual(fake.state.writes.map(({ allowed }) => allowed), Array(4).fill(expected), `${first} then ${second}`);
  }
});

test("if Allow all is only partly saved, Continue with everything off really turns everything off", async () => {
  const fake = createFakeSupabase();
  fake.state.failWrites.add("photo");
  const { view, offered } = renderOnboarding(fake);
  await settle(view);
  view.press(view.getByLabel("Allow all"));
  await settle(view);
  assert.match(view.textOf(view.tree), /couldn't save every choice \(AI-powered label scanning\)/u);
  assert.equal(fake.state.ai.get("first/chat").allowed, true, "part of the save got through");
  assert.deepEqual(offered, []);

  // Still failing: the step doesn't finish while something may be on.
  fake.state.failWrites.add("*");
  view.press(view.getByLabel("Continue with everything off"));
  await settle(view);
  assert.match(view.textOf(view.tree), /couldn't turn everything off yet/u);
  assert.deepEqual(switchValues(view), [false, false, false, false]);
  assert.deepEqual(offered, []);

  fake.state.failWrites.clear();
  view.press(view.getByLabel("Continue with everything off"));
  await settle(view);
  for (const key of ["chat", "summary", "photo"]) assert.equal(fake.state.ai.get(`first/${key}`).allowed, false);
  assert.equal(fake.state.measurement.get("first"), false);
  assert.deepEqual(offered, ["first"]);
});

test("onboarding saves each choice independently", async () => {
  const fake = createFakeSupabase();
  const { view, offered } = renderOnboarding(fake);
  await settle(view);
  view.act(() => view.getByLabel("AI-powered label scanning").props.onValueChange(true));
  assert.deepEqual(fake.state.writes, [], "nothing is recorded until Save preferences");
  view.press(view.getByLabel("Save preferences"));
  await settle(view);
  assert.deepEqual(Object.fromEntries(fake.state.writes.map(({ key, allowed }) => [key, allowed])),
    { chat: false, summary: false, photo: true, measurement: false });
  assert.deepEqual(offered, ["first"]);
});

test("a failed save can be retried or skipped, and skipping records nothing", async () => {
  const fake = createFakeSupabase();
  fake.state.failWrites.add("*");
  const { view, offered } = renderOnboarding(fake);
  await settle(view);
  view.act(() => view.getByLabel("AI Chat").props.onValueChange(true));
  view.press(view.getByLabel("Save preferences"));
  await settle(view);
  view.getByText("We couldn't save your privacy choices. Check your connection and try again.");
  assert.deepEqual(offered, []);

  view.press(view.getByLabel("Continue with everything off"));
  await settle(view);
  assert.deepEqual(offered, ["first"]);
  assert.deepEqual(fake.state.writes, []);
  assert.equal(fake.state.ai.size, 0, "continuing is never consent");

  // Retry succeeds once the connection is back.
  const retry = createFakeSupabase();
  retry.state.failWrites.add("*");
  const second = renderOnboarding(retry);
  await settle(second.view);
  second.view.act(() => second.view.getByLabel("AI Chat").props.onValueChange(true));
  second.view.press(second.view.getByLabel("Save preferences"));
  await settle(second.view);
  retry.state.failWrites.clear();
  second.view.press(second.view.getByLabel("Try again"));
  await settle(second.view);
  assert.equal(retry.state.ai.get("first/chat").allowed, true);
  assert.deepEqual(second.offered, ["first"]);
});

test("an existing account's recorded choices are kept, and undecided ones start off", async () => {
  const fake = createFakeSupabase();
  fake.state.ai.set("first/summary", { policy_version: 1, allowed: true });
  const { view } = renderOnboarding(fake);
  await settle(view);
  assert.deepEqual(switchValues(view), [false, true, false, false]);
});

// ─── Settings → Privacy ──────────────────────────────────────────────────────

function renderPrivacyScreen(fake, account) {
  const parts = harness(fake, {
    "@/features/subscriptions/accountAccessStore": { useAccountAccessStore: (select) => select({ accountId: account.id }) },
    "@/features/me/components/MeSubpageHeader": { MeSubpageHeader: "MeSubpageHeader" },
    "@/components/common/ui": {
      AppButton: ({ label, onPress, disabled, accessibilityHint }) =>
        parts.app.React.createElement("Pressable", { accessibilityRole: "button", accessibilityLabel: label, accessibilityHint, disabled, onPress }),
    },
    "@/components/common/layout/BackdropScreen": {
      BackdropScreen: ({ header, children }) => parts.app.React.createElement(parts.app.React.Fragment, null, header, children),
    },
  });
  const { default: Screen } = parts.app.load("features/privacy/PrivacySettingsScreen.jsx");
  const view = parts.app.render(parts.app.React.createElement(Screen));
  return { ...parts, view };
}

test("each Privacy switch saves straight away, and a failed save puts the switch back", async () => {
  const fake = createFakeSupabase();
  const { view, app } = renderPrivacyScreen(fake, { id: "first" });
  await settle(view);
  assert.deepEqual(switchValues(view), [false, false, false, false]);
  assert.equal(view.getByLabel("Turn off all optional features").props.disabled, true);

  view.act(() => view.getByLabel("Service measurement").props.onValueChange(true));
  await settle(view);
  assert.equal(fake.state.measurement.get("first"), true);
  assert.deepEqual(switchValues(view), [false, false, false, true]);

  fake.state.failWrites.add("chat");
  view.act(() => view.getByLabel("AI Chat").props.onValueChange(true));
  await settle(view);
  assert.equal(view.getByLabel("AI Chat").props.value, false);
  assert.equal(fake.state.ai.has("first/chat"), false);
  assert.match(view.textOf(view.tree), /couldn't save/i);

  const { useAiPermissionChanges } = app.load("features/privacy/aiPermissions.js");
  assert.ok(useAiPermissionChanges.getState().revision >= 1, "Home re-checks its summary after a change");
});

test("Turn off all withdraws everything and leaves the profile and Stack sharing alone", async () => {
  const fake = createFakeSupabase();
  for (const feature of ["chat", "summary", "photo"]) fake.state.ai.set(`first/${feature}`, { policy_version: 1, allowed: true });
  fake.state.measurement.set("first", true);
  const { view } = renderPrivacyScreen(fake, { id: "first" });
  await settle(view);
  assert.deepEqual(switchValues(view), [true, true, true, true]);
  view.press(view.getByLabel("Turn off all optional features"));
  await settle(view);
  assert.deepEqual(switchValues(view), [false, false, false, false]);
  view.getByText("Your optional privacy settings are turned off.");
  assert.deepEqual(new Set(fake.state.writes.map(({ key }) => key)), new Set(["chat", "summary", "photo", "measurement"]));
  // Only the four privacy RPCs are ever called: nothing touches profiles or stacks.
  assert.ok(fake.state.writes.every(({ allowed }) => allowed === false));
});

test("the Privacy screen shows only the signed-in account's choices when accounts switch", async () => {
  const fake = createFakeSupabase({ userId: "first" });
  fake.state.ai.set("first/chat", { policy_version: 1, allowed: true });
  const account = { id: "first" };
  const { view } = renderPrivacyScreen(fake, account);
  await settle(view);
  assert.equal(view.getByLabel("AI Chat").props.value, true);

  account.id = "second";
  fake.state.userId = "second";
  view.rerender();
  await settle(view);
  assert.equal(view.getByLabel("AI Chat").props.value, false);
  view.act(() => view.getByLabel("AI-powered label scanning").props.onValueChange(true));
  await settle(view);
  assert.equal(fake.state.ai.get("second/photo").allowed, true);
  assert.equal(fake.state.ai.has("first/photo"), false);
});

test("the Privacy screen offers Try again when it can't load, and never shows switches it hasn't read", async () => {
  const fake = createFakeSupabase();
  fake.state.failReads = true;
  const { view } = renderPrivacyScreen(fake, { id: "first" });
  await settle(view);
  assert.equal(view.queryByLabel("AI Chat"), null);
  fake.state.failReads = false;
  view.press(view.getByLabel("Try again"));
  await settle(view);
  assert.deepEqual(switchValues(view), [false, false, false, false]);
});

test("changing one switch leaves the other three untouched, before, during and after the save", async () => {
  const fake = createFakeSupabase();
  fake.state.ai.set("first/summary", { policy_version: 1, allowed: true });
  let release;
  const rpc = fake.supabase.rpc;
  fake.supabase.rpc = async (...args) => {
    await new Promise((resolve) => { release = resolve; });
    return rpc(...args);
  };
  const { view } = renderPrivacyScreen(fake, { id: "first" });
  await settle(view);
  const look = (label) => {
    const { value, disabled, trackColor, thumbColor } = view.getByLabel(label).props;
    return { value, disabled, trackColor, thumbColor };
  };
  const others = () => SWITCHES.filter((label) => label !== "AI Chat").map(look);
  const before = others();
  view.act(() => view.getByLabel("AI Chat").props.onValueChange(true));
  assert.equal(view.getByLabel("AI Chat").props.value, true, "moves on the first tap");
  assert.equal(view.getByLabel("AI Chat").props.disabled, false, "and isn't dimmed while saving");
  assert.deepEqual(others(), before);
  await settle(view);
  release();
  await settle(view);
  assert.deepEqual(others(), before);
  assert.equal(fake.state.ai.get("first/chat").allowed, true);
});

test("changes made while one is saving are all saved, and the last tap on a switch wins", async () => {
  const fake = createFakeSupabase();
  const { view } = renderPrivacyScreen(fake, { id: "first" });
  await settle(view);
  const tap = (label, value) => view.act(() => view.getByLabel(label).props.onValueChange(value));
  tap("AI Chat", true);
  tap("Service measurement", true);
  tap("AI Chat", false);
  await settle(view, 12);
  assert.deepEqual(switchValues(view), [false, false, false, true]);
  assert.equal(fake.state.ai.get("first/chat").allowed, false);
  assert.equal(fake.state.measurement.get("first"), true);
});

test("a failed change is explained above the switches", async () => {
  const fake = createFakeSupabase();
  const { view } = renderPrivacyScreen(fake, { id: "first" });
  await settle(view);
  fake.state.failWrites.add("*");
  view.act(() => view.getByLabel("Service measurement").props.onValueChange(true));
  await settle(view);
  const text = view.textOf(view.tree);
  assert.ok(text.indexOf("We couldn't save your privacy choices") >= 0);
  assert.ok(text.indexOf("We couldn't save your privacy choices") < text.indexOf("Ask SUPPRO's assistant"));
  assert.deepEqual(switchValues(view), [false, false, false, false]);
});

// ─── Offline ─────────────────────────────────────────────────────────────────

test("checks a member is waiting on don't sit through silent retries, and the launch check still does", async () => {
  const fake = createFakeSupabase();
  const { app } = harness(fake);
  const { loadPrivacyChoices } = app.load("features/privacy/privacyChoices.js");
  await loadPrivacyChoices("first");
  assert.deepEqual(fake.state.retries, [false, false]);
  await loadPrivacyChoices("first", { retry: true });
  assert.deepEqual(fake.state.retries.slice(2), [true, true]);
  const onboarding = readFileSync(new URL("../../src/lib/onboarding.js", import.meta.url), "utf8");
  assert.match(onboarding, /loadPrivacyChoices\(userId, \{ retry: true \}\)/);
});

test("a connection that never answers is given up on, and earlier consent never stands in for the check", async () => {
  const fake = createFakeSupabase();
  fake.state.ai.set("first/photo", { policy_version: 1, allowed: true });
  const { app } = harness(fake);
  const { ensureAiPermission } = app.load("features/privacy/aiPermissions.js");
  const { loadPrivacyChoices, PRIVACY_CHECK_TIMEOUT_MS } = app.load("features/privacy/privacyChoices.js");
  assert.equal(await ensureAiPermission("first", "photo"), true);
  assert.ok(PRIVACY_CHECK_TIMEOUT_MS <= 6000);

  fake.state.hangReads = true;
  const started = Date.now();
  await assert.rejects(loadPrivacyChoices("first", { timeoutMs: 30 }), /Check your connection/);
  assert.ok(Date.now() - started < 1000);

  fake.state.hangReads = false;
  fake.state.failReads = true;
  await assert.rejects(ensureAiPermission("first", "photo"), /nothing has been sent/);
});

// ─── Turned-off features ─────────────────────────────────────────────────────

test("a turned-off feature sends nothing and offers the Privacy screen without asking again", async () => {
  const fake = createFakeSupabase();
  const { app, pushes } = harness(fake);
  const { ensureAiPermission } = app.load("features/privacy/aiPermissions.js");
  const alerts = app.calls.alerts;

  assert.equal(await ensureAiPermission("first", "chat"), false);
  const [title, body, buttons] = alerts.at(-1);
  assert.equal(title, "AI Chat is turned off");
  assert.equal(body, "AI Chat is currently turned off. You can enable it in your Privacy settings.");
  assert.deepEqual(buttons.map(({ text }) => text), ["Not now", "Open Privacy Settings"]);
  assert.deepEqual(fake.state.writes, [], "the prompt never turns the feature on");
  buttons[1].onPress();
  assert.deepEqual(pushes, ["/privacy-settings"]);

  fake.state.ai.set("first/chat", { policy_version: 1, allowed: true });
  const before = alerts.length;
  assert.equal(await ensureAiPermission("first", "chat"), true);
  assert.equal(alerts.length, before);

  fake.state.failReads = true;
  await assert.rejects(ensureAiPermission("first", "chat"), /privacy settings/);
  assert.equal(alerts.length, before, "offline: no prompt, nothing sent");
});

test("Premium is checked before privacy, and permission is checked before any AI request", () => {
  const chat = readFileSync(new URL("../../app/(modals)/modal/ai-chat.jsx", import.meta.url), "utf8");
  assert.match(chat, /requireSubscriptionAccess\("ai_chat"\)[\s\S]*?ensureAiPermission\(accountId, "chat"\)[\s\S]*?fetch\(/);
  const rescue = readFileSync(new URL("../../app/scanner/photo-rescue.jsx", import.meta.url), "utf8");
  assert.match(rescue, /ensureAiPermission\(accountId, "photo"\)[\s\S]*?enhanceScanWithPhotos\(/);
  const home = readFileSync(new URL("../../app/(tabs)/index.jsx", import.meta.url), "utf8");
  assert.match(home, /loadAiPermissions\(accountId\)[\s\S]*?if \(!enabled\)[\s\S]*?return;[\s\S]*?fetch\(/);
  // The prompt is the only thing a feature shows: no asking to allow in place.
  const permissions = readFileSync(new URL("../../features/privacy/aiPermissions.js", import.meta.url), "utf8");
  assert.doesNotMatch(permissions, /requestAiPermission|AI_PRIVACY_NOTICES/);
});

test("Settings has one Privacy row that opens the Privacy screen", () => {
  const settings = readFileSync(new URL("../../app/(modals)/modal/settings.jsx", import.meta.url), "utf8");
  assert.match(settings, /PRIVACY_SETTINGS_ROUTE/);
  assert.doesNotMatch(settings, /PrivacySettings\b|measurement_preferences|set_ai_permission/);
  const layout = readFileSync(new URL("../../app/_layout.jsx", import.meta.url), "utf8");
  assert.match(layout, /name="privacy-settings"/);
  const choices = readFileSync(new URL("../../features/privacy/privacyChoices.js", import.meta.url), "utf8");
  assert.match(choices, /PRIVACY_SETTINGS_ROUTE = "\/privacy-settings"/);
});

// ─── Nothing turns on by accident ────────────────────────────────────────────

test("a measurement read that fails is an error, and a choice under other wording doesn't count", async () => {
  const fake = createFakeSupabase();
  const { app } = harness(fake);
  const { loadPrivacyChoices } = app.load("features/privacy/privacyChoices.js");
  fake.state.failMeasurementRead = true;
  await assert.rejects(loadPrivacyChoices("first"), /Check your connection/);
  fake.state.failMeasurementRead = false;
  fake.state.measurement.set("first", true);
  fake.state.measurementVersion.set("first", 2);
  assert.equal((await loadPrivacyChoices("first")).recorded.measurement, null);
});

test("onboarding never saves one account's shown choices to another account", async () => {
  const fake = createFakeSupabase({ userId: "first" });
  fake.state.ai.set("first/chat", { policy_version: 1, allowed: true });
  const { view, offered } = renderOnboarding(fake);
  await settle(view);
  assert.equal(view.getByLabel("AI Chat").props.value, true);
  fake.state.userId = "second";
  view.press(view.getByLabel("Save preferences"));
  await settle(view);
  assert.match(view.textOf(view.tree), /different account/);
  assert.deepEqual(fake.state.writes, []);
  assert.deepEqual(switchValues(view), [false, false, false, false]);
  assert.deepEqual(offered, []);
});

test("reinstalling or signing in on a new device starts from the server's choices, never from anything on the device", async () => {
  const fake = createFakeSupabase({ userId: "first" });
  const { view } = renderOnboarding(fake);
  await settle(view);
  assert.deepEqual(switchValues(view), [false, false, false, false], "no saved choice: every feature off");
  const { app } = harness(fake);
  const { loadAiPermissions } = app.load("features/privacy/aiPermissions.js");
  assert.deepEqual([...await loadAiPermissions("first")], []);
});

// ─── Label photos: the privacy check comes before the camera ─────────────────

test("checking before the camera: allowed members see nothing, others get the prompt, offline gets an error", async () => {
  const fake = createFakeSupabase();
  const { app, pushes } = harness(fake);
  const { confirmAiPermissionBeforeStart } = app.load("features/privacy/aiPermissions.js");
  const alerts = app.calls.alerts;

  assert.equal(await confirmAiPermissionBeforeStart("first", "photo"), false);
  assert.equal(alerts.at(-1)[0], "AI-powered label scanning is turned off");
  assert.equal(alerts.at(-1)[1], "AI-powered label scanning is currently turned off. You can enable it in your Privacy settings.");
  assert.deepEqual(alerts.at(-1)[2].map(({ text }) => text), ["Not now", "Open Privacy Settings"]);
  alerts.at(-1)[2][1].onPress();
  assert.deepEqual(pushes, ["/privacy-settings"]);

  fake.state.ai.set("first/photo", { policy_version: 1, allowed: true });
  const before = alerts.length;
  assert.equal(await confirmAiPermissionBeforeStart("first", "photo"), true);
  assert.equal(alerts.length, before, "no extra prompt for a member who has allowed it");

  // Two quick taps: one check.
  const [one, two] = await Promise.all([
    confirmAiPermissionBeforeStart("first", "photo"),
    confirmAiPermissionBeforeStart("first", "photo"),
  ]);
  assert.deepEqual([one, two], [true, false]);

  fake.state.failReads = true;
  assert.equal(await confirmAiPermissionBeforeStart("first", "photo"), false);
  assert.equal(alerts.at(-1)[0], "Couldn't check your privacy settings");
  assert.equal(await confirmAiPermissionBeforeStart(null, "photo"), false);
  assert.deepEqual(fake.state.writes, [], "checking never records a choice");
});

test("both photo entry points check the photo choice before opening the camera, after the existing Premium and allowance checks", () => {
  const sources = {
    scanner: readFileSync(new URL("../../app/scanner/index.jsx", import.meta.url), "utf8"),
    product: readFileSync(new URL("../../app/(modals)/modal/supplement-info.jsx", import.meta.url), "utf8"),
  };
  const handlers = {
    scanner: /const handleTakePictures = async \(\) => \{[\s\S]*?\n {2}\};/,
    product: /const handleImproveScanWithPhotos = async \(\) => \{[\s\S]*?\n {2}\};/,
  };
  for (const [name, source] of Object.entries(sources)) {
    const body = source.match(handlers[name])?.[0];
    assert.ok(body, `${name} handler found`);
    assert.match(body,
      /requireSubscriptionAccess\("photo_rescue"\)[\s\S]*?Alert\.alert\(productAddition\.title[\s\S]*?confirmAiPermissionBeforeStart\(accountId, "photo"[,)][\s\S]*?pathname: "\/photo-rescue"/,
      `${name}: Premium → allowance → privacy → camera`);
    assert.doesNotMatch(body, /\b(consume|reserve|charge|begin|resolve)\w*\(/i, `${name}: declining uses no allowance`);
  }
  // The barcode camera itself never checks an AI choice.
  assert.equal((sources.scanner.match(/confirmAiPermissionBeforeStart\(/g) ?? []).length, 1);
});

function renderPhotoScreen(fake) {
  const scannerState = {
    scanSessionId: 7, photoRescueStatus: "idle", photoRescueError: null, recovery: null,
    enhanceScanWithPhotos: async () => { throw new Error("must not submit"); },
    resetPhotoRescueState: () => {},
  };
  const useScannerStore = (select) => select(scannerState);
  useScannerStore.getState = () => scannerState;
  const cameraRequests = [];
  const parts = harness(fake, {
    "@/features/subscriptions/accountAccessStore": {
      useAccountAccessStore: Object.assign((select) => select({ accountId: fake.state.userId }), {
        getState: () => ({ accountId: fake.state.userId }),
      }),
    },
    "@/features/scanner/store": { useScannerStore },
    "@/features/subscriptions/useSubscriptionAccess": {
      useSubscriptionAccess: () => ({
        openSubscriptionPaywall() {}, requireMeteredAccess: () => true, requireSubscriptionAccess: () => true,
      }),
    },
    "expo-camera": {
      CameraView: "CameraView",
      useCameraPermissions: () => [{ granted: true, status: "granted", canAskAgain: true }, async () => { cameraRequests.push(1); }],
    },
    "expo-router": {
      router: { push: (href) => parts.pushes.push(href), back() {}, replace() {}, canGoBack: () => true },
      useLocalSearchParams: () => ({ entry: "scanner_not_found", scanSessionId: "7" }),
    },
  });
  const { ScannerPhotoRescueScreen } = parts.app.load("app/scanner/photo-rescue.jsx");
  const view = parts.app.render(parts.app.React.createElement(ScannerPhotoRescueScreen));
  return { ...parts, view, cameraRequests };
}

test("the photo screen shows the camera only once the photo choice is on", async () => {
  const fake = createFakeSupabase();
  const { view, pushes, cameraRequests, app } = renderPhotoScreen(fake);
  assert.equal(view.findAllByType("CameraView").length, 0, "no camera while checking");
  await settle(view);
  assert.equal(view.findAllByType("CameraView").length, 0);
  view.getByText("AI-powered label scanning is turned off");
  view.getByText("AI-powered label scanning is currently turned off. You can enable it in your Privacy settings.");
  view.getByLabel("Not now");
  view.press(view.getByLabel("Open Privacy Settings"));
  assert.deepEqual(pushes, ["/privacy-settings"]);
  assert.deepEqual(cameraRequests, [], "the phone's camera permission isn't requested either");

  // Turned on in Privacy settings (which bumps the privacy revision): the
  // screen checks again and opens the camera.
  const { setAiPermission } = app.load("features/privacy/aiPermissions.js");
  await setAiPermission("first", "photo", true);
  view.rerender();
  await settle(view);
  assert.equal(view.findAllByType("CameraView").length, 1);
});

test("the photo screen opens the camera straight away for a member who allowed it, and says so when it can't check", async () => {
  const allowed = createFakeSupabase();
  allowed.state.ai.set("first/photo", { policy_version: 1, allowed: true });
  const first = renderPhotoScreen(allowed);
  await settle(first.view);
  assert.equal(first.view.findAllByType("CameraView").length, 1);
  assert.equal(first.app.calls.alerts.length, 0, "no prompt");

  const offline = createFakeSupabase();
  offline.state.failReads = true;
  const second = renderPhotoScreen(offline);
  await settle(second.view);
  assert.equal(second.view.findAllByType("CameraView").length, 0);
  second.view.getByText("Couldn't check your privacy settings");
  offline.state.failReads = false;
  offline.state.ai.set("first/photo", { policy_version: 1, allowed: true });
  second.view.press(second.view.getByLabel("Try again"));
  await settle(second.view);
  assert.equal(second.view.findAllByType("CameraView").length, 1);
});

