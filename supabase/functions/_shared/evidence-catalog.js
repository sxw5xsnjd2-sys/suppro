// SUPPRO's evidence catalogue for AI chat, built on the server from the
// database (the same query as premium-content's evidence_catalog), so the
// model never relies on a copy sent by the app. Mirrors buildEvidenceCatalog
// in app/(modals)/modal/ai-chat.jsx. Pure module for Node tests.

export const EVIDENCE_CATALOG_LISTED_STATUSES = Object.freeze(["approved", "pending"])
export const EVIDENCE_CATALOG_SELECT =
  "id, name, status, evidence_score, supplement_benefits(label, supplement_name, score, icon)"

const MAX_SUPPLEMENTS_PER_BENEFIT = 5
const BENEFIT_TONE_RANK = {
  gold: 0,
  silver: 1,
  bronze: 2,
}

export function buildEvidenceCatalog(rows) {
  const byBenefit = Object.create(null);
  const benefitRoutes = Object.create(null);
  const bySupplement = Object.create(null);
  const normalizedRows = (rows ?? [])
    .filter((row) => row && row.id)
    .map((row, index) => {
      const fallbackBenefitName = Array.isArray(row.supplement_benefits)
        ? row.supplement_benefits.find(
            (item) => typeof item?.supplement_name === "string",
          )?.supplement_name
        : null;

      const name =
        typeof row.name === "string" && row.name.trim()
          ? row.name.trim()
          : typeof fallbackBenefitName === "string" &&
              fallbackBenefitName.trim()
            ? fallbackBenefitName.trim()
            : null;

      const benefitEntries = Array.isArray(row.supplement_benefits)
        ? row.supplement_benefits
            .map((item) => {
              const label =
                typeof item?.label === "string" ? item.label.trim() : "";
              const rankingScore = Number.isFinite(item?.score)
                ? item.score
                : Number.isFinite(item?.benefit_score)
                  ? item.benefit_score
                  : Number.isFinite(item?.ranking_score)
                    ? item.ranking_score
                    : null;

              if (!label) return null;

              return {
                label,
                rankingScore,
                icon: item?.icon ?? null,
              };
            })
            .filter(Boolean)
        : [];

      return {
        id: row.id,
        sourceIndex: index,
        name,
        evidenceScore:
          typeof row.evidence_score === "number" &&
          Number.isFinite(row.evidence_score)
            ? row.evidence_score
            : null,
        benefits: benefitEntries.map((item) => item.label),
        benefitEntries,
      };
    })
    .filter((row) => typeof row.name === "string" && row.name);

  normalizedRows.forEach((row) => {
    bySupplement[row.id] = {
      id: row.id,
      name: row.name,
      evidenceScore: row.evidenceScore,
      benefits: row.benefits,
    };

    row.benefitEntries.forEach((benefit) => {
      if (!byBenefit[benefit.label]) byBenefit[benefit.label] = [];
      byBenefit[benefit.label].push({
        id: row.id,
        name: row.name,
        evidenceScore: row.evidenceScore,
        rankingScore: benefit.rankingScore,
        icon: benefit.icon,
        sourceIndex: row.sourceIndex,
      });
    });
  });

  Object.keys(byBenefit).forEach((benefit) => {
    benefitRoutes[benefit] = `/benefit-ranking?label=${encodeURIComponent(
      benefit,
    )}`;
    byBenefit[benefit] = byBenefit[benefit]
      .sort((a, b) => {
        const rankingDelta = (b.rankingScore ?? -1) - (a.rankingScore ?? -1);
        if (rankingDelta !== 0) {
          return rankingDelta;
        }

        const toneDelta =
          (BENEFIT_TONE_RANK[a.icon] ?? Number.MAX_SAFE_INTEGER) -
          (BENEFIT_TONE_RANK[b.icon] ?? Number.MAX_SAFE_INTEGER);
        if (toneDelta !== 0) {
          return toneDelta;
        }

        const evidenceDelta = (b.evidenceScore ?? -1) - (a.evidenceScore ?? -1);
        if (evidenceDelta !== 0) {
          return evidenceDelta;
        }

        const nameDelta = String(a.name).localeCompare(String(b.name));
        if (nameDelta !== 0) {
          return nameDelta;
        }

        return (a.sourceIndex ?? 0) - (b.sourceIndex ?? 0);
      })
      .slice(0, MAX_SUPPLEMENTS_PER_BENEFIT);
  });

  const topOverall = normalizedRows
    .slice()
    .sort((a, b) => (b.evidenceScore ?? -1) - (a.evidenceScore ?? -1))
    .slice(0, 12)
    .map((row) => ({
      id: row.id,
      name: row.name,
      evidenceScore: row.evidenceScore,
      benefits: row.benefits,
    }));

  return {
    topOverall,
    byBenefit,
    benefitRoutes,
    bySupplement,
  };
}

// Cached per function instance: the catalogue changes rarely, and a cache hit
// keeps chat from waiting on the database.
export function createEvidenceCatalogLoader({ loadRows, ttlMs = 10 * 60 * 1000, now = () => Date.now() }) {
  let cached = null
  let inFlight = null
  return async function loadEvidenceCatalog() {
    if (cached && now() - cached.at < ttlMs) return cached.catalog
    if (!inFlight) {
      inFlight = Promise.resolve()
        .then(() => loadRows())
        .then((rows) => {
          const catalog = buildEvidenceCatalog(rows)
          cached = { catalog, at: now() }
          return catalog
        })
        .finally(() => {
          inFlight = null
        })
    }
    try {
      return await inFlight
    } catch {
      // Without the catalogue the chat still answers from the member's data.
      return cached?.catalog ?? buildEvidenceCatalog([])
    }
  }
}
