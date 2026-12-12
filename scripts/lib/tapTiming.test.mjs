import assert from "node:assert/strict";
import test from "node:test";

async function withLogs(run) {
  const lines = [];
  const original = console.log;
  console.log = (line) => lines.push(line);
  try {
    await run();
  } finally {
    console.log = original;
  }
  return lines;
}

test("tap timing logs steps and counts in development only", async () => {
  globalThis.__DEV__ = true;
  globalThis.requestAnimationFrame = (callback) => setTimeout(callback, 0);
  const timing = await import(`../../src/lib/tapTiming.js?dev=${Date.now()}`);
  assert.equal(timing.TAP_TIMING_BEFORE_FIX, false);

  const lines = await withLogs(async () => {
    timing.startTapTiming("tab:search");
    timing.countTapTimingEvent("subscriptionAccessRenders");
    timing.countTapTimingEvent("subscriptionAccessRenders");
    timing.markTapTiming("navigation requested");
    timing.markTapDestinationFocused("search");
    await new Promise((resolve) => setTimeout(resolve, 5));
    timing.startTapTiming("tab:search");
    timing.finishTapTiming("done");
  });

  assert.match(lines[0], /^\[tap-timing\] tab:search #1 \(first\) tap/u);
  assert.match(lines[1], /^\[tap-timing\] tab:search #1 \+\d+ms navigation requested$/u);
  assert.match(lines[2], /destination focused \(route=search\)$/u);
  assert.match(lines[3], /destination first frame \(route=search\)$/u);
  assert.equal(lines[4], "[tap-timing] tab:search #1 during tap: subscriptionAccessRenders=2");
  // A repeat tap is numbered, and steps after a finish aren't logged.
  assert.match(lines[5], /^\[tap-timing\] tab:search #2 tap/u);
  assert.equal(lines.at(-1), "[tap-timing] tab:search #2 during tap: nothing counted");
  const quiet = await withLogs(() => timing.markTapTiming("after finish"));
  assert.deepEqual(quiet, []);
});

test("tap timing does nothing in release builds", async () => {
  globalThis.__DEV__ = false;
  const timing = await import(`../../src/lib/tapTiming.js?release=${Date.now()}`);
  const lines = await withLogs(() => {
    timing.startTapTiming("tab:search");
    timing.finishTapTiming("done");
  });
  assert.deepEqual(lines, []);
  assert.equal(timing.TAP_TIMING_BEFORE_FIX, false);
});

test("a modal's inner screen doesn't end the trace before the modal has opened", async () => {
  globalThis.__DEV__ = true;
  const timing = await import(`../../src/lib/tapTiming.js?modal=${Date.now()}`);
  const outer = timing.tapTimingTransitionListeners({ route: { key: "modals-1", name: "(modals)" } });
  const inner = timing.tapTimingTransitionListeners({ route: { key: "info-1", name: "modal/supplement-info" } });
  const lines = await withLogs(() => {
    timing.startTapTiming("search:open-product");
    outer.transitionStart({ data: { closing: false } });
    inner.transitionStart({ data: { closing: false } });
    inner.transitionEnd({ data: { closing: false } });
    outer.transitionEnd({ data: { closing: false } });
  });
  const ends = lines.filter((line) => line.includes("page fully open"));
  assert.equal(ends.length, 1);
  assert.match(ends[0], /route=\(modals\)/u);
});
