import { edgeMeasurement, retainBackgroundTask } from "./edge-measurement.ts";
import { createAiUsageMeter } from "./ai-usage.js";

export type AiUsageMeter = ReturnType<typeof createAiUsageMeter>;

export function createAiUsageLedger({
  adminSupabase, memberId, operator = false,
}: {
  adminSupabase: unknown;
  memberId?: string;
  operator?: boolean;
}): AiUsageMeter {
  const writer = edgeMeasurement(adminSupabase);
  if (!writer) return { fetch: (input, init) => fetch(input, init) };
  return createAiUsageMeter({
    record: (row: Record<string, unknown>) => writer.usage(memberId, row, operator),
    waitUntil: retainBackgroundTask,
  });
}
