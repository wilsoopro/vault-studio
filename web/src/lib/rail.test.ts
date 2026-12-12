/**
 * web/src/lib/rail.test.ts — which pages the menu shows (railEntries): six in
 * Simple view, a marked seventh for a page opened another way, everything in
 * "Show all tools", and the choice remembered per browser.
 */
import { describe, expect, it } from "vitest";
import { ADVANCED_KEY, APP_VIEWS, DESTINATIONS, SIMPLE_VIEWS, persistShowAllTools, railEntries, readShowAllTools, type AppView } from "./views";

const SIX: AppView[] = ["home", "chat", "builds", "brain", "connections", "settings"];
const labels = (ids: readonly AppView[]) => ids.map((id) => APP_VIEWS.find((v) => v.id === id)!.label);

function memStorage(seed?: string): Pick<Storage, "getItem" | "setItem"> {
  const m = new Map<string, string>(seed === undefined ? [] : [[ADVANCED_KEY, seed]]);
  return { getItem: (k) => m.get(k) ?? null, setItem: (k, v) => void m.set(k, v) };
}

describe("railEntries: Simple view", () => {
  it("shows exactly Home, Chat, Projects, Vault Brain, Connections, Settings, in that order", () => {
    expect([...SIMPLE_VIEWS]).toEqual(SIX);
    expect(labels(SIMPLE_VIEWS)).toEqual(["Home", "Chat", "Projects", "Vault Brain", "Connections", "Settings"]);
  });

  it.each(SIX)("on %s the menu is the six, none marked", (current) => {
    expect(railEntries(false, current)).toEqual(SIX.map((view) => ({ view, extra: false })));
  });

  it.each(["pipeline", "memory", "inbox", "slacker", "command-centre"] as const)("a page opened another way (%s) is a seventh, marked entry", (current) => {
    const entries = railEntries(false, current);
    expect(entries.slice(0, 6).map((e) => e.view)).toEqual(SIX);
    expect(entries.slice(6)).toEqual([{ view: current, extra: true }]);
  });

  it("the open page shows even when it cannot be used here", () => {
    expect(railEntries(false, "panels", ["panels"]).at(-1)).toEqual({ view: "panels", extra: true });
    expect(railEntries(false, "home", ["panels"])).toHaveLength(6);
  });
});

describe("railEntries: Show all tools", () => {
  it("lists every page once, in destination order, none marked", () => {
    const all = railEntries(true, "home");
    expect(all.map((e) => e.view)).toEqual(DESTINATIONS.flatMap((d) => d.views));
    expect(all).toHaveLength(APP_VIEWS.length);
    expect(all.some((e) => e.extra)).toBe(false);
  });

  it("leaves out a page that cannot be used, unless it is the one open", () => {
    expect(railEntries(true, "home", ["panels"]).map((e) => e.view)).not.toContain("panels");
    expect(railEntries(true, "panels", ["panels"]).map((e) => e.view)).toContain("panels");
  });
});

describe("the remembered choice", () => {
  it("a browser with no stored choice gets Simple view", () => {
    expect(readShowAllTools(memStorage())).toBe(false);
    expect(readShowAllTools(undefined)).toBe(false);
  });

  it("a user who already chose keeps their choice", () => {
    expect(readShowAllTools(memStorage("1"))).toBe(true);
    expect(readShowAllTools(memStorage("0"))).toBe(false);
    const s = memStorage();
    persistShowAllTools(s, true);
    expect(readShowAllTools(s)).toBe(true);
    persistShowAllTools(s, false);
    expect(readShowAllTools(s)).toBe(false);
  });
});
