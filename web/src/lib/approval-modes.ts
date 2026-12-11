/**
 * web/src/lib/approval-modes.ts — the approval menu's words (design
 * 2026-12-11, D14). Each description says what server/approval/engine.ts
 * does in that mode: the denylist blocks in every mode, a memory write asks in
 * every mode but YOLO, "trust" approves everything but shell, and YOLO is one
 * app-wide timer. An agent CLI chat does not use these modes at all.
 */
import type { ApprovalMode } from "@shared/types";

export const APPROVAL_MODES: readonly ApprovalMode[] = ["ask", "trust-reads", "trust", "yolo"];

export const APPROVAL_INFO: Readonly<Record<ApprovalMode, { label: string; description: string }>> = {
  ask: { label: "Ask first", description: "Every tool call waits for your OK." },
  "trust-reads": {
    label: "Trust reads",
    description: "Read-only tools run on their own. Anything that changes files or runs a command asks first.",
  },
  trust: {
    label: "Trust",
    description: "Every tool runs on its own except shell commands. Saving to long-term memory still asks.",
  },
  yolo: {
    label: "YOLO",
    description: "Every chat in Vault Studio runs every tool without asking, for the time you pick. The denylist still blocks.",
  },
};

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

/** The YOLO time left on the chip ("12 min", "45 s"). */
export function formatYoloLeft(sec: number): string {
  const s = Math.max(0, Math.round(sec));
  return s >= 60 ? `${Math.ceil(s / 60)} min` : `${s} s`;
}
