/**
 * web/src/lib/site-decoder-preset.test.ts — a preset saves only its own keys.
 */
import { describe, expect, it } from "vitest";
import { presetBody, presetSavedLine } from "./site-decoder-preset";

const MASK = "__MASK__";

describe("presetBody", () => {
  it("sends only the keys the preset names", () => {
    const body = presetBody({ id: "p", label: "Mine", command: "~/bin/tool" }, [{ key: "ROLE", set: true }], MASK);

    expect(body).toEqual({ command: "~/bin/tool" });
  });

  it("a preset with settings keeps every saved name and its stored value", () => {
    const body = presetBody({ id: "p", label: "Mine", env: { REGION: "eu-west-1" } }, [{ key: "ROLE", set: true }, { key: "EMPTY", set: false }], MASK);

    expect(body).toEqual({ env: { ROLE: MASK, EMPTY: "", REGION: "eu-west-1" } });
  });

  it("a preset value left empty keeps a stored value, and a given one replaces it", () => {
    const saved = [{ key: "ROLE", set: true }];

    expect(presetBody({ id: "p", label: "Mine", env: { ROLE: "" } }, saved, MASK).env).toEqual({ ROLE: MASK });
    expect(presetBody({ id: "p", label: "Mine", env: { ROLE: "new" } }, saved, MASK).env).toEqual({ ROLE: "new" });
  });

  it("has no input for unsaved Advanced values, so none can be sent", () => {
    const body = presetBody({ id: "p", label: "Mine", command: "c", home: "~/h", model: "m", extraArgs: ["--x"], env: {} }, [], MASK);

    expect(body).toEqual({ command: "c", home: "~/h", model: "m", extraArgs: ["--x"], env: {} });
  });
});

describe("presetSavedLine", () => {
  it("says it was saved, and names a setting that still needs a value", () => {
    expect(presetSavedLine("Mine", [{ key: "ROLE", set: true }])).toBe('Saved from "Mine".');
    expect(presetSavedLine("Mine", [{ key: "ROLE", set: false }])).toBe('Saved from "Mine". Open Advanced and give ROLE a value.');
  });
});
