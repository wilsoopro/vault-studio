/**
 * server/capture/rules.test.ts - the user-customisable recorder rules: the
 * shared schema (back-compat, invalid values), the sanitiser's rule matrix
 * (each rule, defaults, order, the built-in list that cannot be overridden,
 * localhost, app buckets and the raw-program privacy limit), the store's
 * removeWhere, and the three routes (policy, rules, rules/apply) with their
 * different auth boundaries. Hosts are neutral example names only.
 */
import fs from "node:fs";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { APP_BUCKET_NAMES as SHARED_APP_BUCKETS, CaptureConfigSchema, ConfigSchema, type CaptureConfig, type CaptureEvent, type CaptureExport, type CaptureImportResult, type CaptureRulesResponse, type CaptureStatus } from "../../shared/types.js";
import { studioPaths } from "../config.js";
import { startHarness, type Harness } from "../wave4-testing.js";
import { APP_BUCKET_NAMES, BUILT_IN_DENY_HOSTS, DENY_CATEGORIES, captureRules, isToolRefused, sanitizeEvent, type SanitizeOptions } from "./sanitize.js";
import { CaptureEventStore } from "./store.js";

const NOW = Date.UTC(2026, 9, 1, 12);
const TS = NOW - 1000;

function rulesOf(over: Record<string, unknown> = {}) {
  return captureRules(CaptureConfigSchema.parse({ enabled: true, ...over }));
}
function opts(over: Record<string, unknown> = {}, withRules = true): SanitizeOptions {
  const cfg = CaptureConfigSchema.parse({ enabled: true, ...over });
  return { now: NOW, retentionDays: 30, denyHosts: cfg.denyHosts, ...(withRules ? { rules: captureRules(cfg) } : {}) };
}
const raw = (tool: string, extra: Record<string, unknown> = {}) => ({ ts: TS, tool, route: "/home", action: "pageview", session: "s_a", ...extra });
const verdict = (tool: string, over: Record<string, unknown> = {}) => {
  const r = sanitizeEvent(raw(tool), opts(over));
  return "event" in r ? r.event.tool : r.drop;
};

describe("CaptureConfigSchema: new fields", () => {
  it("an old capture block still parses and gets the safe defaults", () => {
    const old = CaptureConfigSchema.parse({ enabled: true, retentionDays: 14, denyHosts: ["Example.com"] });
    expect(old).toMatchObject({ enabled: true, retentionDays: 14, denyHosts: ["example.com"], siteMode: "all", allowHosts: [], denyCategories: [], desktopApps: true, appDetail: "kind", skipAppKinds: [], denyApps: [] });
    expect(CaptureConfigSchema.parse({})).toMatchObject({ enabled: false, siteMode: "all", desktopApps: true });
    const cfg = ConfigSchema.parse({});
    expect(cfg.capture).toMatchObject({ enabled: false, retentionDays: 30, denyHosts: [], siteMode: "all", appDetail: "kind" });
  });

  it("rejects unknown or malformed values", () => {
    const bad: Record<string, unknown>[] = [
      { siteMode: "some" },
      { denyCategories: ["nope"] },
      { skipAppKinds: ["nope"] },
      { appDetail: "titles" },
      { allowHosts: ["has space"] },
      { allowHosts: ["a"] },
      { denyApps: [""] },
      { denyApps: ["Bad Name!"] },
      { denyApps: ["x".repeat(41)] },
      { desktopApps: "yes" },
    ];
    for (const b of bad) expect(CaptureConfigSchema.safeParse(b).success, JSON.stringify(b)).toBe(false);
    expect(CaptureConfigSchema.safeParse({ allowHosts: ["Example.COM"], denyApps: ["Notepad++"] }).success).toBe(false);
    expect(CaptureConfigSchema.parse({ allowHosts: ["Example.COM"], denyApps: ["SAP"] })).toMatchObject({ allowHosts: ["example.com"], denyApps: ["sap"] });
  });

  it("categories are the fixed preset list and APP_BUCKET_NAMES is the shared one", () => {
    expect(Object.keys(DENY_CATEGORIES).sort()).toEqual(["dating-adult", "jobs", "messaging", "personal-mail", "shopping", "social", "streaming"]);
    expect(APP_BUCKET_NAMES).toBe(SHARED_APP_BUCKETS);
    for (const c of Object.values(DENY_CATEGORIES)) {
      expect(c.label.length).toBeGreaterThan(0);
      expect(c.hosts.length).toBeGreaterThan(0);
    }
  });
});

describe("sanitizeEvent: site rules", () => {
  it("defaults leave behaviour unchanged (rules and no rules agree)", () => {
    for (const t of ["news.example.com", "social.example", "localhost:3000", "app:excel", "app:sap"]) {
      expect(sanitizeEvent(raw(t), opts({}, true))).toEqual(sanitizeEvent(raw(t), opts({}, false)));
    }
    expect(verdict("facebook.com")).toBe("facebook.com");
  });

  it("denyHosts, each category, and allowHosts-only each refuse", () => {
    expect(verdict("blocked.example.com", { denyHosts: ["blocked"] })).toBe("denied");
    for (const [id, cat] of Object.entries(DENY_CATEGORIES)) {
      expect(verdict(`${cat.hosts[0]!.replace(/\.$/, "")}.example`, { denyCategories: [id] }), id).toBe("denied");
      expect(verdict(`${cat.hosts[0]!.replace(/\.$/, "")}.example`, { denyCategories: [] }), id).not.toBe("denied");
    }
    expect(verdict("www.facebook.com", { denyCategories: ["social"] })).toBe("denied");
    expect(verdict("shop.example", { denyCategories: ["social"] })).toBe("shop.example");
    expect(verdict("other.example", { siteMode: "only", allowHosts: ["work.example"] })).toBe("denied");
    expect(verdict("work.example", { siteMode: "only", allowHosts: ["work.example"] })).toBe("work.example");
    expect(verdict("work.example", { siteMode: "only", allowHosts: [] })).toBe("denied");
    expect(verdict("other.example", { siteMode: "all", allowHosts: ["work.example"] })).toBe("other.example");
  });

  it("order: deny beats allow (user deny, category, and the built-in list)", () => {
    const only = { siteMode: "only", allowHosts: ["work.example", "facebook", "bank"] };
    expect(verdict("work.example", { ...only, denyHosts: ["work.example"] })).toBe("denied");
    expect(verdict("facebook.example", { ...only, denyCategories: ["social"] })).toBe("denied");
    expect(verdict("facebook.example", only)).toBe("facebook.example");
    expect(verdict("mybank.example", only)).toBe("denied");
  });

  it("the built-in list is always on: no combination of rules lets it through", () => {
    const configs: Record<string, unknown>[] = [
      {},
      { siteMode: "only", allowHosts: ["bank", "paypal", "login", "gov"] },
      { denyHosts: [], denyCategories: [] },
      { siteMode: "only", allowHosts: ["example"] },
    ];
    for (const host of BUILT_IN_DENY_HOSTS) {
      for (const c of configs) {
        expect(verdict(`${host}.example`, c), `${host} ${JSON.stringify(c)}`).toBe("denied");
        expect(isToolRefused(`${host}.example`, rulesOf(c)), `${host} refused ${JSON.stringify(c)}`).toBe(true);
      }
    }
  });

  it("localhost and 127.0.0.1 follow the same rules", () => {
    expect(verdict("localhost:3000")).toBe("localhost:3000");
    expect(verdict("localhost:3000", { denyHosts: ["localhost"] })).toBe("denied");
    expect(verdict("127.0.0.1:8080", { denyHosts: ["127.0.0.1"] })).toBe("denied");
    expect(verdict("localhost:3000", { siteMode: "only", allowHosts: ["work.example"] })).toBe("denied");
    expect(verdict("127.0.0.1:8080", { siteMode: "only", allowHosts: ["work.example"] })).toBe("denied");
    expect(verdict("localhost:3000", { siteMode: "only", allowHosts: ["localhost"] })).toBe("localhost:3000");
    expect(verdict("127.0.0.1:8080", { siteMode: "only", allowHosts: ["127.0.0.1"] })).toBe("127.0.0.1:8080");
  });
});

describe("sanitizeEvent: desktop app rules", () => {
  it("desktopApps false drops every app event but not sites", () => {
    expect(verdict("app:excel", { desktopApps: false })).toBe("denied");
    expect(verdict("app:sap", { desktopApps: false })).toBe("denied");
    expect(verdict("app:spreadsheet", { desktopApps: false })).toBe("denied");
    expect(verdict("site.example", { desktopApps: false })).toBe("site.example");
    expect(verdict("app:excel", {})).toBe("app:spreadsheet");
  });

  it("denyApps and skipAppKinds drop; others stay", () => {
    expect(verdict("app:notepad", { denyApps: ["notepad"] })).toBe("denied");
    expect(verdict("app:sap", { denyApps: ["sa"] })).toBe("denied");
    expect(verdict("app:sap", { denyApps: ["other"] })).toBe("app:other");
    expect(verdict("app:outlook", { skipAppKinds: ["mail"] })).toBe("denied");
    expect(verdict("app:mail", { skipAppKinds: ["mail"] })).toBe("denied");
    expect(verdict("app:excel", { skipAppKinds: ["mail"] })).toBe("app:spreadsheet");
    expect(verdict("app:sap", { skipAppKinds: ["other"] })).toBe("denied");
  });

  it("matches a one-character program rule exactly, including stored events", () => {
    const cfg = CaptureConfigSchema.parse({ denyApps: ["X"] });
    expect(cfg.denyApps).toEqual(["x"]);
    expect(verdict("app:x", { denyApps: ["x"], appDetail: "program" })).toBe("denied");
    expect(verdict("app:excel", { denyApps: ["x"] })).toBe("app:spreadsheet");
    expect(isToolRefused("app:x", rulesOf({ denyApps: ["x"] }))).toBe(true);
    expect(isToolRefused("app:excel", rulesOf({ denyApps: ["x"] }))).toBe(false);
  });

  it("appDetail kind vs program: known programs keep their bucket, unknown keep their name only", () => {
    expect(verdict("app:sap")).toBe("app:other");
    expect(verdict("app:sap", { appDetail: "program" })).toBe("app:sap");
    expect(verdict("app:SAP.exe", { appDetail: "program" })).toBe("app:sap");
    expect(verdict("app:excel", { appDetail: "program" })).toBe("app:spreadsheet");
    expect(verdict("app:outlook", { appDetail: "program" })).toBe("app:mail");
    // "+" is outside [a-z0-9._-], so such a name is invalid (never stored), not folded into a bucket.
    expect(verdict("app:notepad++", { appDetail: "program" })).toBe("invalid");
    expect(verdict("app:notepad", { appDetail: "program" })).toBe("app:notes");
    expect(verdict("app:zzprog", { appDetail: "program" })).toBe("app:zzprog");
    // Regression: Object.prototype keys must not be read as bucket names.
    for (const k of ["constructor", "tostring", "hasownproperty"]) expect(verdict(`app:${k}`), k).toBe("app:other");
    expect(verdict("app:__proto__")).toBe("invalid");
    expect(verdict("app:constructor", { appDetail: "program" })).toBe("app:constructor");
  });

  it("the built-in app deny list stays on in program mode, and a title or file is never stored", () => {
    for (const p of ["keepass", "1password", "lockapp", "bitwarden"]) expect(verdict(`app:${p}`, { appDetail: "program" }), p).toBe("denied");
    const r = sanitizeEvent(raw("app:sap", { route: "Payroll Jane Doe.xlsx", control: "save", title: "secret doc" }), opts({ appDetail: "program" }));
    expect(r).toEqual({ event: { ts: TS, tool: "app:sap", route: "/", action: "pageview", control: null, dwellMs: null, session: "s_a" } });
    expect(JSON.stringify(r)).not.toMatch(/payroll|jane|xlsx|secret/i);
    // A title-like or file-like program id is not an app id at all, so it is invalid, never stored.
    for (const bad of ["app:Budget 2026.xlsx", "app:my file", "app:" + "x".repeat(41)]) {
      expect(sanitizeEvent(raw(bad), opts({ appDetail: "program" })), bad).toEqual({ drop: "invalid" });
    }
  });
});

describe("isToolRefused (stored tool ids)", () => {
  it("applies the current rules to stored site keys and app buckets", () => {
    const r = rulesOf({ denyHosts: ["blocked"], denyCategories: ["social"], skipAppKinds: ["chat"], denyApps: ["sap"] });
    expect(isToolRefused("blocked.example", r)).toBe(true);
    expect(isToolRefused("facebook.com", r)).toBe(true);
    expect(isToolRefused("fine.example", r)).toBe(false);
    expect(isToolRefused("app:chat", r)).toBe(true);
    expect(isToolRefused("app:sap", r)).toBe(true);
    expect(isToolRefused("app:spreadsheet", r)).toBe(false);
    expect(isToolRefused("app:spreadsheet", rulesOf({ desktopApps: false }))).toBe(true);
    expect(isToolRefused("fine.example", rulesOf({ siteMode: "only", allowHosts: ["good"] }))).toBe(true);
    expect(isToolRefused("good.example", rulesOf({ siteMode: "only", allowHosts: ["good"] }))).toBe(false);
  });
});

describe("CaptureEventStore.removeWhere", () => {
  let dir: string;
  beforeEach(() => {
    dir = fs.mkdtempSync(path.join(fs.realpathSync(process.env["TEMP"] ?? "/tmp"), "vs-cap-rw-"));
  });
  afterEach(() => fs.rmSync(dir, { recursive: true, force: true }));
  const ev = (tool: string, ts: number): CaptureEvent => ({ ts, tool, route: "/", action: "pageview", control: null, dwellMs: null, session: "s_a" });

  it("removes only matching events, keeps order, leaves no temp file", () => {
    const store = new CaptureEventStore(path.join(dir, "events.jsonl"));
    store.append([ev("a.example", 1), ev("b.example", 2), ev("a.example", 3), ev("c.example", 4)]);
    expect(store.removeWhere((e) => e.tool === "a.example")).toBe(2);
    expect(store.read().events.map((e) => e.tool)).toEqual(["b.example", "c.example"]);
    expect(fs.readdirSync(dir)).toEqual(["events.jsonl"]);
    store.append([ev("d.example", 5)]);
    expect(store.read().events).toHaveLength(3);
  });

  it("is a no-op that does not rewrite the file when nothing matches", () => {
    const store = new CaptureEventStore(path.join(dir, "events.jsonl"));
    store.append([ev("a.example", 1)]);
    const before = fs.readFileSync(path.join(dir, "events.jsonl"), "utf8");
    const mtime = fs.statSync(path.join(dir, "events.jsonl")).mtimeMs;
    expect(store.removeWhere(() => false)).toBe(0);
    expect(fs.readFileSync(path.join(dir, "events.jsonl"), "utf8")).toBe(before);
    expect(fs.statSync(path.join(dir, "events.jsonl")).mtimeMs).toBe(mtime);
    expect(new CaptureEventStore(path.join(dir, "missing.jsonl")).removeWhere(() => true)).toBe(0);
  });

  it("is atomic: a failure part-way leaves the original file intact and no temp file", () => {
    const store = new CaptureEventStore(path.join(dir, "events.jsonl"));
    store.append([ev("a.example", 1), ev("b.example", 2), ev("a.example", 3)]);
    const before = fs.readFileSync(path.join(dir, "events.jsonl"), "utf8");
    let calls = 0;
    expect(() =>
      store.removeWhere((e) => {
        // The first pass counts (3 calls); fail during the rewrite pass.
        if (++calls > 4) throw new Error("boom");
        return e.tool === "a.example";
      }),
    ).toThrow("boom");
    expect(fs.readFileSync(path.join(dir, "events.jsonl"), "utf8")).toBe(before);
    expect(fs.readdirSync(dir)).toEqual(["events.jsonl"]);
    expect(store.read().events).toHaveLength(3);
  });
});

describe("capture rules routes", () => {
  let h: Harness;
  beforeEach(async () => {
    h = await startHarness("vs-cap-rules-");
  });
  afterEach(async () => {
    await h.close();
  });

  const setCapture = async (capture: Record<string, unknown>) => {
    const r = await h.api("POST", "/config/home", { capture });
    expect(r.status).toBe(200);
  };
  const mint = async () => (await h.api<{ secret: string }>("POST", "/capture/installs", {})).body.secret;
  const bare = (method: string, p: string, headers: Record<string, string> = {}, body?: unknown) =>
    fetch(`${h.base}${p}`, { method, headers: { "content-type": "application/json", ...headers }, ...(body !== undefined ? { body: JSON.stringify(body) } : {}) });
  const ingest = (secret: string, tools: string[]) =>
    bare("POST", "/api/capture/events", { authorization: `Bearer ${secret}` }, { events: tools.map((t, i) => raw(t, { ts: Date.now() - 5000 + i })) });
  const stored = () => fs.readFileSync(path.join(studioPaths(h.home).captureDir, "events.jsonl"), "utf8").split("\n").filter(Boolean).map((l) => JSON.parse(l) as CaptureEvent);
  const writeStored = (tools: string[]) => {
    const dir = studioPaths(h.home).captureDir;
    fs.mkdirSync(dir, { recursive: true });
    const base = Date.now() - 3_600_000;
    fs.writeFileSync(path.join(dir, "events.jsonl"), tools.map((tool, i) => JSON.stringify({ ts: base + i, tool, route: "/", action: "pageview", control: null, dwellMs: null, session: "s_a" } satisfies CaptureEvent)).join("\n") + "\n");
  };

  it("config round trip: /config/home saves the new fields and /config returns them", async () => {
    await setCapture({ enabled: true, siteMode: "only", allowHosts: ["work.example"], denyCategories: ["social"], desktopApps: false, appDetail: "program", skipAppKinds: ["chat"], denyApps: ["sap"] });
    const cfg = (await h.api<{ capture: CaptureConfig }>("GET", "/config")).body.capture;
    expect(cfg).toMatchObject({ enabled: true, siteMode: "only", allowHosts: ["work.example"], denyCategories: ["social"], desktopApps: false, appDetail: "program", skipAppKinds: ["chat"], denyApps: ["sap"] });
    expect((await h.api("POST", "/config/home", { capture: { denyCategories: ["bogus"] } })).status).toBeGreaterThanOrEqual(400);
  });

  describe("GET /api/capture/policy (capture secret only)", () => {
    it("401 without a secret, with the UI token in any form, with a wrong secret and after revoke", async () => {
      await setCapture({ enabled: true });
      const secret = await mint();
      expect((await bare("GET", "/api/capture/policy")).status).toBe(401);
      expect((await bare("GET", "/api/capture/policy", { "x-vault-token": h.token })).status).toBe(401);
      expect((await bare("GET", "/api/capture/policy", { authorization: `Bearer ${h.token}` })).status).toBe(401);
      expect((await bare("GET", "/api/capture/policy", { authorization: `Bearer ${secret}x` })).status).toBe(401);
      expect((await bare("GET", "/api/capture/policy", { authorization: `Bearer ${secret}` })).status).toBe(200);
      await h.api("POST", "/capture/installs/revoke", {});
      expect((await bare("GET", "/api/capture/policy", { authorization: `Bearer ${secret}` })).status).toBe(401);
    });

    it("returns the flat policy with no CORS and no caching, and is readable while capture is disabled", async () => {
      const secret = await mint();
      const off = await bare("GET", "/api/capture/policy", { authorization: `Bearer ${secret}`, origin: "https://evil.example" });
      expect(off.status).toBe(200);
      expect(off.headers.get("access-control-allow-origin")).toBeNull();
      expect(off.headers.get("cache-control")).toBe("no-store");
      expect(await off.json()).toEqual({ enabled: false, siteMode: "all", allowHosts: [], deny: [], desktopApps: true, denyApps: [], skipAppKinds: [], detailHosts: [] });
      // Ingest is still refused while off, so only the read-only policy is exempt.
      expect((await ingest(secret, ["a.example"])).status).toBe(403);
      await setCapture({ enabled: true, siteMode: "only", allowHosts: ["work.example"], denyHosts: ["mine.example"], denyCategories: ["jobs"], desktopApps: false, denyApps: ["sap"], skipAppKinds: ["chat"] });
      const on = (await (await bare("GET", "/api/capture/policy", { authorization: `Bearer ${secret}` })).json()) as Record<string, unknown>;
      expect(on).toEqual({ enabled: true, siteMode: "only", allowHosts: ["work.example"], deny: ["mine.example", ...DENY_CATEGORIES.jobs.hosts], desktopApps: false, denyApps: ["sap"], skipAppKinds: ["chat"], detailHosts: [] });
      expect(JSON.stringify(on)).not.toContain(secret);
    });

    it("has no write verbs and does not accept a body to change rules", async () => {
      await setCapture({ enabled: true });
      const secret = await mint();
      for (const m of ["POST", "PUT", "DELETE"]) expect([401, 404, 405], m).toContain((await bare(m, "/api/capture/policy", { authorization: `Bearer ${secret}` }, { denyHosts: ["x.example"] })).status);
      expect(((await h.api<{ capture: CaptureConfig }>("GET", "/config")).body.capture.denyHosts)).toEqual([]);
    });
  });

  describe("UI-token routes: GET /capture/rules and POST /capture/rules/apply", () => {
    it("reject no token, a wrong token and the capture secret", async () => {
      await setCapture({ enabled: true });
      const secret = await mint();
      for (const [m, p] of [["GET", "/api/capture/rules"], ["POST", "/api/capture/rules/apply"]] as const) {
        expect((await bare(m, p)).status, `${m} ${p} none`).toBe(401);
        expect((await bare(m, p, { "x-vault-token": "wrong" })).status, `${m} ${p} wrong`).toBe(401);
        expect((await bare(m, p, { authorization: `Bearer ${secret}` })).status, `${m} ${p} secret`).toBe(401);
        expect((await bare(m, p, { "x-vault-token": h.token })).status, `${m} ${p} ok`).toBe(200);
      }
    });

    it("GET rules returns flat metadata, the exact refused count and the top 200 by count", async () => {
      await setCapture({ enabled: true, denyHosts: ["blocked"], denyCategories: ["social"], skipAppKinds: ["chat"], appDetail: "program" });
      const tools = [...Array(3).fill("blocked.example"), ...Array(2).fill("facebook.com"), "app:chat", "app:spreadsheet", ...Array(4).fill("fine.example")];
      writeStored(tools);
      const r = (await h.api<CaptureRulesResponse>("GET", "/capture/rules")).body;
      expect(r).toMatchObject({ enabled: true, siteMode: "all", allowHosts: [], denyHosts: ["blocked"], denyCategories: ["social"], desktopApps: true, appDetail: "program", skipAppKinds: ["chat"], denyApps: [] });
      expect(r.builtInDenyHosts).toEqual([...BUILT_IN_DENY_HOSTS]);
      expect(r.appKinds).toEqual([...APP_BUCKET_NAMES]);
      expect(r.categories.map((c) => c.id).sort()).toEqual(Object.keys(DENY_CATEGORIES).sort());
      expect(r.categories.find((c) => c.id === "social")).toEqual({ id: "social", label: DENY_CATEGORIES.social.label, hosts: DENY_CATEGORIES.social.hosts });
      expect(r.refusedEvents).toBe(3 + 2 + 1);
      expect(r.seen.slice(0, 3)).toEqual([{ tool: "fine.example", count: 4 }, { tool: "blocked.example", count: 3 }, { tool: "facebook.com", count: 2 }]);
      expect(r.seen.reduce((n, s) => n + s.count, 0)).toBe(tools.length);
    });

    it("seen is capped at 200 sites, highest counts first", async () => {
      await setCapture({ enabled: true });
      const tools: string[] = [];
      for (let i = 0; i < 250; i++) for (let n = 0; n <= (i % 5); n++) tools.push(`site${i}.example`);
      tools.push(...Array(9).fill("top.example"));
      writeStored(tools);
      const r = (await h.api<CaptureRulesResponse>("GET", "/capture/rules")).body;
      expect(r.seen).toHaveLength(200);
      expect(r.seen[0]).toEqual({ tool: "top.example", count: 9 });
      for (let i = 1; i < r.seen.length; i++) expect(r.seen[i - 1]!.count).toBeGreaterThanOrEqual(r.seen[i]!.count);
      expect(Math.min(...r.seen.map((s) => s.count))).toBeGreaterThanOrEqual(2);
    });

    it("apply deletes only what the current rules refuse and refreshes the mined cache", async () => {
      await setCapture({ enabled: true });
      writeStored(["blocked.example", "facebook.com", "app:chat", "app:sap", "app:spreadsheet", "fine.example", "blocked.example"]);
      expect(((await h.api<CaptureStatus>("GET", "/capture/status")).body).events).toBe(7);
      const none = await h.api<{ removed: number }>("POST", "/capture/rules/apply", {});
      expect(none.body).toEqual({ removed: 0 });
      expect(stored()).toHaveLength(7);
      await setCapture({ denyHosts: ["blocked"], denyCategories: ["social"], skipAppKinds: ["chat"], denyApps: ["sap"] });
      const r = await h.api<{ removed: number }>("POST", "/capture/rules/apply", {});
      expect(r.body).toEqual({ removed: 5 });
      expect(stored().map((e) => e.tool)).toEqual(["app:spreadsheet", "fine.example"]);
      // The cached snapshot is refreshed: status and rules agree with the file straight away.
      expect(((await h.api<CaptureStatus>("GET", "/capture/status")).body).events).toBe(2);
      const rules = (await h.api<CaptureRulesResponse>("GET", "/capture/rules")).body;
      expect(rules.refusedEvents).toBe(0);
      expect(rules.seen.map((s) => s.tool).sort()).toEqual(["app:spreadsheet", "fine.example"]);
      expect((await h.api<{ removed: number }>("POST", "/capture/rules/apply", {})).body).toEqual({ removed: 0 });
    });

    it("applies an exact one-character program block without removing longer names", async () => {
      await setCapture({ enabled: true, appDetail: "program" });
      writeStored(["app:x", "app:excel", "app:xx"]);
      await setCapture({ enabled: true, appDetail: "program", denyApps: ["x"] });
      const rules = (await h.api<CaptureRulesResponse>("GET", "/capture/rules")).body;
      expect(rules.refusedEvents).toBe(1);
      expect((await h.api<{ removed: number }>("POST", "/capture/rules/apply", {})).body).toEqual({ removed: 1 });
      expect(stored().map((event) => event.tool)).toEqual(["app:excel", "app:xx"]);
    });

    it("apply never removes events for the built-in list being lifted (nothing to lift) and only-mode removes the unlisted", async () => {
      await setCapture({ enabled: true, siteMode: "only", allowHosts: ["work"] });
      writeStored(["work.example", "other.example", "app:chat"]);
      expect((await h.api<{ removed: number }>("POST", "/capture/rules/apply", {})).body).toEqual({ removed: 1 });
      expect(stored().map((e) => e.tool)).toEqual(["work.example", "app:chat"]);
      await setCapture({ desktopApps: false });
      expect((await h.api<{ removed: number }>("POST", "/capture/rules/apply", {})).body).toEqual({ removed: 1 });
      expect(stored().map((e) => e.tool)).toEqual(["work.example"]);
    });
  });

  describe("ingest and import apply the same rules", () => {
    it("the same events are accepted or denied identically by both paths", async () => {
      await setCapture({ enabled: true, siteMode: "only", allowHosts: ["work", "localhost"], denyHosts: ["work-blocked"], denyCategories: ["social"], skipAppKinds: ["chat"], denyApps: ["sap"], appDetail: "program" });
      const secret = await mint();
      const tools = ["work.example", "work-blocked.example", "facebook.com", "other.example", "localhost:3000", "app:slack", "app:sap", "app:zzprog", "app:excel", "workbank.example"];
      const ing = (await (await ingest(secret, tools)).json()) as { accepted: number; dropped: Record<string, number> };
      const afterIngest = stored().map((e) => e.tool).sort();
      await h.api("DELETE", "/capture/events");
      const doc = { schema: "vault-studio/capture", version: 1, exportedAt: Date.now(), events: tools.map((t, i) => raw(t, { ts: Date.now() - 60_000 + i })) };
      const imp = await h.api<CaptureImportResult>("POST", "/capture/import", doc);
      const afterImport = (await h.api<CaptureExport>("GET", "/capture/export")).body.events.map((e) => e.tool).sort();
      expect(afterIngest).toEqual(["app:spreadsheet", "app:zzprog", "localhost:3000", "work.example"].sort());
      expect(afterImport).toEqual(afterIngest);
      expect(ing.accepted).toBe(4);
      expect(imp.body.accepted).toBe(4);
      expect(imp.body.dropped.denied).toBe(ing.dropped["denied"]);
      expect(ing.dropped["denied"]).toBe(6);
    });

    it("desktopApps false drops apps on both paths; capture-off still refuses ingest", async () => {
      await setCapture({ enabled: true, desktopApps: false });
      const secret = await mint();
      expect(((await (await ingest(secret, ["app:excel", "ok.example"])).json()) as { accepted: number }).accepted).toBe(1);
      const imp = await h.api<CaptureImportResult>("POST", "/capture/import", { schema: "vault-studio/capture", version: 1, exportedAt: Date.now(), events: [raw("app:excel", { ts: Date.now() - 9000 }), raw("ok2.example", { ts: Date.now() - 9000 })] });
      expect(imp.body).toMatchObject({ accepted: 1, dropped: { denied: 1 } });
    });
  });
});
