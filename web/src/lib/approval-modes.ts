/**
 * web/src/lib/approval-modes.ts — the ONE source of the safety words. The
 * setup wizard, Settings, the agent editor and the chat composer all read
 * their labels and help lines from SAFETY_WORDS, so a level has the same
 * name on every screen.
 *
 * What each mode does is server/approval/engine.ts: the denylist blocks in
 * every mode, a tool that sends asks in every mode, a memory write asks in
 * every mode but the timed one, "trust" approves everything else but shell,
 * and the timed mode ("yolo") is one app-wide timer. An agent CLI chat does
 * not use these modes at all.
 */
import type { ApprovalMode } from "@shared/types";

export const APPROVAL_MODES: readonly ApprovalMode[] = ["ask", "trust-reads", "trust", "yolo"];

/** The three everyday levels, safest first. The fourth (timed) mode sits behind "More". */
export const PLAIN_MODES = ["ask", "trust-reads", "trust"] as const;
export type PlainMode = (typeof PLAIN_MODES)[number];

/** The timed fourth mode. Its id stays "yolo" (config, API, tests). */
export const TIMED_MODE = "yolo" as const;
/** Its short name, where "(timed)" is said another way (a countdown, a tick). */
export const TIMED_MODE_SHORT = "No limits";

/** A help line is one line of this many words at most (tested). */
export const SAFETY_HELP_MAX_WORDS = 12;

/** Label + one help line per mode. */
export const SAFETY_WORDS: Readonly<Record<ApprovalMode, { label: string; help: string }>> = {
  ask: { label: "Ask me", help: "Studio asks before every action." },
  "trust-reads": { label: "Ask before changes", help: "Reading is free. Studio asks before it changes anything." },
  // Engine steps 2b, 2c and 3: a send and a memory save ask in this mode too.
  // "Runs a command" is the shell tool, said without the word the reader does not know.
  trust: { label: "Don't ask", help: "Studio asks only before it runs commands, sends anything or saves memories." },
  // Engine step 2b: a send asks in every mode, this one included.
  yolo: { label: "No limits (timed)", help: "Studio asks only before it sends anything. Risky." },
};

/**
 * The fourth mode's name where no timer runs: an agent's own setting, or the
 * Settings default. The engine treats a saved "yolo" the same as the timed
 * grant, with no end time, so the word "timed" would be false there. It
 * uses the tick's own words: a send still asks (engine step 2b), so "never
 * asks" would be false.
 */
export const NO_LIMITS_WORDS = `${TIMED_MODE_SHORT}: stop asking, except before a send`;
export const UNTIMED_MODE_LABEL = `${NO_LIMITS_WORDS} (risky)`;

/** The fourth mode's row in the chat menu when it is on with no timer. */
export const UNTIMED_MODE_NOTE = `${SAFETY_WORDS[TIMED_MODE].help} No timer runs: pick another level to end it for this chat.`;

/**
 * The timed mode's warning in the chat menu, kept in full: it changes every
 * chat, not just this one, and the denylist is the only thing left.
 */
// Engine step 2b: a send still asks in this mode, so "every tool" would be false.
export const TIMED_MODE_WARNING = "Every chat in Vault Studio runs tools without asking, for the time you pick. A send still asks. The denylist still blocks.";

/**
 * What the approval chip and menu say for a chat on an agent CLI. Every CLI's
 * chat mode only reads: Kiro trusts fs_read alone, Claude Code's default mode
 * refuses what would prompt, Codex runs in its read-only sandbox, and
 * Antigravity's request-review mode refuses what needs approval.
 */
export function cliChatPermissions(providerLabel: string): { chip: string; note: string } {
  return {
    chip: `${providerLabel}: reads only`,
    note: `${providerLabel} chats do not use these modes. The CLI runs its own tools with its own permissions, and in chat it only reads.`,
  };
}

/** The timed mode's time left on the chip ("12 min", "45 s"). */
export function formatYoloLeft(sec: number): string {
  const s = Math.max(0, Math.round(sec));
  return s >= 60 ? `${Math.ceil(s / 60)} min` : `${s} s`;
}

/** The chip while the timed mode runs: "No limits 12 min". */
export function timedChipText(remainingSec: number): string {
  return `${TIMED_MODE_SHORT} ${formatYoloLeft(remainingSec)}`;
}
