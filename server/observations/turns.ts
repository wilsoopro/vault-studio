/**
 * server/observations/turns.ts — VS-M5: locate the turn a user message starts
 * and summarise the turn before it, from the session transcript.
 *
 * A user correction ("no, don't do that") is about the PREVIOUS assistant turn
 * — the mistake — not the tool rounds the agent runs in reply to it (the fix).
 * The transcript is the durable record of that previous turn: the tool turns
 * between two user messages are its tool rounds, and an assistant turn's
 * `lessonsApplied` are the lessons injected for it. Reading it here (rather
 * than keeping per-session state in memory) means the attribution survives a
 * restart. Pure: no I/O, no clock.
 */
import type { SessionTurn } from "../../shared/types.js";

/** What the previous turn did. */
export interface TurnSummary {
  /** Its 1-based user-turn number. */
  turn: number;
  /** Tools it ran, in first-use order, de-duplicated (empty when none). */
  tools: string[];
  /** Lessons injected for it, de-duplicated (empty when none). */
  lessonIds: string[];
}

export interface TurnPosition {
  /** The 1-based number of the LAST user message in `turns` (0 when there is none). */
  turn: number;
  /** The turn before it, when there is one. */
  previous?: TurnSummary;
}

/**
 * Number the user turns in `turns` and summarise the one before the last.
 * Call it after the current user message has been appended. A tool turn's
 * name comes from its persisted `toolName`; older tool turns without one fall
 * back to the matching assistant tool call (by id), then to any tool call the
 * assistant made in that turn.
 */
export function summarizeTurns(turns: readonly SessionTurn[]): TurnPosition {
  const userIdx: number[] = [];
  turns.forEach((t, i) => {
    if (t.message.role === "user") userIdx.push(i);
  });
  const turn = userIdx.length;
  if (turn < 2) return { turn };

  const start = userIdx[turn - 2]!;
  const end = userIdx[turn - 1]!;
  const tools: string[] = [];
  const lessonIds: string[] = [];
  const callNames = new Map<string, string>();
  const add = (list: string[], v: string | undefined): void => {
    if (v && !list.includes(v)) list.push(v);
  };
  for (let i = start + 1; i < end; i++) {
    const m = turns[i]!.message;
    if (m.role === "assistant") {
      for (const c of m.toolCalls ?? []) callNames.set(c.id, c.name);
      for (const id of m.lessonsApplied ?? []) add(lessonIds, id);
    } else if (m.role === "tool") {
      add(tools, m.toolName ?? (m.toolCallId ? callNames.get(m.toolCallId) : undefined));
    }
  }
  // An older transcript whose tool turns carry neither name nor a known id:
  // fall back to the assistant's requested calls for that turn.
  if (tools.length === 0) for (const name of callNames.values()) add(tools, name);
  return { turn, previous: { turn: turn - 1, tools, lessonIds } };
}
