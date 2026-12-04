/**
 * web/src/lib/wave3.test.ts — the pure helpers behind the CI Engine,
 * Userscripts and Insights views (wave 3). No DOM.
 */
import { describe, it, expect } from "vitest";
import { formatMinutes, kindLabel, splitStep, matchLabel } from "./capture";

describe("capture view helpers", () => {
  it("labels candidate kinds in plain words", () => {
    expect(kindLabel("sequence")).toBe("Repeated steps");
    expect(kindLabel("hotspot")).toBe("Hotspot");
    expect(kindLabel("dwell")).toBe("Slow page");
    expect(kindLabel("loop")).toBe("Tool switching");
  });
  it("formats minutes per day", () => {
    expect(formatMinutes(0)).toBe("0 min");
    expect(formatMinutes(0.4)).toBe("<1 min");
    expect(formatMinutes(16.04)).toBe("16 min");
    expect(formatMinutes(95)).toBe("1 h 35 min");
  });
  it("splits a step token into site, route and action", () => {
    expect(splitStep("app.example.com /orders/{id} click export-csv")).toEqual({ tool: "app.example.com", route: "/orders/{id}", action: "click", control: "export-csv" });
    expect(splitStep("a.example / pageview")).toEqual({ tool: "a.example", route: "/", action: "pageview", control: null });
  });
  it("shortens an @match pattern for a chip", () => {
    expect(matchLabel("https://example.com/*")).toBe("example.com");
    expect(matchLabel("*://*/*")).toBe("every site");
    expect(matchLabel("https://*.example.org/app/*")).toBe("*.example.org/app");
  });
});
