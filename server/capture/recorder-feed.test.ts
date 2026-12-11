/**
 * server/capture/recorder-feed.test.ts — the recorder feed fixes (2026-12-11).
 *
 * A diagnosis on a real install found the sensor installed where it could
 * never record, a dead feed reported as "patterns to review", every tool on
 * one company domain stored as the same site, ordinary tools skipped because
 * their names contained "sso" or "auth", one habit reported as three
 * candidates with inflated minutes, and a re-sent batch stored twice. Each
 * test below fails on the code before the fix.
 *
 *  - detailHosts: the full host and page words kept for the sites listed;
 *    ids, emails, profiles and code-host owners still removed; nothing
 *    changes for anyone who lists nothing.
 *  - the built-in skip list matches its sign-in words on a name boundary,
 *    still skips every sign-in host it was listed for, and the browser
 *    sensor carries the identical table.
 *  - the miner counts a routine without overlap, folds its rotations into
 *    one candidate (carrying the old ids), and drops the loop it duplicates.
 *  - the intake refuses an event it already stored, and stamps the install
 *    that delivered; an import stamps nothing.
 *  - install links: the sensor for a browser that is not signed in, with
 *    its own short-lived code, a status the page polls, and nothing else.
 *  - the desktop gate admits install-link GETs from an extension Origin and
 *    nothing more; the default-browser opener takes only an install link.
 */
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import vm from "node:vm";
import type { Server } from "node:http";
import type { AddressInfo } from "node:net";
import { fileURLToPath } from "node:url";
import { createApp } from "../index.js";
import { studioPaths } from "../config.js";
import { ConfigSchema, type CaptureCandidate, type CaptureEvent, type CaptureStatus } from "../../shared/types.js";
import { BUILT_IN_DENY_BOUNDARY, BUILT_IN_DENY_HOSTS, isBuiltInDenied, isDetailHost, sanitizeEvent, sanitizeRoute } from "./sanitize.js";
import { candidateId, mineCandidates, mineEarlySignals } from "./miner.js";
import { INSTALL_LINK_MAX_FETCHES, INSTALL_LINK_TTL_MS, InstallLinks, browserInfo } from "./install-links.js";
import { defaultBrowserArgv, desktopRequestAllowed } from "../desktop.js";
import { recorderCard } from "../command-centre.js";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..");
const SCRIPT_FILE = path.join(ROOT, "userscripts", "vault-capture.user.js");
const NOW = Date.UTC(2026, 11, 11, 4);
const rules = (detailHosts: string[] = []) => ({ enabled: true, siteMode: "all" as const, allowHosts: [], denyHosts: [], denyCategories: [], desktopApps: true, appDetail: "kind" as const, skipAppKinds: [], denyApps: [], detailHosts });
const opts = (detailHosts: string[] = []) => ({ now: NOW, retentionDays: 30, denyHosts: [] as string[], rules: rules(detailHosts) });
const stored = (tool: string, route: string, detailHosts: string[] = []) => {
  const r = sanitizeEvent({ ts: NOW, tool, route, action: "pageview", session: "s_t" }, opts(detailHosts));
  return "event" in r ? `${r.event.tool} ${r.event.route}` : `dropped:${r.drop}`;
};

describe("detailHosts: sites whose page names are kept", () => {
  const work = [".example.com", "example.net"];

  it("keeps the full host and page words for a listed site; four work tools stay four", () => {
    expect(stored("timesheets.example.com", "/reports/shiftRollup?site=north", work)).toBe("timesheets.example.com /reports/shiftrollup");
    expect(stored("queue-east.example.com", "/Team7/OutboundQueue?view=chart", work)).toBe("queue-east.example.com /{id}/outboundqueue");
    expect(stored("console.ops.example.net", "/site/North7/batch-review", work)).toBe("console.ops.example.net /site/{id}/batch-review");
    expect(stored("flow-board.apps.example.net", "/outbound/summary", work)).toBe("flow-board.apps.example.net /outbound/summary");
    const tools = new Set(["timesheets.example.com", "queue-east.example.com", "console.ops.example.net", "flow-board.apps.example.net"].map((h) => stored(h, "/", work).split(" ")[0]));
    expect(tools.size).toBe(4);
  });

  it("control: with no list (the default) the same addresses collapse as before", () => {
    expect(stored("timesheets.example.com", "/reports/shiftRollup")).toBe("example.com /reports/{slug}");
    expect(stored("queue-east.example.com", "/Team7/OutboundQueue")).toBe("example.com /{id}/{slug}");
    expect(stored("console.ops.example.net", "/site/North7/batch-review")).toBe("example.net /{slug}/{id}/{slug}");
  });

  it("still removes ids, emails, numbers, query strings, profile names and code-host owners on a listed site", () => {
    const list = ["example.com", "github.com"];
    expect(stored("tools.example.com", "/orders/123/edit?q=secret", list)).toBe("tools.example.com /orders/{id}/edit");
    expect(stored("tools.example.com", "/share/jane.doe%40example.com/view", list)).toBe("tools.example.com /share/{email}/view");
    expect(stored("tools.example.com", "/people/jane-doe/reports", list)).toBe("tools.example.com /people/{slug}");
    expect(stored("tools.example.com", "/@jane/posts", list)).toBe("tools.example.com /{slug}");
    expect(stored("github.com", "/some-owner/some-repo/pulls", list)).toBe("github.com /{slug}/{slug}/pulls");
    // A word with a dot (a file or a first.last name) or over 40 letters is still a {slug}.
    expect(stored("tools.example.com", `/files/report.final/${"a".repeat(41)}`, list)).toBe("tools.example.com /files/{slug}/{id}");
    expect(sanitizeRoute("/x/9a/y@z/b", "tools.example.com", true)).toBe("/x/{id}/{email}/b");
  });

  it("matches the host and its subdomains, or with a leading dot only the subdomains, never a look-alike", () => {
    expect(isDetailHost("example.com", ["example.com"])).toBe(true);
    expect(isDetailHost("a.b.example.com:8443", ["example.com"])).toBe(true);
    expect(isDetailHost("badexample.com", ["example.com"])).toBe(false);
    expect(isDetailHost("example.com", [".example.com"])).toBe(false);
    expect(isDetailHost("shop.example.com", [".example.com"])).toBe(true);
    expect(isDetailHost("example.com", [])).toBe(false);
    expect(isDetailHost("example.com", undefined)).toBe(false);
    // The retail site stays reduced when only the subdomains are listed: no product name is kept.
    expect(stored("www.example.com", "/Some-Product-Name/dp/B0ABC12345", work)).toBe("example.com /{slug}/{slug}/{id}");
  });

  it("a denied host is still dropped, whatever the list says", () => {
    expect(stored("login.example.com", "/", ["example.com"])).toBe("dropped:denied");
    expect(stored("mybank.example.com", "/", ["example.com"])).toBe("dropped:denied");
  });
});

describe("built-in skip list: sign-in words on a name boundary", () => {
  it("records ordinary tools that merely contain the letters (fails on a plain substring match)", () => {
    for (const host of ["associate-portal.example.com", "professor-hub.example.edu", "author-tools.example.com", "governance.example.com", "timekeeper.example.com", "designing.example.com", "catalogue.example.com"]) {
      expect([host, isBuiltInDenied(host)]).toEqual([host, false]);
    }
  });

  it("still skips every sign-in, government and password-manager host the words were listed for", () => {
    for (const host of [
      "login.microsoftonline.com", "secure-login.example.com", "logon.example.com", "signin.example.com", "my-sign-in.example.com",
      "corp-auth.example.com", "auth0.com", "oauth.example.org", "authenticator.example.com", "authorization.example.net", "secureauth.example.com",
      "sso.example.com", "idp-sso.example.com", "corpsso.example.com", "sso2.example.com",
      "gov.uk", "service.gov.uk", "my.gov.au", "mygov.au", "govt.nz",
      "keeper.io", "keepersecurity.com", "accounts.google.com", "online.mybank.example", "paypal.com", "my.health.example", "medicare.gov",
    ]) {
      expect([host, isBuiltInDenied(host)]).toEqual([host, true]);
    }
  });

  it("the browser sensor carries the identical list and boundary table", () => {
    const src = fs.readFileSync(SCRIPT_FILE, "utf8");
    const hosts = vm.runInNewContext(`(${/const DENY_HOSTS = (\[[\s\S]*?\]);/.exec(src)![1]})`) as string[];
    const boundary = vm.runInNewContext(`(${/const DENY_BOUNDARY = (\{[\s\S]*?\});/.exec(src)![1]})`) as Record<string, string>;
    expect(hosts).toEqual([...BUILT_IN_DENY_HOSTS]);
    expect(boundary).toEqual({ ...BUILT_IN_DENY_BOUNDARY });
  });
});

/** One session of strict A,B,A,B... alternation, `n` page views 20 s apart. */
function pingPong(session: string, start: number, n: number): CaptureEvent[] {
  return Array.from({ length: n }, (_, i) => ({ ts: start + i * 20_000, tool: i % 2 === 0 ? "site-a.example" : "site-b.example", route: "/list", action: "pageview" as const, control: null, dwellMs: null, session }));
}

describe("miner: one habit, one candidate, honest minutes", () => {
  // 3 days x 4 sessions x 20 page views: 26.7 minutes a day really spent.
  const events: CaptureEvent[] = [];
  for (let d = 0; d < 3; d++) for (let s = 0; s < 4; s++) events.push(...pingPong(`s_d${d}s${s}`, NOW - (3 - d) * 86_400_000 + s * 7_200_000, 20));

  it("reports the routine once, as a sequence, and not again as a loop", () => {
    const c = mineCandidates(events);
    expect(c.filter((x) => x.kind === "sequence")).toHaveLength(1);
    expect(c.filter((x) => x.kind === "loop")).toHaveLength(0);
  });

  it("counts runs without overlap, so the minutes stay within the time really spent (was 179 for 26.7)", () => {
    const c = mineCandidates(events);
    const seq = c.find((x) => x.kind === "sequence")!;
    expect(seq.minutesPerDay).toBeLessThanOrEqual(27);
    const total = c.reduce((a, x) => a + x.minutesPerDay, 0);
    expect(total).toBeLessThan(60);
  });

  it("gives the routine the same id whichever step it was read from, and lists the old ids as aliases", () => {
    const seq = mineCandidates(events).find((x) => x.kind === "sequence")!;
    const a = "site-a.example /list pageview";
    const b = "site-b.example /list pageview";
    const ab = [a, b, a, b, a, b, a, b].join(">>");
    const ba = [b, a, b, a, b, a, b, a].join(">>");
    expect(seq.id).toBe(candidateId("sequence", `${[a, b].sort().join(">>")}>>x8`));
    expect([...(seq.aliases ?? [])].sort()).toEqual([candidateId("sequence", ab), candidateId("sequence", ba)].sort());
    // Starting every session on the other site gives the same id.
    const flipped = events.map((e) => ({ ...e, tool: e.tool === "site-a.example" ? "site-b.example" : "site-a.example" }));
    expect(mineCandidates(flipped).find((x) => x.kind === "sequence")!.id).toBe(seq.id);
  });

  it("an odd-length ping-pong read both ways (A,B,A and B,A,B) is one candidate too", () => {
    const short: CaptureEvent[] = [];
    for (let d = 0; d < 3; d++) {
      for (let s = 0; s < 12; s++) {
        const first = s % 2 === 0 ? "site-a.example" : "site-b.example";
        const second = first === "site-a.example" ? "site-b.example" : "site-a.example";
        const t0 = NOW - (3 - d) * 86_400_000 + s * 3_600_000;
        [first, second, first].forEach((tool, i) => short.push({ ts: t0 + i * 20_000, tool, route: "/list", action: "pageview", control: null, dwellMs: null, session: `s_o${d}x${s}` }));
      }
    }
    const seqs = mineCandidates(short).filter((x) => x.kind === "sequence");
    expect(seqs).toHaveLength(1);
    expect(seqs[0]!.steps).toHaveLength(3);
    expect(seqs[0]!.aliases).toHaveLength(2);
  });

  it("an early signal never repeats a reported routine, a rotation of it or its loop", () => {
    const reported = mineCandidates(events);
    const early = mineEarlySignals(events, reported);
    for (const e of early) {
      expect(e.kind === "loop" && e.key === "site-a.example <-> site-b.example").toBe(false);
      if (e.kind === "sequence") expect(e.steps.every((s) => s.startsWith("site-"))).toBe(false);
    }
  });
});

// ---------------------------------------------------------------------------
// Over HTTP: intake de-duplication, delivery stamps, install links.
// ---------------------------------------------------------------------------
let dir: string;
let server: Server;
let base: string;
let token: string;

async function boot(detailHosts: string[] = []): Promise<void> {
  dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "vs-feed-")));
  const home = path.join(dir, "home");
  fs.mkdirSync(home);
  const config = ConfigSchema.parse({ providers: { mock: { type: "mock" } }, defaultProvider: "mock", workspaceRoots: [dir], capture: { enabled: true, detailHosts } });
  const ctx = createApp({ config, paths: studioPaths(home), kiroAgentsDir: null, log: () => undefined, historyHome: dir });
  token = ctx.token;
  await new Promise<void>((r) => { server = ctx.app.listen(0, "127.0.0.1", () => r()); });
  const port = (server.address() as AddressInfo).port;
  config.port = port;
  base = `http://127.0.0.1:${port}`;
}
afterEach(async () => {
  if (server) await new Promise<void>((r) => server.close(() => r()));
  if (dir) fs.rmSync(dir, { recursive: true, force: true });
});
// No Origin header: like capture.test.ts, a same-machine API caller (the test
// server's random port is not in the allowed-origin list built at start-up).
const ui = (method: string, p: string, body?: unknown) =>
  fetch(base + p, { method, headers: { "x-vault-token": token, "content-type": "application/json" }, ...(body !== undefined ? { body: JSON.stringify(body) } : {}) });
const mint = async (label?: string): Promise<{ id: string; secret: string }> => (await (await ui("POST", "/api/capture/installs", label ? { label } : {})).json()) as { id: string; secret: string };
const ingest = (secret: string, events: unknown[]) => fetch(`${base}/api/capture/events`, { method: "POST", headers: { authorization: `Bearer ${secret}`, "content-type": "application/json", origin: "moz-extension://x" }, body: JSON.stringify({ events }) });
const status = async (): Promise<CaptureStatus> => (await (await ui("GET", "/api/capture/status")).json()) as CaptureStatus;
const batch = (n: number, tool = "tools.example.com") => Array.from({ length: n }, (_, i) => ({ ts: Date.now() - 60_000 + i, tool, route: "/orders", action: "pageview", session: "s_feed" }));

describe("intake: a batch sent twice is stored once; delivery is stamped per install", () => {
  beforeEach(async () => { await boot(); });

  it("refuses the events it already holds, and inside one batch, as duplicates", async () => {
    const { secret } = await mint();
    const events = batch(5);
    expect(await (await ingest(secret, events)).json()).toMatchObject({ accepted: 5, dropped: { duplicate: 0 } });
    // The reply was lost; the sensor sends the same batch again, plus one new event.
    const again = await (await ingest(secret, [...events, { ...events[0]!, ts: events[0]!.ts + 999 }])).json();
    expect(again).toMatchObject({ accepted: 1, dropped: { duplicate: 5 } });
    // The same event twice in one batch: kept once.
    const one = { ...events[0]!, ts: events[0]!.ts + 1999 };
    expect(await (await ingest(secret, [one, one])).json()).toMatchObject({ accepted: 1, dropped: { duplicate: 1 } });
    expect((await status()).events).toBe(7);
  });

  it("stamps lastEventAt on the install that delivered; an import and a silent install stamp nothing", async () => {
    const quiet = await mint("Chrome on Windows");
    const busy = await mint("Firefox on Windows");
    let s = await status();
    expect(s.lastReceivedAt).toBeNull();
    // An import is the user's own action: it is not a sensor delivering.
    expect((await ui("POST", "/api/capture/import", { schema: "vault-studio/capture", version: 1, events: batch(3, "import.example.com") })).status).toBe(200);
    s = await status();
    expect(s.events).toBe(3);
    expect(s.lastReceivedAt).toBeNull();
    expect((await ingest(busy.secret, batch(2))).status).toBe(200);
    s = await status();
    const byId = new Map(s.installs.map((i) => [i.id, i]));
    expect(byId.get(busy.id)!.lastEventAt).toEqual(expect.any(Number));
    expect(byId.get(busy.id)!.label).toBe("Firefox on Windows");
    expect(byId.get(quiet.id)!.lastEventAt).toBeNull();
    expect(s.lastReceivedAt).toBe(byId.get(busy.id)!.lastEventAt);
    expect(s.desktopApp).toBe(false);
  });

  it("after Delete stored events the same batch is accepted again", async () => {
    const { secret } = await mint();
    const events = batch(2);
    await ingest(secret, events);
    expect((await ui("DELETE", "/api/capture/events")).status).toBe(200);
    expect(await (await ingest(secret, events)).json()).toMatchObject({ accepted: 2 });
  });
});

describe("intake with detailHosts", () => {
  beforeEach(async () => { await boot([".example.com"]); });

  it("stores the listed site under its full name with its page words, and the policy tells the sensor", async () => {
    const { secret } = await mint();
    await ingest(secret, [{ ts: Date.now(), tool: "reports.example.com", route: "/team/{id}/weekly-summary", action: "pageview", session: "s_d" }]);
    const exp = (await (await ui("GET", "/api/capture/export")).json()) as { events: CaptureEvent[] };
    expect(exp.events.map((e) => `${e.tool} ${e.route}`)).toEqual(["reports.example.com /team/{id}/weekly-summary"]);
    const pol = (await (await fetch(`${base}/api/capture/policy`, { headers: { authorization: `Bearer ${secret}` } })).json()) as { detailHosts: string[] };
    expect(pol.detailHosts).toEqual([".example.com"]);
  });
});

describe("install links: the sensor for a browser that is not signed in", () => {
  beforeEach(async () => { await boot(); });
  const UA_FIREFOX = "Mozilla/5.0 (Windows NT 10.0; Win64; x64; rv:128.0) Gecko/20100101 Firefox/128.0";

  it("only a signed-in user can make a link", async () => {
    expect((await fetch(`${base}/api/capture/install-links`, { method: "POST" })).status).toBe(401);
    const r = await ui("POST", "/api/capture/install-links", {});
    expect(r.status).toBe(201);
    const link = (await r.json()) as { url: string; expiresAt: number; opened: boolean };
    expect(link.url).toMatch(/^http:\/\/127\.0\.0\.1:\d+\/api\/capture\/install\/[A-Za-z0-9_-]{32}$/);
    expect(link.opened).toBe(false);
    expect(link.expiresAt - Date.now()).toBeGreaterThan(INSTALL_LINK_TTL_MS - 60_000);
  });

  it("the page needs no sign-in, names the browser, and carries a strict CSP; an unknown code is a 404", async () => {
    const { url } = (await (await ui("POST", "/api/capture/install-links", {})).json()) as { url: string };
    const page = await fetch(url, { headers: { "user-agent": UA_FIREFOX } });
    expect(page.status).toBe(200);
    expect(page.headers.get("content-security-policy")).toMatch(/default-src 'none'.*frame-ancestors 'none'/);
    expect(page.headers.get("cache-control")).toBe("no-store");
    const html = await page.text();
    expect(html).toContain("Install Vault Capture in Firefox");
    expect(html).toContain(`${new URL(url).pathname}/vault-capture.user.js`);
    expect(html).not.toMatch(/__VS_|Bearer /);
    expect((await fetch(`${base}/api/capture/install/${"a".repeat(32)}`)).status).toBe(404);
    expect((await fetch(`${base}/api/capture/install/short`)).status).toBe(404);
  });

  it("the script carries a working secret, as text/plain, the same install on every fetch, and a status the page polls", async () => {
    const { url } = (await (await ui("POST", "/api/capture/install-links", {})).json()) as { url: string };
    const state = async () => ((await (await fetch(`${url}/status`)).json()) as { state: string }).state;
    expect(await state()).toBe("waiting");
    expect((await status()).installs).toHaveLength(0);
    const first = await fetch(`${url}/vault-capture.user.js`, { headers: { "user-agent": UA_FIREFOX } });
    expect(first.status).toBe(200);
    expect(first.headers.get("content-type")).toMatch(/^text\/plain/);
    expect(first.headers.get("x-content-type-options")).toBe("nosniff");
    const text = await first.text();
    const secret = /CAPTURE_SECRET = "([^"]+)"/.exec(text)![1]!;
    expect(secret).not.toContain("__VS_");
    expect(text).toContain(`INGEST_URL = "${base}/api/capture/events"`);
    // A manager fetches more than once while installing: the same install every time.
    const second = await (await fetch(`${url}/vault-capture.user.js`)).text();
    expect(/CAPTURE_SECRET = "([^"]+)"/.exec(second)![1]).toBe(secret);
    const installs = (await status()).installs;
    expect(installs).toHaveLength(1);
    expect(installs[0]!.label).toBe("Firefox on Windows");
    expect(await state()).toBe("downloaded");
    // The sensor turns on: it reads the rules, then delivers.
    expect((await fetch(`${base}/api/capture/policy`, { headers: { authorization: `Bearer ${secret}` } })).status).toBe(200);
    expect(await state()).toBe("connected");
    expect((await ingest(secret, batch(1))).status).toBe(200);
    expect(await state()).toBe("receiving");
    // The link is not a sign-in: the rest of the API still refuses it.
    expect((await fetch(`${base}/api/capture/status`, { headers: { authorization: `Bearer ${secret}` } })).status).toBe(401);
    // Revoked in Studio: the page says so.
    expect((await ui("DELETE", `/api/capture/installs/${installs[0]!.id}`)).status).toBe(200);
    expect(await state()).toBe("revoked");
  });

  it("a link is used up after its fetch budget", async () => {
    const { url } = (await (await ui("POST", "/api/capture/install-links", {})).json()) as { url: string };
    for (let i = 0; i < INSTALL_LINK_MAX_FETCHES; i++) expect((await fetch(`${url}/vault-capture.user.js`)).status).toBe(200);
    expect((await fetch(`${url}/vault-capture.user.js`)).status).toBe(410);
  });
});

describe("InstallLinks (clock injected)", () => {
  it("a link stops working after an hour, and past the cap the oldest one stops first", () => {
    let t = 1_000_000;
    const links = new InstallLinks(() => t);
    const a = links.create();
    let minted = 0;
    const mintFn = () => ({ id: `ci_${String(++minted).padStart(12, "0")}`, secret: "s" });
    expect(links.fetchScript(a.code, mintFn)).toMatchObject({ id: "ci_000000000001" });
    t += INSTALL_LINK_TTL_MS + 1;
    expect(links.fetchScript(a.code, mintFn)).toBeUndefined();
    expect(links.state(a.code, () => undefined)).toBe("expired");
    const codes = Array.from({ length: 21 }, () => links.create().code);
    expect(links.expiresAt(codes[0]!)).toBeUndefined();
    expect(links.expiresAt(codes[20]!)).toEqual(expect.any(Number));
  });

  it("names browsers from their User-Agent for the page and the install label", () => {
    expect(browserInfo("Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36 Edg/131.0.0.0")).toMatchObject({ name: "Edge", family: "chromium", label: "Edge on Windows" });
    expect(browserInfo("Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36")).toMatchObject({ name: "Chrome", family: "chromium" });
    expect(browserInfo("Mozilla/5.0 (Macintosh; Intel Mac OS X 14_6) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.1 Safari/605.1.15")).toMatchObject({ name: "Safari", family: "safari", label: "Safari on macOS" });
    expect(browserInfo("Mozilla/5.0 (X11; Linux x86_64; rv:128.0) Gecko/20100101 Firefox/128.0")).toMatchObject({ name: "Firefox", label: "Firefox on Linux" });
    expect(browserInfo(undefined)).toMatchObject({ name: "Browser", family: "other" });
  });
});

describe("desktop gate and default-browser opener", () => {
  const P = 5480;
  const H = `127.0.0.1:${P}`;
  it("admits install-link GETs from an extension Origin; refuses other methods, other routes and other hosts", () => {
    expect(desktopRequestAllowed(H, "moz-extension://abc", P, "GET", "/api/capture/install/abcd/vault-capture.user.js")).toBe(true);
    expect(desktopRequestAllowed(H, "moz-extension://abc", P, "POST", "/api/capture/install/abcd")).toBe(false);
    expect(desktopRequestAllowed(H, "https://evil.example", P, "GET", "/api/capture/status")).toBe(false);
    expect(desktopRequestAllowed("evil.example:5480", "moz-extension://abc", P, "GET", "/api/capture/install/abcd")).toBe(false);
    // Unchanged: the two sensor routes and Studio's own origin.
    expect(desktopRequestAllowed(H, "moz-extension://abc", P, "POST", "/api/capture/events")).toBe(true);
    expect(desktopRequestAllowed(H, `http://${H}`, P, "POST", "/api/anything")).toBe(true);
  });

  it("opens only an install link on this server's own port", () => {
    const code = "A".repeat(32);
    expect(defaultBrowserArgv(`http://127.0.0.1:${P}/api/capture/install/${code}`, P, "win32")).toEqual([expect.stringMatching(/explorer\.exe$/i), `http://127.0.0.1:${P}/api/capture/install/${code}`]);
    expect(defaultBrowserArgv(`http://127.0.0.1:${P}/api/capture/install/${code}`, P, "darwin")).toEqual(["open", `http://127.0.0.1:${P}/api/capture/install/${code}`]);
    for (const bad of [
      `http://127.0.0.1:${P + 1}/api/capture/install/${code}`,
      `http://localhost:${P}/api/capture/install/${code}`,
      `https://127.0.0.1:${P}/api/capture/install/${code}`,
      `http://127.0.0.1:${P}/api/capture/status`,
      `http://127.0.0.1:${P}/api/capture/install/${code}?x=1`,
      `http://127.0.0.1:${P}/api/capture/install/${code}/../../status`,
      `file:///C:/Windows/System32/calc.exe`,
      "not a url",
    ]) expect([bad, defaultBrowserArgv(bad, P, "win32")]).toEqual([bad, null]);
  });
});

describe("Command Centre card: a dead feed is said first", () => {
  const cand: CaptureCandidate["status"] = "new";
  const card = { enabled: true, events: 49_652, sensors: 2, newestTs: NOW - 7 * 86_400_000, candidates: [{ title: "Automate a routine", minutesPerDay: 54, status: cand }] };
  it("no sensor has ever sent: says so even with patterns waiting (was '1 pattern to review')", () => {
    const c = recorderCard({ ...card, lastReceivedAt: null }, NOW);
    expect(c.status).toBe("No sensor has sent anything yet");
    expect(c.detail).toMatch(/older or imported events/);
    expect(c.tone).toBe("warn");
  });
  it("a sensor went quiet a week ago: 'Nothing received since' that day", () => {
    const c = recorderCard({ ...card, lastReceivedAt: NOW - 7 * 86_400_000 }, NOW);
    expect(c.status).toMatch(/^Nothing received since \d{1,2} [A-Z][a-z]{2,3} 2026$/);
  });
  it("control: a sensor that sent today still reports the patterns", () => {
    expect(recorderCard({ ...card, lastReceivedAt: NOW - 60_000 }, NOW).status).toBe("1 pattern to review");
    // An older caller that does not report deliveries keeps the old behaviour.
    expect(recorderCard(card, NOW).status).toBe("1 pattern to review");
  });
});
