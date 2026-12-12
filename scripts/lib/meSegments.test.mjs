import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

function source(relativePath) {
  return readFileSync(new URL(relativePath, import.meta.url), "utf8");
}

async function loadRouteCompatibility() {
  const moduleSource = source("../../src/lib/routeCompatibility.js");
  return import(
    `data:text/javascript;base64,${Buffer.from(moduleSource).toString("base64")}`
  );
}

test("Me segment contract defaults safely and maps legacy links to Me sub-pages", async () => {
  const {
    ME_ROUTES,
    ME_SEGMENTS,
    getMeCompatibilityHref,
    resolveMeSegment,
  } = await loadRouteCompatibility();

  assert.deepEqual(ME_SEGMENTS, {
    STATS: "stats",
    HEALTH: "health",
  });
  assert.deepEqual(ME_ROUTES, {
    HOME: "/profile",
    STACK: "/me/stack",
    ADHERENCE: "/me/adherence",
    HEALTH: "/me/health",
    PRIVACY: "/me/privacy",
    BLOCKED: "/me/blocked",
    COMMUNITY: "/me/community",
    PEOPLE: "/people",
  });
  assert.equal(resolveMeSegment(), "stats");
  assert.equal(resolveMeSegment("unknown"), "stats");
  assert.equal(resolveMeSegment(["health", "stats"]), "health");
  assert.equal(resolveMeSegment(" HEALTH "), "health");
  assert.equal(getMeCompatibilityHref("stats"), "/me/adherence");
  assert.equal(getMeCompatibilityHref("health"), "/me/health");
  assert.equal(getMeCompatibilityHref("unknown"), "/me/adherence");
});

test("Me is a profile homepage with one screen shell and the agreed menu", () => {
  const profile = source("../../app/(tabs)/profile.jsx");

  assert.equal((profile.match(/<BackdropScreen/gu) ?? []).length, 1);
  assert.equal((profile.match(/<AppHeader/gu) ?? []).length, 1);
  assert.equal((profile.match(/<ChatFloatingButton/gu) ?? []).length, 1);
  assert.match(profile, /<ProfileHeader /u);
  assert.match(profile, /<ProfileAvatar/u);
  for (const label of [
    "My Stack",
    "Adherence",
    "Health",
    "Profile & Privacy",
    "Settings",
  ]) {
    assert.match(profile, new RegExp(`label: "${label}"`, "u"));
  }
  assert.doesNotMatch(profile, /accessibilityRole="tablist"/u);
  assert.doesNotMatch(profile, /<StatsContent/u);
  assert.doesNotMatch(profile, /<HealthContent/u);
  assert.match(profile, /router\.push\(getMeCompatibilityHref\(legacySegment\)\)/u);
});

test("Profile and Stack stay free while Adherence and Health keep the Premium gate", () => {
  const profile = source("../../app/(tabs)/profile.jsx");
  const adherence = source("../../app/me/adherence.jsx");
  const health = source("../../app/me/health.jsx");
  const stack = source("../../app/me/stack.jsx");
  const privacy = source("../../app/me/privacy.jsx");

  assert.match(
    profile,
    /openPremiumRoute\("me_adherence", ME_ROUTES\.ADHERENCE\)/u,
  );
  assert.match(profile, /openPremiumRoute\("me_health", ME_ROUTES\.HEALTH\)/u);
  assert.match(profile, /runWithSubscriptionAccess\(actionName, \(\) => router\.push\(href\)\)/u);
  assert.match(profile, /onPress: \(\) => router\.push\(ME_ROUTES\.STACK\)/u);
  assert.match(profile, /onPress: \(\) => router\.push\(ME_ROUTES\.PRIVACY\)/u);

  assert.match(adherence, /hasActiveAccess \? \(\s*<StatsContent \/>/u);
  assert.match(adherence, /<PremiumLockedCard/u);
  assert.match(health, /hasActiveAccess \? \(\s*<HealthContent/u);
  assert.match(health, /<PremiumLockedCard/u);

  for (const content of [stack, privacy]) {
    assert.doesNotMatch(content, /useSubscriptionAccess/u);
    assert.doesNotMatch(content, /PremiumLockedCard/u);
  }
});

test("Stats and Health feature content do not duplicate routed screen concerns", () => {
  const stats = source("../../features/stats/components/StatsContent.jsx");
  const health = source("../../features/health/components/HealthContent.jsx");

  for (const content of [stats, health]) {
    assert.doesNotMatch(content, /BackdropScreen/u);
    assert.doesNotMatch(content, /AppHeader/u);
    assert.doesNotMatch(content, /ChatFloatingButton/u);
    assert.doesNotMatch(content, /useSubscriptionAccess/u);
    assert.doesNotMatch(content, /useSafeAreaInsets/u);
  }

  assert.match(stats, /export function StatsContent/u);
  assert.match(health, /export function HealthContent/u);
  assert.match(health, /requireSubscriptionAccess/u);
  assert.match(health, /AddMetricModal/u);
  assert.match(health, /router\.push\(`\/health\/\$\{m\.key\}`\)/u);
});

test("Health keeps Apple-only modules behind a platform guard and Android manual state", () => {
  const health = source("../../features/health/components/HealthContent.jsx");
  const platform = source("../../features/health/platform.js");
  const appleHealth = source("../../features/health/appleHealth.js");

  assert.match(platform, /Platform\.OS === "ios"/u);
  assert.match(
    health,
    /IS_APPLE_HEALTH_SUPPORTED_PLATFORM \? \([\s\S]*IOSHealthConnectionCtaSlot/u,
  );
  assert.match(health, /require\([\s\S]*IOSHealthConnectionCta/u);
  assert.match(health, /Manual tracking/u);
  assert.match(appleHealth, /if \(Platform\.OS !== "ios"\) return null/u);
});

test("metric detail preserves its route and has a safe direct-link fallback to Health in Me", () => {
  const metricDetail = source("../../app/health/[metric].jsx");

  assert.match(metricDetail, /export default function MetricDetailScreen/u);
  assert.match(metricDetail, /fallbackHref: "\/me\/health"/u);
  assert.match(metricDetail, /accessibilityLabel="Go back to Health"/u);
  assert.match(metricDetail, /accessibilityRole="tablist"/u);
});
