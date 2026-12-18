import { createMeasurementWriter } from "./aggregate-measurement.js";

declare const EdgeRuntime: { waitUntil?: (promise: Promise<unknown>) => void } | undefined;

export function retainBackgroundTask(promise: Promise<unknown>) {
  if (typeof EdgeRuntime !== "undefined") EdgeRuntime?.waitUntil?.(promise);
}

export function edgeMeasurement(admin: unknown) {
  try {
    return createMeasurementWriter({
      admin,
      enabled: Deno.env.get("AGGREGATE_MEASUREMENT_ENABLED"),
      waitUntil: retainBackgroundTask,
    });
  } catch {
    return null;
  }
}
