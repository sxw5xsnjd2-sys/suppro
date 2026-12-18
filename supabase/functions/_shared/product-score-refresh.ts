import {
  createSupabaseProductScoreRepository,
  PRODUCT_SCORE_CALCULATION_VERSION,
  runProductScoreRefresh,
} from "./product-ranking-worker.js";

declare const EdgeRuntime:
  | { waitUntil?: (promise: Promise<unknown>) => void }
  | undefined;

// A save that lands while its product is being scored is picked up by another
// round. Past this many, the nightly job finishes the work.
const MAX_SCORE_ROUNDS = 3;
const SCORE_READ_TIMEOUT_MS = 10_000;

function trimString(value: unknown) {
  return typeof value === "string" ? value.trim() : "";
}

function isUnavailableRpcError(error: Record<string, unknown> | null) {
  const code = trimString(error?.code);
  const message = trimString(error?.message).toLowerCase();
  return (
    code === "42883" ||
    code === "PGRST202" ||
    message.includes("could not find the function")
  );
}

export async function enqueueProductScoreRefresh({
  adminSupabase,
  productId,
  reason,
  calculationVersion = PRODUCT_SCORE_CALCULATION_VERSION,
}: {
  adminSupabase: any;
  productId: string;
  reason: string;
  calculationVersion?: string;
}) {
  const canonicalProductId = trimString(productId);
  if (!canonicalProductId) return false;

  const { error } = await adminSupabase.rpc("enqueue_product_score_refresh", {
    p_product_id: canonicalProductId,
    p_invalidation_reason: trimString(reason) || "canonical_product_changed",
    p_calculation_version: calculationVersion,
  });
  if (!error) return true;
  if (isUnavailableRpcError(error)) {
    console.warn("[product-score-refresh] queue RPC is not deployed yet");
    return false;
  }
  throw new Error(`[enqueue_product_score_refresh] ${error.message}`);
}

export async function enqueueProductScoreRefreshForSupplement({
  adminSupabase,
  supplementId,
  reason,
  calculationVersion = PRODUCT_SCORE_CALCULATION_VERSION,
}: {
  adminSupabase: any;
  supplementId: string;
  reason: string;
  calculationVersion?: string;
}) {
  const canonicalSupplementId = trimString(supplementId);
  if (!canonicalSupplementId) return false;

  const { error } = await adminSupabase.rpc(
    "enqueue_product_score_refresh_for_supplement",
    {
      p_supplement_id: canonicalSupplementId,
      p_invalidation_reason: trimString(reason) ||
        "canonical_supplement_changed",
      p_calculation_version: calculationVersion,
    },
  );
  if (!error) return true;
  if (isUnavailableRpcError(error)) {
    console.warn(
      "[product-score-refresh] linked-product queue RPC is not deployed yet",
    );
    return false;
  }
  throw new Error(
    `[enqueue_product_score_refresh_for_supplement] ${error.message}`,
  );
}

// Scores one product that has just been saved, through the same queue, scoring
// and commit as the nightly refresh-product-scores job. Never throws: whatever
// isn't finished here stays queued for that job.
//
//   "scored"  the stored score (or "can't be scored") is up to date
//   "queued"  left for another worker or the nightly job
export async function refreshProductScore({
  adminSupabase,
  productId,
  reason,
  calculationVersion = PRODUCT_SCORE_CALCULATION_VERSION,
}: {
  adminSupabase: any;
  productId: string;
  reason: string;
  calculationVersion?: string;
}): Promise<"scored" | "queued"> {
  try {
    const canonicalProductId = trimString(productId);
    // The save queued the product already; this marks it as changed now, so a
    // worker that is part-way through it knows to go again.
    const queued = await enqueueProductScoreRefresh({
      adminSupabase,
      productId: canonicalProductId,
      reason,
      calculationVersion,
    });
    if (!queued) return "queued";

    const repository = createSupabaseProductScoreRepository(adminSupabase);
    const oneProduct = {
      ...repository,
      async claim({ workerId }: { workerId: string }) {
        const { data, error } = await adminSupabase.rpc(
          "claim_product_score_refresh",
          {
            p_product_id: canonicalProductId,
            p_worker_id: workerId,
            p_calculation_version: calculationVersion,
          },
        );
        if (error) {
          throw new Error(`[claim_product_score_refresh] ${error.message}`);
        }
        return data ?? [];
      },
      load: (productIds: string[]) =>
        repository.load(productIds, {
          signal: AbortSignal.timeout(SCORE_READ_TIMEOUT_MS),
        }),
    };

    let outcome: "scored" | "queued" = "queued";
    for (let round = 0; round < MAX_SCORE_ROUNDS; round += 1) {
      const result = await runProductScoreRefresh({
        repository: oneProduct,
        limit: 1,
        workerId: `on-save:${crypto.randomUUID()}`,
        calculationVersion,
      });
      if (result.requested === 0) return outcome;
      if (result.failed > 0) return "queued";
      outcome = "scored";
    }
    return outcome;
  } catch {
    console.warn("[product-score-refresh] left for the nightly job");
    return "queued";
  }
}

// The same, after the response: the caller never waits for it.
export function refreshProductScoreInBackground(
  request: Parameters<typeof refreshProductScore>[0],
  onFinished?: (outcome: "scored" | "queued") => void,
) {
  const work = refreshProductScore(request)
    .then((outcome) => onFinished?.(outcome))
    .catch(() => {});
  if (typeof EdgeRuntime !== "undefined") EdgeRuntime?.waitUntil?.(work);
}
