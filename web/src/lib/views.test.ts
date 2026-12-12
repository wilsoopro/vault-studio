/**
 * web/src/lib/views.test.ts — the view list, the per-view section intros and
 * the intro/view/bridge decisions (wave 1, #1 #2 F1). All pure, no DOM.
 */
import { describe, it, expect } from "vitest";
import { APP_VIEWS, DESTINATIONS, initialView, rememberView, VIEW_STORAGE_KEY } from "./views";
import { SECTION_INTROS, dismissedIntros, INTRO_DISMISS_KEY, setIntroDismissed } from "./section-intro";
import { decideIntro, INTRO_PLAYED_KEY, introSources } from "./intro";
import { bridgeBody, bridgeInit, bridgeRequest, isSafePluginPath, MAX_BRIDGE_BODY_BYTES } from "./plugin-bridge";

/** A Map-backed Storage stand-in. */
function memStorage(): Storage {
  const m = new Map<string, string>();
  return {
    get length() {
      return m.size;
    },
    clear: () => m.clear(),
    getItem: (k) => (m.has(k) ? m.get(k)! : null),
    key: (i) => [...m.keys()][i] ?? null,
    removeItem: (k) => void m.delete(k),
    setItem: (k, v) => void m.set(k, String(v)),
  };
}

describe("views", () => {
  it("Home is first, then the existing views (the build viewer is now Builds), then the wave 3 views, then Pipeline (wave 4), then Sessions, Calendar and Memory (wave 5), then Health, Services and CLI (wave 6), then Files (overhaul W2-D), then Artifacts (S4), then JARVIS and Slacker (edition 3)", () => {
    expect(APP_VIEWS.map((v) => v.id)).toEqual(["home", "chat", "command-centre", "builds", "panels", "brief", "brain", "ci-engine", "userscripts", "insights", "pipeline", "sessions", "calendar", "memory", "health", "services", "cli", "files", "artifacts", "jarvis", "slacker", "specs", "connections", "inbox", "settings", "desktop-apps", "calendar-hub"]);
    // Wave 3 (#10b): "CI Engine" names capture + mining again; the build list/diff viewer is "Builds".
    // One word everywhere: the page is "Projects" (a build is a task in a project); the id stays `builds`.
    expect(APP_VIEWS.find((v) => v.id === "builds")!.label).toBe("Projects");
    expect(APP_VIEWS.find((v) => v.id === "ci-engine")!.label).toBe("CI Engine");
    // Wave 4 (#8): the learning loop on one screen.
    expect(APP_VIEWS.find((v) => v.id === "pipeline")!.label).toBe("Pipeline");
    // Wave 5 (#12 #13 #14).
    expect(APP_VIEWS.slice(11, 14).map((v) => v.label)).toEqual(["Sessions", "Calendar", "Memory"]);
    // Wave 6 (#18 #19 #20), then overhaul W2-D.
    expect(APP_VIEWS.slice(14, 17).map((v) => v.label)).toEqual(["Health", "Services", "CLI"]);
    expect(APP_VIEWS.find((v) => v.id === "files")!.label).toBe("Files");
    expect(APP_VIEWS.find((v) => v.id === "artifacts")!.label).toBe("Artifacts");
    // Edition 3: JARVIS (B) then Slacker (A), appended so the Alt shortcuts do not move.
    expect(APP_VIEWS.find((v) => v.id === "jarvis")!.label).toBe("Voice commands");
    expect(APP_VIEWS.find((v) => v.id === "slacker")!.label).toBe("Site Decoder");
    // Specs (Spec Builder, native): appended, listed in Work after the Command Centre.
    expect(APP_VIEWS.find((v) => v.id === "specs")!.label).toBe("Specs");
    // Desktop apps (Claude desktop / Antigravity IDE, Windows): appended last, so no Alt shortcut moves.
    expect(APP_VIEWS.find((v) => v.id === "desktop-apps")!.label).toBe("Desktop apps");
    // Calendar Hub: appended last (no Alt shortcut moves), listed in Inbox after Calendar.
    expect(APP_VIEWS.at(-1)).toEqual({ id: "calendar-hub", label: "Calendar Hub", short: "Hub" });
  });
  it("registers the Phase B inbox and settings views and keeps every old id", () => {
    expect(APP_VIEWS.map((v) => v.id)).toEqual(expect.arrayContaining(["inbox", "settings", "brief", "calendar", "pipeline", "connections"]));
    expect(APP_VIEWS).toHaveLength(27);
    expect(DESTINATIONS.find((d) => d.id === "inbox")!.views).toEqual(["inbox", "brief", "calendar", "calendar-hub"]);
  });
  it("lands on home, honours ?view= and the per-tab remembered view, ignores junk", () => {
    const s = memStorage();
    expect(initialView("", s)).toBe("home");
    rememberView(s, "builds");
    expect(s.getItem(VIEW_STORAGE_KEY)).toBe("builds");
    expect(initialView("", s)).toBe("builds");
    expect(initialView("?view=chat", s)).toBe("chat");
    expect(initialView("?view=insights", s)).toBe("insights");
    expect(initialView("?view=../../x", memStorage())).toBe("home");
    s.setItem(VIEW_STORAGE_KEY, "nope");
    expect(initialView("", s)).toBe("home");
  });
});

describe("section intros", () => {
  it("every view has one short intro", () => {
    for (const v of APP_VIEWS) {
      const text = SECTION_INTROS[v.id];
      expect(text, v.id).toBeTruthy();
      expect(text.length, v.id).toBeLessThan(260);
    }
  });
  it("dismissals persist and restore", () => {
    const s = memStorage();
    expect(dismissedIntros(s)).toEqual([]);
    setIntroDismissed(s, "home", true);
    setIntroDismissed(s, "chat", true);
    setIntroDismissed(s, "home", true);
    expect(dismissedIntros(s)).toEqual(["home", "chat"]);
    setIntroDismissed(s, "home", false);
    expect(dismissedIntros(s)).toEqual(["chat"]);
    s.setItem(INTRO_DISMISS_KEY, "{not json");
    expect(dismissedIntros(s)).toEqual([]);
    s.setItem(INTRO_DISMISS_KEY, JSON.stringify(["home", 4, "bogus"]));
    expect(dismissedIntros(s)).toEqual(["home"]);
  });
  it("review m9: a dismissal stored for the OLD ci-engine view (the build viewer) does not hide the new CI Engine intro", () => {
    const s = memStorage();
    s.setItem(INTRO_DISMISS_KEY, JSON.stringify(["ci-engine", "home"]));
    expect(dismissedIntros(s)).toEqual(["home"]);
    setIntroDismissed(s, "ci-engine", true);
    expect(dismissedIntros(s)).toEqual(["home", "ci-engine"]);
    expect(JSON.parse(s.getItem(INTRO_DISMISS_KEY)!)).toContain("ci-engine@2");
    setIntroDismissed(s, "ci-engine", false);
    expect(dismissedIntros(s)).toEqual(["home"]);
  });
});

describe("vault intro", () => {
  it("plays once per browser session; ?intro=force|skip override; reduced motion runs silently", () => {
    expect(decideIntro({ search: "", played: false, reducedMotion: false })).toBe("play");
    expect(decideIntro({ search: "", played: true, reducedMotion: false })).toBe("off");
    expect(decideIntro({ search: "?intro=skip", played: false, reducedMotion: false })).toBe("off");
    expect(decideIntro({ search: "?intro=force", played: true, reducedMotion: false })).toBe("play");
    expect(decideIntro({ search: "", played: false, reducedMotion: true })).toBe("silent");
    expect(decideIntro({ search: "?intro=force", played: true, reducedMotion: true })).toBe("silent");
    expect(INTRO_PLAYED_KEY).toMatch(/intro/);
  });
  it("introSources lists only the assets the server has, webm first", () => {
    expect(introSources({ webm: true, mp4: true, poster: true })).toEqual({
      sources: [
        { src: "/api/assets/intro/vault-open.webm", type: "video/webm" },
        { src: "/api/assets/intro/vault-open.mp4", type: "video/mp4" },
      ],
      poster: "/api/assets/intro/vault-open-poster.jpg",
    });
    expect(introSources({ webm: false, mp4: false, poster: true })).toEqual({ sources: [], poster: undefined });
  });
});

describe("plugin bridge", () => {
  it("only relays well-formed GET requests for the plugin's own routes", () => {
    expect(bridgeRequest({ vsPlugin: 1, type: "fetch", reqId: "1", path: "/data" })).toEqual({ reqId: "1", path: "/data", method: "GET" });
    expect(bridgeRequest({ vsPlugin: 1, type: "fetch", reqId: "2", path: "/a/b-c_d.json?x=1" })).toEqual({ reqId: "2", path: "/a/b-c_d.json?x=1", method: "GET" });
    for (const bad of [
      null,
      "x",
      { vsPlugin: 2, type: "fetch", reqId: "1", path: "/data" },
      { vsPlugin: 1, type: "post", reqId: "1", path: "/data" },
      { vsPlugin: 1, type: "fetch", reqId: 1, path: "/data" },
      { vsPlugin: 1, type: "fetch", reqId: "1", path: "data" },
      { vsPlugin: 1, type: "fetch", reqId: "1", path: "/../config" },
      { vsPlugin: 1, type: "fetch", reqId: "1", path: "/%2e%2e/config" },
      { vsPlugin: 1, type: "fetch", reqId: "1", path: "//evil.example/x" },
      { vsPlugin: 1, type: "fetch", reqId: "1", path: "/a\\b" },
      { vsPlugin: 1, type: "fetch", reqId: "x".repeat(65), path: "/data" },
    ]) {
      expect(bridgeRequest(bad), JSON.stringify(bad)).toBeNull();
    }
    expect(isSafePluginPath("/panel")).toBe(false);
  });

  it("relays POST, with an empty body by default, and refuses any other verb", () => {
    expect(bridgeRequest({ vsPlugin: 1, type: "fetch", reqId: "3", path: "/install", method: "POST" })).toEqual({ reqId: "3", path: "/install", method: "POST" });
    expect(bridgeRequest({ vsPlugin: 1, type: "fetch", reqId: "4", path: "/data", method: "GET" })).toEqual({ reqId: "4", path: "/data", method: "GET" });
    for (const method of ["DELETE", "PUT", "PATCH", "post", "", 1, null]) {
      expect(bridgeRequest({ vsPlugin: 1, type: "fetch", reqId: "5", path: "/data", method }), String(method)).toBeNull();
    }
    // The path rules still apply to a POST.
    expect(bridgeRequest({ vsPlugin: 1, type: "fetch", reqId: "6", path: "/../config", method: "POST" })).toBeNull();
    expect(bridgeRequest({ vsPlugin: 1, type: "fetch", reqId: "7", path: "/panel", method: "POST" })).toBeNull();
    expect(bridgeInit("POST")).toEqual({ method: "POST", credentials: "include", headers: { "content-type": "application/json" }, body: "{}" });
    expect(bridgeInit("GET")).toEqual({ credentials: "include" });
  });

  it("relays a panel's own JSON object body on POST only, within the size cap", () => {
    const ok = bridgeRequest({ vsPlugin: 1, type: "fetch", reqId: "8", path: "/unlock", method: "POST", body: { pin: "123456", nested: { a: [1, "b"] } } });
    expect(ok).toEqual({ reqId: "8", path: "/unlock", method: "POST", body: '{"pin":"123456","nested":{"a":[1,"b"]}}' });
    expect(bridgeInit("POST", ok!.body)).toEqual({ method: "POST", credentials: "include", headers: { "content-type": "application/json" }, body: ok!.body });
    // A body with a GET, or a body that is not a plain object, is not relayed at all.
    expect(bridgeRequest({ vsPlugin: 1, type: "fetch", reqId: "9", path: "/data", body: { a: 1 } })).toBeNull();
    expect(bridgeRequest({ vsPlugin: 1, type: "fetch", reqId: "9", path: "/data", method: "GET", body: { a: 1 } })).toBeNull();
    const cyclic: Record<string, unknown> = {};
    cyclic["self"] = cyclic;
    for (const body of [null, "text", 5, [1, 2], new Date(0), cyclic, { big: BigInt(1) }]) {
      expect(bridgeRequest({ vsPlugin: 1, type: "fetch", reqId: "10", path: "/x", method: "POST", body }), String(body)).toBeNull();
    }
    expect(bridgeBody({ text: "x".repeat(MAX_BRIDGE_BODY_BYTES) })).toBeNull();
    expect(bridgeBody({ text: "é".repeat(MAX_BRIDGE_BODY_BYTES / 2) })).toBeNull();
    expect(bridgeBody({ text: "x".repeat(1024 * 1024) })).not.toBeNull();
  });
});
