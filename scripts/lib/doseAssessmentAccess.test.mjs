import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import {
  isDoseAssessment,
  resolveDoseStatusDisplay,
} from "../../features/supplements/doseAssessmentAccess.js";

function source(path) {
  return readFileSync(new URL(`../../${path}`, import.meta.url), "utf8");
}

function ingredient(doseBand, statusLabel) {
  return { doseBand, dosePresentation: { statusLabel, displayText: "500 mg" } };
}

test("dose-adequacy assessments are Premium; free members get an upgrade prompt instead", () => {
  for (const [band, label] of [
    ["optimal", "Meets target dose"],
    ["effective_below_target", "Effective, slightly below target"],
    ["underdosed", "Underdosed"],
    ["severely_underdosed", "Severely underdosed"],
    ["above_target", "Above target range"],
  ]) {
    const item = ingredient(band, label);
    assert.equal(isDoseAssessment(item), true, band);
    assert.deepEqual(resolveDoseStatusDisplay({ ingredient: item, hasActiveAccess: false }), {
      kind: "locked",
    });
    assert.deepEqual(resolveDoseStatusDisplay({ ingredient: item, hasActiveAccess: true }), {
      kind: "assessment",
      label,
      doseBand: band,
    });
  }
});

test("neutral dose statuses aren't assessments and show for everyone", () => {
  for (const label of ["Dose target unavailable", "Dose could not be analysed", "Dose unavailable"]) {
    assert.deepEqual(
      resolveDoseStatusDisplay({ ingredient: ingredient(null, label), hasActiveAccess: false }),
      { kind: "status", label }
    );
  }
  assert.deepEqual(resolveDoseStatusDisplay({ ingredient: ingredient("underdosed", "") }), {
    kind: "none",
  });
});

test("product details keep label amounts free and lock only the assessment pill", () => {
  const detail = source("app/(modals)/modal/supplement-info.jsx");
  // The label amount is rendered independently of the assessment.
  assert.match(detail, /const dosageDisplay = String\(\s*item\?\.dosePresentation\?\.displayText/u);
  assert.match(detail, /doseStatusDisplay\.kind === "locked" \? \(/u);
  assert.match(detail, /Dose check · Premium/u);
  assert.match(
    detail,
    /onPress=\{\(\) => \{\s*startTapTiming\("premium:dose-check"\);\s*openSubscriptionPaywall\(\);\s*\}\}/u
  );
});

test("the tracker's evidence badges come from the free overall score for every member", () => {
  const home = source("app/(tabs)/index.jsx");
  assert.match(home, /if \(!supplements\?\.length\) \{\s*setRatingBySupplementId\(\{\}\);/u);
  assert.doesNotMatch(home, /if \(!hasActiveAccess \|\| !supplements\?\.length\)/u);
  // The badge mapping is unchanged.
  const dots = source("components/common/ui/EvidenceDots.jsx");
  assert.match(dots, /badgeLabel: "GOOD EVIDENCE"/u);
  assert.match(dots, /badgeLabel: "POOR EVIDENCE"/u);
});
