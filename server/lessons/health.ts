/**
 * server/lessons/health.ts — the lesson-health evaluator (item 6).
 *
 * Health is DERIVED on every read (never a stored lesson field), so it needs no
 * migration and always reflects the latest observations. It blends three inputs:
 *   1. the lesson's own effective confidence + lifetime applied count (item 3);
 *   2. the lesson-application log (when + in which session it was re-injected);
 *   3. the observations (the user-correction signal).
 *
 * helped / hurt (VS-M5):
 *   A user correction is about the PREVIOUS assistant turn. When the user's
 *   message in turn N looks like a correction, the chat loop writes one
 *   turn-level correction row naming turn N-1 and the lessons injected for it.
 *   An APPLICATION of lesson L in session S, turn T is:
 *     - HURT when a correction row in S corrects turn T and lists L;
 *     - otherwise HELPED.
 *   So the lessons applied in the correcting turn itself (the fix) are never
 *   blamed, and a correction late in a session does not hurt every earlier
 *   application. Applications and legacy correction flags from before turn
 *   tracking carry no turn, so they can only count as helped.
 *   `helped`/`hurt` are counted over the RETAINED application + observation
 *   window (both logs are size-capped), so `helped + hurt` can be fewer than the
 *   lesson's lifetime `appliedCount`.
 *
 * stale:
 *   not applied for LESSON_STALE_DAYS days. The reference time is the most
 *   recent application; a never-applied lesson falls back to its createdAt (so
 *   a brand-new lesson is not instantly stale, but one that has sat unused since
 *   creation is).
 *
 * healthScore (deterministic, bounded to [0, 1]):
 *     confNorm   = effective confidence / LESSON_CONFIDENCE_MAX        in [0, 1]
 *     signalNorm = (helped + hurt == 0) ? 0.5 : helped / (helped + hurt) in [0, 1]
 *                  (0.5 is the neutral prior for a lesson with no outcome signal
 *                   yet; all-helped -> 1, all-hurt -> 0)
 *     raw        = W_CONFIDENCE*confNorm + W_SIGNAL*signalNorm - (stale ? STALE_PENALTY : 0)
 *     healthScore = clamp(raw, 0, 1), rounded to 4 dp
 *   The two weights sum to 1, so before the staleness penalty the score is a
 *   convex blend of the two normalised terms and already lands in [0, 1]; the
 *   clamp only guards the penalty subtraction.
 *
 * needsReview (the "Needs review" list in the Lessons panel) is true when the
 * lesson has been APPLIED at least once (lifetime appliedCount > 0, or a retained
 * application row) AND any of:
 *   - the lesson was corrected at least as often as it helped (hurt > 0 && hurt >= helped)
 *     — this is what flags "applied then corrected" even when the score is middling;
 *   - the health score is below LESSON_HEALTH_REVIEW_THRESHOLD;
 *   - the lesson is stale AND still active (an unused active lesson may be outdated).
 *   The applied precondition keeps never-applied lessons (a brand-new or dormant
 *   low-confidence lesson, or one gone stale by its createdAt fallback) out of the
 *   list: with no application there is no outcome to review yet.
 *
 * Everything here is PURE and deterministic (the clock is injected via `now`),
 * so it is unit-tested without a store, provider or network, and the input order
 * never changes the result. Design inspired by ECC (MIT, Affaan Mustafa); no
 * ECC code.
 */
import {
  LESSON_CONFIDENCE_MAX,
  type Lesson,
  type LessonApplication,
  type LessonHealth,
  type Observation,
} from "../../shared/types.js";

const DAY_MS = 86_400_000;

/** A lesson not applied for this many days is flagged stale. */
export const LESSON_STALE_DAYS = 14;
/** Weight of the confidence term in the health score (W_CONFIDENCE + W_SIGNAL = 1). */
export const LESSON_HEALTH_W_CONFIDENCE = 0.6;
/** Weight of the helped/hurt-signal term in the health score. */
export const LESSON_HEALTH_W_SIGNAL = 0.4;
/** Flat penalty subtracted from the score when a lesson is stale. */
export const LESSON_HEALTH_STALE_PENALTY = 0.15;
/** Health scores below this flag a lesson for review. */
export const LESSON_HEALTH_REVIEW_THRESHOLD = 0.45;

export interface LessonHealthOptions {
  /** Clock, injectable for tests. */
  now?: number;
  /** Override the stale horizon (days). */
  staleDays?: number;
}

/** Round to 4 decimal places (keeps the score stable + comparable across reads). */
function round4(v: number): number {
  return Math.round(v * 1e4) / 1e4;
}

function clamp01(v: number): number {
  return Math.max(0, Math.min(1, v));
}

/** Join key for "lesson L was applied in turn T of session S". NUL-separated. */
function hurtKey(session: string, turn: number, lessonId: string): string {
  return `${session}\u0000${turn}\u0000${lessonId}`;
}

/**
 * Compute per-lesson health for every given lesson. `lessons` are decay-applied
 * VIEWS (what `store.list(now)` returns), `applications` is the application log
 * and `observations` the observation log; both may span many lessons/sessions.
 */
export function computeLessonHealth(
  lessons: Lesson[],
  applications: LessonApplication[],
  observations: Observation[],
  opts: LessonHealthOptions = {},
): LessonHealth[] {
  const now = opts.now ?? Date.now();
  const staleMs = (opts.staleDays ?? LESSON_STALE_DAYS) * DAY_MS;

  // VS-M5: a correction hurts exactly the lessons injected for the turn it
  // corrects. Index each correction row's (session, corrected turn) -> the
  // lessons that turn applied. Legacy tool rows flagged `correction` carry no
  // turn attribution (they marked the FIXING turn's rounds) and are ignored.
  const hurtKeys = new Set<string>();
  for (const o of observations) {
    if (o.kind !== "correction" || o.correctedTurn === undefined) continue;
    for (const lessonId of o.correctedLessonIds) hurtKeys.add(hurtKey(o.session, o.correctedTurn, lessonId));
  }

  // Group applications by lesson.
  const appsByLesson = new Map<string, LessonApplication[]>();
  for (const a of applications) {
    const list = appsByLesson.get(a.lessonId) ?? [];
    list.push(a);
    appsByLesson.set(a.lessonId, list);
  }

  return lessons.map((lesson) => {
    const apps = appsByLesson.get(lesson.id) ?? [];

    let helped = 0;
    let hurt = 0;
    let lastAppliedAt: number | undefined;
    for (const app of apps) {
      if (lastAppliedAt === undefined || app.ts > lastAppliedAt) lastAppliedAt = app.ts;
      const corrected = app.turn !== undefined && hurtKeys.has(hurtKey(app.session, app.turn, app.lessonId));
      if (corrected) hurt++;
      else helped++;
    }

    // Staleness: measured from the last application, or (if never applied) from
    // when the lesson was created.
    const reference = lastAppliedAt ?? lesson.createdAt;
    const stale = now - reference > staleMs;

    // Deterministic score (see the module comment for the formula).
    const confNorm = clamp01(lesson.confidence / LESSON_CONFIDENCE_MAX);
    const total = helped + hurt;
    const signalNorm = total === 0 ? 0.5 : helped / total;
    const raw =
      LESSON_HEALTH_W_CONFIDENCE * confNorm +
      LESSON_HEALTH_W_SIGNAL * signalNorm -
      (stale ? LESSON_HEALTH_STALE_PENALTY : 0);
    const healthScore = round4(clamp01(raw));

    // "Needs review" must only surface lessons that have actually been APPLIED
    // at least once. A never-applied lesson (a brand-new or dormant low-confidence
    // lesson with appliedCount 0, or an unused active lesson gone stale by its
    // createdAt fallback) is not actionable and only added noise to the list.
    // "Applied at least once" is true when the lifetime appliedCount is positive
    // OR a retained application row exists (the two agree in production; the
    // counter can outlive the retained window).
    const everApplied = lesson.appliedCount > 0 || helped + hurt > 0;
    const needsReview =
      everApplied &&
      ((hurt > 0 && hurt >= helped) ||
        healthScore < LESSON_HEALTH_REVIEW_THRESHOLD ||
        (stale && lesson.status === "active"));

    return {
      lessonId: lesson.id,
      status: lesson.status,
      confidence: lesson.confidence,
      appliedCount: lesson.appliedCount,
      helped,
      hurt,
      ...(lastAppliedAt !== undefined ? { lastAppliedAt } : {}),
      stale,
      healthScore,
      needsReview,
    };
  });
}
