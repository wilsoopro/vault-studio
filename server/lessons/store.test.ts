/**
 * server/lessons/store.test.ts — the lesson store's scoring + decay math and
 * its durability.
 *
 *  - confirm raises confidence (capped at the ceiling), contradict lowers it;
 *  - the AT: a correction (contradict) that pushes confidence below the
 *    dormancy threshold makes the lesson dormant and drops it from the
 *    injectable set;
 *  - time decay ages a lesson toward dormancy without a write;
 *  - secrets in a lesson's text are redacted before anything reaches disk;
 *  - a corrupt lessons.json is quarantined, not overwritten.
 *
 * Probe secrets are assembled from parts so this source carries no forbidden
 * literal (the repo-wide leak-scan reads test files too).
 */
import { describe, it, expect, beforeEach, afterEach } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { LessonStore, LESSON_DECAY_PER_DAY } from "./store.js";
import { LESSON_TRIGGER_MAX_LEN, LESSON_ACTION_MAX_LEN } from "../../shared/types.js";

const DAY_MS = 86_400_000;
const AWS_KEY = "AKIA" + "ABCDEFGHIJKLMNOP";
const ACCOUNT = "4444" + "55556666"; // 12 digits once joined

let dir: string;
let file: string;

beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), "vs-lessons-"));
  file = path.join(dir, "lessons.json");
});
afterEach(() => {
  fs.rmSync(dir, { recursive: true, force: true });
});

const base = (over: Record<string, unknown> = {}) => ({
  trigger: "writing a commit message",
  action: "keep the subject under 72 chars",
  ...over,
});

describe("LessonStore — create", () => {
  it("creates an active lesson, clamping confidence into the band", () => {
    const store = new LessonStore(file);
    const high = store.create(base({ confidence: 2 }));
    expect(high.confidence).toBe(0.9); // clamped to ceiling
    const low = store.create(base({ confidence: 0 }));
    expect(low.confidence).toBe(0.3); // clamped to the min of the band
    expect(high.status).toBe("active");
    expect(high.evidenceCount).toBe(0);
    expect(high.source).toBe("manual");
  });

  it("defaults a new lesson to mid-band and persists it", () => {
    const store = new LessonStore(file);
    const l = store.create(base());
    expect(l.confidence).toBeGreaterThanOrEqual(0.3);
    expect(l.confidence).toBeLessThanOrEqual(0.9);
    // Persisted: a fresh store reads it back.
    expect(new LessonStore(file).get(l.id)?.id).toBe(l.id);
  });
});

describe("LessonStore — confirm / contradict", () => {
  it("confirm raises confidence (capped at the ceiling) and counts evidence", () => {
    const store = new LessonStore(file);
    const now = 1_000_000;
    const l = store.create(base({ confidence: 0.85 }), now);
    const c = store.confirm(l.id, now)!;
    expect(c.confidence).toBe(0.9); // 0.85 + 0.1 capped at 0.9
    expect(c.evidenceCount).toBe(1);
  });

  it("AT: a correction lowers confidence; below threshold it goes dormant and is not injectable", () => {
    const store = new LessonStore(file);
    const now = 2_000_000;
    const l = store.create(base({ confidence: 0.5 }), now);
    expect(store.injectable(now).some((x) => x.id === l.id)).toBe(true);

    // One correction: 0.5 -> 0.3. 0.3 is the floor of the band, still active.
    const once = store.contradict(l.id, now)!;
    expect(once.confidence).toBeCloseTo(0.3, 5);
    expect(once.status).toBe("active");
    expect(store.injectable(now).some((x) => x.id === l.id)).toBe(true);

    // Second correction: 0.3 -> 0.1, below the threshold -> dormant, dropped
    // from the injectable set.
    const twice = store.contradict(l.id, now)!;
    expect(twice.confidence).toBeCloseTo(0.1, 5);
    expect(twice.status).toBe("dormant");
    expect(store.injectable(now).some((x) => x.id === l.id)).toBe(false);
    // Still present (kept, not deleted) so later evidence can revive it.
    expect(store.get(l.id, now)?.id).toBe(l.id);
  });
});

describe("LessonStore — time decay", () => {
  it("ages an active lesson into dormancy without any write", () => {
    const store = new LessonStore(file);
    const t0 = 10_000_000;
    const l = store.create(base({ confidence: 0.35 }), t0);
    expect(store.injectable(t0).some((x) => x.id === l.id)).toBe(true);

    // Enough days that 0.35 - DECAY_PER_DAY*days falls below 0.3.
    const days = Math.ceil(0.06 / LESSON_DECAY_PER_DAY) + 1;
    const later = t0 + days * DAY_MS;
    const view = store.get(l.id, later)!;
    expect(view.confidence).toBeLessThan(0.3);
    expect(view.status).toBe("dormant");
    expect(store.injectable(later).some((x) => x.id === l.id)).toBe(false);
  });
});

describe("LessonStore — redaction", () => {
  it("redacts secrets in a lesson's text before it reaches disk", () => {
    const store = new LessonStore(file, { secrets: ["sup3rsecretvalue"] });
    store.create(
      base({
        trigger: `deploy with ${AWS_KEY}`,
        action: `account ${ACCOUNT} and token sup3rsecretvalue`,
      }),
    );
    const raw = fs.readFileSync(file, "utf8");
    expect(raw).not.toContain(AWS_KEY);
    expect(raw).not.toContain(ACCOUNT);
    expect(raw).not.toContain("sup3rsecretvalue");
  });
});

describe("LessonStore — markApplied (item 3)", () => {
  it("increments appliedCount for each id and persists, without touching confidence or decay", () => {
    const store = new LessonStore(file);
    const now = 5_000_000;
    const a = store.create(base({ confidence: 0.8 }), now);
    const b = store.create(base({ confidence: 0.6 }), now);
    expect(a.appliedCount).toBe(0);

    // Apply `a` twice and `b` once. Read far in the future to prove applying is
    // NOT evidence: the decay clock is not re-anchored, so decay still accrues.
    const later = now + 10 * DAY_MS;
    store.markApplied([a.id], now);
    const applied = store.markApplied([a.id, b.id], now);
    expect(applied.map((l) => l.id).sort()).toEqual([a.id, b.id].sort());

    const freshA = new LessonStore(file).get(a.id, now)!;
    const freshB = new LessonStore(file).get(b.id, now)!;
    expect(freshA.appliedCount).toBe(2);
    expect(freshB.appliedCount).toBe(1);
    // Confidence unchanged at `now`; decay still applies forward from create.
    expect(freshA.confidence).toBe(0.8);
    expect(store.get(a.id, later)!.confidence).toBeLessThan(0.8);
  });

  it("ignores unknown ids and does not write for an empty id list", () => {
    const store = new LessonStore(file);
    expect(store.markApplied([])).toEqual([]);
    expect(store.markApplied(["nope"])).toEqual([]);
  });
});

describe("LessonStore — corrupt file", () => {
  it("quarantines a corrupt lessons.json instead of overwriting it", () => {
    fs.writeFileSync(file, '{ "lessons": [ { "id": "precious", ');
    const store = new LessonStore(file, { log: () => undefined });
    const copies = fs.readdirSync(dir).filter((n) => n.startsWith("lessons.json.corrupt-"));
    expect(copies).toHaveLength(1);
    expect(store.list()).toEqual([]);
  });
});

describe("LessonStore — markApplied application log (item 6)", () => {
  it("records one application per applied id when a session is given, and none without one", () => {
    const recorded: { lessonId: string; session: string; ts?: number }[] = [];
    const applications = {
      record(input: { lessonId: string; session: string }, now?: number) {
        recorded.push({ ...input, ...(now !== undefined ? { ts: now } : {}) });
        return undefined;
      },
    };
    const store = new LessonStore(file, { applications });
    const now = 7_000_000;
    const a = store.create(base({ confidence: 0.8 }), now);
    const b = store.create(base({ confidence: 0.7 }), now);

    // No session: appliedCount still bumps, but nothing is logged as an application.
    store.markApplied([a.id], now);
    expect(recorded).toEqual([]);
    expect(new LessonStore(file).get(a.id, now)!.appliedCount).toBe(1);

    // With a session: one application line per applied id.
    store.markApplied([a.id, b.id], now, "sess-1");
    expect(recorded).toEqual([
      { lessonId: a.id, session: "sess-1", ts: now },
      { lessonId: b.id, session: "sess-1", ts: now },
    ]);
  });
});

describe("LessonStore — export / import (item 7)", () => {
  it("exports a schema-versioned, redacted envelope of the current lessons", () => {
    const store = new LessonStore(file);
    const now = 10_000_000;
    store.create(base({ confidence: 0.8 }), now);
    const doc = store.exportDocument(now);
    expect(doc.schema).toBe("vault-studio/lessons");
    expect(doc.version).toBe(1);
    expect(doc.exportedAt).toBe(now);
    expect(doc.lessons).toHaveLength(1);
    expect(doc.lessons[0]!.trigger).toBe("writing a commit message");
  });

  it("AT: export never includes secrets even if a lesson text had one", () => {
    // Write a lessons.json DIRECTLY with a raw secret in `action`, bypassing
    // create()'s redaction, so the only redactor in play is export's own pass.
    const now = 11_000_000;
    const doc = {
      version: 1,
      lessons: [
        {
          id: "leaky",
          trigger: `deploying with ${AWS_KEY}`,
          action: `use account ${ACCOUNT} and never log it`,
          negative: false,
          scope: "project",
          confidence: 0.6,
          evidenceCount: 0,
          appliedCount: 0,
          source: "manual",
          status: "active",
          createdAt: now,
          updatedAt: now,
        },
      ],
    };
    fs.writeFileSync(file, JSON.stringify(doc), "utf8");

    const store = new LessonStore(file);
    const exported = store.exportDocument(now);
    const serialized = JSON.stringify(exported);
    expect(serialized).not.toContain(AWS_KEY);
    expect(serialized).not.toContain(ACCOUNT);
    expect(serialized).toContain("[redacted]");
  });

  it("imports lessons at a lowered confidence with source 'import'", () => {
    const store = new LessonStore(file);
    const now = 12_000_000;
    const result = store.importLessons(
      [
        { trigger: "t-high", action: "a-high", negative: false, scope: "project", confidence: 0.9, source: "manual" },
        { trigger: "t-low", action: "a-low", negative: false, scope: "project", confidence: 0.2, source: "observation" },
      ],
      now,
    );
    expect(result.imported).toBe(2);
    expect(result.skipped).toBe(0);
    const high = result.lessons.find((l) => l.trigger === "t-high")!;
    const low = result.lessons.find((l) => l.trigger === "t-low")!;
    // min(original, 0.5), then clamped into the active band [0.3, 0.9].
    expect(high.confidence).toBe(0.5);
    expect(low.confidence).toBe(0.3);
    expect(high.source).toBe("import");
    expect(low.source).toBe("import");
    // Persisted: a fresh store sees them.
    expect(new LessonStore(file).list(now)).toHaveLength(2);
  });

  it("AT: an export→import round-trip into the same store de-dups by trigger+action", () => {
    const store = new LessonStore(file);
    const now = 13_000_000;
    store.create(base({ trigger: "aaa", action: "do X" }), now);
    store.create(base({ trigger: "bbb", action: "do Y" }), now);

    const doc = store.exportDocument(now);
    const result = store.importLessons(doc.lessons, now);
    expect(result.imported).toBe(0);
    expect(result.skipped).toBe(2);
    // Still exactly the two originals — no duplicates landed.
    expect(store.list(now)).toHaveLength(2);
  });

  it("de-dups within a single import batch and against existing lessons", () => {
    const store = new LessonStore(file);
    const now = 14_000_000;
    const entry = (trigger: string, action: string) => ({
      trigger,
      action,
      negative: false,
      scope: "project" as const,
      confidence: 0.5,
      source: "manual" as const,
    });
    store.importLessons([entry("dup", "same")], now);
    const result = store.importLessons(
      [
        entry("dup", "same"), // dup of the existing lesson
        entry("fresh", "new"), // genuinely new
        entry("fresh", "new"), // dup within this very batch
      ],
      now,
    );
    expect(result.imported).toBe(1);
    expect(result.skipped).toBe(2);
    expect(store.list(now)).toHaveLength(2);
  });
});

describe("LessonStore — VS-M3 import review, dry run, caps, migration", () => {
  const entry = (trigger: string, action: string, confidence = 0.9) => ({
    trigger,
    action,
    negative: false,
    scope: "project" as const,
    confidence,
    source: "manual" as const,
  });

  it("AT: an imported lesson lands PENDING and is not injectable until activated", () => {
    const store = new LessonStore(file);
    const now = 20_000_000;
    const result = store.importLessons([entry("deploy prod", "run the gate first")], now);
    const l = result.lessons[0]!;
    expect(l.status).toBe("pending");
    expect(l.pendingReview).toBe(true);
    expect(store.injectable(now).some((x) => x.id === l.id)).toBe(false);
    // Survives a restart as pending.
    expect(new LessonStore(file).get(l.id, now)?.status).toBe("pending");

    const activated = store.activate(l.id, now)!;
    expect(activated.status).toBe("active");
    expect(activated.pendingReview).toBe(false);
    expect(store.injectable(now).some((x) => x.id === l.id)).toBe(true);
    expect(new LessonStore(file).get(l.id, now)?.status).toBe("active");
  });

  it("activatePending() activates every pending lesson and only those", () => {
    const store = new LessonStore(file);
    const now = 21_000_000;
    const local = store.create(base({ trigger: "local", action: "kept as is" }), now);
    store.importLessons([entry("a1", "x1"), entry("a2", "x2")], now);
    expect(store.list(now).filter((l) => l.status === "pending")).toHaveLength(2);
    const activated = store.activatePending(now);
    expect(activated).toHaveLength(2);
    expect(store.list(now).every((l) => l.status === "active")).toBe(true);
    expect(store.get(local.id, now)?.updatedAt).toBe(now);
    expect(store.activatePending(now)).toEqual([]);
  });

  it("activate() on an unknown or already-active lesson is harmless", () => {
    const store = new LessonStore(file);
    const now = 22_000_000;
    expect(store.activate("nope", now)).toBeUndefined();
    const l = store.create(base(), now);
    expect(store.activate(l.id, now)?.status).toBe("active");
  });

  it("a pending lesson does not decay while it waits for review", () => {
    const store = new LessonStore(file);
    const t0 = 23_000_000;
    const [l] = store.importLessons([entry("waits", "for review")], t0).lessons;
    const later = t0 + 30 * DAY_MS;
    expect(store.get(l!.id, later)?.confidence).toBe(0.5);
    const active = store.activate(l!.id, later)!;
    expect(active.confidence).toBe(0.5);
    expect(active.updatedAt).toBe(later);
  });

  it("AT: a dry-run import returns the preview and leaves lessons.json byte-identical", () => {
    const store = new LessonStore(file);
    const now = 24_000_000;
    store.create(base({ trigger: "dup", action: "same" }), now);
    const before = fs.readFileSync(file);
    const preview = store.importLessons([entry("dup", "same"), entry("fresh", "new")], now, { dryRun: true });
    expect(preview.dryRun).toBe(true);
    expect(preview.imported).toBe(1);
    expect(preview.skipped).toBe(1);
    expect(preview.lessons.map((l) => l.trigger)).toEqual(["fresh"]);
    expect(preview.lessons[0]!.status).toBe("pending");
    expect(fs.readFileSync(file).equals(before)).toBe(true);
    expect(store.list(now)).toHaveLength(1);
  });

  it("a dry-run import into an empty home writes no file at all", () => {
    const store = new LessonStore(file);
    store.importLessons([entry("fresh", "new")], 1, { dryRun: true });
    expect(fs.existsSync(file)).toBe(false);
  });

  it("migrates an old lessons.json (no review field): existing lessons stay active", () => {
    const now = 25_000_000;
    fs.writeFileSync(
      file,
      JSON.stringify({
        version: 1,
        lessons: [
          {
            id: "old",
            trigger: "t",
            action: "a",
            confidence: 0.5,
            source: "import",
            status: "active",
            createdAt: now,
            updatedAt: now,
          },
        ],
      }),
      "utf8",
    );
    const store = new LessonStore(file);
    const old = store.get("old", now)!;
    expect(old.status).toBe("active");
    expect(old.pendingReview).toBe(false);
    expect(store.injectable(now).map((l) => l.id)).toEqual(["old"]);
  });

  it("caps trigger and action length on create, update and import", () => {
    const store = new LessonStore(file);
    const now = 26_000_000;
    const longTrigger = "t".repeat(LESSON_TRIGGER_MAX_LEN + 1);
    const longAction = "a".repeat(LESSON_ACTION_MAX_LEN + 1);
    expect(() => store.create(base({ trigger: longTrigger }), now)).toThrow();
    expect(() => store.create(base({ action: longAction }), now)).toThrow();
    const ok = store.create(base({ trigger: "t".repeat(LESSON_TRIGGER_MAX_LEN), action: "a".repeat(LESSON_ACTION_MAX_LEN) }), now);
    expect(() => store.update(ok.id, { action: longAction }, now)).toThrow();
    expect(() => store.update(ok.id, { trigger: longTrigger }, now)).toThrow();
    const result = store.importLessons([entry(longTrigger, "x"), entry("y", longAction), entry("fits", "fine")], now);
    expect(result.imported).toBe(1);
    expect(result.skipped).toBe(0);
    expect(result.rejected).toBe(2);
  });
});

describe("LessonStore — VS-M4 an edit does not undo decay", () => {
  it("AT: create(0.5, t0); update(text, t0+30d); get(t0+30d) is ~0.2 and dormant", () => {
    const store = new LessonStore(file);
    const t0 = 30_000_000;
    const l = store.create(base({ confidence: 0.5 }), t0);
    const later = t0 + 30 * DAY_MS;
    const edited = store.update(l.id, { action: "reworded rule" }, later)!;
    expect(edited.action).toBe("reworded rule");
    expect(edited.confidence).toBeCloseTo(0.2, 6);
    expect(edited.status).toBe("dormant");
    const read = store.get(l.id, later)!;
    expect(read.confidence).toBeCloseTo(0.2, 6);
    expect(read.status).toBe("dormant");
    expect(store.injectable(later).some((x) => x.id === l.id)).toBe(false);
    // Persisted: a fresh store agrees, and decay continues from the edit.
    expect(new LessonStore(file).get(l.id, later)!.confidence).toBeCloseTo(0.2, 6);
    expect(new LessonStore(file).get(l.id, later + 10 * DAY_MS)!.confidence).toBeCloseTo(0.1, 6);
  });

  it("an edit leaves evidenceCount unchanged (an edit is not evidence)", () => {
    const store = new LessonStore(file);
    const t0 = 31_000_000;
    const l = store.create(base(), t0);
    store.confirm(l.id, t0);
    expect(store.update(l.id, { trigger: "new trigger" }, t0 + DAY_MS)!.evidenceCount).toBe(1);
  });

  it("editing a pending import keeps it pending and undecayed", () => {
    const store = new LessonStore(file);
    const t0 = 32_000_000;
    const [p] = store.importLessons(
      [{ trigger: "t", action: "a", negative: false, scope: "project", confidence: 0.5, source: "manual" }],
      t0,
    ).lessons;
    const edited = store.update(p!.id, { action: "b" }, t0 + 30 * DAY_MS)!;
    expect(edited.status).toBe("pending");
    expect(edited.confidence).toBe(0.5);
  });
});
