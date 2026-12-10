import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

function loadModule(relativePath, dependencies, exportNames) {
  const source = readFileSync(
    new URL(`../../${relativePath}`, import.meta.url),
    "utf8"
  );
  const transformed = source
    .replace(/^import[\s\S]*?from\s+"[^"]+";\n/gm, "")
    .replace(/^export (const|function|async function) /gm, "$1 ");
  const names = Object.keys(dependencies);
  const factory = new Function(
    ...names,
    `${transformed}\nreturn { ${exportNames.join(", ")} };`
  );
  return factory(...names.map((name) => dependencies[name]));
}

const catalog = loadModule("features/supplements/catalog.js", {}, [
  "CATALOG_TYPES",
  "getCatalogType",
  "SUPPLEMENT_PRODUCT_PREFIX",
]);
const { isCustomTrackedSupplement } = loadModule(
  "features/supplements/isCustomTrackedSupplement.js",
  {},
  ["isCustomTrackedSupplement"]
);
const policy = loadModule(
  "features/stacks/stackPolicy.js",
  { ...catalog, isCustomTrackedSupplement },
  [
    "buildPublicStackInput",
    "getPublicStackSignature",
    "isPublicVisibility",
    "isStackPublishBlockedError",
  ]
);
const { createPublicStackSyncController } = loadModule(
  "features/stacks/publicStackSyncController.js",
  {
    getPublicStackSignature: policy.getPublicStackSignature,
    isPublicVisibility: policy.isPublicVisibility,
    isStackPublishBlockedError: policy.isStackPublishBlockedError,
  },
  ["createPublicStackSyncController"]
);

const silentLogger = { error() {}, warn() {} };

function profile(accountId, overrides = {}) {
  return {
    user_id: accountId,
    username: `user_${accountId}`,
    profile_visibility: "public",
    stack_visibility: "public",
    ...overrides,
  };
}

function supplement(overrides = {}) {
  return {
    id: "1",
    name: "Vitamin D3",
    catalogId: "aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee",
    catalogType: "active_ingredient",
    dose: "2000 IU",
    time: "08:00",
    startDate: "2026-01-01",
    endDate: null,
    ...overrides,
  };
}

function createHarness({ profiles = {}, supplements = [supplement()] } = {}) {
  const store = {
    storeKey: "supplement-store:account:a",
    hydrated: true,
    supplements,
  };
  const server = { profiles: { ...profiles }, published: [], fetches: [] };
  const api = {
    publishError: null,
    async fetchOwnPublicStackState(accountId) {
      server.fetches.push(accountId);
      return { profile: server.profiles[accountId] ?? null, stackUpdatedAt: null };
    },
    async publishStack(accountId, items) {
      if (api.publishError) throw api.publishError;
      server.published.push({ accountId, items });
      return { updatedAt: `published-${server.published.length}` };
    },
  };
  const controller = createPublicStackSyncController({
    api,
    getSupplementSnapshot: () => ({ ...store }),
    getExpectedSupplementStoreKey: (accountId) =>
      `supplement-store:account:${accountId}`,
    buildStackInput: policy.buildPublicStackInput,
    getToday: () => "2026-11-14",
    logger: silentLogger,
  });
  return { api, controller, server, store };
}

test("a private Stack is never uploaded", async () => {
  const { controller, server } = createHarness({
    profiles: { a: profile("a", { stack_visibility: "private" }) },
  });

  await controller.setAccount("a");
  assert.equal((await controller.requestSync()).status, "skipped");
  assert.equal(controller.getState().profileStatus, "ready");
  assert.deepEqual(server.published, []);
});

test("users without a public profile never upload", async () => {
  const { controller, server } = createHarness();

  await controller.setAccount("a");
  assert.equal(controller.getState().profile, null);
  assert.equal((await controller.requestSync()).status, "skipped");
  assert.deepEqual(server.published, []);
});

test("sign-in publishes the minimal public payload once, then only on changes", async () => {
  const { controller, server, store } = createHarness({
    profiles: { a: profile("a") },
  });

  await controller.setAccount("a");
  assert.deepEqual(server.published, [
    {
      accountId: "a",
      items: [
        {
          type: "active_ingredient",
          id: "aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee",
          name: "Vitamin D3",
        },
      ],
    },
  ]);
  assert.equal(controller.getState().syncStatus, "synced");
  assert.equal(controller.getState().stackUpdatedAt, "published-1");

  // Dose and timing edits do not change the public Stack.
  store.supplements = [supplement({ dose: "4000 IU", time: "21:00" })];
  assert.equal((await controller.requestSync()).status, "unchanged");

  store.supplements = [
    supplement(),
    supplement({ id: "2", name: "Tea", catalogId: "custom:1", catalogType: "custom" }),
  ];
  assert.equal((await controller.requestSync()).status, "published");
  assert.equal(server.published.length, 2);
  assert.equal(server.published[1].items.length, 2);

  assert.equal((await controller.requestSync({ force: true })).status, "published");
  assert.equal(server.published.length, 3);
});

test("app reopening re-reads privacy settings before syncing", async () => {
  const { controller, server } = createHarness({
    profiles: { a: profile("a") },
  });

  await controller.setAccount("a");
  server.profiles.a = profile("a", { stack_visibility: "private" });
  await controller.refresh();

  assert.equal(controller.getState().profile.stack_visibility, "private");
  assert.equal(server.fetches.length, 2);
  assert.equal(server.published.length, 1);
});

test("a Tracker from another account (or still hydrating) is never published", async () => {
  const { controller, server, store } = createHarness({
    profiles: { b: profile("b") },
  });

  // The store is still scoped to account a while b signs in.
  await controller.setAccount("b");
  assert.deepEqual(server.published, []);
  assert.equal((await controller.requestSync()).status, "waiting");

  store.storeKey = "supplement-store:account:b";
  store.hydrated = false;
  assert.equal((await controller.requestSync()).status, "waiting");

  store.hydrated = true;
  assert.equal((await controller.requestSync()).status, "published");
  assert.equal(server.published[0].accountId, "b");
});

test("a server refusal (Stack made private elsewhere) reloads settings without retry loops", async () => {
  const { api, controller, server } = createHarness({
    profiles: { a: profile("a") },
  });

  await controller.setAccount("a");
  server.profiles.a = profile("a", { stack_visibility: "private" });
  api.publishError = {
    code: "42501",
    message: 'new row violates row-level security policy for table "stacks"',
  };

  assert.equal((await controller.requestSync({ force: true })).status, "blocked");
  assert.equal(controller.getState().profile.stack_visibility, "private");
  assert.equal(controller.getState().syncStatus, "idle");
  assert.equal(server.fetches.length, 2);
  assert.equal((await controller.requestSync()).status, "skipped");
});

test("transient upload failures surface an error and retry on the next trigger", async () => {
  const { api, controller, server } = createHarness({
    profiles: { a: profile("a") },
  });
  api.publishError = new Error("offline");

  await controller.setAccount("a");
  assert.equal(controller.getState().syncStatus, "error");
  assert.deepEqual(server.published, []);

  api.publishError = null;
  assert.equal((await controller.requestSync()).status, "published");
  assert.equal(controller.getState().syncStatus, "synced");
});

test("making the Stack private on this device stops uploads immediately", async () => {
  const { controller, server, store } = createHarness({
    profiles: { a: profile("a") },
  });

  await controller.setAccount("a");
  await controller.applyProfile(profile("a", { stack_visibility: "private" }));
  assert.equal(controller.getState().stackUpdatedAt, null);

  store.supplements = [supplement({ name: "Different" })];
  assert.equal((await controller.requestSync()).status, "skipped");
  assert.equal(server.published.length, 1);

  // Profiles for another account are ignored.
  assert.equal(
    (await controller.applyProfile(profile("z"))).status,
    "skipped"
  );
  assert.equal(controller.getState().profile.user_id, "a");
});

test("signing out or switching accounts discards the previous account's state", async () => {
  const { controller, server, store } = createHarness({
    profiles: { a: profile("a"), b: profile("b", { stack_visibility: "private" }) },
  });

  await controller.setAccount("a");
  assert.equal(server.published.length, 1);

  await controller.setAccount(null);
  assert.equal(controller.getState().profile, null);
  assert.equal(controller.getState().profileStatus, "idle");
  assert.equal((await controller.requestSync()).status, "skipped");

  store.storeKey = "supplement-store:account:b";
  await controller.setAccount("b");
  assert.equal(controller.getState().profile.user_id, "b");
  assert.equal(server.published.length, 1);
});

test("results from a previous account are ignored after a switch", async () => {
  const { api, controller, server, store } = createHarness({
    profiles: { a: profile("a"), b: profile("b", { stack_visibility: "private" }) },
  });
  let releasePublish;
  const originalPublish = api.publishStack;
  api.publishStack = (accountId, items) =>
    new Promise((resolve) => {
      releasePublish = () => resolve(originalPublish(accountId, items));
    });

  const signIn = controller.setAccount("a");
  await new Promise((resolve) => setImmediate(resolve));
  store.storeKey = "supplement-store:account:b";
  const switchAccount = controller.setAccount("b");
  releasePublish();
  await Promise.all([signIn, switchAccount]);

  assert.equal(controller.getState().accountId, "b");
  assert.equal(controller.getState().stackUpdatedAt, null);
  assert.equal(controller.getState().syncStatus, "idle");
  assert.equal(server.published.length, 1);
});
