/**
 * web/src/lib/composer-focus.test.ts — which keys and pastes go to the chat
 * message box when nothing editable is focused.
 */
import { describe, expect, it } from "vitest";
import { pasteTargetText, shouldTypeToFocus } from "./composer-focus";

/** A stand-in element: `closest` answers for the selectors listed in `inside`. */
function el(tagName: string, inside: string[] = []): { tagName: string; isContentEditable: boolean; closest: (s: string) => unknown } {
  return {
    tagName,
    isContentEditable: false,
    closest: (selector: string) => (inside.some((part) => selector.split(",").includes(part)) ? {} : null),
  };
}

const key = (k: string, extra: Partial<Parameters<typeof shouldTypeToFocus>[0]> = {}) => ({
  key: k,
  ctrlKey: false,
  metaKey: false,
  altKey: false,
  isComposing: false,
  defaultPrevented: false,
  target: el("DIV") as unknown as EventTarget,
  ...extra,
});

describe("shouldTypeToFocus", () => {
  it("a letter, digit, symbol or emoji typed on the page goes to the box", () => {
    for (const k of ["a", "Z", "7", "?", "é", "😀"]) expect(shouldTypeToFocus(key(k))).toBe(true);
  });

  it("Space, named keys and shortcuts with a modifier stay where they are", () => {
    for (const k of [" ", "Enter", "Tab", "ArrowUp", "PageDown", "Escape", "F5"]) expect(shouldTypeToFocus(key(k))).toBe(false);
    expect(shouldTypeToFocus(key("k", { ctrlKey: true }))).toBe(false);
    expect(shouldTypeToFocus(key("k", { metaKey: true }))).toBe(false);
    expect(shouldTypeToFocus(key("3", { altKey: true }))).toBe(false);
  });

  it("IME composition and a key another handler took are left alone", () => {
    expect(shouldTypeToFocus(key("a", { isComposing: true }))).toBe(false);
    expect(shouldTypeToFocus(key("a", { defaultPrevented: true }))).toBe(false);
  });

  it("typing in a field, or on a button, tab or menu, keeps its meaning there", () => {
    expect(shouldTypeToFocus(key("a", { target: el("INPUT") as unknown as EventTarget }))).toBe(false);
    expect(shouldTypeToFocus(key("a", { target: el("TEXTAREA") as unknown as EventTarget }))).toBe(false);
    expect(shouldTypeToFocus(key("a", { target: el("BUTTON", ["button"]) as unknown as EventTarget }))).toBe(false);
    expect(shouldTypeToFocus(key("a", { target: el("SPAN", ['[role="tab"]']) as unknown as EventTarget }))).toBe(false);
    expect(shouldTypeToFocus(key("a", { target: el("SPAN", ["summary"]) as unknown as EventTarget }))).toBe(false);
    const editable = { ...el("DIV"), isContentEditable: true };
    expect(shouldTypeToFocus(key("a", { target: editable as unknown as EventTarget }))).toBe(false);
  });
});

describe("pasteTargetText", () => {
  const clip = (text: string) => ({ getData: (type: string) => (type === "text/plain" ? text : "") });

  it("plain text pasted on the page or on a button goes to the box", () => {
    expect(pasteTargetText({ defaultPrevented: false, target: el("DIV") as unknown as EventTarget, clipboardData: clip("hello") })).toBe("hello");
    expect(pasteTargetText({ defaultPrevented: false, target: el("BUTTON", ["button"]) as unknown as EventTarget, clipboardData: clip("hi") })).toBe("hi");
  });

  it("a paste into a field, an empty paste or a handled one is left alone", () => {
    expect(pasteTargetText({ defaultPrevented: false, target: el("INPUT") as unknown as EventTarget, clipboardData: clip("x") })).toBeNull();
    expect(pasteTargetText({ defaultPrevented: false, target: el("DIV") as unknown as EventTarget, clipboardData: clip("") })).toBeNull();
    expect(pasteTargetText({ defaultPrevented: true, target: el("DIV") as unknown as EventTarget, clipboardData: clip("x") })).toBeNull();
    expect(pasteTargetText({ defaultPrevented: false, target: el("DIV") as unknown as EventTarget, clipboardData: null })).toBeNull();
  });
});
