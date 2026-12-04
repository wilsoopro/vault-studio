/**
 * server/intro-automations.test.ts — review m3: the server-side window that
 * keeps intro.runAutomations to at most one burst per 10 minutes, whichever
 * tab (or how many) asks.
 */
import { describe, it, expect } from "vitest";
import { IntroAutomationGate, INTRO_AUTOMATION_WINDOW_MS } from "./intro-automations.js";

describe("IntroAutomationGate", () => {
  it("runs once, refuses inside the window, runs again after it", () => {
    let now = 1_000_000;
    const gate = new IntroAutomationGate(() => now);
    const started: string[] = [];
    const start = (id: string) => {
      started.push(id);
      return { ok: true as const };
    };
    expect(INTRO_AUTOMATION_WINDOW_MS).toBe(10 * 60_000);
    expect(gate.run(["a", "b"], start)).toMatchObject({ ran: true, started: ["a", "b"], failed: [] });
    now += INTRO_AUTOMATION_WINDOW_MS - 1;
    expect(gate.run(["a", "b"], start)).toMatchObject({ ran: false, started: [], nextAllowedAt: 1_000_000 + INTRO_AUTOMATION_WINDOW_MS });
    now += 1;
    expect(gate.run(["a"], start)).toMatchObject({ ran: true, started: ["a"] });
    expect(started).toEqual(["a", "b", "a"]);
  });

  it("reports refusals per id, de-duplicates ids, and an empty list never opens the window", () => {
    const now = 5;
    const gate = new IntroAutomationGate(() => now);
    expect(gate.run([], () => ({ ok: true }))).toMatchObject({ ran: false, started: [] });
    const r = gate.run(["a", "a", "bad"], (id) => (id === "bad" ? { ok: false, error: "unknown job" } : { ok: true }));
    expect(r).toMatchObject({ ran: true, started: ["a"], failed: [{ id: "bad", error: "unknown job" }] });
  });
});
