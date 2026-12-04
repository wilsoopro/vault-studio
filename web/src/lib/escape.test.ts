/**
 * web/src/lib/escape.test.ts — one Escape closes exactly one layer, topmost
 * first: palette, then the open modal, then the phone drawer.
 */
import { describe, expect, it } from "vitest";
import { escapeAllowed, isEditableTarget, topEscapeLayer, type EscapeLayer, type EscapeState } from "./escape";

const closed: EscapeState = {
  paletteOpen: false,
  settingsOpen: false,
  automationsOpen: false,
  lessonsOpen: false,
  usageOpen: false,
  optimizeOpen: false,
  sidebarOpen: false,
};

describe("topEscapeLayer", () => {
  it("returns nothing when no layer is open", () => {
    expect(topEscapeLayer(closed)).toBeUndefined();
  });

  it("closes the palette before any modal or the drawer", () => {
    expect(topEscapeLayer({ ...closed, paletteOpen: true, settingsOpen: true, sidebarOpen: true })).toBe("palette");
  });

  it("closes Settings (opened from the drawer) before the drawer under it", () => {
    expect(topEscapeLayer({ ...closed, settingsOpen: true, sidebarOpen: true })).toBe("settings");
  });

  it("each modal is a layer above the drawer", () => {
    for (const [key, layer] of [
      ["automationsOpen", "automations"],
      ["lessonsOpen", "lessons"],
      ["usageOpen", "usage"],
      ["optimizeOpen", "optimize"],
    ] as const) {
      expect(topEscapeLayer({ ...closed, [key]: true, sidebarOpen: true })).toBe(layer);
    }
  });

  it("the drawer is the last layer", () => {
    expect(topEscapeLayer({ ...closed, sidebarOpen: true })).toBe("drawer");
  });

  it("modals stack in render order (the later-rendered one is on top)", () => {
    expect(topEscapeLayer({ ...closed, settingsOpen: true, usageOpen: true })).toBe("usage");
    expect(topEscapeLayer({ ...closed, optimizeOpen: true, settingsOpen: true })).toBe("settings");
  });
});

/** Minimal element-like fakes (node has no DOM). */
const el = (tagName: string, isContentEditable = false) => ({ tagName, isContentEditable });

describe("isEditableTarget", () => {
  it("is true for text-entry elements", () => {
    for (const t of ["INPUT", "TEXTAREA", "SELECT", "input", "textarea"]) expect(isEditableTarget(el(t)), t).toBe(true);
    expect(isEditableTarget(el("DIV", true))).toBe(true); // contenteditable
  });

  it("is false for everything else", () => {
    for (const t of ["BUTTON", "DIV", "BODY", "A"]) expect(isEditableTarget(el(t)), t).toBe(false);
    expect(isEditableTarget(null)).toBe(false);
    expect(isEditableTarget(undefined)).toBe(false);
    expect(isEditableTarget({})).toBe(false);
  });
});

describe("escapeAllowed (unsaved-draft guard)", () => {
  const MODALS: EscapeLayer[] = ["settings", "automations", "lessons", "usage", "optimize"];

  it("a modal ignores Escape pressed while typing in a field", () => {
    for (const layer of MODALS) {
      expect(escapeAllowed(layer, { isComposing: false, target: el("INPUT") }), layer).toBe(false);
      expect(escapeAllowed(layer, { isComposing: false, target: el("TEXTAREA") }), layer).toBe(false);
      expect(escapeAllowed(layer, { isComposing: false, target: el("SELECT") }), layer).toBe(false);
      expect(escapeAllowed(layer, { isComposing: false, target: el("DIV", true) }), layer).toBe(false);
    }
  });

  it("a modal ignores Escape that cancels an IME composition, wherever focus is", () => {
    for (const layer of MODALS) expect(escapeAllowed(layer, { isComposing: true, target: el("BUTTON") }), layer).toBe(false);
  });

  it("a modal still closes on Escape from a non-field (button, body)", () => {
    for (const layer of MODALS) {
      expect(escapeAllowed(layer, { isComposing: false, target: el("BUTTON") }), layer).toBe(true);
      expect(escapeAllowed(layer, { isComposing: false, target: el("BODY") }), layer).toBe(true);
    }
  });

  it("the palette and the drawer keep closing even from a field", () => {
    for (const layer of ["palette", "drawer"] as const) {
      expect(escapeAllowed(layer, { isComposing: false, target: el("INPUT") }), layer).toBe(true);
      expect(escapeAllowed(layer, { isComposing: true, target: el("INPUT") }), layer).toBe(true);
    }
  });
});
