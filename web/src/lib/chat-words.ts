/**
 * web/src/lib/chat-words.ts — the words the Chat page shows, and what Simple
 * view leaves out of it. A user reads "chat" everywhere; code, test ids and
 * the API keep "session".
 *
 * Simple view (the six-page menu, lib/rail-mode.ts) shows one pane, so the
 * pane's own furniture (its "Empty pane" title, the "active" chip, the pane
 * layout picker, the slash-command tips) is left out there. "Show all tools"
 * keeps all of it.
 */

export const CHAT_WORDS = {
  newChat: "New chat",
  noChats: "No chats yet. Press New chat.",
  noChatsInProject: "No chats in this project yet. Press New chat.",
  noChatOpen: "No chat open",
  noChatOpenHelp: "Type a message below to start one.",
  noChatOpenHelpAll: "Pick a chat from the list, or type to start one.",
  list: "Chats",
  search: "Search chats",
  rename: "Rename chat",
  end: "End chat",
  endHelp: "End this chat",
  emptyPane: "Empty pane",
  untitled: "Chat",
} as const;

/** Message box hint. Simple view gets the short one; a narrow pane (2 or 4 panes) keeps its own. */
export function composerHint(o: { simple: boolean; compact: boolean }): string {
  if (o.compact) return "Message… (Enter to send)";
  if (o.simple) return "Message your AI. Enter sends.";
  return "Message… (Enter to send, Shift+Enter for newline, Ctrl+Shift+Enter to optimise)";
}

/** The "active" chip tells panes apart, so it needs more than one pane (and never shows in Simple view with one). */
export function activeChipShown(o: { simple: boolean; paneCount: number; active: boolean }): boolean {
  return o.active && !(o.simple && o.paneCount <= 1);
}

/** The pane title row. In Simple view a single pane with no chat has nothing to say there, so the row is left out. */
export function paneHeadShown(o: { simple: boolean; paneCount: number; hasChat: boolean }): boolean {
  return o.hasChat || !(o.simple && o.paneCount <= 1);
}

/** The line under "No chat open". */
export function noChatOpenHelp(simple: boolean): string {
  return simple ? CHAT_WORDS.noChatOpenHelp : CHAT_WORDS.noChatOpenHelpAll;
}
