// Reading sleep and measurements from Apple Health, with a stand-in for
// HealthKit that filters by start date as the native module does.

import assert from "node:assert/strict";
import test, { mock } from "node:test";
import { createComponentHarness } from "./componentHarness.mjs";

const at = (day, time) => new Date(`2026-12-${day}T${time}:00`).toISOString();
const sleep = (from, to, value = "ASLEEP") => ({
  value, startDate: at(...from), endDate: at(...to),
});

async function createSync(samples = {}) {
  const asked = [];
  const read = (name) => (options, callback) => {
    asked.push([name, options]);
    callback(null, (samples[name] ?? []).filter(
      (sample) => sample.startDate >= options.startDate && sample.startDate <= options.endDate,
    ));
  };
  const kit = {
    Constants: { Permissions: {} },
    isAvailable: (callback) => callback(null, true),
    getSleepSamples: read("sleep"),
    getWeightSamples: read("weight"),
    getBloodPressureSamples: read("pressure"),
    getBloodGlucoseSamples: read("glucose"),
  };
  const app = createComponentHarness({
    stubs: {
      "react-native-health": { __esModule: true, default: kit },
      "@src/lib/onboarding": { __esModule: true, hasRequestedOnboardingAppleHealthConnect: async () => true },
      "@src/lib/supabase": {
        __esModule: true,
        supabase: { auth: { getSession: async () => ({ data: { session: { user: { id: "m" } } } }) } },
      },
    },
  });
  const { useHealthStore, APPLE_HEALTH_IMPORT_VERSION } = app.load("features/health/store.js");
  const { syncAppleHealth } = app.load("features/health/appleHealth.js");
  return { app, asked, samples, syncAppleHealth, health: useHealthStore, version: APPLE_HEALTH_IMPORT_VERSION };
}

function withClock(name, run) {
  test(name, async () => {
    mock.timers.enable({ apis: ["Date"], now: new Date("2026-12-17T15:00:00").getTime() });
    try {
      await run();
    } finally {
      mock.timers.reset();
    }
  });
}

const totals = (entries) =>
  Object.fromEntries(entries.filter((e) => e.type === "sleep").map((e) => [e.date, e.value]));

withClock("overlapping sleep records count once, naps are added and nights aren't split at midnight", async () => {
  const { syncAppleHealth } = await createSync({
    sleep: [
      // iPhone: the whole night. Watch: stages of the same night.
      sleep(["15", "23:00"], ["16", "07:00"]),
      sleep(["15", "22:30"], ["15", "23:30"], "CORE"),
      sleep(["15", "23:30"], ["16", "01:00"], "DEEP"),
      sleep(["16", "01:00"], ["16", "01:20"], "AWAKE"),
      sleep(["16", "01:20"], ["16", "07:15"], "REM"),
      sleep(["15", "22:00"], ["16", "08:00"], "INBED"),
      sleep(["16", "14:00"], ["16", "15:30"]), // a nap
    ],
  });
  const { entries } = await syncAppleHealth({ since: at("10", "12:00") });
  // 22:30 to 07:15, plus 1.5 hours.
  assert.deepEqual(totals(entries), { "2026-12-16": 10.25 });
  // When: the night from 22:30 the evening before, and the nap. Kept so a nap
  // the member adds at the same time isn't counted again.
  const [{ periods }] = entries.filter((entry) => entry.type === "sleep");
  assert.deepEqual(periods, [[-90, 435], [840, 930]]);
});

withClock("an afternoon sync keeps yesterday's sleep and measurements", async () => {
  const { syncAppleHealth, health, samples } = await createSync({
    sleep: [sleep(["15", "23:00"], ["16", "07:00"])],
    weight: [{ id: "w", value: 154.32, startDate: at("16", "08:12"), endDate: at("16", "08:12") }],
  });
  const sync = async (since) => {
    const result = await syncAppleHealth({ since });
    health.getState().mergeAppleHealthEntries({ ...result, sinceDate: "2026-12-16" });
  };
  await sync(at("16", "15:00"));
  assert.deepEqual(totals(health.getState().entries), { "2026-12-16": 8 });
  samples.sleep.push(sleep(["16", "23:30"], ["17", "06:30"]));
  await sync(at("16", "15:00"));
  assert.deepEqual(totals(health.getState().entries), { "2026-12-16": 8, "2026-12-17": 7 });
  const weight = health.getState().entries.find((entry) => entry.type === "weight");
  assert.equal(weight.value, 70);
  assert.equal(weight.time, "08:12", "measurements keep the time they were taken");
});

withClock("history is re-read once after the update, and nothing is lost if Apple Health is empty", async () => {
  const { app, health, samples, version, asked } = await createSync({
    sleep: [
      sleep(["09", "23:00"], ["10", "07:00"]),
      sleep(["09", "23:00"], ["10", "07:00"]),
    ],
  });
  const old = (date, value) => ({ id: `apple_health:sleep:${date}`, externalId: `sleep:${date}`, type: "sleep", value, date, source: "apple_health" });
  health.setState({
    entries: [old("2026-12-05", 7), old("2026-12-10", 16)],
    sourceSettings: { sleep: "apple_health" },
    connection: "connected",
    lastSyncedAt: at("17", "09:00"),
    appleHealthImportVersion: null,
  });
  health.getState().addEntry({ id: "mine", type: "sleep", value: 6, date: "2026-12-12" });
  const { syncAppleHealthAfterAuthentication } = app.load("features/health/useAppleHealthConnection.js");

  assert.equal((await syncAppleHealthAfterAuthentication()).synced, true);
  // The doubled night is corrected; the one Apple Health no longer returns and
  // the member's own entry stay.
  assert.deepEqual(totals(health.getState().entries), {
    "2026-12-05": 7, "2026-12-10": 8, "2026-12-12": 6,
  });
  assert.equal(health.getState().appleHealthImportVersion, version);
  assert.ok(asked[0][1].startDate < at("01", "00:00"));

  // From then on only recent days are read.
  samples.sleep = [];
  asked.length = 0;
  await syncAppleHealthAfterAuthentication();
  assert.ok(asked[0][1].startDate >= at("15", "00:00"));
  assert.equal(totals(health.getState().entries)["2026-12-10"], 8);
});
