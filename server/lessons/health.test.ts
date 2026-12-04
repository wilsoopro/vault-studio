/**
 * server/lessons/health.test.ts — the lesson-health evaluator's math (item 6).
 *
 * Health is DERIVED, never a stored lesson field: it is recomputed on every
 * read from (a) the lesson's own confidence + lifetime applied count, (b) the
 * retained lesson-application log (when + in which session each lesson was
 * re-injected), and (c) the retained observations (the correction signal).
 *
 *  - helped/hurt (VS-M5): an application is HURT when the user's next message
 *    corrected the turn it was applied in (a turn-level correction row lists
 *    that turn and lesson); otherwise it HELPED.
 *  - stale: not applied for N days.
 *  - healthScore: a deterministic, bounded [0,1] blend of confidence + the
 *    helped/hurt signal, minus a staleness penalty.
 *  - needsReview: the "Needs review" flag surfaced in the Lessons panel.
 *
 * The headline AT lives here: "a lesson applied then corrected gets health down
 * and is flagged for review".
 */
import { describe, it, expect } from "vitest";
import {
  computeLessonHealth,
  LESSON_STALE_DAYS,
  LESSON_HEALTH_REVIEW_THRESHOLD,
} from "./health.js";
import {
  LessonSchema,
  ObservationSchema,
  type Lesson,
  type LessonApplication,
  type Observation,
} from "../../shared/types.js";

const DAY_MS = 86_400_000;
const NOW = 1_000_000_000_000;

/** Build a fully-valid lesson view (as `store.list()` would return it). */
function lesson(over: Partial<Lesson> = {}): Lesson {
  return LessonSchema.parse({
    id: "L1",
    trigger: "writing a commit message",
    action: "keep the subject under 72 chars",
    confidence: 0.5,
    createdAt: NOW,
    updatedAt: NOW,
    ...over,
  });
}

function application(over: Partial<LessonApplication> = {}): LessonApplication {
  return {
    id: `A-${Math.random().toString(36).slice(2)}`,
    lessonId: "L1",
    session: "s1",
    ts: NOW,
    ...over,
  };
}

function observation(over: Partial<Observation> = {}): Observation {
  return ObservationSchema.parse({
    id: `O-${Math.random().toString(36).slice(2)}`,
    ts: NOW,
    session: "s1",
    tool: "fs_write",
    outcome: "ok",
    args: "",
    result: "",
    correction: false,
    ...over,
  });
}

/**
 * VS-M5: a turn-level correction row — the user's message in `turn` corrected
 * `correctedTurn`, whose injected lessons were `lessonIds`.
 */
function correctionOf(correctedTurn: number, lessonIds: string[], over: Partial<Observation> = {}): Observation {
  return observation({
    kind: "correction",
    tool: "(correction)",
    correction: true,
    turn: correctedTurn + 1,
    correctedTurn,
    correctedLessonIds: lessonIds,
    ...over,
  });
}

const only = (ls: Lesson[], apps: LessonApplication[], obs: Observation[]) =>
  computeLessonHealth(ls, apps, obs, { now: NOW })[0]!;

describe("computeLessonHealth — helped / hurt signal", () => {
  it("AT: a lesson applied then corrected gets health down and is flagged for review", () => {
    const L = lesson({ confidence: 0.5, appliedCount: 1 });
    const appliedAt = NOW - 60_000; // applied one minute ago
    const corrected = computeLessonHealth(
      [L],
      [application({ ts: appliedAt, turn: 1 })],
      [correctionOf(1, ["L1"], { ts: appliedAt + 1000 })],
      { now: NOW },
    )[0]!;

    // A lesson applied in a turn the user then corrected: 0 helped, 1 hurt.
    expect(corrected.helped).toBe(0);
    expect(corrected.hurt).toBe(1);
    expect(corrected.needsReview).toBe(true);

    // "Health down": strictly below the same lesson applied + NOT corrected.
    const helpful = computeLessonHealth(
      [L],
      [application({ ts: appliedAt, turn: 1 })],
      [observation({ ts: appliedAt + 1000, turn: 1 })],
      { now: NOW },
    )[0]!;
    expect(helpful.helped).toBe(1);
    expect(helpful.hurt).toBe(0);
    expect(corrected.healthScore).toBeLessThan(helpful.healthScore);
  });

  it("a correction of an EARLIER turn does not hurt a lesson applied later", () => {
    const h = only(
      [lesson()],
      [application({ ts: NOW - 10_000, turn: 3 })],
      [correctionOf(1, ["L1"], { ts: NOW - 20_000 })],
    );
    expect(h.hurt).toBe(0);
    expect(h.helped).toBe(1);
  });

  it("a correction in a DIFFERENT session does not count as a hurt", () => {
    const h = only(
      [lesson()],
      [application({ session: "s1", ts: NOW - 10_000, turn: 1 })],
      [correctionOf(1, ["L1"], { session: "s2", ts: NOW - 5_000 })],
    );
    expect(h.hurt).toBe(0);
    expect(h.helped).toBe(1);
  });

  it("accumulates helped/hurt across multiple applications and is deterministic", () => {
    const apps = [
      application({ id: "a1", session: "s1", ts: NOW - 30_000, turn: 1 }),
      application({ id: "a2", session: "s2", ts: NOW - 20_000, turn: 1 }),
      application({ id: "a3", session: "s3", ts: NOW - 10_000, turn: 1 }),
    ];
    const obs = [
      correctionOf(1, ["L1"], { session: "s1", ts: NOW - 29_000 }), // hurt a1
      observation({ session: "s2", ts: NOW - 19_000 }), // helped a2
      // s3: no correction -> helped a3
    ];
    const first = only([lesson()], apps, obs);
    const second = only([lesson()], apps.slice().reverse(), obs.slice().reverse());
    expect(first.helped).toBe(2);
    expect(first.hurt).toBe(1);
    // Order of inputs must not change the result.
    expect(second).toEqual(first);
  });

  it("VS-M5 AT: only the lessons applied in the CORRECTED turn are hurt, not the correcting turn's", () => {
    // Turn 1 applied L1; turn 2 ("no, don't do that") applied L2 and ran the fix.
    const lessons = [lesson({ id: "L1" }), lesson({ id: "L2" })];
    const apps = [
      application({ lessonId: "L1", ts: NOW - 30_000, turn: 1 }),
      application({ lessonId: "L2", ts: NOW - 10_000, turn: 2 }),
    ];
    const obs = [
      observation({ tool: "shell", ts: NOW - 29_000, turn: 1 }),
      correctionOf(1, ["L1"], { ts: NOW - 11_000 }),
      observation({ tool: "read_file", ts: NOW - 9_000, turn: 2 }),
    ];
    const [h1, h2] = computeLessonHealth(lessons, apps, obs, { now: NOW });
    expect(h1!.hurt).toBe(1);
    expect(h2!.hurt).toBe(0);
    expect(h2!.helped).toBe(1);
  });

  it("VS-M5: a lesson applied in both turns is hurt only for the corrected turn", () => {
    const apps = [application({ ts: NOW - 30_000, turn: 1 }), application({ ts: NOW - 10_000, turn: 2 })];
    const h = only([lesson()], apps, [correctionOf(1, ["L1"], { ts: NOW - 11_000 })]);
    expect(h.hurt).toBe(1);
    expect(h.helped).toBe(1);
  });

  it("VS-M5: an earlier turn's application is not hurt by a later turn's correction", () => {
    // L1 applied in turn 1; turn 3 corrects turn 2 (which did not apply L1).
    const apps = [application({ ts: NOW - 30_000, turn: 1 })];
    const h = only([lesson()], apps, [correctionOf(2, [], { ts: NOW - 5_000 })]);
    expect(h.hurt).toBe(0);
    expect(h.helped).toBe(1);
  });

  it("VS-M5: a legacy tool row flagged correction (pre-attribution) hurts nothing", () => {
    const h = only([lesson()], [application({ ts: NOW - 30_000 })], [observation({ ts: NOW - 20_000, correction: true })]);
    expect(h.hurt).toBe(0);
  });
});

describe("computeLessonHealth — stale flag", () => {
  it("flags a lesson not applied for N days as stale and needs-review", () => {
    const appliedLongAgo = NOW - (LESSON_STALE_DAYS + 1) * DAY_MS;
    const h = only([lesson({ confidence: 0.8 })], [application({ ts: appliedLongAgo })], []);
    expect(h.stale).toBe(true);
    expect(h.lastAppliedAt).toBe(appliedLongAgo);
    expect(h.needsReview).toBe(true); // a stale active lesson is surfaced
  });

  it("a recently-applied lesson is not stale", () => {
    const h = only([lesson({ confidence: 0.8 })], [application({ ts: NOW - DAY_MS })], []);
    expect(h.stale).toBe(false);
  });

  it("a never-applied lesson falls back to createdAt for staleness", () => {
    const fresh = only([lesson({ confidence: 0.8, createdAt: NOW - DAY_MS })], [], []);
    expect(fresh.stale).toBe(false);
    expect(fresh.lastAppliedAt).toBeUndefined();

    const old = only([lesson({ confidence: 0.8, createdAt: NOW - (LESSON_STALE_DAYS + 1) * DAY_MS })], [], []);
    expect(old.stale).toBe(true);
  });
});

describe("computeLessonHealth — score + defaults", () => {
  it("health score is bounded to [0,1] and deterministic for fixed inputs", () => {
    // confidence 0.5, no applications (neutral signal), not stale (createdAt=NOW).
    const h = only([lesson({ confidence: 0.5 })], [], []);
    expect(h.healthScore).toBeGreaterThanOrEqual(0);
    expect(h.healthScore).toBeLessThanOrEqual(1);
    // 0.6*(0.5/0.9) + 0.4*0.5 (neutral) = 0.33333 + 0.2 = 0.53333.
    expect(h.healthScore).toBeCloseTo(0.5333, 4);
    expect(h.needsReview).toBe(false);
  });

  it("a low health score trips needsReview for a lesson that has been applied", () => {
    // Dormant lesson applied once (lifetime appliedCount) but low confidence
    // drives the score down. Being applied at least once is now a precondition
    // for review (see the "requires the lesson to have been applied" block).
    const h = only([lesson({ confidence: 0.1, status: "dormant", appliedCount: 1 })], [], []);
    expect(h.healthScore).toBeLessThan(LESSON_HEALTH_REVIEW_THRESHOLD);
    expect(h.needsReview).toBe(true);
  });

  it("a record without the new applied/health fields loads with safe defaults", () => {
    // A lesson parsed from a pre-item-6 document (no appliedCount in the JSON):
    // the schema default (0) applies and health computes without throwing.
    const legacy = LessonSchema.parse({
      id: "legacy",
      trigger: "t",
      action: "a",
      confidence: 0.6,
      createdAt: NOW,
      updatedAt: NOW,
    });
    expect(legacy.appliedCount).toBe(0);
    const h = only([legacy], [], []);
    expect(h.appliedCount).toBe(0);
    expect(h.helped).toBe(0);
    expect(h.hurt).toBe(0);
    expect(h.lastAppliedAt).toBeUndefined();
    expect(Number.isFinite(h.healthScore)).toBe(true);
  });

  it("reports the lesson's lifetime appliedCount independently of the retained window", () => {
    // appliedCount is lifetime (item 3); helped+hurt come only from the retained
    // application/observation window, so they can be fewer.
    const h = only([lesson({ appliedCount: 9 })], [application({ ts: NOW })], []);
    expect(h.appliedCount).toBe(9);
    expect(h.helped + h.hurt).toBe(1);
  });
});

describe("computeLessonHealth — needsReview requires the lesson to have been applied", () => {
  // The "Needs review" list used to surface never-applied lessons purely because
  // their score was low (a brand-new or dormant low-confidence lesson, or an
  // unused active lesson gone stale by its createdAt fallback), which made the
  // list noisy. A lesson is only actionable for review once it has actually been
  // APPLIED at least once AND a health/hurt criterion flags it. "Applied at least
  // once" is true when the lifetime appliedCount is positive OR a retained
  // application row exists.

  it("does NOT flag a never-applied low-confidence active lesson, even below the score threshold", () => {
    // A brand-new 0.30 lesson: low score, but never applied -> not actionable.
    const h = only([lesson({ confidence: 0.3, status: "active", createdAt: NOW })], [], []);
    expect(h.appliedCount).toBe(0);
    expect(h.helped + h.hurt).toBe(0);
    expect(h.healthScore).toBeLessThan(LESSON_HEALTH_REVIEW_THRESHOLD);
    expect(h.needsReview).toBe(false);
  });

  it("does NOT flag a never-applied dormant low-score lesson", () => {
    const h = only([lesson({ confidence: 0.33, status: "dormant", createdAt: NOW })], [], []);
    expect(h.appliedCount).toBe(0);
    expect(h.healthScore).toBeLessThan(LESSON_HEALTH_REVIEW_THRESHOLD);
    expect(h.needsReview).toBe(false);
  });

  it("does NOT flag a never-applied stale active lesson", () => {
    // Created long ago, never applied: stale by the createdAt fallback, but with
    // no application there is no outcome to review.
    const h = only(
      [lesson({ confidence: 0.8, status: "active", createdAt: NOW - (LESSON_STALE_DAYS + 1) * DAY_MS })],
      [],
      [],
    );
    expect(h.stale).toBe(true);
    expect(h.appliedCount).toBe(0);
    expect(h.needsReview).toBe(false);
  });

  it("STILL flags an applied-then-corrected lesson (applied=1, hurt=1) — the headline case", () => {
    const L = lesson({ confidence: 0.6, appliedCount: 1 });
    const h = computeLessonHealth(
      [L],
      [application({ ts: NOW - 60_000, turn: 1 })],
      [correctionOf(1, ["L1"], { ts: NOW - 59_000 })],
      { now: NOW },
    )[0]!;
    expect(h.helped).toBe(0);
    expect(h.hurt).toBe(1);
    expect(h.needsReview).toBe(true);
  });

  it("flags a stale active lesson that HAS been applied (its application aged into staleness)", () => {
    const appliedLongAgo = NOW - (LESSON_STALE_DAYS + 1) * DAY_MS;
    const h = only(
      [lesson({ confidence: 0.8, status: "active", appliedCount: 1 })],
      [application({ ts: appliedLongAgo })],
      [],
    );
    expect(h.stale).toBe(true);
    expect(h.needsReview).toBe(true);
  });

  it("recognises an applied lesson by its lifetime appliedCount when the retained window has no rows", () => {
    // The single application may have aged out of the retained window; the
    // lifetime counter still proves the lesson has been applied at least once.
    const h = only([lesson({ confidence: 0.1, appliedCount: 3 })], [], []);
    expect(h.helped + h.hurt).toBe(0);
    expect(h.healthScore).toBeLessThan(LESSON_HEALTH_REVIEW_THRESHOLD);
    expect(h.needsReview).toBe(true);
  });
});
