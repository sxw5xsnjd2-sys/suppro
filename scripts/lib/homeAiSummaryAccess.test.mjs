import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import {
  isFreeAction,
  PREMIUM_ACTIONS,
} from "../../features/subscriptions/featureAccess.js";

const read = (path) => readFileSync(new URL(`../../${path}`, import.meta.url), "utf8");
const home = read("app/(tabs)/index.jsx");
const premiumSummary = home.slice(
  home.indexOf("const PremiumAISummary = React.memo("),
  home.indexOf("export default function HomeScreen()"),
);
const homeScreen = home.slice(home.indexOf("export default function HomeScreen()"));

test("the AI summary is a Premium action", () => {
  assert.equal(PREMIUM_ACTIONS.AI_SUMMARY, "ai_summary");
  assert.equal(isFreeAction("ai_summary"), false);
});

test("Home shows the summary only for Premium and a locked card otherwise", () => {
  assert.match(
    homeScreen,
    /\{subscriptionStatusView === SUBSCRIPTION_STATUS_VIEWS\.PREMIUM \? \([\s\S]*?<PremiumAISummary\s*key=\{accountId \?\? "no-account"\}[\s\S]*?\) : \(\s*<LockedAISummaryCard\s*checking=\{subscriptionStatusView === SUBSCRIPTION_STATUS_VIEWS\.CHECKING\}\s*onPress=\{\(\) => requireSubscriptionAccess\("ai_summary"\)\}/u,
  );
  // The locked card: padlock, Premium badge and the fixed message, no summary.
  const locked = home.slice(
    home.indexOf("function LockedAISummaryCard("),
    home.indexOf("function SupplementRow("),
  );
  assert.match(home, /"Unlock personalised insights into your supplement routine and health trends\."/u);
  assert.match(locked, /name="lock-closed"/u);
  assert.match(locked, />Premium<\/Text>/u);
  // The whole card is the button, with a clear call to action; while the
  // status loads it's a plain placeholder (no offer flashing for Premium).
  assert.match(locked, /<AISummaryFrame\s*accessibilityLabel=[\s\S]*?accessibilityHint="Opens SUPPRO Premium"\s*onPress=\{onPress\}/u);
  assert.match(locked, /Unlock with Premium/u);
  assert.match(locked, /if \(checking\) \{[\s\S]*?accessibilityLabel="Your AI summary, loading"/u);
  // Premium and Free share one look: the brand gradient frame.
  const frame = home.slice(home.indexOf("function AISummaryFrame("), home.indexOf("function AISummaryHeading("));
  assert.match(frame, /colors=\{appTheme\.gradients\.accent\}/u);
  assert.match(frame, /accessibilityRole="button"/u);
  const premiumCard = home.slice(home.indexOf("function AISummaryCard("), home.indexOf("const AI_SUMMARY_LOCKED_MESSAGE"));
  assert.match(premiumCard, /<AISummaryFrame>/u);
  assert.doesNotMatch(premiumCard, /Premium<\/Text>|Unlock with Premium/u);
  assert.doesNotMatch(locked, /summary=|\baiSummaryText\b|AsyncStorage/u);
});

test("nothing about the summary is read, fetched or worked out outside the Premium component", () => {
  for (const pattern of [
    /AI_SUMMARY_CACHE_KEY/u,
    /functions\/v1\/ai-supplement/u,
    /buildFallbackAiSummary\(/u,
    /aiSummaryInput/u,
    /useIsFocused\(\)/u,
    /getEffectiveEntries/u,
  ]) {
    assert.doesNotMatch(homeScreen, pattern);
    assert.match(premiumSummary, pattern);
  }
  // Tracking and the free evidence badges stay on Home for everyone.
  assert.match(homeScreen, /getTrackedSupplementEvidenceScores\(supplements\)/u);
  assert.match(homeScreen, /toggleTaken/u);
});

test("a cached summary is only shown to the account it was made for", () => {
  assert.match(
    premiumSummary,
    /cached &&\s*accountId &&\s*cached\.accountId === accountId &&\s*cached\.privacyVersion === AI_PRIVACY_VERSION &&\s*cached\.generatedForDate === today/u,
  );
  assert.equal(premiumSummary.match(/accountId,\s*generatedForDate: today,/gu)?.length, 2);
  assert.match(home, /accountId: typeof parsed\.accountId === "string" \? parsed\.accountId : null,/u);
  assert.match(premiumSummary, /\}, \[accountId, aiSummaryInput, isFocused, privacyRevision, today\]\);/u);
  // Signing out still clears the cache.
  assert.match(read("src/lib/localDataCleanup.js"), /AI_SUMMARY_CACHE_STORAGE_KEY,\s*RECENT_SUPPLEMENT_SEARCHES_STORAGE_KEY,/u);
});

test("ai-supplement checks the Premium entitlement before any summary or chat work", () => {
  const edge = read("supabase/functions/ai-supplement/index.ts");
  const entitlement = edge.indexOf("await assertActiveRevenueCatEntitlement({");
  assert.ok(entitlement > edge.indexOf("await authenticateSupabaseUser({"));
  // Refused before any work: "not Premium" (403) as RevenueCat's check says,
  // anything else as a generic "couldn't check" (Phase 0: no internals).
  const gate = edge.slice(entitlement, edge.indexOf('if (mode === "chat")'));
  assert.match(gate, /entitlementAccess\.ok === false/);
  assert.match(gate, /entitlementAccess\.status === 403/);
  assert.match(gate, /return jsonResponse\(entitlementAccess\.body, entitlementAccess\.status\)/);
  assert.match(gate, /access_temporarily_unavailable/);
  assert.ok(entitlement < edge.indexOf('if (mode === "chat")'));
  assert.ok(entitlement < edge.indexOf("buildAiSummaryResponse("));
  assert.ok(entitlement < edge.indexOf("api.openai.com"));
  // Inactive is refused; RevenueCat failing is never treated as Premium.
  const revenueCat = read("supabase/functions/_shared/revenuecat.ts");
  assert.match(revenueCat, /if \(!isRevenueCatEntitlementActive\(entitlement\)\) \{\s*return \{\s*ok: false as const,\s*status: 403,/u);
  assert.match(revenueCat, /status: 502,\s*body: \{\s*error: "RevenueCat entitlement check failed\.",/u);
});
