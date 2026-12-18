import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

const read = (path) => readFileSync(new URL(`../../${path}`, import.meta.url), "utf8");
const stripModules = (source) =>
  source.replace(/^import[\s\S]*?from\s+"[^"]+";?\n/gm, "").replace(/^export /gm, "");

const { createAccountDeletionHandler } = new Function(
  `${stripModules(read("supabase/functions/_shared/profile-avatar-policy.js"))}
   ${stripModules(read("supabase/functions/_shared/account-deletion-policy.js")).replace(/function trimString/g, "function trimDeletionString").replace(/trimString\(/g, "trimDeletionString(").replace(/trimDeletionDeletionString/g, "trimDeletionString")}
   return { createAccountDeletionHandler };`,
)();

const USER = "a0000000-0000-4000-8000-000000000002";
const PUBLIC_ID = "b598f788-4091-4c7c-a978-f116310e2e4b";

function server({ auth, photos = ["one.jpg"], avatarError, removeError, deleteErrors = [], quotaError } = {}) {
  const calls = [];
  const logs = [];
  const folder = photos.map((name) => ({ name }));
  const handler = createAccountDeletionHandler({
    getUser: async () => auth ?? { user: { id: USER, is_anonymous: false }, error: null },
    getAvatarState: async () => {
      calls.push("avatar_state");
      if (avatarError) throw avatarError;
      return { public_id: PUBLIC_ID };
    },
    avatarStorage: {
      list: async () => [...folder],
      remove: async (paths) => {
        calls.push("remove_photos");
        if (removeError) throw removeError;
        folder.splice(0, paths.length);
      },
    },
    deleteUser: async (id) => {
      calls.push(`delete:${id}`);
      return deleteErrors.shift() ?? null;
    },
    deleteQuotaRows: async () => {
      calls.push("quota");
      if (quotaError) throw quotaError;
    },
    logger: { error: (...args) => logs.push(args) },
  });
  const post = async (headers = { Authorization: "Bearer token" }) => {
    const response = await handler(new Request("http://local/delete-account", { method: "POST", headers }));
    return { status: response.status, body: await response.json() };
  };
  return { calls, logs, post };
}

test("photos go first, then the account and everything that cascades from it", async () => {
  const app = server();
  assert.deepEqual(await app.post(), { status: 200, body: { success: true } });
  assert.deepEqual(app.calls, ["avatar_state", "remove_photos", `delete:${USER}`, "quota"]);
});

test("if photos can't be removed, the account isn't touched", async () => {
  for (const options of [{ avatarError: { code: "42501" } }, { removeError: new Error("storage down") }]) {
    const app = server(options);
    const result = await app.post();
    assert.equal(result.status, 500);
    assert.equal(result.body.code, "delete_failed");
    assert.ok(!app.calls.some((call) => call.startsWith("delete:")));
  }
});

test("a failed deletion can be retried to the end", async () => {
  const app = server({ deleteErrors: [{ status: 500, code: "unexpected_failure" }] });
  const first = await app.post();
  assert.equal(first.status, 500);
  assert.match(first.body.error, /still signed in, so please try again/);
  assert.deepEqual(await app.post(), { status: 200, body: { success: true } });
});

test("repeating a deletion that already worked reports success", async () => {
  const gone = server({ auth: { user: null, error: { status: 403, code: "user_not_found" } } });
  assert.deepEqual(await gone.post(), { status: 200, body: { success: true, alreadyDeleted: true } });
  assert.deepEqual(gone.calls, []);

  const raced = server({ deleteErrors: [{ status: 404, code: "user_not_found" }] });
  assert.equal((await raced.post()).status, 200);
});

test("only a signed-in member can delete, and only themselves", async () => {
  assert.equal((await server().post({})).status, 401);
  for (const auth of [
    { user: null, error: { status: 403, code: "bad_jwt" } },
    { user: { id: USER, is_anonymous: true }, error: null },
  ]) {
    const app = server({ auth });
    assert.equal((await app.post()).status, 401);
    assert.deepEqual(app.calls, []);
  }
});

test("leftover counters don't turn a completed deletion into a failure, and logs hold no member id", async () => {
  const app = server({ quotaError: { code: "42501", message: `denied for ${USER}` } });
  assert.equal((await app.post()).status, 200);
  assert.equal(app.logs.length, 1);
  assert.ok(!JSON.stringify(app.logs).includes(USER));
});

// ─── On the phone ─────────────────────────────────────────────────────────────

const { normalizeEdgeFunctionInvokeError } = new Function(
  `${stripModules(read("src/lib/edgeFunctionErrors.js"))}\nreturn { normalizeEdgeFunctionInvokeError };`,
)();

function phone({ session = { access_token: "token", user: { id: USER } }, invoke, signOutFails = false } = {}) {
  const source = read("src/lib/account.js");
  const start = source.indexOf("export const DELETE_ACCOUNT_OFFLINE_MESSAGE");
  const end = source.indexOf("export async function loadCurrentAccountProfile");
  const calls = [];
  const remove = new Function(
    "supabase", "normalizeEdgeFunctionInvokeError", "signOutAndClearLocalState",
    "forceClearDeletedAccountLocalState", "DELETE_ACCOUNT_FUNCTION_NAME", "console",
    `${stripModules(source.slice(start, end))}\nreturn deleteAccountAndClearLocalState;`,
  )(
    {
      auth: { getSession: async () => ({ data: { session }, error: null }) },
      functions: { invoke: async () => { calls.push("server"); return invoke(); } },
    },
    normalizeEdgeFunctionInvokeError,
    async (options) => {
      calls.push(["clear", options]);
      if (signOutFails) throw new Error("already signed out");
    },
    async (options) => calls.push(["force", options]),
    "delete-account",
    { warn() {} },
  );
  return { calls, remove };
}
const httpError = (status, body) =>
  Object.assign(new Error("Edge Function returned a non-2xx status code"), {
    context: new Response(body === undefined ? "" : JSON.stringify(body), { status }),
  });

test("the device is cleared only after the server confirms", async () => {
  const ok = phone({ invoke: () => ({ data: { success: true }, error: null }) });
  await ok.remove();
  assert.deepEqual(ok.calls, ["server", ["clear", { preserveLoginGate: false, removeAccountScopedLocalData: true }]]);

  for (const invoke of [
    () => ({ data: null, error: httpError(500, { code: "delete_failed", error: "Please try again." }) }),
    () => ({ data: null, error: new Error("Failed to send a request") }),
    () => ({ data: {}, error: null }),
  ]) {
    const failed = phone({ invoke });
    await assert.rejects(failed.remove());
    assert.deepEqual(failed.calls, ["server"]);
  }
});

test("a failure never shows the technical message", async () => {
  const cases = [
    [httpError(500, { code: "delete_failed", error: "We couldn't delete your account just now." }), /couldn't delete your account just now/],
    [httpError(503), /couldn't delete your account just now/],
    [httpError(401, { code: 401, message: "Invalid JWT" }), /sign in again/],
    [new Error("Failed to send a request to the Edge Function"), /Check your connection/],
  ];
  for (const [error, expected] of cases) {
    await assert.rejects(phone({ invoke: () => ({ data: null, error }) }).remove(), (thrown) => {
      assert.match(thrown.message, expected);
      assert.doesNotMatch(thrown.message, /edge function|non-2xx|status code/i);
      return true;
    });
  }
});

test("the device is still cleared when signing out fails because the account is gone", async () => {
  const app = phone({ invoke: () => ({ data: { success: true, alreadyDeleted: true }, error: null }), signOutFails: true });
  await app.remove();
  assert.deepEqual(app.calls.at(-1), ["force", { accountScopedUserId: USER }]);
});

test("every key stored under the deleted account goes, and other accounts' keys stay", () => {
  const { getDeleteAccountCleanupStorageKeys } = new Function(
    `${stripModules(read("src/lib/localDataCleanup.js"))}\nreturn { getDeleteAccountCleanupStorageKeys };`,
  )();
  const keys = getDeleteAccountCleanupStorageKeys({
    storageKeys: [
      `suppro.supplementReminders.enabled.v1:account:${USER}`,
      `suppro.onboarding.provisioned.v1:${USER}`,
      "suppro.supplementReminders.enabled.v1:account:someone-else",
      "supplement-store:account:someone-else",
    ],
    accountScopedUserId: USER,
  });
  assert.ok(keys.includes(`suppro.supplementReminders.enabled.v1:account:${USER}`));
  assert.ok(keys.includes(`suppro.onboarding.provisioned.v1:${USER}`));
  assert.ok(!keys.some((key) => key.includes("someone-else")));
});
