/**
 * web/src/lib/brain-poll.test.ts — the Vault Brain page's 15-second re-read:
 * only while visible, stopped on leave, and "changed" means a newer build or
 * a changed folder state.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { BrainSnapshot } from "@shared/types";
import { BRAIN_POLL_MS, brainChanged, startBrainPoll } from "./brain-poll";

const snap = (generatedAt: number, roots: BrainSnapshot["roots"] = []): BrainSnapshot => ({ generatedAt, roots }) as BrainSnapshot;

describe("startBrainPoll", () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it("reads every 15 seconds while the page is visible and hands the map on", async () => {
    const read = vi.fn(async () => snap(7));
    const onSnapshot = vi.fn();
    const stop = startBrainPoll({ read, onSnapshot, isVisible: () => true });
    await vi.advanceTimersByTimeAsync(BRAIN_POLL_MS - 1);
    expect(read).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1);
    expect(read).toHaveBeenCalledTimes(1);
    expect(onSnapshot).toHaveBeenCalledWith(snap(7));
    await vi.advanceTimersByTimeAsync(BRAIN_POLL_MS);
    expect(read).toHaveBeenCalledTimes(2);
    stop();
  });

  it("a hidden page asks nothing", async () => {
    const read = vi.fn(async () => snap(1));
    const stop = startBrainPoll({ read, onSnapshot: () => undefined, isVisible: () => false });
    await vi.advanceTimersByTimeAsync(BRAIN_POLL_MS * 4);
    expect(read).not.toHaveBeenCalled();
    stop();
  });

  it("stop ends the timer and drops a read still on its way", async () => {
    let finish: (s: BrainSnapshot) => void = () => undefined;
    const read = vi.fn(() => new Promise<BrainSnapshot>((r) => (finish = r)));
    const onSnapshot = vi.fn();
    const stop = startBrainPoll({ read, onSnapshot, isVisible: () => true });
    await vi.advanceTimersByTimeAsync(BRAIN_POLL_MS);
    stop();
    finish(snap(2));
    await vi.advanceTimersByTimeAsync(BRAIN_POLL_MS * 3);
    expect(read).toHaveBeenCalledTimes(1);
    expect(onSnapshot).not.toHaveBeenCalled();
    expect(vi.getTimerCount()).toBe(0);
  });

  it("a failed read is skipped and the next one still runs", async () => {
    const read = vi.fn().mockRejectedValueOnce(new Error("offline")).mockResolvedValueOnce(snap(3));
    const onSnapshot = vi.fn();
    const stop = startBrainPoll({ read, onSnapshot, isVisible: () => true });
    await vi.advanceTimersByTimeAsync(BRAIN_POLL_MS * 2);
    expect(onSnapshot).toHaveBeenCalledTimes(1);
    stop();
  });
});

describe("brainChanged", () => {
  it("a first map, a newer build and a changed folder state count; the same build does not", () => {
    expect(brainChanged(undefined, snap(1))).toBe(true);
    expect(brainChanged(snap(1), snap(2))).toBe(true);
    expect(brainChanged(snap(1, [{ root: "a", ok: true }]), snap(1, [{ root: "a", ok: true, watch: "too-big" }]))).toBe(true);
    expect(brainChanged(snap(1, [{ root: "a", ok: true }]), snap(1, [{ root: "a", ok: true }]))).toBe(false);
  });
});
