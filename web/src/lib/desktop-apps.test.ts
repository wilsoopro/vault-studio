/**
 * web/src/lib/desktop-apps.test.ts — the Desktop apps view's pure parts: the pane's place as the dock
 * helper needs it, the page-title marker, polling and the status text. All pure, no DOM.
 */
import { describe, expect, it } from "vitest";
import { dockIsActive, dockTitleMarker, type DockEndReason, type DockSessionView } from "@shared/desktop-apps";
import { dialogCoversPane, dockStatusText, geometryChanged, needsMarker, paneGeometry, pollInterval, stripDockMarker, withDockMarker } from "./desktop-apps";

const S = "a".repeat(32);
const view = (state: DockSessionView["state"], extra: Partial<DockSessionView> = {}): DockSessionView => ({ session: S, marker: "0123456789ab", state, ...extra });

describe("pane geometry", () => {
  it("is the pane box in CSS px, the viewport and the scale, rounded to 0.01", () => {
    expect(paneGeometry(S, { left: 220.123, top: 140.5, width: 900.999, height: 600 }, { width: 1280, height: 800 }, 1.25)).toEqual({ session: S, x: 220.12, y: 140.5, w: 901, h: 600, vw: 1280, vh: 800, dpr: 1.25 });
  });
  it("is undefined while the pane has no size", () => {
    expect(paneGeometry(S, { left: 0, top: 0, width: 0, height: 300 }, { width: 1280, height: 800 }, 1)).toBeUndefined();
    expect(paneGeometry(S, { left: 0, top: 0, width: 300, height: 300 }, { width: 0, height: 0 }, 1)).toBeUndefined();
  });
  it("keeps the scale inside what the server accepts", () => {
    expect(paneGeometry(S, { left: 0, top: 0, width: 10, height: 10 }, { width: 10, height: 10 }, 20)!.dpr).toBe(8);
    expect(paneGeometry(S, { left: 0, top: 0, width: 10, height: 10 }, { width: 10, height: 10 }, Number.NaN)!.dpr).toBe(1);
  });
  it("is re-sent only when something moved by half a pixel or more, or the scale or session changed", () => {
    const a = paneGeometry(S, { left: 100, top: 100, width: 500, height: 400 }, { width: 1200, height: 800 }, 1)!;
    expect(geometryChanged(undefined, a)).toBe(true);
    expect(geometryChanged(a, { ...a, x: 100.3 })).toBe(false);
    expect(geometryChanged(a, { ...a, x: 101 })).toBe(true);
    expect(geometryChanged(a, { ...a, vh: 760 })).toBe(true);
    expect(geometryChanged(a, { ...a, dpr: 1.5 })).toBe(true);
    expect(geometryChanged(a, { ...a, session: "b".repeat(32) })).toBe(true);
  });
});

describe("Studio dialogs over the pane", () => {
  const pane = { left: 220, top: 300, width: 1000, height: 480 };
  it("a dialog over the pane hides the docked app; one beside it, or not laid out, does not", () => {
    expect(dialogCoversPane(pane, [])).toBe(false);
    // A modal backdrop fills the window.
    expect(dialogCoversPane(pane, [{ left: 0, top: 0, width: 1280, height: 800 }])).toBe(true);
    // The command palette card, inside the pane.
    expect(dialogCoversPane(pane, [{ left: 400, top: 80, width: 560, height: 300 }])).toBe(true);
    // A drawer beside the pane, or one that only touches its edge.
    expect(dialogCoversPane(pane, [{ left: 0, top: 0, width: 200, height: 800 }])).toBe(false);
    expect(dialogCoversPane(pane, [{ left: 0, top: 0, width: 220.4, height: 800 }])).toBe(false);
    expect(dialogCoversPane(pane, [{ left: 0, top: 0, width: 230, height: 800 }])).toBe(true);
    expect(dialogCoversPane(pane, [{ left: 300, top: 400, width: 0, height: 0 }])).toBe(false);
    expect(dialogCoversPane(pane, [{ left: 0, top: 0, width: 100, height: 100 }, { left: 0, top: 0, width: 1280, height: 800 }])).toBe(true);
  });
});

describe("page-title marker", () => {
  it("adds one marker and strips it again", () => {
    expect(dockTitleMarker("0123456789ab")).toBe("[vs-dock:0123456789ab]");
    const once = withDockMarker("Vault Studio", "0123456789ab");
    expect(once).toBe("Vault Studio [vs-dock:0123456789ab]");
    expect(withDockMarker(once, "ffffffffffff")).toBe("Vault Studio [vs-dock:ffffffffffff]");
    expect(stripDockMarker(once)).toBe("Vault Studio");
    expect(stripDockMarker("Vault Studio")).toBe("Vault Studio");
  });
  it("is shown only until the helper has found the window", () => {
    expect(["starting", "launching", "waiting-studio"].every((s) => needsMarker(view(s as DockSessionView["state"])))).toBe(true);
    expect(["docked", "hidden", "ended", "error"].some((s) => needsMarker(view(s as DockSessionView["state"])))).toBe(false);
    expect(needsMarker(undefined)).toBe(false);
  });
});

describe("session follow-up", () => {
  it("polls fast while starting, slowly while docked, and not at all once it ended", () => {
    expect(pollInterval(view("launching"))).toBe(700);
    expect(pollInterval(view("docked"))).toBe(2500);
    expect(pollInterval(view("hidden"))).toBe(2500);
    expect(pollInterval(view("ended"))).toBeUndefined();
    expect(pollInterval(view("error"))).toBeUndefined();
    expect(pollInterval(undefined)).toBeUndefined();
    expect(dockIsActive(view("hidden"))).toBe(true);
    expect(dockIsActive(view("error"))).toBe(false);
  });
  it("says in plain words where the session is and why it ended", () => {
    expect(dockStatusText("Claude", view("launching"))).toBe("Starting Claude. A cold start can take a few seconds…");
    expect(dockStatusText("Claude", view("docked"))).toContain("Claude is docked here.");
    expect(dockStatusText("Antigravity IDE", view("ended", { reason: "moved" }))).toBe("You moved Antigravity IDE, so it was undocked. It stays where you put it.");
    expect(dockStatusText("Claude", view("ended"))).toBe("Studio stopped docking Claude.");
    expect(dockStatusText("Claude", view("error", { message: "Could not find this Studio window." }))).toBe("Could not find this Studio window.");
    expect(dockStatusText("Claude", view("error"))).toBe("Docking Claude failed.");
    expect(dockStatusText("Claude", undefined)).toBe("");
    const reasons: DockEndReason[] = ["released", "moved", "maximized", "minimized", "app-closed", "studio-closed", "shown-by-you", "server"];
    for (const r of reasons) expect(dockStatusText("X", view("ended", { reason: r })), r).toMatch(/X/);
  });
});
