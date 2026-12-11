/**
 * web/src/lib/delta-batch.test.ts — streamed text is applied once per frame,
 * in order, and never lost.
 */
import { describe, expect, it } from "vitest";
import { createDeltaBatcher } from "./delta-batch";

/** A fake frame clock: `frame()` runs what was scheduled; `available` turns frames off. */
function harness() {
  const applied: [string, string][] = [];
  let queued: (() => void) | null = null;
  let cancelled = 0;
  const clock = { available: true };
  const batcher = createDeltaBatcher({
    schedule: (cb) => {
      if (!clock.available) return null;
      queued = cb;
      return () => {
        cancelled++;
        queued = null;
      };
    },
    apply: (sessionId, delta) => applied.push([sessionId, delta]),
  });
  const frame = () => {
    const cb = queued;
    queued = null;
    cb?.();
  };
  return { batcher, applied, frame, clock, cancelled: () => cancelled };
}

describe("createDeltaBatcher", () => {
  it("joins the deltas of one frame into one apply per chat", () => {
    const h = harness();
    for (const d of ["he", "ll", "o"]) expect(h.batcher.push("a", d)).toBe(true);
    h.batcher.push("b", "x");
    expect(h.applied).toEqual([]);
    h.frame();
    expect(h.applied).toEqual([["a", "hello"], ["b", "x"]]);
  });

  it("flush applies queued text at once and cancels the frame (another event must come after it)", () => {
    const h = harness();
    h.batcher.push("a", "text");
    expect(h.batcher.has("a")).toBe(true);
    h.batcher.flush();
    expect(h.applied).toEqual([["a", "text"]]);
    expect(h.cancelled()).toBe(1);
    expect(h.batcher.has("a")).toBe(false);
    h.frame(); // the cancelled frame does nothing
    expect(h.applied).toHaveLength(1);
  });

  it("with no frame to wait for, queued text goes first and the new delta is applied by the caller", () => {
    const h = harness();
    h.batcher.push("a", "first ");
    h.batcher.flush();
    h.batcher.push("a", "queued ");
    h.frame();
    h.clock.available = false;
    expect(h.batcher.push("a", "now")).toBe(false);
    expect(h.applied).toEqual([["a", "first "], ["a", "queued "]]);
  });

  it("text pending when frames stop is applied before the caller's delta", () => {
    const h = harness();
    h.batcher.push("a", "pending ");
    // The page is hidden before the frame runs: the next push cannot wait.
    h.clock.available = false;
    // A frame is still scheduled, so this push queues behind it...
    expect(h.batcher.push("a", "more")).toBe(true);
    // ...and the visibility handler flushes everything in order.
    h.batcher.flush();
    expect(h.applied).toEqual([["a", "pending more"]]);
  });

  it("drop forgets a chat's queued text", () => {
    const h = harness();
    h.batcher.push("a", "gone");
    h.batcher.push("b", "kept");
    h.batcher.drop("a");
    h.frame();
    expect(h.applied).toEqual([["b", "kept"]]);
  });
});
