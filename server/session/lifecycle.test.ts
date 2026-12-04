/**
 * server/session/lifecycle.test.ts — the learning system's SESSION LIFECYCLE
 * (item 5): extract candidate lessons at session end/idle, and load the
 * project's lessons at session start.
 *
 * The acceptance invariant lives here:
 *   - a lesson SAVED at session-end RELOADS at the next session-start (a FRESH
 *     store instance, reading the same lessons.json) and is INJECTED by the
 *     item-3 injection path.
 * Plus: "session end" is concrete (an explicit end AND an idle timeout); the
 * idle timer is unref'd and is CLEARED on stop()/explicit-end so nothing hangs;
 * extraction is IDEMPOTENT (re-ending the same session creates no duplicates);
 * extraction is per-session; and no secret in an observation reaches the lesson
 * on disk.
 *
 * Probe secrets are assembled from parts so this source carries no forbidden
 * literal (the repo-wide leak-scan reads test files too).
 */
import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { LessonStore } from "../lessons/store.js";
import { ObservationStore } from "../observations/store.js";
import { buildLessonInjection } from "../lessons/inject.js";
import {
  SessionLifecycle,
  SESSION_EXTRACT_MIN_CLUSTER,
  SESSION_EXTRACT_CONFIDENCE,
} from "./lifecycle.js";

const AWS_KEY = "AKIA" + "ABCDEFGHIJKLMNOP";

let dir: string;
let lessonsFile: string;
let obsFile: string;

beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), "vs-lifecycle-"));
  lessonsFile = path.join(dir, "lessons.json");
  obsFile = path.join(dir, "observations.jsonl");
});
afterEach(() => {
  fs.rmSync(dir, { recursive: true, force: true });
});

/**
 * Record `n` user corrections of turns that used `tool`, through the real
 * store (VS-M5: a correction is a turn-level row naming the CORRECTED turn's
 * tools, not a flag on the correcting turn's tool rounds).
 */
function recordCorrections(
  observations: ObservationStore,
  session: string,
  tool: string,
  n: number,
): void {
  for (let i = 0; i < n; i++) {
    observations.record({ session, tool, outcome: "ok", args: {}, result: "", turn: 2 * i + 1 });
    observations.recordCorrection({ session, turn: 2 * i + 2, correctedTurn: 2 * i + 1, tools: [tool], lessonIds: [] });
  }
}

function build(idleMs = 0): {
  lessons: LessonStore;
  observations: ObservationStore;
  lifecycle: SessionLifecycle;
} {
  const lessons = new LessonStore(lessonsFile, { log: () => undefined });
  const observations = new ObservationStore(obsFile, { log: () => undefined });
  const lifecycle = new SessionLifecycle({
    lessons,
    observations,
    log: () => undefined,
    idleMs,
    minCluster: SESSION_EXTRACT_MIN_CLUSTER,
  });
  return { lessons, observations, lifecycle };
}

describe("SessionLifecycle — extraction", () => {
  it("AT: a lesson saved at session-end reloads at the next session-start (fresh store) and is injected", () => {
    const { observations, lifecycle } = build();
    recordCorrections(observations, "sess-A", "shell", 3);

    const result = lifecycle.end("sess-A", "explicit");
    expect(result.created).toBe(1);
    expect(result.reason).toBe("explicit");

    // The lesson is on disk at low confidence, as a candidate from observation.
    const atEnd = new LessonStore(lessonsFile).list();
    expect(atEnd).toHaveLength(1);
    expect(atEnd[0]!.source).toBe("observation");
    expect(atEnd[0]!.confidence).toBeCloseTo(SESSION_EXTRACT_CONFIDENCE, 5);
    const trigger = atEnd[0]!.trigger;

    // Next session start: a FRESH store instance reloads the saved lesson...
    const fresh = new LessonStore(lessonsFile, { log: () => undefined });
    const startLifecycle = new SessionLifecycle({ lessons: fresh, observations, log: () => undefined });
    const loaded = startLifecycle.onSessionStart("sess-B");
    expect(loaded.map((l) => l.trigger)).toContain(trigger);

    // ...and the item-3 injection path INJECTS it for a turn whose text matches.
    const injection = buildLessonInjection(fresh, { text: trigger });
    expect(injection.ids).toEqual([atEnd[0]!.id]);
    expect(injection.block).toContain(trigger);
  });

  it("is idempotent: re-ending the same session creates no duplicates", () => {
    const { lessons, observations, lifecycle } = build();
    recordCorrections(observations, "sess-A", "shell", 3);

    const first = lifecycle.end("sess-A");
    expect(first.created).toBe(1);
    const second = lifecycle.end("sess-A");
    expect(second.created).toBe(0);
    expect(second.candidates).toBe(0);
    expect(lessons.list()).toHaveLength(1);
  });

  it("extracts only the ended session's observations, not another session's", () => {
    const { lessons, observations, lifecycle } = build();
    recordCorrections(observations, "sess-A", "shell", 3);
    recordCorrections(observations, "sess-B", "web_fetch", 3);

    lifecycle.end("sess-A");
    const triggers = lessons.list().map((l) => l.trigger);
    expect(triggers.some((t) => t.includes("shell"))).toBe(true);
    expect(triggers.some((t) => t.includes("web_fetch"))).toBe(false);
  });

  it("does not extract when there are too few correction rounds", () => {
    const { lessons, observations, lifecycle } = build();
    recordCorrections(observations, "sess-A", "shell", SESSION_EXTRACT_MIN_CLUSTER - 1);
    const r = lifecycle.end("sess-A");
    expect(r.created).toBe(0);
    expect(lessons.list()).toHaveLength(0);
  });

  it("extractOnEnd=false loads lessons at start but extracts nothing on end", () => {
    const lessons = new LessonStore(lessonsFile, { log: () => undefined });
    const observations = new ObservationStore(obsFile, { log: () => undefined });
    const lifecycle = new SessionLifecycle({ lessons, observations, log: () => undefined, extractOnEnd: false });
    recordCorrections(observations, "sess-A", "shell", 3);
    expect(lifecycle.end("sess-A").created).toBe(0);
    expect(lessons.list()).toHaveLength(0);
  });

  it("redacts a secret from an observation so it never reaches the lesson on disk", () => {
    const lessons = new LessonStore(lessonsFile, { log: () => undefined, secrets: ["sup3rsecretvalue"] });
    const observations = new ObservationStore(obsFile, { log: () => undefined, secrets: ["sup3rsecretvalue"] });
    const lifecycle = new SessionLifecycle({
      lessons,
      observations,
      log: () => undefined,
      minCluster: SESSION_EXTRACT_MIN_CLUSTER,
      secrets: ["sup3rsecretvalue"],
    });
    for (let i = 0; i < 3; i++) {
      observations.record({
        session: "sess-A",
        tool: "shell",
        outcome: "err",
        args: { cmd: `deploy ${AWS_KEY}` },
        result: `failed with token sup3rsecretvalue`,
      });
    }
    const r = lifecycle.end("sess-A");
    expect(r.created).toBe(1);
    const raw = fs.readFileSync(lessonsFile, "utf8");
    expect(raw).not.toContain(AWS_KEY);
    expect(raw).not.toContain("sup3rsecretvalue");
  });
});

describe("SessionLifecycle — session end definition (idle timeout)", () => {
  it("auto-ends a session after the configurable idle timeout, extracting its lessons", () => {
    vi.useFakeTimers();
    try {
      const idleMs = 1_000;
      const { lessons, observations, lifecycle } = build(idleMs);
      recordCorrections(observations, "sess-A", "shell", 3);

      lifecycle.touch("sess-A");
      expect(lifecycle.pendingCount()).toBe(1);
      expect(lessons.list()).toHaveLength(0); // not yet idle

      vi.advanceTimersByTime(idleMs);
      // The idle timer fired, ended the session, and cleared itself.
      expect(lessons.list()).toHaveLength(1);
      expect(lifecycle.pendingCount()).toBe(0);
    } finally {
      vi.useRealTimers();
    }
  });

  it("touch re-arms the idle timer so activity defers the end", () => {
    vi.useFakeTimers();
    try {
      const idleMs = 1_000;
      const { lessons, observations, lifecycle } = build(idleMs);
      recordCorrections(observations, "sess-A", "shell", 3);

      lifecycle.touch("sess-A");
      vi.advanceTimersByTime(600);
      lifecycle.touch("sess-A"); // activity resets the clock
      vi.advanceTimersByTime(600); // 1200 total, but only 600 since last touch
      expect(lessons.list()).toHaveLength(0);
      vi.advanceTimersByTime(400); // now 1000 since last touch
      expect(lessons.list()).toHaveLength(1);
    } finally {
      vi.useRealTimers();
    }
  });

  it("explicit end clears the pending idle timer so it does not fire again", () => {
    vi.useFakeTimers();
    try {
      const idleMs = 1_000;
      const { lessons, observations, lifecycle } = build(idleMs);
      recordCorrections(observations, "sess-A", "shell", 3);
      lifecycle.touch("sess-A");
      lifecycle.end("sess-A", "explicit");
      expect(lessons.list()).toHaveLength(1);
      expect(lifecycle.pendingCount()).toBe(0);
      // Advancing past the old deadline must NOT re-run extraction (idempotent +
      // timer cleared), so the count stays 1.
      vi.advanceTimersByTime(idleMs * 2);
      expect(lessons.list()).toHaveLength(1);
    } finally {
      vi.useRealTimers();
    }
  });

  it("stop() clears every pending idle timer so a shutdown never hangs", () => {
    vi.useFakeTimers();
    try {
      const idleMs = 1_000;
      const { lessons, observations, lifecycle } = build(idleMs);
      recordCorrections(observations, "sess-A", "shell", 3);
      lifecycle.touch("sess-A");
      lifecycle.touch("sess-B");
      expect(lifecycle.pendingCount()).toBe(2);
      lifecycle.stop();
      expect(lifecycle.pendingCount()).toBe(0);
      // No timer survives stop(), so advancing time triggers no extraction.
      vi.advanceTimersByTime(idleMs * 2);
      expect(lessons.list()).toHaveLength(0);
    } finally {
      vi.useRealTimers();
    }
  });

  it("idleMs <= 0 disables the idle timer (explicit end still works)", () => {
    const { lessons, observations, lifecycle } = build(0);
    recordCorrections(observations, "sess-A", "shell", 3);
    lifecycle.touch("sess-A");
    expect(lifecycle.pendingCount()).toBe(0); // no timer armed
    expect(lifecycle.end("sess-A").created).toBe(1);
    expect(lessons.list()).toHaveLength(1);
  });
});

describe("SessionLifecycle — VS-M5 correction attribution", () => {
  it("AT: corrections of shell turns fixed with read_file write a lesson about shell, never read_file", () => {
    const { lessons, observations, lifecycle } = build();
    // Turn 1 used shell; turn 2 ("no, don't do that") fixed it with read_file;
    // turn 3 used shell again; turn 4 corrected it and fixed with read_file.
    observations.record({ session: "S", tool: "shell", outcome: "ok", args: {}, result: "", turn: 1 });
    observations.recordCorrection({ session: "S", turn: 2, correctedTurn: 1, tools: ["shell"], lessonIds: [] });
    observations.record({ session: "S", tool: "read_file", outcome: "ok", args: {}, result: "", turn: 2 });
    observations.record({ session: "S", tool: "shell", outcome: "ok", args: {}, result: "", turn: 3 });
    observations.recordCorrection({ session: "S", turn: 4, correctedTurn: 3, tools: ["shell"], lessonIds: [] });
    observations.record({ session: "S", tool: "read_file", outcome: "ok", args: {}, result: "", turn: 4 });

    expect(lifecycle.end("S").created).toBe(1);
    const triggers = lessons.list().map((l) => l.trigger);
    expect(triggers).toEqual(["when the shell tool is used"]);
    expect(triggers.some((t) => t.includes("read_file"))).toBe(false);
  });
});
