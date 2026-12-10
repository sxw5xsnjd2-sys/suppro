import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import jpeg from "jpeg-js";

function loadSharedModule(relativePath, exportNames) {
  const source = readFileSync(
    new URL(`../../supabase/functions/_shared/${relativePath}`, import.meta.url),
    "utf8"
  );
  const transformed = source
    .replace(/export const /g, "const ")
    .replace(/export async function /g, "async function ")
    .replace(/export function /g, "function ");
  return new Function(`${transformed}\nreturn { ${exportNames.join(", ")} };`)();
}

const avatar = loadSharedModule("profile-avatar-policy.js", [
  "buildProfileAvatarPath",
  "cleanUpProfileAvatarFolder",
  "createProfileAvatarHandler",
  "decodeBase64Image",
  "DISCOVERY_AVATAR_URL_TTL_SECONDS",
  "getProfileAvatarQuotaPolicyKey",
  "inspectProfileAvatarJpeg",
  "OWN_AVATAR_URL_TTL_SECONDS",
  "PROFILE_AVATAR_BUCKET",
  "PROFILE_AVATAR_MAX_BYTES",
  "removeProfileAvatarFolder",
]);
const discovery = loadSharedModule("stacks-discovery-policy.js", [
  "collectAvatarPaths",
  "createStacksDiscoveryHandler",
  "STACKS_REPORT_REASONS",
]);
const quota = loadSharedModule("quota-policy.js", ["getEdgeFunctionQuotaPolicy"]);

const silentLogger = { error() {}, warn() {} };
const MEMBER = "a0000000-0000-4000-8000-000000000002";
const OTHER = "a0000000-0000-4000-8000-000000000009";
const PUBLIC_ID = "b598f788-4091-4c7c-a978-f116310e2e4b";
const OBJECT_1 = "e0000000-0000-4000-8000-000000000001";
const OBJECT_2 = "e0000000-0000-4000-8000-000000000002";
const OBJECT_3 = "e0000000-0000-4000-8000-000000000003";
const path = (objectId) => `${PUBLIC_ID}/${objectId}.jpg`;
const NOW = Date.parse("2026-11-16T12:00:00Z");

/* ---------- Test images ---------- */
function makeJpeg(width, height, quality = 80) {
  const data = Buffer.alloc(width * height * 4);
  for (let index = 0; index < data.length; index += 4) {
    data[index] = (index / 4) % 255;
    data[index + 1] = 120;
    data[index + 2] = 200;
    data[index + 3] = 255;
  }
  return new Uint8Array(jpeg.encode({ data, width, height }, quality).data);
}

function segment(marker, payload) {
  const length = payload.length + 2;
  return new Uint8Array([0xff, marker, length >> 8, length & 0xff, ...payload]);
}

function insertAfterSoi(bytes, ...segments) {
  const parts = [bytes.subarray(0, 2), ...segments, bytes.subarray(2)];
  const out = new Uint8Array(parts.reduce((sum, part) => sum + part.length, 0));
  let offset = 0;
  for (const part of parts) {
    out.set(part, offset);
    offset += part.length;
  }
  return out;
}

const ascii = (text) => [...text].map((char) => char.charCodeAt(0));
const toBase64 = (bytes) => Buffer.from(bytes).toString("base64");
const contains = (bytes, text) => Buffer.from(bytes).includes(Buffer.from(text));

const SQUARE = makeJpeg(512, 512);
const WITH_METADATA = insertAfterSoi(
  SQUARE,
  segment(0xe1, [...ascii("Exif\0\0"), ...ascii("GPS 51.5072N 0.1276W iPhone 15 Pro")]),
  segment(0xe1, ascii("http://ns.adobe.com/xap/1.0/\0<x:xmpmeta>secret</x:xmpmeta>")),
  segment(0xe2, [...ascii("ICC_PROFILE\0"), 1, 1, ...ascii("colour")]),
  segment(0xfe, ascii("comment: home address"))
);

/* ---------- Harness ---------- */
function createAvatarHarness({
  auth = { ok: true, user: { id: MEMBER, is_anonymous: false } },
  quotaResult = { ok: true },
  state = { public_id: PUBLIC_ID, object_path: null, keep_paths: [] },
  setResult = (args) => ({
    public_id: PUBLIC_ID,
    object_path: args.p_object_path,
    keep_paths: args.p_object_path ? [args.p_object_path] : [],
    previous_path: state?.object_path ?? null,
  }),
  folder = [],
  storageErrors = {},
} = {}) {
  const calls = { quota: [], rpc: [], upload: [], remove: [], list: [], sign: [] };
  const handler = avatar.createProfileAvatarHandler({
    authenticate: async () => {
      if (auth instanceof Error) throw auth;
      return auth;
    },
    enforceQuota: async (policyKey, userId) => {
      calls.quota.push({ policyKey, userId });
      return quotaResult;
    },
    callRpc: async (functionName, args) => {
      calls.rpc.push({ functionName, args });
      if (functionName === "stacks_profile_avatar_state") {
        if (state instanceof Error) throw state;
        return state;
      }
      if (setResult instanceof Error) throw setResult;
      return setResult(args);
    },
    storage: {
      upload: async (objectPath, bytes) => {
        calls.upload.push({ objectPath, bytes });
        if (storageErrors.upload) throw storageErrors.upload;
      },
      remove: async (paths) => {
        calls.remove.push(paths);
        if (storageErrors.remove) throw storageErrors.remove;
      },
      list: async (name) => {
        calls.list.push(name);
        if (storageErrors.list) throw storageErrors.list;
        return folder;
      },
      createSignedUrl: async (objectPath, ttl) => {
        calls.sign.push({ objectPath, ttl });
        if (storageErrors.sign) throw storageErrors.sign;
        return `https://project.supabase.co/storage/v1/object/sign/profile-pictures/${objectPath}?token=t`;
      },
    },
    createObjectId: () => OBJECT_2,
    now: () => NOW,
    logger: silentLogger,
  });
  const send = async (body, { authorization = "Bearer token", method = "POST" } = {}) => {
    const response = await handler(
      new Request("https://example.test/functions/v1/profile-avatar", {
        method,
        headers: authorization ? { Authorization: authorization } : {},
        body: method === "POST" ? (typeof body === "string" ? body : JSON.stringify(body)) : undefined,
      })
    );
    const text = await response.text();
    let json = null;
    try {
      json = JSON.parse(text);
    } catch {
      json = null;
    }
    return { status: response.status, json };
  };
  return { calls, send };
}

/* ---------- Image validation ---------- */
test("square JPEGs are accepted and metadata (EXIF, XMP, comments) is stripped", () => {
  const result = avatar.inspectProfileAvatarJpeg(WITH_METADATA);
  assert.equal(result.ok, true);
  assert.equal(result.width, 512);
  assert.equal(result.height, 512);
  assert.equal(contains(WITH_METADATA, "GPS 51.5072N"), true);
  assert.equal(contains(result.bytes, "GPS"), false, "location data is removed");
  assert.equal(contains(result.bytes, "xmpmeta"), false);
  assert.equal(contains(result.bytes, "home address"), false);
  assert.equal(contains(result.bytes, "ICC_PROFILE"), true, "the colour profile is kept");

  // The stripped file is still a valid, decodable JPEG of the same image.
  const decoded = jpeg.decode(Buffer.from(result.bytes));
  assert.equal(decoded.width, 512);
  assert.equal(decoded.height, 512);
});

test("non-JPEG, truncated, non-square and oddly sized images are refused", () => {
  const png = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 0]);
  const gif = new Uint8Array([...ascii("GIF89a"), 1, 0, 1, 0, 0, 0, 0]);
  const heic = new Uint8Array([0, 0, 0, 0x18, ...ascii("ftypheic"), 0, 0, 0, 0]);
  const svg = new Uint8Array(ascii("<svg xmlns='http://www.w3.org/2000/svg'></svg>"));
  for (const bytes of [png, gif, heic, svg]) {
    assert.deepEqual(avatar.inspectProfileAvatarJpeg(bytes), { ok: false, code: "invalid_image" });
  }
  assert.equal(avatar.inspectProfileAvatarJpeg(SQUARE.subarray(0, 400)).code, "invalid_image");
  // A JPEG header followed by something else, with a fake end marker.
  assert.equal(
    avatar.inspectProfileAvatarJpeg(new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 0, 2, 0x3c, 0x3f, 0xff, 0xd9])).code,
    "invalid_image"
  );
  assert.equal(avatar.inspectProfileAvatarJpeg(makeJpeg(512, 300)).code, "image_not_square");
  assert.equal(avatar.inspectProfileAvatarJpeg(makeJpeg(64, 64)).code, "invalid_image_size");
  assert.equal(avatar.inspectProfileAvatarJpeg(makeJpeg(1100, 1100, 30)).code, "invalid_image_size");
  assert.equal(avatar.inspectProfileAvatarJpeg(makeJpeg(128, 128)).ok, true);
});

test("images over 1 MB are refused", () => {
  const padding = [];
  for (let index = 0; index < 17; index += 1) {
    padding.push(segment(0xfe, new Array(65000).fill(0x41)));
  }
  const large = insertAfterSoi(SQUARE, ...padding);
  assert.ok(large.length > avatar.PROFILE_AVATAR_MAX_BYTES);
  assert.equal(avatar.inspectProfileAvatarJpeg(large).code, "image_too_large");
});

test("base64 input is decoded strictly", () => {
  assert.deepEqual(avatar.decodeBase64Image(toBase64(SQUARE)), SQUARE);
  assert.deepEqual(avatar.decodeBase64Image(`data:image/jpeg;base64,${toBase64(SQUARE)}`), SQUARE);
  for (const value of [null, 42, "", "not base64!", "abc", { image: "x" }]) {
    assert.equal(avatar.decodeBase64Image(value), null, String(value));
  }
});

test("object paths use the random public id folder, never the auth id", () => {
  assert.equal(avatar.buildProfileAvatarPath(PUBLIC_ID, OBJECT_1), path(OBJECT_1));
  assert.equal(avatar.buildProfileAvatarPath("../etc", OBJECT_1), null);
  assert.equal(avatar.buildProfileAvatarPath(PUBLIC_ID, "../../x"), null);
  assert.equal(avatar.PROFILE_AVATAR_BUCKET, "profile-pictures");
});

/* ---------- Access ---------- */
test("signed-out, anonymous and failed sessions are refused before anything else", async () => {
  for (const auth of [
    { ok: false, status: 401, body: { error: "Unauthorized" } },
    { ok: true, user: { id: MEMBER, is_anonymous: true } },
    { ok: true, user: {} },
    new Error("auth service down"),
  ]) {
    const { calls, send } = createAvatarHarness({ auth });
    const response = await send({ action: "upload", image: toBase64(SQUARE) });
    assert.equal(response.status, 401);
    assert.deepEqual(calls.rpc, []);
    assert.deepEqual(calls.upload, []);
  }
});

test("any signed-in member can upload: no Premium check, and only their own profile is touched", async () => {
  const source = readFileSync(
    new URL("../../supabase/functions/profile-avatar/index.ts", import.meta.url),
    "utf8"
  );
  assert.doesNotMatch(source, /RevenueCat|assertActiveRevenueCatEntitlement|verifyPremium/u);

  const { calls, send } = createAvatarHarness();
  const response = await send({
    action: "upload",
    image: toBase64(WITH_METADATA),
    userId: OTHER,
    p_user: OTHER,
    path: `${OTHER}/x.jpg`,
  });

  assert.equal(response.status, 200);
  assert.match(response.json.avatar.url, /^https:\/\//u);
  assert.deepEqual(calls.quota, [{ policyKey: "profile-avatar", userId: MEMBER }]);
  assert.deepEqual(calls.rpc.map((call) => call.args.p_user), [MEMBER, MEMBER]);
  assert.equal(calls.upload.length, 1);
  assert.equal(calls.upload[0].objectPath, path(OBJECT_2));
  assert.equal(contains(calls.upload[0].bytes, "GPS"), false, "the stored file has no metadata");
  assert.deepEqual(calls.rpc[1], {
    functionName: "set_stacks_profile_avatar",
    args: { p_user: MEMBER, p_object_path: path(OBJECT_2) },
  });
  assert.equal(calls.sign[0].ttl, avatar.OWN_AVATAR_URL_TTL_SECONDS);
  assert.doesNotMatch(JSON.stringify(response.json), new RegExp(MEMBER, "u"));
});

test("members need a username before adding a photo", async () => {
  const { calls, send } = createAvatarHarness({ state: null });
  const response = await send({ action: "upload", image: toBase64(SQUARE) });
  assert.equal(response.status, 409);
  assert.equal(response.json.code, "username_required");
  assert.deepEqual(calls.upload, []);
});

test("invalid uploads are refused before Storage or the database", async () => {
  for (const [image, status, code] of [
    [toBase64(makeJpeg(512, 300)), 400, "image_not_square"],
    [toBase64(new Uint8Array([0x89, 0x50, 0x4e, 0x47])), 400, "invalid_image"],
    ["not an image", 400, "invalid_image"],
    [undefined, 400, "invalid_image"],
  ]) {
    const { calls, send } = createAvatarHarness();
    const response = await send({ action: "upload", image });
    assert.equal(response.status, status, code);
    assert.equal(response.json.code, code);
    assert.deepEqual(calls.quota, []);
    assert.deepEqual(calls.upload, []);
  }

  const { calls, send } = createAvatarHarness();
  const huge = await send({ action: "upload", image: "A".repeat(1_500_000) });
  assert.equal(huge.status, 413);
  assert.equal(huge.json.code, "image_too_large");
  assert.deepEqual(calls.upload, []);

  for (const body of ["{", "[]", { action: "delete_everything" }, null]) {
    const response = await createAvatarHarness().send(body);
    assert.equal(response.status, 400);
  }
});

test("rate limits apply to changes and to viewing your own photo", async () => {
  assert.equal(avatar.getProfileAvatarQuotaPolicyKey("upload"), "profile-avatar");
  assert.equal(avatar.getProfileAvatarQuotaPolicyKey("remove"), "profile-avatar");
  assert.equal(avatar.getProfileAvatarQuotaPolicyKey("get"), "profile-avatar-read");
  for (const key of ["profile-avatar", "profile-avatar-read"]) {
    const policy = quota.getEdgeFunctionQuotaPolicy(key);
    assert.equal(policy?.functionName, "profile-avatar", key);
    assert.ok(policy.shortWindowLimit > 0 && policy.dailyLimit > 0, key);
  }

  const { calls, send } = createAvatarHarness({
    quotaResult: { ok: false, status: 429, body: { code: "rate_limit_exceeded" }, headers: { "Retry-After": "60" } },
  });
  const response = await send({ action: "upload", image: toBase64(SQUARE) });
  assert.equal(response.status, 429);
  assert.deepEqual(calls.upload, []);
  assert.deepEqual(calls.rpc, []);
});

/* ---------- Replace, remove, view ---------- */
test("replacing deletes the previous photo", async () => {
  const { calls, send } = createAvatarHarness({
    state: { public_id: PUBLIC_ID, object_path: path(OBJECT_1), keep_paths: [path(OBJECT_1)] },
  });
  const response = await send({ action: "upload", image: toBase64(SQUARE) });
  assert.equal(response.status, 200);
  assert.deepEqual(calls.remove, [[path(OBJECT_1)]]);
});

test("a photo captured by an open report is kept until it is reviewed", async () => {
  const { calls, send } = createAvatarHarness({
    state: { public_id: PUBLIC_ID, object_path: path(OBJECT_1), keep_paths: [path(OBJECT_1)] },
    setResult: () => ({
      public_id: PUBLIC_ID,
      object_path: path(OBJECT_2),
      keep_paths: [path(OBJECT_1), path(OBJECT_2)],
      previous_path: path(OBJECT_1),
    }),
  });
  await send({ action: "upload", image: toBase64(SQUARE) });
  assert.deepEqual(calls.remove, []);
});

test("leftovers are swept only once they are an hour old, so racing uploads keep the winner", async () => {
  const state = { public_id: PUBLIC_ID, previous_path: null, keep_paths: [path(OBJECT_2)] };
  const removed = [];
  const storage = {
    list: async () => [
      { name: `${OBJECT_1}.jpg`, created_at: "2026-11-16T10:00:00Z" },
      { name: `${OBJECT_2}.jpg`, created_at: "2026-11-16T09:00:00Z" },
      { name: `${OBJECT_3}.jpg`, created_at: "2026-11-16T11:59:00Z" },
      { name: "notes.txt", created_at: "2026-11-01T00:00:00Z" },
    ],
    remove: async (paths) => removed.push(...paths),
  };
  await avatar.cleanUpProfileAvatarFolder({ storage, state, now: NOW });
  assert.deepEqual(removed, [path(OBJECT_1)]);
});

test("removing restores the initials and deletes the stored photo", async () => {
  const { calls, send } = createAvatarHarness({
    state: { public_id: PUBLIC_ID, object_path: path(OBJECT_1), keep_paths: [path(OBJECT_1)] },
  });
  const response = await send({ action: "remove" });
  assert.equal(response.status, 200);
  assert.deepEqual(response.json, { avatar: null });
  assert.deepEqual(calls.rpc[1], {
    functionName: "set_stacks_profile_avatar",
    args: { p_user: MEMBER, p_object_path: null },
  });
  assert.deepEqual(calls.remove, [[path(OBJECT_1)]]);

  const none = createAvatarHarness();
  assert.deepEqual((await none.send({ action: "remove" })).json, { avatar: null });
  assert.equal(none.calls.rpc.length, 1, "nothing to remove");
});

test("your own photo comes back as a short-lived signed URL, or null without one", async () => {
  const withPhoto = createAvatarHarness({
    state: { public_id: PUBLIC_ID, object_path: path(OBJECT_1), keep_paths: [] },
  });
  const response = await withPhoto.send({ action: "get" });
  assert.equal(response.status, 200);
  assert.match(response.json.avatar.url, /token=/u);
  assert.deepEqual(withPhoto.calls.sign, [{ objectPath: path(OBJECT_1), ttl: 600 }]);
  assert.ok(avatar.OWN_AVATAR_URL_TTL_SECONDS <= 600);
  assert.deepEqual(withPhoto.calls.quota[0].policyKey, "profile-avatar-read");

  // Existing accounts without pictures, and members without a username.
  for (const state of [{ public_id: PUBLIC_ID, object_path: null, keep_paths: [] }, null]) {
    const { calls, send } = createAvatarHarness({ state });
    assert.deepEqual((await send({ action: "get" })).json, { avatar: null });
    assert.deepEqual(calls.sign, []);
  }
});

test("Storage or database failures don't leave a half-saved photo", async () => {
  const uploadFails = createAvatarHarness({ storageErrors: { upload: new Error("bucket full") } });
  let response = await uploadFails.send({ action: "upload", image: toBase64(SQUARE) });
  assert.equal(response.status, 500);
  assert.equal(response.json.code, "upload_failed");
  assert.equal(uploadFails.calls.rpc.length, 1, "the photo is not recorded");

  const saveFails = createAvatarHarness({ setResult: Object.assign(new Error("db"), { code: "XX000" }) });
  response = await saveFails.send({ action: "upload", image: toBase64(SQUARE) });
  assert.equal(response.status, 500);
  assert.deepEqual(saveFails.calls.remove, [[path(OBJECT_2)]], "the new object is deleted again");

  const cleanupFails = createAvatarHarness({
    state: { public_id: PUBLIC_ID, object_path: path(OBJECT_1), keep_paths: [] },
    storageErrors: { list: new Error("list failed") },
  });
  response = await cleanupFails.send({ action: "upload", image: toBase64(SQUARE) });
  assert.equal(response.status, 200, "a cleanup failure doesn't undo a successful upload");

  const stateFails = createAvatarHarness({ state: new Error("db down") });
  response = await stateFails.send({ action: "get" });
  assert.equal(response.status, 500);
});

/* ---------- Account deletion ---------- */
test("account deletion removes every stored photo before the profile", async () => {
  const pages = [
    [{ name: `${OBJECT_1}.jpg` }, { name: `${OBJECT_2}.jpg` }],
    [{ name: `${OBJECT_3}.jpg` }],
    [],
  ];
  const removed = [];
  const count = await avatar.removeProfileAvatarFolder({
    publicId: PUBLIC_ID,
    storage: {
      list: async () => pages.shift() ?? [],
      remove: async (paths) => removed.push(...paths),
    },
  });
  assert.equal(count, 3);
  assert.deepEqual(removed, [path(OBJECT_1), path(OBJECT_2), path(OBJECT_3)]);
  assert.equal(await avatar.removeProfileAvatarFolder({ publicId: "../", storage: {} }), 0);

  const source = readFileSync(
    new URL("../../supabase/functions/delete-account/index.ts", import.meta.url),
    "utf8"
  );
  const stateCall = source.indexOf('rpc("stacks_profile_avatar_state"');
  const folderRemoval = source.indexOf("removeProfileAvatarFolder({");
  const profileDelete = source.indexOf('.from("profiles")');
  assert.ok(stateCall > 0 && folderRemoval > stateCall && profileDelete > folderRemoval);
  assert.match(
    source.slice(folderRemoval, profileDelete),
    /catch \{[\s\S]*?return errorResponse\(\s*"delete_failed"/u,
    "deletion stops (and can be retried) if photos can't be removed"
  );
});

/* ---------- Discovery: photos follow the existing checks ---------- */
function createDiscoveryHarness({ premium = { ok: true }, rpcResult, sign } = {}) {
  const calls = { premium: 0, sign: [] };
  const handler = discovery.createStacksDiscoveryHandler({
    authenticate: async () => ({ ok: true, user: { id: MEMBER, is_anonymous: false } }),
    verifyPremium: async () => {
      calls.premium += 1;
      return premium;
    },
    enforceQuota: async () => ({ ok: true }),
    callRpc: async () => rpcResult,
    signAvatarUrls: async (paths) => {
      calls.sign.push(paths);
      if (sign instanceof Error) throw sign;
      return Object.fromEntries(
        paths.map((objectPath) => [objectPath, `https://project.supabase.co/sign/${objectPath}?token=t`])
      );
    },
    logger: silentLogger,
  });
  const send = async (body) => {
    const response = await handler(
      new Request("https://example.test/functions/v1/stacks-discovery", {
        method: "POST",
        headers: { Authorization: "Bearer token" },
        body: JSON.stringify(body),
      })
    );
    return { status: response.status, json: await response.json() };
  };
  return { calls, send };
}

test("search shows photos as signed URLs and never exposes storage paths", async () => {
  const { calls, send } = createDiscoveryHarness({
    rpcResult: [
      { public_id: PUBLIC_ID, username: "rhami", has_public_stack: true, avatar_path: path(OBJECT_1) },
      { public_id: "c598f788-4091-4c7c-a978-f116310e2e4b", username: "no_photo", has_public_stack: false, avatar_path: null },
      { public_id: "d598f788-4091-4c7c-a978-f116310e2e4b", username: "odd", has_public_stack: false, avatar_path: "../secret.jpg" },
    ],
  });
  const response = await send({ action: "search", query: "rh" });
  assert.equal(response.status, 200);
  assert.deepEqual(calls.sign, [[path(OBJECT_1)]], "only valid paths of returned rows are signed");
  assert.match(response.json.results[0].avatarUrl, /^https:\/\/.*token=t$/u);
  assert.equal(response.json.results[1].avatarUrl, null);
  assert.equal(response.json.results[2].avatarUrl, null);
  assert.ok(response.json.results.every((row) => !("avatar_path" in row) && !("avatarPath" in row)));
});

test("profile views show a larger photo, with initials if signing fails", async () => {
  const row = { public_id: PUBLIC_ID, username: "rhami", is_self: false, avatar_path: path(OBJECT_1), stack: null };
  const ok = await createDiscoveryHarness({ rpcResult: row }).send({ action: "profile", publicId: PUBLIC_ID });
  assert.match(ok.json.profile.avatarUrl, /token=t$/u);

  const failing = await createDiscoveryHarness({ rpcResult: row, sign: new Error("storage down") })
    .send({ action: "profile", publicId: PUBLIC_ID });
  assert.equal(failing.status, 200);
  assert.equal(failing.json.profile.avatarUrl, null);

  // Private, blocked and missing profiles come back null: nothing is signed.
  const hidden = createDiscoveryHarness({ rpcResult: null });
  const response = await hidden.send({ action: "profile", publicId: PUBLIC_ID });
  assert.equal(response.json.profile, null);
  assert.deepEqual(hidden.calls.sign, []);
});

test("refused legacy profile requests never sign photos, and report and block never sign", async () => {
  const free = createDiscoveryHarness({
    premium: { ok: false, status: 403, body: { code: "premium_entitlement_required" } },
    rpcResult: { public_id: PUBLIC_ID, username: "rhami", avatar_path: path(OBJECT_1) },
  });
  const response = await free.send({ action: "profile", publicId: PUBLIC_ID });
  assert.equal(response.status, 403);
  assert.deepEqual(free.calls.sign, []);

  assert.deepEqual(discovery.collectAvatarPaths("report", { avatar_path: path(OBJECT_1) }), []);
  assert.deepEqual(discovery.collectAvatarPaths("list_blocks", [{ avatar_path: path(OBJECT_1) }]), []);
  assert.ok(avatar.DISCOVERY_AVATAR_URL_TTL_SECONDS <= 300, "discovery URLs expire within minutes");
  assert.ok(discovery.STACKS_REPORT_REASONS.includes("inappropriate_photo"));
});
