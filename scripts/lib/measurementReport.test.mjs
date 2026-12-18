import assert from "node:assert/strict";
import test from "node:test";
import { readFileSync } from "node:fs";
import { parseMeasurementReportArgs } from "./measurementReportArgs.mjs";
import { renderAggregateMeasurementReport } from "./aggregateMeasurementReport.mjs";

const fixture = JSON.parse(readFileSync(new URL("../../docs/measurement-sample.json", import.meta.url)));
test("only closed quarterly snapshots can be rendered", () => {
  assert.throws(() => renderAggregateMeasurementReport({ schemaVersion: 2, months: [] }));
  for (const filter of ["--country", "--days", "--from", "--to", "--premium-subscribers"]) {
    assert.throws(() => parseMeasurementReportArgs([filter, "1"]));
  }
  assert.match(renderAggregateMeasurementReport({schemaVersion: 3, quarters: []}), /No releasable quarter/);
});
// A Stage A snapshot (schema 3), as sealed before the Stage B migration.
const STAGE_B_METRIC = /^(resolution|photo_(ocr|saved|recovery|ingredient_match|dose_usable|score_ready))/u;
const stageAFixture = {
  ...fixture,
  schemaVersion: 3,
  quarters: fixture.quarters.map((q) => ({ ...q, metrics: q.metrics.filter((m) => !STAGE_B_METRIC.test(m.metric)) })),
};
test("conditional hit rates never become overall barcode performance", () => {
  const output = renderAggregateMeasurementReport(stageAFixture);
  assert.match(output, /2026 Q3/);
  assert.match(output, /External fallback hit among definitive product lookups · 54.5%/);
  assert.match(output, /Overall identification.*unavailable until Stage B/);
  assert.doesNotMatch(output, /p95|international|UK users/);
  assert.match(output, /cost unavailable/);
  assert.match(output, /SYNTHETIC DATA ONLY/);
});
test("sample report matches quarterly formatter and example cost assumptions", () => {
  const costs = JSON.parse(readFileSync(new URL("../measurement/sample-costs.json", import.meta.url)));
  assert.equal(renderAggregateMeasurementReport(fixture, { costs }), readFileSync(new URL("../../docs/measurement-sample.txt", import.meta.url), "utf8").trimEnd());
});

test("Stage B (schema 4): identification is end-to-end, candidate-only and separate from photo recovery", () => {
  const output = renderAggregateMeasurementReport(fixture);
  assert.match(output, /Stage A and Stage B/);
  assert.match(output, /Overall identification among completed barcode resolutions · 71\.4%/);
  assert.match(output, /not that it was independently verified as the right product/);
  assert.match(output, /never turns a barcode miss into an identification/);
  assert.match(output, /older versions contribute the Stage A stage measures/);
  assert.match(output, /Not in catalogue · Photo attempts recovering a product with matched actives · 48%/);
  assert.match(output, /End-to-end lookup · All resolutions · p50 ≤ 2000 ms/);
  assert.doesNotMatch(output, /unavailable until Stage B/);
  assert.doesNotMatch(output, /p95|UK users|international/);
  // Stage A figures stay in the same report.
  assert.match(output, /External fallback hit among definitive product lookups · 54\.5%/);
  // A suppressed rate is simply absent, never shown as zero.
  assert.doesNotMatch(output, /data quality could be read/);
});
test("a Stage B quarter with nothing releasable says so per section", () => {
  const output = renderAggregateMeasurementReport({ schemaVersion: 4, quarters: [{ quarter: "2026-10-01", metrics: [] }] });
  assert.equal(output.match(/No releasable figure\./gu).length, 3);
  assert.throws(() => renderAggregateMeasurementReport({ schemaVersion: 5, quarters: [] }));
});
