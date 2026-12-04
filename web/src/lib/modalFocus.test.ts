import { describe, it, expect } from "vitest";
import { wrapFocusIndex } from "./modalFocus";

describe("wrapFocusIndex", () => {
  it("wraps Tab from the last control to the first", () => expect(wrapFocusIndex(3, 2, false)).toBe(0));
  it("wraps Shift+Tab from the first to the last", () => expect(wrapFocusIndex(3, 0, true)).toBe(2));
  it("lets the browser move inside the dialog", () => {
    expect(wrapFocusIndex(3, 1, false)).toBeUndefined();
    expect(wrapFocusIndex(3, 1, true)).toBeUndefined();
  });
  it("pulls focus in when it is outside the dialog", () => {
    expect(wrapFocusIndex(3, -1, false)).toBe(0);
    expect(wrapFocusIndex(3, -1, true)).toBe(2);
  });
  it("does nothing with no controls", () => expect(wrapFocusIndex(0, -1, false)).toBeUndefined());
});
