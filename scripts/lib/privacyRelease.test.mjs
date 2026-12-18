import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { AiPermissionError, aiServiceStats, requireAiPermission } from "../../supabase/functions/_shared/ai-privacy.js";
import { stripLabelPhotoMetadata, omitPersonalLabelLines } from "../../supabase/functions/_shared/label-photo-privacy.js";
import { renderAggregateMeasurementReport } from "./aggregateMeasurementReport.mjs";

test("permission is isolated by feature, account and supported client on every check", async () => {
  const records = new Map([["one/chat/1", true], ["one/photo/1", true]]);
  const db = { from: () => {
    const by = {};
    const query = { select: () => query, eq(key, value) { by[key] = value; return query; },
      maybeSingle: async () => ({ data: { policy_version: 1, allowed: records.get(`${by.user_id}/${by.feature}/${by.policy_version}`) } }) };
    return query;
  } };
  await requireAiPermission(db, "one", "chat", 1);
  for (const [user, feature] of [["two","chat"], ["one","summary"]]) {
    await assert.rejects(requireAiPermission(db, user, feature, 1), { code: "ai_permission_required" });
  }
  await assert.rejects(requireAiPermission(db, "one", "photo"), { code: "ai_privacy_update_required" });
  records.set("one/photo/1", false);
  await assert.rejects(requireAiPermission(db, "one", "photo", 1), AiPermissionError);
  await assert.rejects(requireAiPermission({ from() { throw new Error("offline"); } }, "one", "chat", 1), { status: 503 });
});

test("neither AI context selects health records or derived trends", () => {
  const input = { healthEntries: [{ note: "private-health" }], healthMetrics: ["private-health"],
    metrics: { topDeclining: ["private-health"] }, trend: "private-health", adherence: { taken: 2 } };
  for (const feature of ["summary", "chat"]) {
    const value = aiServiceStats(input, feature);
    assert.doesNotMatch(JSON.stringify(value), /private-health/);
    assert.equal(value.adherence.taken, 2);
  }
  const home = readFileSync(new URL("../../app/(tabs)/index.jsx", import.meta.url), "utf8");
  assert.match(home, /loadAiPermissions\(accountId\)[\s\S]*?if \(!enabled\)[\s\S]*?return;[\s\S]*?fetch\(/);
  assert.match(home, /\}, \[accountId, aiSummaryInput, isFocused, privacyRevision, today\]\);/);
  const chat = readFileSync(new URL("../../app/(modals)/modal/ai-chat.jsx", import.meta.url), "utf8");
  assert.doesNotMatch(chat, /useHealthStore|getEffectiveEntries/);
});

test("photo metadata is stripped before and between scans, and trailing data is rejected", () => {
  const meta = [255,225,0,6,65,66,67,68];
  const comment = [255,254,0,5,88,89,90];
  const clean = [255,216,255,218,0,2,12,255,0,255,218,0,2,9,255,217];
  const source = [255,216,...meta,255,218,0,2,12,255,0,...comment,255,218,0,2,9,255,217];
  const jpeg = (bytes) => `data:image/jpeg;base64,${Buffer.from(bytes).toString("base64")}`;
  assert.equal(stripLabelPhotoMetadata(jpeg(source)), jpeg(clean));
  assert.equal(stripLabelPhotoMetadata(jpeg([...source,1])), null);
  assert.equal(stripLabelPhotoMetadata("data:image/png;base64,AAAA"), null);
  assert.equal(omitPersonalLabelLines("Vitamin D3 25 mcg\nPatient: A\ncontact@example.test"), "Vitamin D3 25 mcg");
});

test("sealed report shows unavailable prices and latency bands", () => {
  const report = { schemaVersion: 3, quarters: [{ quarter: "2026-10-01", metrics: [
    { metric: "provider_latency", cohort: "go_upc", buckets: { p50: 250, p95: 1000 } },
    { metric: "api", cohort: "openai/home_summary", buckets: { requests: 100, unknown_cost: 100 } },
  ] }] };
  const output = renderAggregateMeasurementReport(report);
  assert.match(output, /p50 ≤ 250 ms · p95 ≤ 1000 ms/);
  assert.match(output, /unknown cost · cost unavailable/);
});

test("Settings no longer carries inline privacy switches; the Privacy screen does (see privacyChoices.test.mjs)", () => {
  const settings = readFileSync(new URL("../../app/(modals)/modal/settings.jsx", import.meta.url), "utf8");
  assert.doesNotMatch(settings, /<Switch[^>]*(measurement|aiPermission)/i);
  const screen = readFileSync(new URL("../../features/privacy/PrivacySettingsScreen.jsx", import.meta.url), "utf8");
  assert.match(screen, /key=\{accountId\}/, "one account's choices are never shown for another");
});
