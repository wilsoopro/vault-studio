/**
 * web/src/lib/prompt-history.ts — chat window UX: Up and Down in the message
 * box step through the messages already sent in this chat, as in a shell.
 * Recall starts only from an empty box and continues only while the box still
 * shows the recalled message unchanged, so it never replaces the user's own
 * typing. Up works with the cursor on the first line, Down on the last line;
 * elsewhere the keys move the cursor as usual.
 *
 * The rules follow t3code's (MIT, pingdotgg/t3code,
 * apps/web/src/components/chat/composerPromptHistory.ts); no code is copied.
 */

/** Which sent message the box shows, and its text as recalled. */
export interface RecallPosition {
  readonly index: number;
  readonly text: string;
}

/** The messages sent in a chat, oldest first, without blanks or back-to-back repeats. */
export function promptHistory(items: ReadonlyArray<{ kind: string; text?: string }>): string[] {
  const out: string[] = [];
  for (const item of items) {
    if (item.kind !== "user" || typeof item.text !== "string" || !item.text.trim()) continue;
    if (out[out.length - 1] === item.text) continue;
    out.push(item.text);
  }
  return out;
}

/** Where the recalled message is now: its own index if unchanged, else its last occurrence; -1 when the box is not showing it. */
function activeIndex(entries: readonly string[], position: RecallPosition | null, current: string): number {
  if (!position || position.text !== current) return -1;
  if (entries[position.index] === position.text) return position.index;
  return entries.lastIndexOf(position.text);
}

/**
 * One step back (older) or forward (newer). Null means the key keeps its usual
 * job: the box holds the user's own text, or there is nothing further that
 * way. Forward past the newest message empties the box.
 */
export function stepPromptHistory(input: {
  readonly direction: "back" | "forward";
  readonly entries: readonly string[];
  readonly position: RecallPosition | null;
  readonly current: string;
}): { position: RecallPosition | null; text: string } | null {
  const { direction, entries, position, current } = input;
  const active = activeIndex(entries, position, current);
  if (direction === "back") {
    if (active < 0 && current.length > 0) return null;
    const index = active < 0 ? entries.length - 1 : active - 1;
    const text = entries[index];
    return text === undefined ? null : { position: { index, text }, text };
  }
  if (active < 0) return null;
  const text = entries[active + 1];
  return text === undefined ? { position: null, text: "" } : { position: { index: active + 1, text }, text };
}

/** Whether the cursor (no selection) is on the first line (back) or the last line (forward) of the text. */
export function caretAtHistoryEdge(value: string, selectionStart: number, selectionEnd: number, direction: "back" | "forward"): boolean {
  if (selectionStart !== selectionEnd) return false;
  return direction === "back" ? !value.slice(0, selectionStart).includes("\n") : !value.slice(selectionEnd).includes("\n");
}
