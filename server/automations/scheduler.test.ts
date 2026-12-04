/**
 * server/automations/scheduler.test.ts — the in-process scheduler.
 *
 * Uses fake timers (TZ pinned to UTC by vitest.config.ts) and an injected clock
 * + runJob spy so firing is fully deterministic. The AutomationStore is real,
 * on a temp file, so next-run persistence is exercised too.
 */
import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { AutomationStore } from "./store.js";
import { Scheduler } from "./scheduler.js";
import { AutomationJobSchema, type AutomationJob, type Schedule } from "../../shared/types.js";

let dir: string;
let file: string;

beforeEach(() => {
  vi.useFakeTimers();
  dir = fs.mkdtempSync(path.join(os.tmpdir(), "vs-sched-"));
  file = path.join(dir, "automations.json");
});

afterEach(() => {
  vi.useRealTimers();
  fs.rmSync(dir, { recursive: true, force: true });
});

function makeJob(partial: Partial<AutomationJob> & { schedule: Schedule }): AutomationJob {
  const now = Date.now();
  return AutomationJobSchema.parse({
    id: partial.id ?? "job-1",
    name: partial.name ?? "Job",
    prompt: partial.prompt ?? "do a thing",
    schedule: partial.schedule,
    approvalMode: partial.approvalMode ?? "trust-reads",
    enabled: partial.enabled ?? true,
    createdAt: now,
    updatedAt: now,
  });
}

describe("Scheduler", () => {
  it("never fires a disabled job", async () => {
    vi.setSystemTime(new Date("2026-01-01T00:00:00Z"));
    const store = new AutomationStore(file);
    store.putJob(makeJob({ schedule: { kind: "every", minutes: 1 }, enabled: false }));
    const runJob = vi.fn(async () => undefined);
    const scheduler = new Scheduler({ store, runJob, now: () => Date.now() });

    scheduler.start();
    // Even forcing a past due time, a disabled job must not fire.
    store.setNextRun("job-1", Date.now() - 1000);
    await scheduler.tick();
    expect(runJob).not.toHaveBeenCalled();
  });

  it("skips (and logs) runs missed while the server was down — no catch-up", async () => {
    vi.setSystemTime(new Date("2026-01-01T12:00:00Z"));
    const store = new AutomationStore(file);
    store.putJob(makeJob({ schedule: { kind: "every", minutes: 5 } }));
    // Persist a next-run far in the PAST (as if the server slept across it).
    store.setNextRun("job-1", Date.parse("2026-01-01T06:00:00Z"));
    const logs: string[] = [];
    const runJob = vi.fn(async () => undefined);
    const scheduler = new Scheduler({ store, runJob, now: () => Date.now(), log: (m) => logs.push(m) });

    scheduler.start(); // seedOnStart detects the missed slot and re-seeds forward
    expect(logs.join("\n")).toMatch(/missed/i);
    // The re-seeded next-run is in the future, so the immediate tick fires nothing.
    await scheduler.tick();
    expect(runJob).not.toHaveBeenCalled();
    expect(store.getNextRun("job-1")!).toBeGreaterThan(Date.now());
  });

  it("runs one at a time per job (overlap = skip)", async () => {
    vi.setSystemTime(new Date("2026-01-01T00:00:00Z"));
    const store = new AutomationStore(file);
    store.putJob(makeJob({ schedule: { kind: "every", minutes: 1 } }));
    const logs: string[] = [];
    // A run that stays in flight until we release it.
    let release!: () => void;
    const inFlight = new Promise<void>((r) => (release = r));
    const runJob = vi.fn(async () => {
      await inFlight;
    });
    const scheduler = new Scheduler({ store, runJob, now: () => Date.now(), log: (m) => logs.push(m) });
    scheduler.start();

    // Force due now and tick: the first run starts (and stays pending).
    store.setNextRun("job-1", Date.now() - 1);
    await scheduler.tick();
    expect(runJob).toHaveBeenCalledTimes(1);

    // Force due again while the first run is STILL in flight: overlap -> skip.
    store.setNextRun("job-1", Date.now() - 1);
    await scheduler.tick();
    expect(runJob).toHaveBeenCalledTimes(1);
    expect(logs.join("\n")).toMatch(/overlap/i);

    // Release the first run; a later due tick is allowed to fire again.
    release();
    // Drain microtasks so the run's .catch().finally() clears the per-job
    // overlap guard before the next tick observes it.
    for (let i = 0; i < 10; i++) await Promise.resolve();
    store.setNextRun("job-1", Date.now() - 1);
    await scheduler.tick();
    expect(runJob).toHaveBeenCalledTimes(2);
  });

  it("enforces a global concurrency cap across jobs", async () => {
    vi.setSystemTime(new Date("2026-01-01T00:00:00Z"));
    const store = new AutomationStore(file);
    store.putJob(makeJob({ id: "job-a", name: "A", schedule: { kind: "every", minutes: 1 } }));
    store.putJob(makeJob({ id: "job-b", name: "B", schedule: { kind: "every", minutes: 1 } }));
    const logs: string[] = [];
    let release!: () => void;
    const inFlight = new Promise<void>((r) => (release = r));
    const runJob = vi.fn(async () => {
      await inFlight;
    });
    // Cap of 1: only the first due job may run; the second is skipped.
    const scheduler = new Scheduler({ store, runJob, now: () => Date.now(), log: (m) => logs.push(m), maxConcurrent: 1 });
    scheduler.start();
    store.setNextRun("job-a", Date.now() - 1);
    store.setNextRun("job-b", Date.now() - 1);
    await scheduler.tick();
    expect(runJob).toHaveBeenCalledTimes(1);
    expect(logs.join("\n")).toMatch(/concurrency cap/i);
    release();
    await inFlight;
    scheduler.stop();
  });

  it("fires an enabled job when its scheduled minute arrives (fake clock)", async () => {
    vi.setSystemTime(new Date("2026-01-01T08:59:00Z"));
    const store = new AutomationStore(file);
    // Every day at 09:00.
    store.putJob(makeJob({ schedule: { kind: "cron", expr: "0 9 * * *" } }));
    const runJob = vi.fn(async () => undefined);
    const scheduler = new Scheduler({ store, runJob, now: () => Date.now(), tickMs: 1000 });
    scheduler.start(); // seeds next-run = 09:00
    expect(runJob).not.toHaveBeenCalled();

    // Advance the fake clock past 09:00 and let the interval tick fire.
    vi.setSystemTime(new Date("2026-01-01T09:00:30Z"));
    await vi.advanceTimersByTimeAsync(1000);
    expect(runJob).toHaveBeenCalledTimes(1);
    scheduler.stop();
  });

  it("is not wedged by a runner that throws synchronously (counters always release)", async () => {
    vi.setSystemTime(new Date("2026-01-01T00:00:00Z"));
    const store = new AutomationStore(file);
    store.putJob(makeJob({ schedule: { kind: "every", minutes: 1 } }));
    const logs: string[] = [];
    let calls = 0;
    // Throws synchronously (not a rejected promise) on the first two calls, the
    // way runner.begin() does if it cannot even create the run's session.
    const runJob = vi.fn((): Promise<void> => {
      calls++;
      if (calls <= 2) throw new Error(`boom ${calls}`);
      return Promise.resolve();
    });
    // Default cap of 2: on the old code two leaked slots alone would wedge it.
    const scheduler = new Scheduler({ store, runJob, now: () => Date.now(), log: (m) => logs.push(m) });
    scheduler.start();

    for (let i = 0; i < 3; i++) {
      store.setNextRun("job-1", Date.now() - 1);
      // The throw must not escape tick().
      await expect(scheduler.tick()).resolves.toBeUndefined();
      // Let the rejection handler's .finally() release the slot.
      for (let k = 0; k < 10; k++) await Promise.resolve();
    }
    expect(runJob).toHaveBeenCalledTimes(3);
    expect(logs.filter((l) => /run failed: boom/.test(l))).toHaveLength(2);
    expect(logs.join("\n")).not.toMatch(/overlap|concurrency cap/i);
    scheduler.stop();
  });

  it("logs (does not leak as unhandled) a tick that rejects on the interval", async () => {
    vi.setSystemTime(new Date("2026-01-01T00:00:00Z"));
    const store = new AutomationStore(file);
    const logs: string[] = [];
    const scheduler = new Scheduler({ store, runJob: async () => undefined, log: (m) => logs.push(m), tickMs: 1000 });
    vi.spyOn(scheduler, "tick").mockRejectedValue(new Error("disk full"));
    scheduler.start();
    await vi.advanceTimersByTimeAsync(1000);
    expect(logs.join("\n")).toMatch(/scheduler tick failed: disk full/);
    scheduler.stop();
  });

  it("defaults the global concurrency cap to 2", async () => {
    vi.setSystemTime(new Date("2026-01-01T00:00:00Z"));
    const store = new AutomationStore(file);
    for (const id of ["job-a", "job-b", "job-c"]) {
      store.putJob(makeJob({ id, name: id, schedule: { kind: "every", minutes: 1 } }));
    }
    const logs: string[] = [];
    let release!: () => void;
    const inFlight = new Promise<void>((r) => (release = r));
    const runJob = vi.fn(async () => {
      await inFlight;
    });
    // No maxConcurrent: the shipped default applies.
    const scheduler = new Scheduler({ store, runJob, now: () => Date.now(), log: (m) => logs.push(m) });
    scheduler.start();
    for (const id of ["job-a", "job-b", "job-c"]) store.setNextRun(id, Date.now() - 1);
    await scheduler.tick();
    expect(runJob).toHaveBeenCalledTimes(2);
    expect(logs.join("\n")).toMatch(/global concurrency cap \(2\)/);
    expect(scheduler.concurrencyCap).toBe(2);
    release();
    await inFlight;
    scheduler.stop();
  });

  it("admit() applies the same overlap + cap gate to non-scheduled runs", async () => {
    const store = new AutomationStore(file);
    const scheduler = new Scheduler({ store, runJob: async () => undefined, log: () => undefined });
    let release!: () => void;
    const inFlight = new Promise<void>((r) => (release = r));
    expect(scheduler.admit("webhook:w1", "w1", () => inFlight)).toEqual({ ok: true });
    // Same owner while in flight -> overlap.
    expect(scheduler.admit("webhook:w1", "w1", () => inFlight)).toEqual({ ok: false, reason: "overlap" });
    expect(scheduler.admit("job:j1", "j1", () => inFlight)).toEqual({ ok: true });
    // Two in flight with the default cap of 2 -> cap.
    expect(scheduler.admit("job:j2", "j2", () => inFlight)).toEqual({ ok: false, reason: "cap" });
    release();
    for (let k = 0; k < 10; k++) await Promise.resolve();
    expect(scheduler.admit("job:j2", "j2", async () => undefined)).toEqual({ ok: true });
  });
});

describe("Scheduler kill switch (phase 3 item 5)", () => {
  it("while paused: due jobs do not fire and admit() refuses with 'paused'; resuming fires the next slot", async () => {
    vi.setSystemTime(new Date("2026-01-01T00:00:00Z"));
    const store = new AutomationStore(file);
    store.putJob(makeJob({ schedule: { kind: "every", minutes: 1 } }));
    const runJob = vi.fn(async () => undefined);
    let paused = true;
    const logs: string[] = [];
    const scheduler = new Scheduler({ store, runJob, now: () => Date.now(), paused: () => paused, log: (m) => logs.push(m) });
    scheduler.start();
    vi.setSystemTime(new Date("2026-01-01T00:01:30Z"));
    await scheduler.tick();
    expect(runJob).not.toHaveBeenCalled();
    expect(logs.some((l) => /kill switch/i.test(l))).toBe(true);
    expect(scheduler.admit("job:x", "x", async () => undefined)).toEqual({ ok: false, reason: "paused" });

    paused = false;
    vi.setSystemTime(new Date("2026-01-01T00:02:30Z"));
    await scheduler.tick();
    expect(runJob).toHaveBeenCalledTimes(1);
    scheduler.stop();
  });
});
