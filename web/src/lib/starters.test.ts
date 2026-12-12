/**
 * web/src/lib/starters.test.ts — a new chat is never a blank pane: one line
 * and up to three starters, gone once the chat has a message.
 */
import { describe, expect, it } from "vitest";
import { CHAT_STARTERS, MAX_STARTERS, NEW_CHAT_LINE, startersFor } from "./starters";

describe("new chat starters", () => {
  it("an empty chat gets up to three starters", () => {
    expect(startersFor(0)).toEqual(CHAT_STARTERS.slice(0, 3));
    expect(startersFor(0).length).toBeGreaterThan(0);
    expect(startersFor(0).length).toBeLessThanOrEqual(MAX_STARTERS);
  });

  it.each([1, 2, 40])("a chat with %i message(s) gets none", (count) => {
    expect(startersFor(count)).toEqual([]);
  });

  it("the line above them is one line of 12 words or fewer", () => {
    expect(NEW_CHAT_LINE.split(/\s+/).length).toBeLessThanOrEqual(12);
    expect(NEW_CHAT_LINE).not.toContain("\n");
  });

  it("each starter is a distinct plain sentence", () => {
    expect(new Set(CHAT_STARTERS).size).toBe(CHAT_STARTERS.length);
    expect(CHAT_STARTERS.filter((s) => !/^[A-Z][^\n]{8,60}[.?]$/.test(s))).toEqual([]);
  });
});
