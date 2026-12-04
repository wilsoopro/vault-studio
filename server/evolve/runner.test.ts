/**
 * server/evolve/runner.test.ts — one evolve pass end to end.
 *
 * The acceptance invariants live here:
 *   - an evolve run creates proposals in STAGING ONLY (live lessons unchanged);
 *   - the run is idempotent (a re-run stages nothing new);
 *   - the optional LLM summary step falls back cleanly on failure;
 *   - an UNATTENDED scheduled run (driven by the SAME Scheduler the automations
 *     feature uses) never writes a live lesson/skill.
 */
import { describe, it, expect, beforeEach, afterEach } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { ObservationSchema, type Observation } from "../../shared/types.js";
import { LessonStore } from "../lessons/store.js";
import { ObservationStore } from "../observations/store.js";
import { Scheduler } from "../automations/scheduler.js";
import { EvolveStore, EVOLVE_JOB_ID, type EvolveJob } from "./store.js";
import { runEvolve } from "./runner.js";

let dir: string;
let store: EvolveStore;
let lessons: LessonStore;
let observations: ObservationStore;
let skillsDir: string;

let seq = 0;
function writeObs(tool: string, outcome: Observation["outcome"], over: Partial<Observation> = {}): void {
  seq++;
  const obs = ObservationSchema.parse({ id: `o${seq}`, ts: 1_000 + seq, tool, outcome, ...over });
  fs.appendFileSync(path.join(dir, "observations.jsonl"), JSON.stringify(obs) + "\n");
}

beforeEach(() => {
  seq = 0;
  dir = fs.mkdtempSync(path.join(os.tmpdir(), "vs-evolve-run-"));
  skillsDir = path.join(dir, "skills");
  store = new EvolveStore({ file: path.join(dir, "evolve.json"), stagingDir: path.join(dir, "evolve-staging"), log: () => undefined });
  lessons = new LessonStore(path.join(dir, "lessons.json"), { log: () => undefined });
  observations = new ObservationStore(path.join(dir, "observations.jsonl"), { log: () => undefined });
});

afterEach(() => {
  fs.rmSync(dir, { recursive: true, force: true });
});

describe("runEvolve", () => {
  it("AT: creates proposals in staging only; live lessons stay unchanged", async () => {
    writeObs("shell", "err");
    writeObs("shell", "err");
    writeObs("shell", "err");

    const result = await runEvolve({ store, observations, lessons });
    expect(result.created).toBe(1);
    expect(store.listProposals()).toHaveLength(1);
    expect(store.listProposals()[0]!.kind).toBe("lesson");
    // Nothing live changed: no lessons, no skills directory.
    expect(lessons.list()).toHaveLength(0);
    expect(fs.existsSync(skillsDir)).toBe(false);
    // lastRunAt was recorded.
    expect(store.getConfig().lastRunAt).toBe(result.lastRunAt);
  });

  it("is idempotent: a second run stages nothing new", async () => {
    writeObs("shell", "err");
    writeObs("shell", "err");
    writeObs("shell", "err");
    const first = await runEvolve({ store, observations, lessons });
    expect(first.created).toBe(1);
    const second = await runEvolve({ store, observations, lessons });
    expect(second.created).toBe(0);
    expect(second.skipped).toBe(1);
    expect(store.listProposals()).toHaveLength(1);
  });

  it("keeps the deterministic title when the optional summary step throws", async () => {
    writeObs("shell", "err");
    writeObs("shell", "err");
    writeObs("shell", "err");
    const deterministic = "Review shell usage (3 troubled round(s))";
    const result = await runEvolve({
      store,
      observations,
      lessons,
      log: () => undefined,
      summarize: async () => {
        throw new Error("llm unavailable");
      },
    });
    expect(result.created).toBe(1);
    expect(store.listProposals()[0]!.title).toBe(deterministic);
  });

  it("uses the optional summary when it succeeds", async () => {
    writeObs("shell", "err");
    writeObs("shell", "err");
    writeObs("shell", "err");
    await runEvolve({ store, observations, lessons, summarize: async () => "A tidy refined title" });
    expect(store.listProposals()[0]!.title).toBe("A tidy refined title");
  });

  it("AT: an unattended SCHEDULED run (real Scheduler) never writes live lessons/skills", async () => {
    writeObs("shell", "err");
    writeObs("shell", "err");
    writeObs("shell", "err");
    store.setConfig({ enabled: true, schedule: { kind: "every", minutes: 1 } });

    let done: Promise<unknown> = Promise.resolve();
    const scheduler = new Scheduler<EvolveJob>({
      store,
      now: () => Date.now(),
      log: () => undefined,
      runJob: () => {
        done = runEvolve({ store, observations, lessons });
        return done.then(() => undefined);
      },
    });
    scheduler.start();
    // Force the job due and tick.
    store.setNextRun(EVOLVE_JOB_ID, Date.now() - 1);
    await scheduler.tick();
    await done;
    scheduler.stop();

    expect(store.listProposals().length).toBeGreaterThan(0);
    // The whole point: an unattended run touched nothing live.
    expect(lessons.list()).toHaveLength(0);
    expect(fs.existsSync(skillsDir)).toBe(false);
  });

  it("a disabled scheduled job never fires", async () => {
    writeObs("shell", "err");
    writeObs("shell", "err");
    writeObs("shell", "err");
    // config.enabled defaults to false.
    let fired = 0;
    const scheduler = new Scheduler<EvolveJob>({
      store,
      now: () => Date.now(),
      log: () => undefined,
      runJob: () => {
        fired++;
        return Promise.resolve();
      },
    });
    scheduler.start();
    store.setNextRun(EVOLVE_JOB_ID, Date.now() - 1);
    await scheduler.tick();
    scheduler.stop();
    expect(fired).toBe(0);
    expect(store.listProposals()).toHaveLength(0);
  });
});
