/**
 * server/lessons/applications.ts — the lesson-application log (item 6).
 *
 * One line per (lesson, application): a durable record that a lesson was
 * re-injected into a prompt (item 3's `markApplied`), in which session, and
 * when. It is the join key the health evaluator uses to attribute a later
 * same-session user correction to the lesson that was applied before it.
 *
 * Durability mirrors the observations store exactly: an append-only JSONL file
 * under the data home, SIZE-CAPPED with ONE rotated generation (`<file>.1`), a
 * NON-THROWING `record()` (it is called from the chat loop's best-effort lesson
 * guard, so it must never break a turn), and reads that tolerate a torn final
 * line. No secret ever reaches here — only ids, a session id and a timestamp —
 * but the shape is kept minimal regardless.
 *
 * Learning-system design inspired by ECC (MIT, Affaan Mustafa); reimplemented
 * independently, no source copied. See the NOTICE file.
 */
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { LessonApplicationSchema, type LessonApplication } from "../../shared/types.js";

/** Rotate the application log once it reaches this size (bytes). */
export const LESSON_APPLICATIONS_MAX_BYTES = 500_000;
/** Default number of rows `list()` returns. */
export const LESSON_APPLICATIONS_DEFAULT_LIMIT = 2000;

/** The raw inputs for one recorded application. */
export interface LessonApplicationInput {
  lessonId: string;
  session: string;
  /** VS-M5: the 1-based user turn the lesson was injected for. */
  turn?: number;
}

export interface LessonApplicationStoreOptions {
  log?: (msg: string) => void;
  /** Override the rotation threshold (tests use a small value). */
  maxBytes?: number;
}

export class LessonApplicationStore {
  private file: string;
  private rotated: string;
  private log: (msg: string) => void;
  private maxBytes: number;

  constructor(file: string, opts: LessonApplicationStoreOptions = {}) {
    this.file = file;
    // Exactly one older generation is kept, under a fixed name.
    this.rotated = `${file}.1`;
    this.log = opts.log ?? ((msg) => console.warn(msg));
    this.maxBytes = opts.maxBytes ?? LESSON_APPLICATIONS_MAX_BYTES;
  }

  /**
   * Record one application (rotating the file if it is at the cap, then
   * appending one JSONL line). NEVER throws and returns `undefined` on any
   * failure — logging an application must not break a chat turn.
   */
  record(input: LessonApplicationInput, now: number = Date.now()): LessonApplication | undefined {
    try {
      const app: LessonApplication = LessonApplicationSchema.parse({
        id: crypto.randomUUID(),
        lessonId: input.lessonId,
        session: input.session,
        ts: now,
        ...(input.turn !== undefined ? { turn: input.turn } : {}),
      });
      fs.mkdirSync(path.dirname(this.file), { recursive: true });
      this.rotateIfNeeded();
      fs.appendFileSync(this.file, JSON.stringify(app) + "\n", "utf8");
      return app;
    } catch (err) {
      this.log(`[lesson-applications] failed to record (${(err as Error).message}); skipping.`);
      return undefined;
    }
  }

  /**
   * Rotate the live file to `<file>.1` when it is at/over the cap, replacing any
   * prior rotation so only ONE older generation survives.
   */
  private rotateIfNeeded(): void {
    let size: number;
    try {
      size = fs.statSync(this.file).size;
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code === "ENOENT") return;
      throw err;
    }
    if (size < this.maxBytes) return;
    try {
      fs.rmSync(this.rotated, { force: true });
    } catch {
      /* best effort; the rename below still attempts the rotation */
    }
    fs.renameSync(this.file, this.rotated);
  }

  /**
   * Recent applications, newest first, capped at `limit`. Reads the live file
   * and — only if it does not already fill the limit — the one rotated
   * generation, parsing each JSONL line defensively (a torn line is skipped).
   */
  list(limit: number = LESSON_APPLICATIONS_DEFAULT_LIMIT): LessonApplication[] {
    const out: LessonApplication[] = [];
    for (const f of [this.file, this.rotated]) {
      const lines = this.readLines(f);
      for (let i = lines.length - 1; i >= 0; i--) {
        const parsed = this.parseLine(lines[i]!);
        if (parsed) out.push(parsed);
        if (out.length >= limit) return out;
      }
    }
    return out;
  }

  private readLines(file: string): string[] {
    try {
      return fs
        .readFileSync(file, "utf8")
        .split("\n")
        .filter((l) => l.trim() !== "");
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code === "ENOENT") return [];
      this.log(`[lesson-applications] failed to read ${file} (${(err as Error).message}).`);
      return [];
    }
  }

  private parseLine(line: string): LessonApplication | undefined {
    try {
      return LessonApplicationSchema.parse(JSON.parse(line));
    } catch {
      // A torn final line (process died mid-append) or a schema drift: skip it.
      return undefined;
    }
  }

  /** Remove every application record (both generations). */
  clear(): boolean {
    let removed = false;
    for (const f of [this.file, this.rotated]) {
      try {
        fs.rmSync(f);
        removed = true;
      } catch (err) {
        if ((err as NodeJS.ErrnoException).code !== "ENOENT") {
          this.log(`[lesson-applications] clear failed for ${f} (${(err as Error).message}).`);
        }
      }
    }
    return removed;
  }
}
