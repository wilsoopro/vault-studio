/**
 * web/src/lib/memory-slash.ts — the composer's memory slash commands
 * (overhaul W3-H, parity with the old dashboard's /remember /correct /pin).
 *
 *   /remember <text>  -> a note
 *   /correct <text>   -> a correction
 *   /pin <text>       -> a pinned note
 *
 * Handled in the browser like the other slash commands (/model, /clear …):
 * the text goes to POST /api/memory (the store redacts and limits it) and is
 * never sent to the model as a chat turn. /recall and /forget stay in the
 * Memory view (search and delete) for now.
 */
import type { MemoryKind } from "@shared/types";

export interface MemorySlash {
  kind: MemoryKind;
  pinned: boolean;
  text: string;
}

const COMMANDS: Record<string, { kind: MemoryKind; pinned: boolean; label: string }> = {
  remember: { kind: "note", pinned: false, label: "Remembered" },
  correct: { kind: "correction", pinned: false, label: "Saved correction" },
  pin: { kind: "note", pinned: true, label: "Pinned" },
};

/** True when `cmd` is one of the memory slash commands. */
export function isMemorySlash(cmd: string | undefined): boolean {
  return cmd !== undefined && Object.prototype.hasOwnProperty.call(COMMANDS, cmd);
}

/** Parse a memory slash command; `{error}` when the text is missing. */
export function parseMemorySlash(cmd: string, arg: string): MemorySlash | { error: string } {
  const c = COMMANDS[cmd];
  if (!c) return { error: `unknown command /${cmd}` };
  const text = arg.trim();
  if (!text) return { error: `Usage: /${cmd} <text to keep>` };
  return { kind: c.kind, pinned: c.pinned, text };
}

/** The one-line confirmation shown under the composer. */
export function memorySlashDone(cmd: string): string {
  return `${COMMANDS[cmd]?.label ?? "Saved"} in Memory.`;
}
