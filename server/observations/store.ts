/**
 * server/observations/store.ts — durable storage for observations, the learning
 * system's raw signal (one row per tool round, captured inside the agent loop).
 *
 * Observations live in ONE append-only JSONL file, `<dataHome>/observations.jsonl`,
 * alongside config, sessions and lessons, so they survive a restart. One tool
 * round = one line. The file is SIZE-CAPPED: when it grows past `maxBytes` it is
 * rotated to `<file>.1` (overwriting any prior rotation, so exactly ONE older
 * generation is kept) and a fresh file starts — observations never grow without
 * bound and never need a rewrite.
 *
 * Secrets never reach disk: a round's `args`/`result` are run through the shared
 * redactor + size-cap (server/redact.ts `summarizeForStorage`) BEFORE the line
 * is written, so a credential in a tool argument is scrubbed at the source.
 *
 * `record()` is NON-BLOCKING and FAILURE-TOLERANT by contract: it is called from
 * the chat loop, so it must never throw and never block a chat turn — any error
 * (an unwritable home, a serialisation failure) is logged and swallowed, and the
 * method returns `undefined`. Reads are equally defensive: a torn final JSONL
 * line (a line half-written when a process died) is skipped, never thrown.
 *
 * Learning-system design inspired by ECC (MIT, Affaan Mustafa); reimplemented
 * independently, no source copied. See the NOTICE file.
 */
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { ObservationSchema, type Observation, type ObservationOutcome } from "../../shared/types.js";
import { summarizeForStorage, type RedactOptions } from "../redact.js";

/** Rotate the observations file once it reaches this size (bytes). */
export const OBSERVATIONS_MAX_BYTES = 1_000_000;
/** Cap on each summarised arg/result string stored per observation (chars). */
export const OBSERVATION_FIELD_MAX_LEN = 1000;
/** Default number of rows `list()` returns. */
export const OBSERVATIONS_DEFAULT_LIMIT = 200;

/** The raw inputs for one captured tool round (args/result are redacted here). */
export interface ObservationInput {
  session: string;
  agent?: string;
  tool: string;
  outcome: ObservationOutcome;
  /** The tool call's arguments — redacted + size-capped before storage. */
  args: unknown;
  /** The tool result text/payload — redacted + size-capped before storage. */
  result: unknown;
  /**
   * Legacy (pre VS-M5): whether the user message driving the run looked like a
   * correction. The chat loop no longer sets it — a correction is recorded as
   * its own turn-level row (`recordCorrection`) about the previous turn.
   */
  correction?: boolean;
  /** VS-M5: the 1-based user turn this tool round ran in. */
  turn?: number;
}

/** VS-M5: the inputs for one turn-level correction row. */
export interface CorrectionInput {
  session: string;
  agent?: string;
  /** The 1-based user turn whose message is the correction. */
  turn: number;
  /** The turn being corrected (normally `turn - 1`). */
  correctedTurn: number;
  /** The tools that turn ran (empty when it ran none). */
  tools: string[];
  /** The lessons injected for that turn. */
  lessonIds: string[];
}

/** The `tool` label a correction row carries (it is not a tool round). */
export const CORRECTION_TOOL_LABEL = "(correction)";

export interface ObservationStoreOptions {
  log?: (msg: string) => void;
  /** Extra literal secrets (e.g. the login token) to scrub from args/result. */
  secrets?: string[];
  /** Override the rotation threshold (tests use a small value). */
  maxBytes?: number;
}

export class ObservationStore {
  private file: string;
  private rotated: string;
  private log: (msg: string) => void;
  private redactOpts: RedactOptions;
  private maxBytes: number;

  constructor(file: string, opts: ObservationStoreOptions = {}) {
    this.file = file;
    // Exactly one older generation is kept, under a fixed name.
    this.rotated = `${file}.1`;
    this.log = opts.log ?? ((msg) => console.warn(msg));
    this.redactOpts = {
      maxLen: OBSERVATION_FIELD_MAX_LEN,
      ...(opts.secrets ? { secrets: opts.secrets } : {}),
    };
    this.maxBytes = opts.maxBytes ?? OBSERVATIONS_MAX_BYTES;
  }

  /**
   * Record one observation. Redacts + size-caps `args`/`result` FIRST (so a
   * secret in a tool argument never reaches disk), rotates the file if it is at
   * the cap, then appends one JSONL line. NEVER throws and returns `undefined`
   * on any failure — capture must not break a chat turn.
   */
  record(input: ObservationInput, now: number = Date.now()): Observation | undefined {
    try {
      const obs: Observation = ObservationSchema.parse({
        id: crypto.randomUUID(),
        ts: now,
        session: input.session,
        ...(input.agent ? { agent: input.agent } : {}),
        kind: "tool",
        ...(input.turn !== undefined ? { turn: input.turn } : {}),
        tool: input.tool,
        outcome: input.outcome,
        args: summarizeForStorage(input.args, this.redactOpts),
        result: summarizeForStorage(input.result, this.redactOpts),
        correction: input.correction ?? false,
      });
      return this.append(obs);
    } catch (err) {
      this.log(`[observations] failed to record (${(err as Error).message}); skipping.`);
      return undefined;
    }
  }

  /**
   * VS-M5: record that the user's message in `turn` corrected an earlier turn.
   * One TURN-LEVEL row, written whether or not the correcting turn runs a tool,
   * naming the corrected turn's tools and lessons. No user text is stored (the
   * result is a fixed, generated summary). NEVER throws; `undefined` on failure.
   */
  recordCorrection(input: CorrectionInput, now: number = Date.now()): Observation | undefined {
    try {
      const tools = [...new Set(input.tools)];
      const obs: Observation = ObservationSchema.parse({
        id: crypto.randomUUID(),
        ts: now,
        session: input.session,
        ...(input.agent ? { agent: input.agent } : {}),
        kind: "correction",
        turn: input.turn,
        tool: CORRECTION_TOOL_LABEL,
        outcome: "ok",
        args: "",
        result: summarizeForStorage(
          `corrects turn ${input.correctedTurn}` + (tools.length > 0 ? ` (tools: ${tools.join(", ")})` : " (no tool)"),
          this.redactOpts,
        ),
        correction: true,
        correctedTurn: input.correctedTurn,
        correctedTools: tools,
        correctedLessonIds: [...new Set(input.lessonIds)],
      });
      return this.append(obs);
    } catch (err) {
      this.log(`[observations] failed to record a correction (${(err as Error).message}); skipping.`);
      return undefined;
    }
  }

  /** Rotate if needed, then append one JSONL line. Throws; callers guard. */
  private append(obs: Observation): Observation {
    fs.mkdirSync(path.dirname(this.file), { recursive: true });
    this.rotateIfNeeded();
    fs.appendFileSync(this.file, JSON.stringify(obs) + "\n", "utf8");
    return obs;
  }

  /**
   * Rotate the live file to `<file>.1` when it is at/over the cap, replacing any
   * prior rotation so only ONE older generation survives. A missing file is a
   * no-op (nothing to rotate yet).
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
    // Drop the previous generation first so the rename cannot fail on a platform
    // where rename does not replace an existing destination.
    try {
      fs.rmSync(this.rotated, { force: true });
    } catch {
      /* best effort; the rename below still attempts the rotation */
    }
    fs.renameSync(this.file, this.rotated);
  }

  /**
   * Recent observations, newest first, capped at `limit`. Reads the live file
   * and — only if it does not already fill the limit — the one rotated
   * generation, parsing each JSONL line defensively (a torn line is skipped).
   */
  list(limit: number = OBSERVATIONS_DEFAULT_LIMIT): Observation[] {
    const out: Observation[] = [];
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
      this.log(`[observations] failed to read ${file} (${(err as Error).message}).`);
      return [];
    }
  }

  private parseLine(line: string): Observation | undefined {
    try {
      return ObservationSchema.parse(JSON.parse(line));
    } catch {
      // A torn final line (process died mid-append) or a schema drift: skip it.
      return undefined;
    }
  }

  /** Remove every observation (both generations). Returns whether anything was removed. */
  clear(): boolean {
    let removed = false;
    for (const f of [this.file, this.rotated]) {
      try {
        fs.rmSync(f);
        removed = true;
      } catch (err) {
        if ((err as NodeJS.ErrnoException).code !== "ENOENT") {
          this.log(`[observations] clear failed for ${f} (${(err as Error).message}).`);
        }
      }
    }
    return removed;
  }
}

/**
 * Phrasings that mark a user message as a CORRECTION of the agent's previous
 * turn — the learning signal behind a correction row. VS-M5 tightened these:
 * a bare "no", "stop", "wrong" or "actually" is too common in ordinary
 * messages ("no problem", "it actually works", "stop the server", "what went
 * wrong?"), so each rule needs the correction SHAPE, not just the word:
 *  - a message that OPENS with a bare no/nope/nah (followed by punctuation or
 *    nothing), or with wrong/incorrect;
 *  - "that's / that is / you're / it's" + wrong / incorrect / not right;
 *  - "not what I asked / wanted / meant / said";
 *  - "I said / I told you / I meant / I asked for";
 *  - "stop doing / using / running / …" or "stop that / it";
 *  - "don't / do not <verb>" (not "don't worry / know / …") only when it refers
 *    back: at the start of the message, with that / this / it / again in the
 *    same clause (not after "I/we/you"; a comma ends the clause), or after a
 *    "stop" that opens the message (review round 1/2: "… but do not change
 *    the API" is a new instruction);
 *  - "undo / revert that / it / this / your …";
 *  - "… instead" at the end of the message.
 * Apostrophes may be straight or curly. Kept as a list so each rule is legible.
 */
const APOS = "['\u2019]?";
/** Verbs after "don't" that are not about the agent's action ("don't worry"). */
const DONT_NOT_CORRECTION = "(?:worry|know|mind|forget|bother|hesitate|think|see|understand|care|need|have|want)";
const CORRECTION_RULES: readonly RegExp[] = [
  /^\s*(?:no|nope|nah)\s*(?:[,.!;:\-]|$)/i,
  /^\s*(?:wrong|incorrect)\b/i,
  new RegExp(String.raw`\b(?:that${APOS}s|that is|you${APOS}re|you are|it${APOS}s|this is)\s+(?:(?:just|all|completely|still)\s+)?(?:wrong|incorrect|not right|not correct)\b`, "i"),
  /\bnot what i\s+(?:asked|wanted|meant|said|need(?:ed)?)\b/i,
  /\bi\s+(?:said|told you|meant|asked (?:you )?(?:for|to))\b/i,
  /\bstop\s+(?:doing|using|running|changing|adding|editing|deleting|writing|making|calling|that|it|this)\b/i,
  // Review round 1: "don't / do not <verb>" is also how a NEW instruction is
  // phrased ("add a page but do not change the API"), so it counts only when
  // it refers back: at the very start of the message ...
  new RegExp(String.raw`^\s*(?:please\s+|so\s+)?(?:don${APOS}t|do not)\s+(?!${DONT_NOT_CORRECTION}\b)[a-z]`, "i"),
  // ... or pointing at what was just done (that / this / it / again) in the
  // same clause — a clause ends at . ! ? ; or a comma (review round 2: "do
  // not change the API, it is frozen" is not about "it") ...
  new RegExp(
    String.raw`(?<!\b(?:i|we|you)\s)\b(?:don${APOS}t|do not)\s+(?!${DONT_NOT_CORRECTION}\b)[a-z][^.!?;,\n]*?\b(?:that|this|it|again)\b`,
    "i",
  ),
  // ... or right after a "stop" that OPENS the message ("stop, do not delete
  // anything"). Review round 2: a "stop" later in the message ("add a stop
  // button but do not …") does not count, and "don't worry" never does.
  new RegExp(String.raw`^\s*stop\b[^.!?\n]*?\b(?:don${APOS}t|do not)\s+(?!${DONT_NOT_CORRECTION}\b)[a-z]`, "i"),
  /\b(?:undo|revert)\s+(?:that|it|this|those|these|your|the last)\b/i,
  /\binstead\s*[.!]*\s*$/i,
];

/** Whether a user message looks like a correction of the previous turn. */
export function detectCorrectionSignal(text: string): boolean {
  const t = text ?? "";
  return CORRECTION_RULES.some((re) => re.test(t));
}
