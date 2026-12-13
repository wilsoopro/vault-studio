/**
 * web/src/lib/starters.ts — what a new chat with no messages shows instead
 * of a blank pane: one line and up to three starter prompts. A starter is
 * put in the message box, not sent, so the user can change it first.
 */
export const NEW_CHAT_LINE = "Type a message below, or start with one of these.";

/** At most this many starters are shown. */
export const MAX_STARTERS = 3;

export const CHAT_STARTERS: readonly string[] = [
  "What can you help me with here?",
  "Summarise the files in my project folder.",
  "Help me plan my work for today.",
];

/** The starters to show: none once the chat has a message, else the first three. */
export function startersFor(messageCount: number): readonly string[] {
  return messageCount > 0 ? [] : CHAT_STARTERS.slice(0, MAX_STARTERS);
}
