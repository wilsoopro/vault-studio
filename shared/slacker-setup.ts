/**
 * shared/slacker-setup.ts — the words and rules of the Site Decoder setup
 * (Settings and the Site Decoder page show the same three rows):
 *
 *   1. Where is the program?   2. Which AI should it use?   3. Turn it on
 *
 * Each row is not done, done (a tick) or a problem (one red line with one
 * fix). The server's check (POST /api/slacker/check) answers with a cause
 * from SETUP_CAUSES or, on a pass, the program's version number; never with
 * the program's other output, so the page can only ever show these lines.
 */

/** Why the check failed. */
export type SetupCause = "not-found" | "wrong-file" | "will-not-start" | "no-sign-in";

/** POST /api/slacker/check. */
export interface SlackerCheckResult {
  ok: boolean;
  cause?: SetupCause;
  /** On a pass: the version the program reported (digits and dots only). */
  version?: string;
}

/** The words beside the tick once a check has passed: "Version 1.2.3". */
export function versionText(version: string): string {
  return `Version ${version}`;
}

/** Each known cause: what went wrong, and the one thing to do about it. */
export const SETUP_CAUSES: Readonly<Record<SetupCause, { line: string; fix: string }>> = {
  "not-found": { line: "The program was not found.", fix: "Press Choose the file." },
  "wrong-file": { line: "That file is not the program.", fix: "Press Choose the file and pick the program." },
  "will-not-start": { line: "The program did not start.", fix: "Install it again, then press Check it works." },
  "no-sign-in": { line: "The program has no sign-in yet.", fix: "Open Advanced and fill in Extra settings it reads." },
};

/** The one red line a failed check shows: what went wrong, then the fix. */
export function causeText(cause: SetupCause): string {
  const c = SETUP_CAUSES[cause];
  return `${c.line} ${c.fix}`;
}

export const SETUP_QUESTIONS = {
  program: "Where is the program?",
  ai: "Which AI should it use?",
  check: "Turn it on",
} as const;
export type SetupRowId = keyof typeof SETUP_QUESTIONS;

export const SETUP_LINES = {
  found: "Found on this computer.",
  notFound: "Not found. Press Choose the file.",
  badFile: "That file cannot be used. Press Choose the file.",
  aiChosen: "Chosen.",
  aiDefault: "The program will choose.",
  ownSignIn: "It will use the AWS sign-in on this computer.",
  ready: "Ready. Open Site Decoder.",
  programChanged: "The program changed. Press Check it works.",
  couldNotCheck: "Could not check. Press Check it works again.",
} as const;

/**
 * A save that names a different program location while Site Decoder is on.
 * Such a save also switches Site Decoder off (the page sends that, and the
 * server stores it whatever was sent), so a new program is never on before
 * its own check has passed.
 */
export function programChanges(saved: { enabled: boolean; command: string }, body: { command?: string | undefined }): boolean {
  return saved.enabled && body.command !== undefined && body.command.trim() !== saved.command.trim();
}

export type RowState = "todo" | "done" | "problem";
export interface SetupRow {
  state: RowState;
  /** The line under the question: the tick's words or the red line. */
  line?: string;
  /** A small grey fact beside the tick's words, e.g. "Version 1.2.3". */
  note?: string;
}

/** What the rows are judged from: the server's status plus what happened on this page. */
export interface SetupFacts {
  /** A program location is saved. */
  hasCommand: boolean;
  /** The saved location is a program that can be started. */
  installed: boolean;
  /** "Find it for me" was pressed and found nothing. */
  searchedNotFound?: boolean;
  /** An AI is saved (none saved = the program chooses its own). */
  hasModel: boolean;
  /** Site Decoder is switched on. */
  enabled: boolean;
  /** The server says a run would start. */
  ready: boolean;
  /** The last "Check it works" answer on this page, if any. */
  check?: SlackerCheckResult | undefined;
  /** A save on this page changed the program and switched Site Decoder off; no check has run since. */
  programChanged?: boolean;
}

/**
 * The state of the three rows. A failed check always shows, even when an
 * earlier setup was ready; a tick on row 3 needs the program to be there,
 * the switch on and either a passed check or the server's own "ready".
 */
export function setupRows(f: SetupFacts): Record<SetupRowId, SetupRow> {
  const program: SetupRow = f.hasCommand
    ? f.installed
      ? { state: "done", line: SETUP_LINES.found }
      : { state: "problem", line: SETUP_LINES.badFile }
    : f.searchedNotFound
      ? { state: "problem", line: SETUP_LINES.notFound }
      : { state: "todo" };
  // Optional: with no AI saved the program uses its own, which is an answer too.
  const ai: SetupRow = { state: "done", line: f.hasModel ? SETUP_LINES.aiChosen : SETUP_LINES.aiDefault };
  let check: SetupRow = { state: "todo" };
  if (f.check && !f.check.ok) check = { state: "problem", line: causeText(f.check.cause ?? "will-not-start") };
  else if (f.installed && f.enabled && (f.check?.ok || f.ready)) check = { state: "done", line: SETUP_LINES.ready, ...(f.check?.ok && f.check.version ? { note: versionText(f.check.version) } : {}) };
  else if (f.programChanged) check = { state: "todo", line: SETUP_LINES.programChanged };
  return { program, ai, check };
}

/** How many of the three rows have a tick. */
export function rowsDone(rows: Record<SetupRowId, SetupRow>): number {
  return Object.values(rows).filter((r) => r.state === "done").length;
}
