/**
 * web/src/lib/services-view.test.ts — edition 3 (package C): the Windows-only
 * badge and sentence, the Running / Available / Not available here grouping,
 * and the quick-launch dock's filter and visibility.
 */
import { describe, it, expect } from "vitest";
import type { SavedCommandView, ServiceView } from "../../../shared/types";
import { dockVisible, groupServices, onlyLabel, onlyNote, osLabel, quickLaunchCommands, serviceGroup } from "./services-view";

const svc = (over: Partial<ServiceView>): ServiceView => ({
  id: "x",
  label: "X",
  description: "",
  port: 3000,
  url: "http://127.0.0.1:3000/",
  argv: [],
  online: false,
  launchable: false,
  confirm: false,
  platformBlocked: false,
  startTimeoutSec: 20,
  running: false,
  ...over,
});

const cmd = (over: Partial<SavedCommandView>): SavedCommandView => ({ id: "c", label: "C", description: "", argv: ["git", "status"], confirm: false, platformBlocked: false, quickLaunch: false, ...over });

describe("the Windows-only badge", () => {
  it("names the OS the entry needs, in plain words", () => {
    expect(osLabel("win32")).toBe("Windows");
    expect(osLabel("darwin")).toBe("macOS");
    expect(osLabel("freebsd")).toBe("freebsd");
    expect(onlyLabel(["win32"])).toBe("Windows only");
    expect(onlyLabel(["win32", "darwin"])).toBe("Windows or macOS only");
  });

  it("a blocked entry with no platforms is Windows only (the server's Windows-program rule)", () => {
    expect(onlyLabel(undefined)).toBe("Windows only");
    expect(onlyLabel([])).toBe("Windows only");
  });

  it("keeps the old dashboard's sentence for Windows", () => {
    expect(onlyNote(["win32"])).toBe("Windows only — open the Vault on your Windows computer.");
    expect(onlyNote(undefined)).toBe("Windows only — open the Vault on your Windows computer.");
    expect(onlyNote(["darwin"])).toBe("macOS only — open the Vault on a macOS computer.");
  });
});

describe("groupServices", () => {
  it("puts online / started-here in Running, other-OS in Not available here, the rest in Available", () => {
    const list = [
      svc({ id: "up", online: true }),
      svc({ id: "mine", running: true, launchable: true }),
      svc({ id: "win", platformBlocked: true, platforms: ["win32"], launchable: true }),
      svc({ id: "probe" }),
      svc({ id: "bad", problem: "port: required", platformBlocked: true }),
      // Something listens on the port of a Windows-only entry: it is running, whatever its OS rule.
      svc({ id: "win-up", platformBlocked: true, online: true }),
    ];
    const g = Object.fromEntries(groupServices(list).map((x) => [x.group, x.services.map((s) => s.id)]));
    expect(g).toEqual({ running: ["up", "mine", "win-up"], available: ["probe", "bad"], elsewhere: ["win"] });
    expect(serviceGroup(svc({ problem: "x", online: true }))).toBe("available");
  });

  it("keeps all three groups (empty ones included) in a fixed order", () => {
    expect(groupServices([]).map((g) => g.group)).toEqual(["running", "available", "elsewhere"]);
  });
});

describe("the quick-launch dock", () => {
  it("lists only valid commands flagged quickLaunch (a blocked one stays, to be shown disabled)", () => {
    const list = [cmd({ id: "a", quickLaunch: true }), cmd({ id: "b" }), cmd({ id: "c", quickLaunch: true, problem: "bad" }), cmd({ id: "d", quickLaunch: true, platformBlocked: true })];
    expect(quickLaunchCommands(list).map((c) => c.id)).toEqual(["a", "d"]);
  });

  it("is hidden when it has no commands (Voice commands does not put a button on it)", () => {
    expect(dockVisible([])).toBe(false);
    expect(dockVisible([cmd({ quickLaunch: true })])).toBe(true);
  });
});
