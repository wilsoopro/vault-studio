/**
 * server/capture/sensor-rules.test.ts — the two sensors honour the recording
 * rules (policy) on their own, before the server ever sees an event:
 *  - the browser userscript (run in a node:vm with a stub DOM and stub GM_*):
 *    policy fetch + cache, at most one attempt per 5 minutes even when it
 *    fails, grey dot / menu head, "Never record this site", and queued events
 *    from a now-refused host are never sent;
 *  - the desktop sensor (real Python, standard library mocks, no Windows):
 *    loopback-only and no redirects for the secret, a rule change drops the
 *    focused program, nothing is sent while recording is off.
 * The server still enforces everything again; these are the courtesy layer.
 */
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import vm from "node:vm";
import { describe, expect, it } from "vitest";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, "..", "..");
const SCRIPT = fs
  .readFileSync(path.join(ROOT, "userscripts", "vault-capture.user.js"), "utf8")
  .replace("__VS_INGEST_URL__", "http://127.0.0.1:9/api/capture/events")
  .replace("__VS_CAPTURE_SECRET__", "secret-x");
const MIN = 60 * 1000;

interface Node {
  tag: string;
  attrs: Record<string, string>;
  style: { background?: string };
  children: Node[];
  textContent: string;
  listeners: Record<string, Array<(e: unknown) => void>>;
  setAttribute(k: string, v: string): void;
  getAttribute(k: string): string | undefined;
  appendChild(n: Node): Node;
  addEventListener(t: string, f: (e: unknown) => void): void;
  remove(): void;
  focus(): void;
}

type Responder = (o: { method: string; url: string; data?: string; onload: (r: { status: number; responseText: string }) => void; onerror: () => void }) => void;

/** One page load of the userscript. `store` is the shared GM storage. */
function load(opts: { host: string; store: Record<string, unknown>; now: number; responder?: Responder }) {
  const reqs: Array<{ method: string; url: string; body: any }> = [];
  const registry = new Map<string, Node>();
  const timers: Array<() => void> = [];
  const mk = (tag: string): Node => {
    const n: Node = {
      tag, attrs: {}, style: {}, children: [], textContent: "", listeners: {},
      setAttribute(k, v) { n.attrs[k] = v; },
      getAttribute(k) { return n.attrs[k]; },
      appendChild(c) { n.children.push(c); if (c.attrs.id) registry.set(c.attrs.id, c); return c; },
      addEventListener(t, f) { (n.listeners[t] ||= []).push(f); },
      remove() { if (n.attrs.id) registry.delete(n.attrs.id); },
      focus() {},
    };
    return n;
  };
  const docEl = mk("html");
  const alerts: string[] = [];
  const ctx: Record<string, unknown> = {
    location: { host: opts.host, href: `http://${opts.host}/page` },
    document: {
      hidden: false, addEventListener() {}, getElementById: (id: string) => registry.get(id) ?? null,
      createElement: (t: string) => mk(t), documentElement: docEl,
    },
    window: { addEventListener() {} },
    history: { pushState() {}, replaceState() {} },
    GM_getValue: (k: string, d: unknown) => (k in opts.store ? opts.store[k] : d),
    GM_setValue: (k: string, v: unknown) => { opts.store[k] = JSON.parse(JSON.stringify(v)); },
    GM_xmlhttpRequest: (o: any) => {
      reqs.push({ method: o.method, url: o.url, body: o.data ? JSON.parse(o.data) : null });
      (opts.responder ?? (() => {}))(o);
    },
    setTimeout: (f: () => void) => { timers.push(f); return timers.length; },
    clearTimeout() {}, setInterval() { return 0; },
    Date: { now: () => opts.now }, URL, Math, JSON, Array, alert: (m: string) => alerts.push(m), console,
  };
  vm.runInNewContext(SCRIPT, ctx);
  const dot = () => registry.get("vs-cap-dot");
  const color = () => dot()?.style.background ?? /background:(#[0-9a-f]+)/.exec(dot()?.attrs.style ?? "")?.[1];
  const openMenu = () => { dot()!.listeners.click![0]!({ isTrusted: true, stopPropagation() {} }); return registry.get("vs-cap-menu")!; };
  return { reqs, timers, dot, color, openMenu, alerts, posts: () => reqs.filter((r) => r.method === "POST") };
}

const ok = (p: unknown): Responder => (o) => { if (o.method === "GET") o.onload({ status: 200, responseText: JSON.stringify(p) }); };
const down: Responder = (o) => { if (o.method === "GET") o.onerror(); };
const T0 = 1_800_000_000_000;
const ev = (tool: string) => ({ ts: T0, tool, route: "/", action: "pageview", session: "s_1" });

describe("userscript policy (browser sensor)", () => {
  it("is version 1.3.0 and reads the policy URL next to the ingest URL", () => {
    expect(SCRIPT).toMatch(/@version\s+1\.3\.0/);
    const s: Record<string, unknown> = { vs_consent: true };
    const p = load({ host: "example.com", store: s, now: T0, responder: ok({ enabled: true, siteMode: "all", deny: [] }) });
    const get = p.reqs.find((r) => r.method === "GET")!;
    expect(get.url).toBe("http://127.0.0.1:9/api/capture/policy");
  });

  it("a denied host records nothing, shows a grey dot and the 'not recorded' menu head", () => {
    const s: Record<string, unknown> = { vs_consent: true };
    const p = load({ host: "news.example.org", store: s, now: T0, responder: ok({ enabled: true, siteMode: "all", deny: ["news.example"] }) });
    p.timers.forEach((t) => t());
    expect(p.posts()).toHaveLength(0);
    expect(s.vs_queue ?? []).toEqual([]);
    expect(p.color()).toBe("#6b7280");
    expect(p.openMenu().children[0]!.textContent).toBe("Not recorded on this site (your rules)");
  });

  it("siteMode only: a host outside allowHosts is not recorded, an allowed one is", () => {
    const pol = { enabled: true, siteMode: "only", allowHosts: ["good.example"], deny: [] };
    const a = load({ host: "other.example", store: { vs_consent: true }, now: T0, responder: ok(pol) });
    a.timers.forEach((t) => t());
    expect(a.posts()).toHaveLength(0);
    const b = load({ host: "good.example", store: { vs_consent: true }, now: T0, responder: ok(pol) });
    expect(b.color()).toBe("#16a34a");
    b.timers.forEach((t) => t());
    expect(b.posts().length).toBeGreaterThan(0);
  });

  it("capture disabled in the policy sends nothing, even events queued earlier", () => {
    const s: Record<string, unknown> = { vs_consent: true, vs_queue: [ev("old.example")], vs_policy: { at: T0, policy: { enabled: false } } };
    const p = load({ host: "example.com", store: s, now: T0 + MIN });
    p.timers.forEach((t) => t());
    expect(p.posts()).toHaveLength(0);
  });

  it("queued events from a host the rules now refuse are deleted, never sent", () => {
    const s: Record<string, unknown> = {
      vs_consent: true, vs_queue: [ev("news.example.org"), ev("fine.example")],
      vs_policy: { at: T0, policy: { enabled: true, siteMode: "all", deny: ["news.example"] } },
    };
    const p = load({ host: "fine.example", store: s, now: T0 + MIN });
    const sent = p.posts().flatMap((r) => r.body.events.map((e: any) => e.tool));
    expect(sent).not.toContain("news.example.org");
    expect(sent).toContain("fine.example");
  });

  it("a fresh policy fetch that bans a queued host purges it before it leaves", () => {
    const s: Record<string, unknown> = { vs_consent: true, vs_queue: [ev("news.example.org")] };
    const p = load({ host: "fine.example", store: s, now: T0, responder: ok({ enabled: true, siteMode: "all", deny: ["news.example"] }) });
    const sent = p.posts().flatMap((r) => r.body.events.map((e: any) => e.tool));
    expect(sent).not.toContain("news.example.org");
  });

  it("asks at most once per 5 minutes, across pages, even when the request FAILS", () => {
    const s: Record<string, unknown> = { vs_consent: true };
    const gets = (p: ReturnType<typeof load>) => p.reqs.filter((r) => r.method === "GET").length;
    expect(gets(load({ host: "a.example", store: s, now: T0, responder: down }))).toBe(1);
    expect(gets(load({ host: "b.example", store: s, now: T0 + 2 * MIN, responder: down }))).toBe(0);
    expect(gets(load({ host: "c.example", store: s, now: T0 + 4 * MIN, responder: down }))).toBe(0);
    expect(gets(load({ host: "d.example", store: s, now: T0 + 6 * MIN, responder: down }))).toBe(1);
  });

  it("with no policy at all (Studio down) it falls back to the built-in list only", () => {
    const s: Record<string, unknown> = { vs_consent: true };
    const p = load({ host: "plain.example", store: s, now: T0, responder: down });
    expect(p.color()).toBe("#16a34a");
    p.timers.forEach((t) => t());
    expect(p.posts().length).toBeGreaterThan(0);
    const bank = load({ host: "mybank.example", store: { vs_consent: true }, now: T0, responder: down });
    expect(bank.reqs).toHaveLength(0);
  });

  it("'Never record this site' blocks at once, purges that host's queue, and tells the user to make it permanent", () => {
    const s: Record<string, unknown> = { vs_consent: true, vs_queue: [ev("plain.example"), ev("keep.example")], vs_policy: { at: T0, policy: { enabled: true, siteMode: "all", deny: [] } } };
    const p = load({ host: "plain.example", store: s, now: T0 + MIN });
    const menu = p.openMenu();
    const items = menu.children.map((c) => c.attrs["data-a"]);
    expect(items).toContain("never");
    const before = p.posts().length;
    menu.listeners.click![0]!({ isTrusted: true, target: { getAttribute: () => "never" } });
    expect(s.vs_local_deny).toEqual(["plain.example"]);
    expect(p.color()).toBe("#6b7280");
    expect(p.alerts.join(" ")).toMatch(/Studio/);
    expect((s.vs_queue as any[]).map((e) => e.tool)).not.toContain("plain.example");
    p.timers.forEach((t) => t());
    expect(p.posts().length).toBe(before);
    // a later page load on that host stays silent
    const again = load({ host: "plain.example", store: s, now: T0 + 2 * MIN });
    again.timers.forEach((t) => t());
    expect(again.posts().flatMap((r) => r.body.events.map((e: any) => e.tool))).not.toContain("plain.example");
    expect(again.color()).toBe("#6b7280");
  });

  it("asks nothing and sends nothing before consent (not asked, or declined)", () => {
    for (const consent of [null, false]) {
      const s: Record<string, unknown> = consent === null ? {} : { vs_consent: false };
      const p = load({ host: "plain.example", store: s, now: T0, responder: ok({ enabled: true }) });
      p.timers.forEach((t) => t());
      expect(p.reqs).toEqual([]);
    }
  });

  it("never POSTs the capture secret anywhere but the ingest address", () => {
    const p = load({ host: "plain.example", store: { vs_consent: true }, now: T0, responder: ok({ enabled: true }) });
    p.timers.forEach((t) => t());
    for (const r of p.reqs) expect(r.url.startsWith("http://127.0.0.1:9/api/capture/")).toBe(true);
  });
});

// ---------------------------------------------------------------------------
// Desktop sensor: real Python, stdlib mocks, no Windows needed.
// ---------------------------------------------------------------------------
function findPython(): string | null {
  for (const c of ["python3", "python"]) {
    const r = spawnSync(c, ["--version"], { encoding: "utf8" });
    if (r.status === 0 && /^Python 3/.test(`${r.stdout}${r.stderr}`)) return c;
  }
  return null;
}
const PY = findPython();
const SENSOR = path.join(ROOT, "sensors", "vault-desktop-sensor.py");

function py(body: string): any {
  const pre = `
import importlib.util, json, sys, types, threading, http.server, os
spec = importlib.util.spec_from_file_location("sensor", ${JSON.stringify(SENSOR)})
m = importlib.util.module_from_spec(spec); spec.loader.exec_module(m)
m.__dont_write_bytecode__ = True
`;
  const r = spawnSync(PY!, ["-B", "-"], { input: pre + body, encoding: "utf8", timeout: 60_000 });
  if (r.status !== 0) throw new Error(`python failed: ${r.stderr}\n${r.stdout}`);
  return JSON.parse(r.stdout.trim().split("\n").pop()!);
}

const RUN_HARNESS = (policyDocs: string, program: string, idleAfter = 100000, once = false) => `
clock = {"t": 1000.0}
posts = []   # (time, tools)
gets = []
docs = ${policyDocs}   # list of (from_second, doc)
class FakeRes:
    def __init__(self, data): self.data = data
    def __enter__(self): return self
    def __exit__(self, *a): return False
    def read(self, n=-1): return self.data
class FakeOpener:
    def open(self, req, timeout=0):
        if req.get_method() == "GET":
            gets.append(clock["t"] - 1000)
            cur = None
            for at, d in docs:
                if clock["t"] - 1000 >= at: cur = d
            return FakeRes(json.dumps(cur).encode())
        body = json.loads(req.data.decode())
        posts.append((clock["t"] - 1000, [e["tool"] for e in body["events"]]))
        return FakeRes(b"{}")
m.local_opener = lambda: FakeOpener()
m.INGEST_URL = "http://127.0.0.1:9/api/capture/events"
m.CAPTURE_SECRET = "secret-x"
m.os = types.SimpleNamespace(name="nt", path=os.path)
class Fake:
    def __init__(self): pass
    def idle_seconds(self): return 999.0 if clock["t"] - 1000 >= ${idleAfter} else 0.0
    def focused_program(self):
        s = clock["t"] - 1000
        return "notepad" if s < 290 else ${JSON.stringify(program)}
m.Windows = Fake
class T:
    def time(self): return clock["t"]
    def sleep(self, s):
        clock["t"] += s
        if clock["t"] - 1000 > 420: raise KeyboardInterrupt()
m.time = T()
m.say = lambda msg: None
code = m.run(${once ? "True" : "False"})
print(json.dumps({"code": code, "posts": posts, "gets": gets}))
`;

describe.skipIf(!PY)("desktop sensor policy (python)", () => {
  it("never sends the secret through a redirect (policy GET and event POST), loopback only", () => {
    const out = py(`
hits = {"b": 0}
class B(http.server.BaseHTTPRequestHandler):
    def do_GET(self): hits["b"] += 1; self.send_response(200); self.end_headers(); self.wfile.write(b"{}")
    do_POST = do_GET
    def log_message(self, *a): pass
b = http.server.HTTPServer(("127.0.0.1", 0), B)
class A(http.server.BaseHTTPRequestHandler):
    def _r(self):
        self.send_response(302); self.send_header("Location", "http://127.0.0.1:%d/x" % b.server_port); self.end_headers()
    do_GET = _r; do_POST = _r
    def log_message(self, *a): pass
a = http.server.HTTPServer(("127.0.0.1", 0), A)
for s in (a, b): threading.Thread(target=s.serve_forever, daemon=True).start()
base = "http://127.0.0.1:%d/api/capture" % a.server_port
doc = m.fetch_policy(m.policy_url(base + "/events"), "secret-x")
sender = m.Sender(base + "/events", "secret-x"); sender.add({"tool": "app:notepad"})
status = sender.flush()
refuses_remote = m.fetch_policy("http://example.com/api/capture/policy", "secret-x")
print(json.dumps({"doc": doc, "status": status, "bHits": hits["b"], "remote": refuses_remote}))
`);
    expect(out.doc).toBeNull();
    expect(out.status).toBe("busy");
    expect(out.bHits).toBe(0);
    expect(out.remote).toBeNull();
  });

  it("derives the policy URL and reads a policy over loopback with the secret", () => {
    const out = py(`
seen = {}
class A(http.server.BaseHTTPRequestHandler):
    def do_GET(self):
        seen["auth"] = self.headers.get("Authorization"); seen["path"] = self.path
        self.send_response(200); self.end_headers(); self.wfile.write(json.dumps({"desktopApps": False, "denyApps": ["Excel", "x"]}).encode())
    def log_message(self, *a): pass
a = http.server.HTTPServer(("127.0.0.1", 0), A)
threading.Thread(target=a.serve_forever, daemon=True).start()
doc = m.fetch_policy("http://127.0.0.1:%d/api/capture/policy" % a.server_port, "secret-x")
p = m.Policy(); changed = p.apply(doc)
print(json.dumps({"url": m.policy_url("http://127.0.0.1:1/api/capture/events"), "seen": seen, "changed": changed,
  "refuses": p.refuses("anything"), "deny": list(p.deny_apps)}))
`);
    expect(out.url).toBe("http://127.0.0.1:1/api/capture/policy");
    expect(out.seen).toEqual({ auth: "Bearer secret-x", path: "/api/capture/policy" });
    expect(out.changed).toBe(true);
    expect(out.refuses).toBe(true);
    expect(out.deny).toEqual(["excel", "x"]);
  });

  it("denyApps substring matching and defaults keep today's behaviour", () => {
    const out = py(`
p = m.Policy(); before = [p.refuses("excel"), p.refuses("other")]
p.apply({"denyApps": ["xcel"]})
print(json.dumps({"before": before, "after": [p.refuses("excel"), p.refuses("notepad")]}))
`);
    expect(out.before).toEqual([false, false]);
    expect(out.after).toEqual([true, false]);
  });

  it("one-character denyApps entries match only the exact program", () => {
    const out = py(`
p = m.Policy(); p.apply({"denyApps": ["x"]})
print(json.dumps([p.refuses("x"), p.refuses("excel"), p.refuses("xx")]))
`);
    expect(out).toEqual([true, false, false]);
  });

  it("a rule change drops the focused program: its visit is never recorded or sent", () => {
    const out = py(RUN_HARNESS(`[(0, {"desktopApps": True, "denyApps": []}), (300, {"desktopApps": True, "denyApps": ["excel"]})]`, "excel"));
    const tools = out.posts.flatMap((p: any) => p[1]);
    expect(tools).toContain("app:notepad");
    expect(tools).not.toContain("app:excel");
    expect(out.code).toBe(0);
  });

  it("control: the same run with no deny rule does send the program (the test can fail)", () => {
    const out = py(RUN_HARNESS(`[(0, {"desktopApps": True, "denyApps": []})]`, "excel"));
    expect(out.posts.flatMap((p: any) => p[1])).toContain("app:excel");
  });

  it("recording switched off: nothing is flushed afterwards, including queued events and Ctrl+C", () => {
    const out = py(RUN_HARNESS(`[(0, {"desktopApps": True, "denyApps": []}), (300, {"desktopApps": False, "denyApps": []})]`, "excel"));
    const late = out.posts.filter((p: any) => p[0] >= 300);
    expect(late).toEqual([]);
    expect(out.posts.flatMap((p: any) => p[1])).not.toContain("app:excel");
  });

  it("going idle then a rule change: the queued visit of a now-denied program is purged, not sent", () => {
    const out = py(RUN_HARNESS(`[(0, {"desktopApps": True}), (300, {"desktopApps": True, "denyApps": ["notepad"]})]`, "excel", 290));
    expect(out.posts.flatMap((p: any) => p[1])).not.toContain("app:notepad");
    const ctl = py(RUN_HARNESS(`[(0, {"desktopApps": True})]`, "excel", 290));
    expect(ctl.posts.flatMap((p: any) => p[1])).toContain("app:notepad");
  });

  it("--once never sends a skipped program (password manager) as 'other'", () => {
    const out = py(RUN_HARNESS(`[(0, {"desktopApps": True})]`, "keepass", 100000, true).replace('"notepad" if s < 290 else', '"keepass" if True else'));
    expect(out.posts).toEqual([]);
  });

  it("enabled false in the policy behaves the same", () => {
    const out = py(RUN_HARNESS(`[(0, {"desktopApps": True}), (300, {"enabled": False, "desktopApps": True})]`, "excel"));
    expect(out.posts.filter((p: any) => p[0] >= 300)).toEqual([]);
  });
});
