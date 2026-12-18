import Constants from "expo-constants";

const manifestExtra = Constants.manifest?.extra ?? {};
const manifest2Extra = Constants.manifest2?.extra?.expoClient?.extra ?? {};
const expoConfigExtra = Constants.expoConfig?.extra ?? {};
const expoGoConfigExtra = Constants.expoGoConfig?.extra ?? {};

function firstNonEmptyString(candidates) {
  for (const candidate of candidates) {
    if (typeof candidate === "string") {
      const trimmed = candidate.trim();
      if (trimmed) return trimmed;
    }
  }
  return "";
}

function describeSource(value, source) {
  return value ? source : "missing";
}

function maskValue(value) {
  if (!value) return "(missing)";
  if (value.length <= 12) return `${value.slice(0, 4)}...`;
  return `${value.slice(0, 8)}...${value.slice(-4)}`;
}

const processEnvUrl = process.env.EXPO_PUBLIC_SUPABASE_URL?.trim() ?? "";
const expoExtraUrl = firstNonEmptyString([
  expoConfigExtra?.supabaseUrl,
  manifestExtra?.supabaseUrl,
  manifest2Extra?.supabaseUrl,
  expoGoConfigExtra?.supabaseUrl,
]);

const processEnvAnonKey = process.env.EXPO_PUBLIC_SUPABASE_ANON_KEY?.trim() ?? "";
const expoExtraAnonKey = firstNonEmptyString([
  expoConfigExtra?.supabaseAnonKey,
  manifestExtra?.supabaseAnonKey,
  manifest2Extra?.supabaseAnonKey,
  expoGoConfigExtra?.supabaseAnonKey,
]);

const processEnvEnableDsldLookup =
  process.env.EXPO_PUBLIC_ENABLE_DSLD_LOOKUP?.trim() ?? "";
const expoExtraEnableDsldLookup = firstNonEmptyString([
  expoConfigExtra?.enableDsldLookup,
  manifestExtra?.enableDsldLookup,
  manifest2Extra?.enableDsldLookup,
  expoGoConfigExtra?.enableDsldLookup,
]);

// The website that opens shared Stack links, for example
// https://www.suppro.co.uk. Leave unset until it hosts the files described in
// docs/stack-links.md: links then use suppro://.
export const STACK_LINK_ORIGIN =
  process.env.EXPO_PUBLIC_STACK_LINK_ORIGIN?.trim() ?? "";

export const SUPABASE_URL = processEnvUrl || expoExtraUrl;
export const SUPABASE_ANON_KEY = processEnvAnonKey || expoExtraAnonKey;
// Product-data provider credentials (Healthcare API, Go-UPC, EAN-Search) are
// Edge Function secrets used by scan-barcode. Anything read here is shipped
// inside the app, so never add a provider key to this file or Expo extra.
export const ENABLE_DSLD_LOOKUP =
  (processEnvEnableDsldLookup || expoExtraEnableDsldLookup).toLowerCase() ===
  "true";
export const IS_DEVELOPMENT_BUILD = __DEV__ === true;

function getConsoleMethod(level) {
  switch (level) {
    case "debug":
      return console.debug;
    case "info":
      return console.info;
    case "warn":
      return console.warn;
    case "error":
      return console.error;
    case "log":
    default:
      return console.log;
  }
}

function writeDiagnostic(level, message, details) {
  const log = getConsoleMethod(level);

  if (typeof details === "undefined") {
    log(message);
    return;
  }

  log(message, details);
}

export function logBuildAwareDiagnostic(
  level,
  message,
  { developmentDetails, productionDetails } = {}
) {
  const details = IS_DEVELOPMENT_BUILD
    ? developmentDetails
    : productionDetails;
  writeDiagnostic(level, message, details);
}

export function logDevelopmentDiagnostic(level, message, details) {
  if (!IS_DEVELOPMENT_BUILD) {
    return;
  }

  writeDiagnostic(level, message, details);
}

export function getSupabaseRuntimeDiagnostics() {
  return {
    urlPresent: Boolean(SUPABASE_URL),
    anonKeyPresent: Boolean(SUPABASE_ANON_KEY),
    dsldLookupEnabled: ENABLE_DSLD_LOOKUP,
    urlSource: describeSource(SUPABASE_URL, processEnvUrl ? "process.env" : "expo.extra"),
    anonKeySource: describeSource(
      SUPABASE_ANON_KEY,
      processEnvAnonKey ? "process.env" : "expo.extra"
    ),
    urlPreview: maskValue(SUPABASE_URL),
    anonKeyPreview: maskValue(SUPABASE_ANON_KEY),
  };
}

export const MISSING_SUPABASE_CONFIG_MESSAGE =
  "Missing Supabase config. Set EXPO_PUBLIC_SUPABASE_URL and EXPO_PUBLIC_SUPABASE_ANON_KEY locally and in the EAS build environment, then rebuild the dev client.";

export function logSupabaseRuntimeDiagnostics() {
  const diagnostics = getSupabaseRuntimeDiagnostics();
  logDevelopmentDiagnostic("log", "[supabase-config]", diagnostics);
}

export function assertSupabaseConfig() {
  if (!SUPABASE_URL || !SUPABASE_ANON_KEY) {
    logBuildAwareDiagnostic("error", "[supabase-config] missing configuration", {
      developmentDetails: getSupabaseRuntimeDiagnostics(),
      productionDetails: {
        urlPresent: Boolean(SUPABASE_URL),
        anonKeyPresent: Boolean(SUPABASE_ANON_KEY),
      },
    });
    throw new Error(MISSING_SUPABASE_CONFIG_MESSAGE);
  }
}
