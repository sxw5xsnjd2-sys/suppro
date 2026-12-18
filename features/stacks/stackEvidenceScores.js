import {
  CATALOG_TYPES,
  createSupplementProductCatalogId,
} from "@/features/supplements/catalog";
import { getTrackedSupplementEvidenceScores } from "@/features/supplements/getTrackedSupplementEvidenceScores";
import { STACK_ITEM_TYPES } from "@/features/stacks/stackPolicy";

// Scores never hold up a Stack for longer than this.
const SCORE_WAIT_MS = 5000;

function needsScore(item) {
  return (
    item?.type === STACK_ITEM_TYPES.SUPPLEMENT_PRODUCT &&
    Boolean(item.id) &&
    !Number.isFinite(item.evidenceScore)
  );
}

// The server reads a product's overall score from a stored copy that a nightly
// job fills in, so a newly added product has none yet. Home and the product
// page work the same score out from the product's ingredients; this does that
// for the products still missing one. Stored scores are left as they are, and
// a product that can't be scored stays "Not rated".
//
// Only the free overall score is used, for every tier.
export async function fillMissingStackScores(
  items,
  { loadScores = getTrackedSupplementEvidenceScores, waitMs = SCORE_WAIT_MS } = {}
) {
  const list = Array.isArray(items) ? items : [];
  const products = list.filter(needsScore).map((item) => ({
    id: item.key,
    catalogId: createSupplementProductCatalogId(item.id),
    catalogType: CATALOG_TYPES.SUPPLEMENT_PRODUCT,
  }));
  if (products.length === 0) return list;

  let timer;
  try {
    const scores = await Promise.race([
      loadScores(products),
      new Promise((resolve) => {
        timer = setTimeout(() => resolve(null), waitMs);
      }),
    ]);
    if (!scores) return list;
    return list.map((item) =>
      needsScore(item) && Number.isFinite(scores[item.key])
        ? { ...item, evidenceScore: Math.round(scores[item.key]) }
        : item
    );
  } catch (error) {
    console.warn("Failed to work out Stack evidence scores", error);
    return list;
  } finally {
    clearTimeout(timer);
  }
}
