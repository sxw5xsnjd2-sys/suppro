// The profile screens in onboarding (age, username, photo, and name when it's
// missing). The real screens are rendered with a fake Supabase that records
// every request and enforces the same rules as the database.
import assert from "node:assert/strict";
import test from "node:test";
import { createComponentHarness } from "./componentHarness.mjs";

const A = "account-a";
const B = "account-b";
const draftKey = (id) => `suppro.onboarding.profileDraft.v1:account:${id}`;

function createServer() {
  const server = {
    userId: A,
    profiles: new Map([[A, { name: "Sam", age: null }]]),
    usernames: new Map(), // user -> username
    taken: new Set(["taken_name"]),
    writes: [],
    checks: [],
    checkReply: null, // (username) => Promise of { data, error }
    offline: false,
    loseClaimReply: false,
    failReads: false,
  };
  const offline = { data: null, error: { code: "", message: "TypeError: Network request failed" } };
  const single = (run) => {
    const query = { select: () => query, eq: () => query, single: run, maybeSingle: run };
    return query;
  };
  server.supabase = {
    auth: {
      getSession: async () => ({
        data: { session: server.userId ? { user: { id: server.userId, is_anonymous: false } } : null },
        error: null,
      }),
    },
    from(table) {
      return {
        select: () => single(async () => {
          if (server.failReads) return offline;
          if (table === "profiles") return { data: server.profiles.get(server.userId) ?? null, error: null };
          if (table === "stacks") return { data: null, error: null };
          const username = server.usernames.get(server.userId);
          return { data: username ? { user_id: server.userId, username } : null, error: null };
        }),
        async upsert({ id, ...patch }) {
          assert.equal(table, "profiles");
          if (server.offline) return { error: offline.error };
          if (id !== server.userId) return { error: { code: "42501", message: "row-level security" } };
          server.writes.push({ table, id, ...patch });
          server.profiles.set(id, { ...server.profiles.get(id), ...patch });
          return { error: null };
        },
        insert: (row) => single(async () => {
          assert.equal(table, "public_profiles");
          if (server.offline) return offline;
          if (server.usernames.has(row.user_id) || server.taken.has(row.username)) {
            return { data: null, error: { code: "23505" } };
          }
          server.writes.push({ table, ...row });
          server.usernames.set(row.user_id, row.username);
          return server.loseClaimReply ? offline : { data: row, error: null };
        }),
      };
    },
    async rpc(name, { p_username: username }) {
      assert.equal(name, "is_username_available");
      server.checks.push(username);
      if (server.checkReply) return server.checkReply(username);
      return server.offline ? offline : { data: !server.taken.has(username), error: null };
    },
  };
  return server;
}

async function settle(view, rounds = 10) {
  for (let i = 0; i < rounds; i += 1) {
    await new Promise((resolve) => setImmediate(resolve));
    view.rerender();
  }
}

// Opens the screen. Passing the storage of an earlier one is reopening the app.
async function open(t, server, { storage = {}, picked = { uri: "file:///me.jpg", base64: "abc" }, pickError = null } = {}) {
  if (!t.usesMockTimers) {
    t.mock.timers.enable({ apis: ["setTimeout"] });
    t.usesMockTimers = true;
  }
  const calls = { gate: 0, uploads: [], applied: [], pickErrors: [], backHandlers: [] };
  const app = createComponentHarness({
    stubs: {
      "@src/lib/supabase": { supabase: server.supabase },
      "@src/lib/authState": {
        hasNonAnonymousUser: (user) => Boolean(user?.id) && !user.is_anonymous,
        hasNonAnonymousSession: (session) => Boolean(session?.user?.id),
        canEnterAuthenticatedApp: () => true,
      },
      "@src/lib/account": {
        getUserDisplayName: ({ profileName }) => profileName ?? "",
        signOutAndClearLocalState: async () => {},
      },
      "@/features/stacks/publicStack": { applyPublicProfile: (profile) => calls.applied.push(profile) },
      "@/features/stacks/ownProfilePhoto": {
        showProfilePhotoPickError: (error) => calls.pickErrors.push(error),
        uploadAndShowOwnProfilePhoto: async (id, base64) => { calls.uploads.push({ id, base64 }); },
      },
      "@/features/stacks/profilePhotoPicker": {
        preloadProfilePhotoPicker() {},
        pickProfilePhoto: async () => {
          if (pickError) throw pickError;
          return picked;
        },
      },
    },
  });
  for (const [key, value] of Object.entries(storage)) await app.asyncStorage.setItem(key, value);
  app.load("src/lib/onboarding.js").subscribeOnboardingGateChange(() => { calls.gate += 1; });
  const { default: Screen } = app.load("src/features/onboarding/OnboardingProfileScreen.jsx");
  const { AGE_ROW_HEIGHT } = app.load("src/features/onboarding/profile/AgeWheel.jsx");
  const view = app.render(app.React.createElement(Screen));
  await settle(view);

  const ui = {
    view, calls, app,
    text: () => view.textOf(view.tree),
    title: () => view.textOf(view.findAll((node) => node.type === "Text" && node.props.accessibilityRole === "header")[0]),
    storage: () => Object.fromEntries(app.asyncStorage.items),
    draft: (id = A) => JSON.parse(app.asyncStorage.items.get(draftKey(id)) ?? "null"),
    async tap(label) {
      view.press(view.getByLabel(label));
      await settle(view);
    },
    isDisabled: (label) => Boolean(view.getByLabel(label).props.disabled),
    wheel: () => view.findAllByType("ScrollView").find((node) => node.props.snapToInterval),
    scrollEvent: (age) => ({ nativeEvent: { contentOffset: { x: 0, y: age === null ? 0 : (age - 17) * AGE_ROW_HEIGHT } } }),
    async spinTo(age) {
      const wheel = ui.wheel();
      view.act(() => wheel.props.onScrollBeginDrag());
      view.act(() => wheel.props.onScrollEndDrag(ui.scrollEvent(age)));
      view.act(() => wheel.props.onMomentumScrollBegin());
      view.act(() => wheel.props.onMomentumScrollEnd(ui.scrollEvent(age)));
      await settle(view);
    },
    async type(label, text) {
      view.act(() => view.getByLabel(label).props.onChangeText(text));
      await settle(view);
    },
    async wait(ms) {
      t.mock.timers.tick(ms);
      await settle(view);
    },
    hasTick: () => view.findAll((node) => node.props.name === "checkmark-circle").length > 0,
  };
  return ui;
}

async function reachUsername(ui, age = 34) {
  await ui.spinTo(age);
  await ui.tap("Continue");
  assert.equal(ui.title(), "Choose a username");
}

async function reachPhoto(ui, username = "sam_zinc") {
  await reachUsername(ui);
  await ui.type("Username", username);
  await ui.wait(500);
  await ui.tap("Continue");
  assert.equal(ui.title(), "Add a profile photo");
}

// ─── The sequence ─────────────────────────────────────────────────────────────

test("age, username and photo are separate screens, and everything is saved once at the end", async (t) => {
  const server = createServer();
  const ui = await open(t, server);
  assert.equal(ui.title(), "How old are you?");
  assert.equal(ui.view.queryByLabel("Username"), null);
  assert.equal(ui.view.queryByLabel("Go back"), null);

  await reachUsername(ui);
  assert.equal(ui.view.queryByLabel("Age"), null);
  await ui.type("Username", "@Sam_Zinc");
  await ui.wait(500);
  await ui.tap("Continue");
  assert.equal(ui.title(), "Add a profile photo");
  ui.view.getByText("Help others recognise you on SUPPRO.");
  // The account still counts as incomplete: the gate can't move on early.
  assert.deepEqual(server.writes, []);
  assert.equal(ui.calls.gate, 0);

  await ui.tap("Skip for now");
  assert.deepEqual(server.writes, [
    { table: "profiles", id: A, age: 34 },
    // Only the username: visibility keeps its private default.
    { table: "public_profiles", user_id: A, username: "sam_zinc" },
  ]);
  assert.equal(ui.calls.gate, 1);
  assert.deepEqual(ui.calls.uploads, []);
  assert.equal(ui.draft(), null);
});

test("only missing details are asked for", async (t) => {
  const named = createServer();
  named.profiles.set(A, { name: null, age: null });
  const first = await open(t, named);
  assert.equal(first.title(), "What's your name?");
  assert.equal(first.isDisabled("Continue"), true);
  await first.type("Name", "   ");
  assert.equal(first.isDisabled("Continue"), true);
  await first.type("Name", " Sam ");
  await first.tap("Continue");
  await reachPhotoFromAge(first);
  await first.tap("Skip for now");
  assert.deepEqual(named.writes[0], { table: "profiles", id: A, name: "Sam", age: 34 });

  // A member with everything but a username, as existing accounts may be:
  // their profile row isn't written again.
  const existing = createServer();
  existing.profiles.set(A, { name: "Sam", age: 40 });
  const second = await open(t, existing);
  assert.equal(second.title(), "Choose a username");
  assert.equal(second.view.queryByLabel("Go back"), null);
  await second.type("Username", "sam_zinc");
  await second.wait(500);
  await second.tap("Continue");
  await second.tap("Skip for now");
  assert.deepEqual(existing.writes, [{ table: "public_profiles", user_id: A, username: "sam_zinc" }]);

  // Only the age: no username or photo screen, and it saves straight away.
  const ageOnly = createServer();
  ageOnly.usernames.set(A, "sam_zinc");
  const third = await open(t, ageOnly);
  await third.spinTo(52);
  await third.tap("Continue");
  assert.deepEqual(ageOnly.writes, [{ table: "profiles", id: A, age: 52 }]);
  assert.equal(third.calls.gate, 1);
});

async function reachPhotoFromAge(ui) {
  assert.equal(ui.title(), "How old are you?");
  await reachPhoto(ui);
}

test("a finished profile is never asked again", async (t) => {
  const server = createServer();
  server.profiles.set(A, { name: "Sam", age: 34 });
  server.usernames.set(A, "sam_zinc");
  const ui = await open(t, server);
  assert.equal(ui.calls.gate, 1);
  assert.equal(ui.view.queryByLabel("Continue"), null);
  assert.deepEqual(server.writes, []);
});

// ─── Age ──────────────────────────────────────────────────────────────────────

test("no age is chosen until the member chooses one", async (t) => {
  const server = createServer();
  const ui = await open(t, server);
  assert.equal(ui.view.getByLabel("Age").props.accessibilityValue.text, "Not chosen");
  assert.equal(ui.isDisabled("Continue"), true);
  assert.equal(ui.draft()?.age ?? null, null);

  await ui.spinTo(27);
  assert.equal(ui.view.getByLabel("Age").props.accessibilityValue.text, "27");
  assert.equal(ui.isDisabled("Continue"), false);
  // Back to the blank row: nothing is chosen again.
  await ui.spinTo(null);
  assert.equal(ui.isDisabled("Continue"), true);
});

test("the wheel offers exactly 18 to 120, and says SUPPRO is for adults", async (t) => {
  const ui = await open(t, createServer());
  const rows = ui.view.findAll((node) => node.type === "Text" && /^\d+$/u.test(ui.view.textOf(node)), ui.wheel())
    .map((node) => Number(ui.view.textOf(node)));
  assert.equal(rows[0], 18);
  assert.equal(rows.at(-1), 120);
  assert.equal(rows.length, 103);
  ui.view.getByText("SUPPRO is for adults aged 18 and over.");
});

test("Continue while the wheel is still turning stops it instead of saving a passing number", async (t) => {
  const ui = await open(t, createServer());
  await ui.spinTo(30);
  const wheel = ui.wheel();
  ui.view.act(() => wheel.props.onScrollBeginDrag());
  await ui.tap("Continue");
  assert.equal(ui.title(), "How old are you?");
  await ui.tap("Continue");
  assert.equal(ui.title(), "Choose a username");
});

test("a slow drag with no fling, a tapped row and VoiceOver all choose an age", async (t) => {
  const ui = await open(t, createServer());
  const value = () => ui.view.getByLabel("Age").props.accessibilityValue.text;
  ui.view.act(() => ui.wheel().props.onScrollBeginDrag());
  ui.view.act(() => ui.wheel().props.onScrollEndDrag(ui.scrollEvent(22)));
  await ui.wait(100);
  assert.equal(value(), "22");

  const row = ui.view.findAll((node) => node.type === "Pressable" && ui.view.textOf(node) === "24", ui.wheel())[0];
  ui.view.press(row);
  assert.equal(value(), "24");

  const adjust = (actionName) => ui.view.act(() =>
    ui.view.getByLabel("Age").props.onAccessibilityAction({ nativeEvent: { actionName } }));
  adjust("increment");
  assert.equal(value(), "25");
  adjust("decrement");
  adjust("decrement");
  assert.equal(value(), "23");
});

// ─── Username ─────────────────────────────────────────────────────────────────

test("the server is asked once per pause in typing, and the tick shows only for a confirmed name", async (t) => {
  const server = createServer();
  const ui = await open(t, server);
  await reachUsername(ui);
  for (const text of ["s", "sa", "sam", "sam_", "sam_z"]) {
    await ui.type("Username", text);
    await ui.wait(200);
  }
  assert.deepEqual(server.checks, []);
  assert.equal(ui.hasTick(), false);
  await ui.wait(500);
  assert.deepEqual(server.checks, ["sam_z"]);
  assert.equal(ui.hasTick(), true);
  assert.match(ui.text(), /@sam_z is available\./u);

  // A name already answered isn't asked about again, including on Continue.
  await ui.type("Username", "sam_zi");
  await ui.type("Username", "sam_z");
  await ui.wait(500);
  await ui.tap("Continue");
  assert.deepEqual(server.checks, ["sam_z"]);
  assert.equal(ui.title(), "Add a profile photo");
});

test("invalid usernames get a friendly message, no request and no way forward", async (t) => {
  const server = createServer();
  const ui = await open(t, server);
  await reachUsername(ui);
  for (const [text, message] of [
    ["", /Letters, numbers and underscores\./u],
    ["sa", /Keep going, at least 3 characters\./u],
    ["sam.b", /Use only lowercase letters, numbers and underscores\./u],
    ["admin", /That username isn't available\./u],
    ["my_suppro", /That username isn't available\./u],
  ]) {
    await ui.type("Username", text);
    await ui.wait(500);
    assert.match(ui.text(), message);
    assert.equal(ui.isDisabled("Continue"), true, text);
    assert.equal(ui.hasTick(), false);
    // Nor with the keyboard's own button.
    ui.view.act(() => ui.view.getByLabel("Username").props.onSubmitEditing());
    await settle(ui.view);
    assert.equal(ui.title(), "Choose a username");
  }
  assert.deepEqual(server.checks, []);
});

test("a taken username is explained and can't be continued with", async (t) => {
  const ui = await open(t, createServer());
  await reachUsername(ui);
  await ui.type("Username", "taken_name");
  await ui.wait(500);
  assert.match(ui.text(), /@taken_name isn't available\. Try another\./u);
  assert.equal(ui.hasTick(), false);
  assert.equal(ui.isDisabled("Continue"), true);
});

test("a slow answer for an earlier name is never shown against the current one", async (t) => {
  const server = createServer();
  const replies = new Map();
  server.checkReply = (name) => new Promise((resolve) => replies.set(name, (data) => resolve({ data, error: null })));
  const ui = await open(t, server);
  await reachUsername(ui);
  await ui.type("Username", "first_name");
  await ui.wait(500);
  await ui.type("Username", "second_name");
  await ui.wait(500);
  replies.get("second_name")(false);
  await settle(ui.view);
  replies.get("first_name")(true);
  await settle(ui.view);
  assert.equal(ui.hasTick(), false);
  assert.match(ui.text(), /@second_name isn't available/u);
});

test("Continue waits for a check on its way, and a double tap moves on once", async (t) => {
  const server = createServer();
  let reply;
  server.checkReply = () => new Promise((resolve) => { reply = (data) => resolve({ data, error: null }); });
  const ui = await open(t, server);
  await reachUsername(ui);
  await ui.type("Username", "taken_name");
  await ui.tap("Continue"); // before the pause in typing is over
  await ui.tap("Continue");
  assert.deepEqual(server.checks, ["taken_name"]);
  assert.equal(ui.title(), "Choose a username");
  reply(false);
  await settle(ui.view);
  assert.equal(ui.title(), "Choose a username");
  assert.match(ui.text(), /isn't available/u);
});

test("without the check on the server, or past its limit, there is no tick and the claim decides", async (t) => {
  for (const reply of [{ data: null, error: { code: "PGRST202" } }, { data: null, error: null }]) {
    const server = createServer();
    server.checkReply = async () => reply;
    const ui = await open(t, server);
    await reachPhoto(ui, "taken_name");
    assert.equal(ui.hasTick(), false);
    // The missing function is found out once, not on every pause in typing.
    if (reply.error) assert.equal(server.checks.length, 1);
    await ui.tap("Skip for now");
    assert.equal(ui.title(), "Choose a username");
    assert.match(ui.text(), /@taken_name isn't available/u);
    assert.equal(ui.calls.gate, 0);
  }
});

// ─── Photo ────────────────────────────────────────────────────────────────────

test("a photo can be chosen, replaced, removed, or skipped", async (t) => {
  const server = createServer();
  const ui = await open(t, server);
  await reachPhoto(ui);
  ui.view.getByLabel("Skip for now");
  await ui.tap("Add photo");
  ui.view.getByLabel("Change profile photo");
  assert.equal(ui.view.queryByLabel("Skip for now"), null);
  await ui.tap("Change");
  await ui.tap("Remove");
  ui.view.getByLabel("Choose a profile photo");
  ui.view.getByLabel("Skip for now");
  await ui.tap("Choose a profile photo");
  await ui.tap("Continue");
  assert.deepEqual(ui.calls.uploads, [{ id: A, base64: "abc" }]);
  assert.equal(ui.calls.gate, 1);
});

test("a photo that can't be used is explained and doesn't block finishing", async (t) => {
  const ui = await open(t, createServer(), { pickError: new Error("unsupported") });
  await reachPhoto(ui);
  await ui.tap("Add photo");
  assert.equal(ui.calls.pickErrors.length, 1);
  await ui.tap("Skip for now");
  assert.equal(ui.calls.gate, 1);
});

// ─── Going back, closing the app, failures ────────────────────────────────────

test("going back keeps every answer, and a changed answer is the one saved", async (t) => {
  const server = createServer();
  const ui = await open(t, server);
  await reachPhoto(ui);
  await ui.tap("Add photo");
  await ui.tap("Go back");
  assert.equal(ui.view.getByLabel("Username").props.value, "sam_zinc");
  await ui.tap("Go back");
  assert.equal(ui.view.getByLabel("Age").props.accessibilityValue.text, "34");
  await ui.spinTo(35);
  await ui.tap("Continue");
  await ui.type("Username", "sam_iron");
  await ui.wait(500);
  await ui.tap("Continue");
  ui.view.getByLabel("Change profile photo");
  await ui.tap("Continue");
  assert.deepEqual(server.writes, [
    { table: "profiles", id: A, age: 35 },
    { table: "public_profiles", user_id: A, username: "sam_iron" },
  ]);
});

test("closing the app returns to the same screen with the same answers", async (t) => {
  const server = createServer();
  const before = await open(t, server);
  await reachUsername(before, 41);
  await before.type("Username", "sam_zinc");

  const after = await open(t, server, { storage: before.storage() });
  assert.equal(after.title(), "Choose a username");
  assert.equal(after.view.getByLabel("Username").props.value, "sam_zinc");
  await after.wait(500);
  await after.tap("Continue");

  const onPhoto = await open(t, server, { storage: after.storage() });
  assert.equal(onPhoto.title(), "Add a profile photo");
  await onPhoto.tap("Skip for now");
  assert.deepEqual(server.writes[0], { table: "profiles", id: A, age: 41 });
});

test("a saved step never skips a required answer, and unusable saved answers are ignored", async (t) => {
  for (const [draft, title] of [
    [{ step: "photo" }, "How old are you?"],
    [{ step: "photo", age: 12, username: "sam_zinc" }, "How old are you?"],
    [{ step: "photo", age: 34, username: "x" }, "Choose a username"],
    [{ step: "nonsense", age: "34", username: 7 }, "How old are you?"],
  ]) {
    const ui = await open(t, createServer(), { storage: { [draftKey(A)]: JSON.stringify(draft) } });
    assert.equal(ui.title(), title, JSON.stringify(draft));
  }
});

test("one account's unsaved answers are never shown to another", async (t) => {
  const server = createServer();
  const first = await open(t, server);
  await reachUsername(first, 41);
  server.userId = B;
  server.profiles.set(B, { name: "Alex", age: null });
  const second = await open(t, server, { storage: first.storage() });
  assert.equal(second.title(), "How old are you?");
  assert.equal(second.view.getByLabel("Age").props.accessibilityValue.text, "Not chosen");
});

test("if the account changes before saving, nothing is written to either account", async (t) => {
  const server = createServer();
  const ui = await open(t, server);
  await reachPhoto(ui);
  server.userId = B;
  await ui.tap("Skip for now");
  assert.deepEqual(server.writes, []);
  assert.equal(ui.calls.gate, 0);
});

test("a failed save keeps everything, and trying again writes nothing twice", async (t) => {
  const server = createServer();
  const ui = await open(t, server);
  await reachPhoto(ui);
  server.offline = true;
  await ui.tap("Skip for now");
  assert.match(ui.text(), /We couldn't save your profile\. Check your connection and try again\./u);
  assert.equal(ui.title(), "Add a profile photo");
  assert.equal(ui.calls.gate, 0);
  assert.equal(ui.draft().age, 34);

  server.offline = false;
  // The username is taken in the meantime, after the age has been saved.
  server.taken.add("sam_zinc");
  await ui.tap("Skip for now");
  assert.equal(ui.title(), "Choose a username");
  assert.match(ui.text(), /@sam_zinc isn't available/u);
  await ui.type("Username", "sam_iron");
  await ui.wait(500);
  await ui.tap("Continue");
  await ui.tap("Skip for now");
  assert.deepEqual(server.writes, [
    { table: "profiles", id: A, age: 34 },
    { table: "public_profiles", user_id: A, username: "sam_iron" },
  ]);
  assert.equal(ui.calls.gate, 1);
});

test("a claim that got through but whose reply was lost is recognised on the next try", async (t) => {
  const server = createServer();
  const ui = await open(t, server);
  await reachPhoto(ui);
  server.loseClaimReply = true;
  await ui.tap("Skip for now");
  assert.match(ui.text(), /We couldn't save your profile/u);
  server.loseClaimReply = false;
  await ui.tap("Skip for now");
  assert.equal(server.writes.filter(({ table }) => table === "public_profiles").length, 1);
  assert.equal(ui.calls.applied[0].username, "sam_zinc");
  assert.equal(ui.calls.gate, 1);
});

test("two quick taps save once", async (t) => {
  const server = createServer();
  const ui = await open(t, server);
  await reachPhoto(ui);
  await ui.tap("Add photo");
  const button = ui.view.getByLabel("Continue");
  ui.view.press(button);
  button.props.onPress({ nativeEvent: {} });
  await settle(ui.view);
  assert.equal(server.writes.length, 2);
  assert.equal(ui.calls.uploads.length, 1);
});

test("a profile that can't be loaded offers Try again", async (t) => {
  const server = createServer();
  server.failReads = true;
  const ui = await open(t, server);
  ui.view.getByText("We couldn't load your profile");
  ui.view.getByLabel("Sign out");
  server.failReads = false;
  await ui.tap("Try again");
  assert.equal(ui.title(), "How old are you?");
});
