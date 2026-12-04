/**
 * web/src/lib/motion.test.ts — vs-anim: the count-up maths behind Home's stat
 * tiles (reaches its target, eases out, zero duration under reduced motion or
 * for 0 / a non-number), the wizard's slide direction and the stagger cap.
 */
import { describe, expect, it } from "vitest";
import { COUNT_UP_MS, countUpDuration, countUpValue, easeOutCubic, staggerIndex, stepDirection } from "./motion";

/** Drive a count-up the way useCountUp does: one value per ~16 ms frame until it lands. */
function frames(target: number, reduced: boolean): number[] {
  const dur = countUpDuration(target, reduced);
  const out: number[] = [];
  for (let t = 0; ; t += 16) {
    const v = countUpValue(0, target, t, dur);
    out.push(v);
    if (v === target && t >= dur) return out;
    if (out.length > 1000) throw new Error("never landed");
  }
}

describe("count-up (Home stats)", () => {
  it("runs ~400 ms for a positive number and lands exactly on the target", () => {
    expect(countUpDuration(7, false)).toBe(COUNT_UP_MS);
    expect(COUNT_UP_MS).toBeGreaterThanOrEqual(300);
    expect(COUNT_UP_MS).toBeLessThanOrEqual(500);
    const seq = frames(42, false);
    expect(seq[0]).toBe(0);
    expect(seq[seq.length - 1]).toBe(42);
    expect(seq.length).toBeGreaterThan(10);
    // Never goes backwards or overshoots.
    for (let i = 1; i < seq.length; i++) expect(seq[i]!).toBeGreaterThanOrEqual(seq[i - 1]!);
    expect(Math.max(...seq)).toBe(42);
    expect(countUpValue(0, 42, COUNT_UP_MS * 2, COUNT_UP_MS)).toBe(42);
  });

  it("has zero duration under reduced motion: the first frame is the target", () => {
    expect(countUpDuration(42, true)).toBe(0);
    expect(frames(42, true)).toEqual([42]);
    expect(countUpValue(0, 42, 0, 0)).toBe(42);
  });

  it("skips 0, negatives and anything that is not a number (the '—' tile)", () => {
    expect(countUpDuration(0, false)).toBe(0);
    expect(countUpDuration(-3, false)).toBe(0);
    expect(countUpDuration(Number.NaN, false)).toBe(0);
    expect(countUpDuration(Number("—"), false)).toBe(0);
    expect(countUpDuration(Infinity, false)).toBe(0);
  });

  it("eases out: more than half way in the first third of the time", () => {
    expect(easeOutCubic(0)).toBe(0);
    expect(easeOutCubic(1)).toBe(1);
    expect(easeOutCubic(1 / 3)).toBeGreaterThan(0.5);
    expect(easeOutCubic(2)).toBe(1);
    expect(easeOutCubic(-1)).toBe(0);
  });
});

describe("wizard direction and list stagger", () => {
  it("Next slides forward, Back slides back, the first mount does not slide", () => {
    expect(stepDirection(undefined, 0)).toBe("none");
    expect(stepDirection(2, 2)).toBe("none");
    expect(stepDirection(0, 1)).toBe("forward");
    expect(stepDirection(3, 2)).toBe("back");
  });

  it("caps the stagger so a long list does not trickle in", () => {
    expect([0, 1, 5, 6, 7, 60].map((i) => staggerIndex(i))).toEqual([0, 1, 5, 6, 6, 6]);
    expect(staggerIndex(-2)).toBe(0);
  });
});
