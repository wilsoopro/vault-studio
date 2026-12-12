import { describe, expect, it } from "vitest";
import { newerVersion } from "./update-check.js";

describe("newerVersion", () => {
  it.each([
    ["0.2.0", "0.1.0", true],
    ["0.1.0", "0.1.0", false],
    ["0.1.10", "0.1.9", true],
    ["v1.0", "0.9.9", true],
    ["0.1.0", "0.2.0", false],
  ])("%s vs %s", (a, b, want) => expect(newerVersion(a, b)).toBe(want));
});
