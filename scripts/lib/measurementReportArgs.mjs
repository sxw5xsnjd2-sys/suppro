export function parseMeasurementReportArgs(argv) {
  const options = {};
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    const [flag, inline] = arg.includes("=") ? arg.split(/=(.*)/s, 2) : [arg, undefined];
    const value = () => {
      const v = inline ?? argv[++i];
      if (v === undefined || v === "") throw new Error(`${flag} needs a value`);
      return v;
    };
    switch (flag) {
      case "--input": options.input = value(); break;
      case "--costs": options.costs = value(); break;
      case "--label-test-data": options.testDataLabel = value(); break;
      case "--json": options.json = true; break;
      case "--help":
      case "-h": options.help = true; break;
      default: throw new Error(`Unknown option: ${arg}`);
    }
  }
  return options;
}

export const MEASUREMENT_REPORT_USAGE = `Usage: npm run report:measurement -- [options]

  The live aggregate report shows fixed closed UTC quarters.
  --costs FILE             provider cost assumptions
                           (default scripts/measurement/cost-assumptions.json)
  --input FILE             render a saved quarterly snapshot
                           instead of querying the database
  --label-test-data LABEL  label a synthetic input report
  --json                   print the raw JSON instead of the text report

Querying the database needs SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY in the
environment (never commit them). The query is one read-only function call.`;
