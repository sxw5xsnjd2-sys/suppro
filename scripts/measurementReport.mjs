// One command for the Phase 1 measurement report:
//   npm run report:measurement
// Reads public.aggregate_measurement_report() (sealed quarters, service role only)
// or a saved JSON file, then prints a labelled plain-text report.
import "dotenv/config";
import { readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import path from "node:path";
import { MEASUREMENT_REPORT_USAGE, parseMeasurementReportArgs } from "./lib/measurementReportArgs.mjs";
import { renderAggregateMeasurementReport } from "./lib/aggregateMeasurementReport.mjs";

const here = path.dirname(fileURLToPath(import.meta.url));

async function loadReport(options) {
  if (options.input) {
    return JSON.parse(await readFile(options.input, "utf8"));
  }
  const supabaseUrl = process.env.SUPABASE_URL || process.env.EXPO_PUBLIC_SUPABASE_URL || "";
  const serviceRoleKey = process.env.SUPABASE_SERVICE_ROLE_KEY || process.env.INTERNAL_SERVICE_ROLE_KEY || "";
  if (!supabaseUrl || !serviceRoleKey) {
    throw new Error("SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY are required (or pass --input FILE).");
  }
  const { createClient } = await import("@supabase/supabase-js");
  const supabase = createClient(supabaseUrl, serviceRoleKey, {
    auth: { persistSession: false, autoRefreshToken: false },
  });
  const { data, error } = await supabase.rpc("aggregate_measurement_report");
  if (error) throw new Error(`aggregate_measurement_report failed: ${error.message}`);
  return data;
}

async function main() {
  const options = parseMeasurementReportArgs(process.argv.slice(2));
  if (options.help) {
    console.log(MEASUREMENT_REPORT_USAGE);
    return;
  }
  const data = await loadReport(options);
  if (![3, 4].includes(data?.schemaVersion) || !Array.isArray(data.quarters)) {
    throw new Error("Expected a quarterly measurement snapshot (schema 3 or 4).");
  }
  if (options.json) {
    console.log(JSON.stringify(data, null, 2));
    return;
  }
  const costsPath = options.costs ?? path.join(here, "measurement", "cost-assumptions.json");
  const costs = JSON.parse(await readFile(costsPath, "utf8"));
  console.log(renderAggregateMeasurementReport(data, {
    costs,
    testDataLabel: data?.meta?.testDataLabel ?? options.testDataLabel,
  }));
}

main().catch((error) => {
  console.error(error.message);
  console.error(MEASUREMENT_REPORT_USAGE);
  process.exitCode = 1;
});
