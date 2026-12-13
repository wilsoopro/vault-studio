/**
 * web/src/lib/chat-words.test.ts — the Chat page's words ("chat", never
 * "session") and what Simple view leaves out.
 */
import { describe, expect, it } from "vitest";
import { CHAT_WORDS, activeChipShown, composerHint, noChatOpenHelp, paneHeadShown } from "./chat-words";
import { SECTION_INTROS } from "./section-intro";

const words = (s: string): number => s.trim().split(/\s+/).length;

describe("chat words", () => {
  it("says chat, never session", () => {
    for (const [key, text] of Object.entries(CHAT_WORDS)) expect(text, key).not.toMatch(/session/i);
    expect(CHAT_WORDS.newChat).toBe("New chat");
    expect(CHAT_WORDS.noChats).toBe("No chats yet. Press New chat.");
    expect(CHAT_WORDS.noChatOpen).toBe("No chat open");
  });

  it("keeps every help line to 12 words", () => {
    for (const text of [CHAT_WORDS.noChats, CHAT_WORDS.noChatsInProject, CHAT_WORDS.noChatOpenHelp, CHAT_WORDS.noChatOpenHelpAll, SECTION_INTROS.chat]) {
      expect(words(text), text).toBeLessThanOrEqual(12);
    }
    expect(SECTION_INTROS.chat).not.toMatch(/session/i);
  });
});

describe("composerHint", () => {
  it.each([
    [{ simple: true, compact: false }, "Message your AI. Enter sends."],
    [{ simple: false, compact: false }, "Message… (Enter to send, Shift+Enter for newline, Ctrl+Shift+Enter to optimise)"],
    [{ simple: false, compact: true }, "Message… (Enter to send)"],
    [{ simple: true, compact: true }, "Message… (Enter to send)"],
  ])("%j", (o, hint) => {
    expect(composerHint(o)).toBe(hint);
  });
});

describe("what Simple view leaves out with one pane", () => {
  it("hides the active chip only in Simple view with a single pane", () => {
    expect(activeChipShown({ simple: true, paneCount: 1, active: true })).toBe(false);
    expect(activeChipShown({ simple: true, paneCount: 2, active: true })).toBe(true);
    expect(activeChipShown({ simple: false, paneCount: 1, active: true })).toBe(true);
    expect(activeChipShown({ simple: false, paneCount: 2, active: false })).toBe(false);
  });

  it("hides the empty pane's title row only in Simple view with a single pane", () => {
    expect(paneHeadShown({ simple: true, paneCount: 1, hasChat: false })).toBe(false);
    expect(paneHeadShown({ simple: true, paneCount: 1, hasChat: true })).toBe(true);
    expect(paneHeadShown({ simple: true, paneCount: 2, hasChat: false })).toBe(true);
    expect(paneHeadShown({ simple: false, paneCount: 1, hasChat: false })).toBe(true);
  });

  it("the line under No chat open names the list only when all tools show", () => {
    expect(noChatOpenHelp(true)).toBe("Type a message below to start one.");
    expect(noChatOpenHelp(false)).toBe("Pick a chat from the list, or type to start one.");
  });
});
