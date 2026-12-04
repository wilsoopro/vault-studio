/**
 * server/lessons/transfer.ts — the pure validation gate for lesson IMPORT
 * (item 7).
 *
 * Export is trivial (the store serialises its own redacted lessons); import is
 * where the risk is, because the bytes come from OUTSIDE this project — another
 * user's export, a hand-edited file, or a corrupt/oversized upload. This module
 * is the single place that decides whether an incoming payload is safe to hand
 * to the store:
 *   - it must parse as a LessonExport (the schema discriminator + versioned
 *     envelope + well-formed entries) — anything else is MALFORMED;
 *   - its `version` must be exactly the version we understand — a newer/older
 *     format is rejected rather than silently mis-read;
 *   - it must not carry more than the lesson cap — an OVERSIZED file is rejected
 *     before the store ever allocates for it;
 *   - VS-M3: no entry's trigger or action may exceed its length cap — a lesson
 *     is one short rule, and a long field is either a mistake or a payload.
 * The HTTP route turns every `{ ok: false }` into a 400; the store never sees an
 * unvalidated payload. Kept pure (no I/O) so it is cheap to unit-test.
 *
 * Learning-system design inspired by ECC (MIT, Affaan Mustafa); reimplemented
 * independently, no source copied. See the NOTICE file.
 */
import {
  LessonExportSchema,
  LESSON_EXPORT_VERSION,
  LESSON_TRIGGER_MAX_LEN,
  LESSON_ACTION_MAX_LEN,
  type LessonExport,
} from "../../shared/types.js";

/**
 * The maximum number of lessons a single import may carry. A real project
 * accumulates lessons in the low hundreds; anything past this is either a
 * mistake or an attempt to flood the store, so it is rejected as oversized
 * rather than imported.
 */
export const LESSON_IMPORT_MAX_LESSONS = 1000;

export type ImportValidation =
  | { ok: true; data: LessonExport }
  | { ok: false; error: string };

/**
 * Validate a raw (untrusted) import payload. Returns the parsed export on
 * success, or a human-readable reason the caller should surface as a 400.
 * `maxLessons` overrides the oversized cap (tests pass a small value).
 */
export function validateLessonImport(raw: unknown, maxLessons: number = LESSON_IMPORT_MAX_LESSONS): ImportValidation {
  const parsed = LessonExportSchema.safeParse(raw);
  if (!parsed.success) {
    const first = parsed.error.issues[0];
    const where = first?.path.length ? ` at ${first.path.join(".")}` : "";
    return { ok: false, error: `malformed lesson export${where}: ${first?.message ?? "invalid shape"}` };
  }
  if (parsed.data.version !== LESSON_EXPORT_VERSION) {
    return {
      ok: false,
      error: `unsupported export version ${parsed.data.version} (this build reads version ${LESSON_EXPORT_VERSION})`,
    };
  }
  if (parsed.data.lessons.length > maxLessons) {
    return {
      ok: false,
      error: `too many lessons: ${parsed.data.lessons.length} exceeds the ${maxLessons}-lesson import limit`,
    };
  }
  const tooLong = parsed.data.lessons.findIndex(
    (l) => l.trigger.length > LESSON_TRIGGER_MAX_LEN || l.action.length > LESSON_ACTION_MAX_LEN,
  );
  if (tooLong >= 0) {
    return {
      ok: false,
      error:
        `lesson ${tooLong} is too long: a trigger may hold ${LESSON_TRIGGER_MAX_LEN} characters ` +
        `and an action ${LESSON_ACTION_MAX_LEN}`,
    };
  }
  return { ok: true, data: parsed.data };
}
