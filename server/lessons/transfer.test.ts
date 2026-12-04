/**
 * server/lessons/transfer.test.ts — the pure import-validation layer (item 7).
 *
 * `validateLessonImport` is the gate the HTTP import route delegates to: it
 * accepts a well-formed, correctly-versioned, in-size export and rejects
 * everything else (malformed shape, wrong schema literal, unsupported version,
 * too many lessons) with a human-readable error. These checks are deterministic
 * and have no I/O, so they live in their own pure module and test.
 */
import { describe, it, expect } from "vitest";
import { validateLessonImport, LESSON_IMPORT_MAX_LESSONS } from "./transfer.js";
import { LESSON_EXPORT_SCHEMA, LESSON_EXPORT_VERSION } from "../../shared/types.js";

const validExport = (over: Record<string, unknown> = {}) => ({
  schema: LESSON_EXPORT_SCHEMA,
  version: LESSON_EXPORT_VERSION,
  exportedAt: Date.now(),
  lessons: [{ trigger: "writing a commit message", action: "keep the subject under 72 chars" }],
  ...over,
});

describe("validateLessonImport (item 7)", () => {
  it("accepts a well-formed, correctly-versioned export", () => {
    const res = validateLessonImport(validExport());
    expect(res.ok).toBe(true);
    if (res.ok) expect(res.data.lessons).toHaveLength(1);
  });

  it("rejects a payload that is not an object", () => {
    expect(validateLessonImport("nonsense").ok).toBe(false);
    expect(validateLessonImport(null).ok).toBe(false);
    expect(validateLessonImport([]).ok).toBe(false);
  });

  it("rejects a malformed export (wrong schema literal / missing fields)", () => {
    expect(validateLessonImport(validExport({ schema: "something-else" })).ok).toBe(false);
    expect(validateLessonImport({ version: LESSON_EXPORT_VERSION, lessons: [] }).ok).toBe(false);
    // A lesson entry missing the required action is malformed.
    expect(validateLessonImport(validExport({ lessons: [{ trigger: "t" }] })).ok).toBe(false);
  });

  it("rejects an unsupported schema version", () => {
    const res = validateLessonImport(validExport({ version: LESSON_EXPORT_VERSION + 1 }));
    expect(res.ok).toBe(false);
    if (!res.ok) expect(res.error).toMatch(/version/i);
  });

  it("rejects an oversized export (too many lessons)", () => {
    const lessons = Array.from({ length: LESSON_IMPORT_MAX_LESSONS + 1 }, (_, i) => ({
      trigger: `t${i}`,
      action: `a${i}`,
    }));
    const res = validateLessonImport(validExport({ lessons }));
    expect(res.ok).toBe(false);
    if (!res.ok) expect(res.error).toMatch(/too many/i);
  });

  it("honours a caller-supplied smaller cap", () => {
    const lessons = Array.from({ length: 3 }, (_, i) => ({ trigger: `t${i}`, action: `a${i}` }));
    expect(validateLessonImport(validExport({ lessons }), 2).ok).toBe(false);
    expect(validateLessonImport(validExport({ lessons }), 10).ok).toBe(true);
  });
});
