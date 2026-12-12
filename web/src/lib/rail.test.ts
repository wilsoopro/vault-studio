/**
 * web/src/lib/rail.test.ts — which pages the menu shows (railEntries): six in
 * Simple view, a marked seventh for a page opened another way, everything in
 * "Show all tools", and the choice remembered per browser.
 */
import { describe, expect, it } from "vitest";
import { ADVANCED_KEY, APP_VIEWS, DESTINATIONS, SIMPLE_VIEWS, paletteViews, persistShowAllTools, railEntries, readShowAllTools, unavailableViews, type AppView } from "./views";
import { siteDecoderAvailable } from "./tool-facts";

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

describe("unavailableViews: tools this computer cannot run", () => {
  const all = { pluginCount: 2, siteDecoder: true, desktopApps: true, voiceCommands: true };

  it("offers everything when every tool can run", () => {
    expect(unavailableViews(all)).toEqual([]);
  });

  it.each([
    ["Panels with no plugin", { ...all, pluginCount: 0 }, ["panels"]],
    ["Site Decoder without its program", { ...all, siteDecoder: false }, ["slacker"]],
    ["Desktop apps off Windows", { ...all, desktopApps: false }, ["desktop-apps"]],
    ["Voice commands while it is turned off", { ...all, voiceCommands: false }, ["jarvis"]],
    ["nothing known yet", { pluginCount: undefined, siteDecoder: undefined, desktopApps: undefined, voiceCommands: undefined }, ["panels", "slacker", "desktop-apps", "jarvis"]],
  ] as const)("leaves out %s", (_name, facts, expected) => {
    expect(unavailableViews(facts)).toEqual(expected);
  });

  it("feeds the menu rule: the entry goes from All tools, and a direct link still shows it", () => {
    const off = unavailableViews({ ...all, siteDecoder: false, desktopApps: false });
    const menu = railEntries(true, "home", off).map((e) => e.view);
    expect(menu).not.toContain("slacker");
    expect(menu).not.toContain("desktop-apps");
    expect(menu).toContain("userscripts");
    expect(railEntries(true, "slacker", off).map((e) => e.view)).toContain("slacker");
  });

  it.each([
    ["missing", false],
    ["not known yet", undefined],
  ] as const)("the command palette does not offer Go to Site Decoder when the program is %s", (_name, fact) => {
    const ids = paletteViews(APP_VIEWS, fact, true).map((v) => v.id);
    expect(ids).not.toContain("slacker");
    expect(ids).toHaveLength(APP_VIEWS.length - 1);
  });

  it("the command palette offers every page when the Site Decoder program is here and Voice commands is on", () => {
    expect(paletteViews(APP_VIEWS, true, true)).toEqual([...APP_VIEWS]);
  });

  it("the command palette does not offer Go to Voice commands while it is turned off", () => {
    const ids = paletteViews(APP_VIEWS, true, false).map((v) => v.id);

    expect(ids).not.toContain("jarvis");
    expect(ids).toHaveLength(APP_VIEWS.length - 1);
  });

  it("the Site Decoder program counts as found when detected or when the saved command runs", () => {
    expect(siteDecoderAvailable({ detected: true, installed: false })).toBe(true);
    expect(siteDecoderAvailable({ detected: false, installed: true })).toBe(true);
    expect(siteDecoderAvailable({ detected: false, installed: false })).toBe(false);
    expect(siteDecoderAvailable({ installed: false })).toBe(false);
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
