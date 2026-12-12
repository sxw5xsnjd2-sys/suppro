// Development-only tap timing. Logs how long a tap takes to reach each step
// (handler, navigation or paywall requested, destination focused, first frame)
// and what ran in between (RevenueCat calls, account-access requests, renders
// of components using subscription access). Lines start with "[tap-timing]".
// Nothing is recorded or logged in release builds.

const ENABLED = typeof __DEV__ !== "undefined" && __DEV__;
// A trace nobody finishes (a cancelled tap) stops counting after this long.
const TRACE_MAX_MS = 20000;

const now = () =>
  typeof performance !== "undefined" && typeof performance.now === "function"
    ? performance.now()
    : Date.now();

const loadedAt = now();
const tapCounts = new Map();
let activeTrace = null;

const elapsed = (trace) => Math.round(now() - trace.startedAt);

function currentTrace() {
  if (!activeTrace) return null;
  if (now() - activeTrace.startedAt > TRACE_MAX_MS) {
    activeTrace = null;
    return null;
  }
  return activeTrace;
}

function describe(details) {
  if (!details || typeof details !== "object") return "";
  const parts = Object.entries(details)
    .filter(([, value]) => value !== undefined)
    .map(([key, value]) => `${key}=${value}`);
  return parts.length > 0 ? ` (${parts.join(", ")})` : "";
}

// Starts timing a tap. Replaces any trace still running.
export function startTapTiming(name, details) {
  if (!ENABLED) return;
  const tapNumber = (tapCounts.get(name) ?? 0) + 1;
  tapCounts.set(name, tapNumber);
  activeTrace = { name, tapNumber, startedAt: now(), counts: new Map() };
  console.log(
    `[tap-timing] ${name} #${tapNumber}${tapNumber === 1 ? " (first)" : ""} tap, ${Math.round(
      (now() - loadedAt) / 1000,
    )}s after launch${describe(details)}`,
  );
}

// True while a tap started in the last few hundred ms is being timed, so a
// shared step (the paywall) doesn't restart a trace its caller began.
export function hasRecentTapTiming(withinMs = 500) {
  const trace = currentTrace();
  return Boolean(trace) && now() - trace.startedAt <= withinMs;
}

export function markTapTiming(step, details) {
  const trace = ENABLED ? currentTrace() : null;
  if (!trace) return;
  console.log(`[tap-timing] ${trace.name} #${trace.tapNumber} +${elapsed(trace)}ms ${step}${describe(details)}`);
}

// Logs the step, then what ran during the tap, and stops the trace. Returns
// the trace for markTapTimingFollowUp (null when nothing is timed).
export function finishTapTiming(step, details) {
  const trace = ENABLED ? currentTrace() : null;
  if (!trace) return null;
  markTapTiming(step, details);
  const counts = [...trace.counts.entries()].map(([key, value]) => `${key}=${value}`);
  console.log(
    `[tap-timing] ${trace.name} #${trace.tapNumber} during tap: ${
      counts.length > 0 ? counts.join(", ") : "nothing counted"
    }`,
  );
  activeTrace = null;
  return trace;
}

// Something a finished tap led to, much later (the paywall closing): timed
// from the same tap, whether or not another tap is being timed now.
export function markTapTimingFollowUp(trace, step, details) {
  if (!ENABLED || !trace) return;
  console.log(
    `[tap-timing] ${trace.name} #${trace.tapNumber} +${elapsed(trace)}ms ${step}${describe(details)}`,
  );
}

// The destination screen is focused: log it, then finish on the next frame,
// which is roughly when it is on screen.
export function markTapDestinationFocused(routeName) {
  const trace = ENABLED ? currentTrace() : null;
  if (!trace) return;
  markTapTiming("destination focused", { route: routeName });
  requestAnimationFrame(() => {
    if (activeTrace === trace) finishTapTiming("destination first frame", { route: routeName });
  });
}

// Stack screenListeners: a pushed page starts and finishes opening. Only the
// screen whose transition started first finishes the trace: a modal's inner
// first screen reports both at once, without animating.
export function tapTimingTransitionListeners({ route }) {
  return {
    transitionStart: (event) => {
      const trace = ENABLED ? currentTrace() : null;
      if (!trace || event.data?.closing) return;
      trace.openingRouteKey ??= route.key;
      markTapTiming("page starts opening", { route: route.name });
    },
    transitionEnd: (event) => {
      const trace = ENABLED ? currentTrace() : null;
      if (!trace || event.data?.closing || trace.openingRouteKey !== route.key) return;
      finishTapTiming("page fully open", { route: route.name });
    },
  };
}

// Counts an event (a request, a render) against the tap being timed.
export function countTapTimingEvent(name) {
  const trace = ENABLED ? currentTrace() : null;
  if (!trace) return;
  trace.counts.set(name, (trace.counts.get(name) ?? 0) + 1);
}

// Temporary, for comparing before and after the tap-delay fixes in a
// development build: true restores the old behaviour (every screen using
// subscription access re-renders on each navigation; the paywall re-checks
// purchases with RevenueCat before opening). Ignored in release builds.
// Delete with this comparison.
export const TAP_TIMING_BEFORE_FIX = ENABLED && false;
