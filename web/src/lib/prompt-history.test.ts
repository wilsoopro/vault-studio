/**
 * web/src/lib/prompt-history.test.ts — Up / Down recall of sent messages in
 * the chat message box.
 */
import { describe, expect, it } from "vitest";
import { caretAtHistoryEdge, promptHistory, stepPromptHistory } from "./prompt-history";

const entries = ["first", "second", "third"];

describe("promptHistory", () => {
  it("lists sent messages oldest first, without blanks, other kinds or back-to-back repeats", () => {
    const items = [
      { kind: "user", text: "a" },
      { kind: "assistant", text: "reply" },
      { kind: "user", text: "a" },
      { kind: "tool" },
      { kind: "user", text: "  " },
      { kind: "user", text: "b" },
      { kind: "user", text: "a" },
    ];
    expect(promptHistory(items)).toEqual(["a", "b", "a"]);
  });
});

describe("stepPromptHistory", () => {
  it("Up from an empty box recalls the newest, then older ones, and stops at the oldest", () => {
    const one = stepPromptHistory({ direction: "back", entries, position: null, current: "" });
    expect(one).toEqual({ position: { index: 2, text: "third" }, text: "third" });
    const two = stepPromptHistory({ direction: "back", entries, position: one!.position, current: "third" });
    expect(two?.text).toBe("second");
    const three = stepPromptHistory({ direction: "back", entries, position: two!.position, current: "second" });
    expect(three?.text).toBe("first");
    expect(stepPromptHistory({ direction: "back", entries, position: three!.position, current: "first" })).toBeNull();
  });

  it("Down steps newer and past the newest empties the box", () => {
    const at = { index: 1, text: "second" };
    expect(stepPromptHistory({ direction: "forward", entries, position: at, current: "second" })?.text).toBe("third");
    expect(stepPromptHistory({ direction: "forward", entries, position: { index: 2, text: "third" }, current: "third" })).toEqual({ position: null, text: "" });
  });

  it("never replaces the user's own text", () => {
    expect(stepPromptHistory({ direction: "back", entries, position: null, current: "typing" })).toBeNull();
    // A recalled message the user then edited is their own text now.
    expect(stepPromptHistory({ direction: "back", entries, position: { index: 2, text: "third" }, current: "third, edited" })).toBeNull();
    expect(stepPromptHistory({ direction: "forward", entries, position: { index: 2, text: "third" }, current: "third, edited" })).toBeNull();
  });

  it("Down does nothing unless a message was recalled", () => {
    expect(stepPromptHistory({ direction: "forward", entries, position: null, current: "" })).toBeNull();
  });

  it("an empty history does nothing", () => {
    expect(stepPromptHistory({ direction: "back", entries: [], position: null, current: "" })).toBeNull();
  });

  it("finds the recalled message again when the list moved", () => {
    const moved = ["zero", "first", "second", "third"];
    expect(stepPromptHistory({ direction: "back", entries: moved, position: { index: 1, text: "second" }, current: "second" })?.text).toBe("first");
  });
});

describe("caretAtHistoryEdge", () => {
  it("Up needs the cursor on the first line and Down on the last, with no selection", () => {
    const text = "line one\nline two";
    expect(caretAtHistoryEdge(text, 3, 3, "back")).toBe(true);
    expect(caretAtHistoryEdge(text, 12, 12, "back")).toBe(false);
    expect(caretAtHistoryEdge(text, 12, 12, "forward")).toBe(true);
    expect(caretAtHistoryEdge(text, 3, 3, "forward")).toBe(false);
    expect(caretAtHistoryEdge(text, 0, 4, "back")).toBe(false);
    expect(caretAtHistoryEdge("", 0, 0, "back")).toBe(true);
  });
});
