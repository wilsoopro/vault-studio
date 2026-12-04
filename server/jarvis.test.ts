/**
 * server/jarvis.test.ts — Edition 3 (B): JARVIS ported from the desktop
 * agent (javas.py). Covers the matcher port (all three passes, prefix_only,
 * requires_args), the plan splitter, actions validation (javas' messages),
 * dispatch per type (builtin / http / open_url / launch with the desktop
 * agent offline and online), the signing gate, the command log cap, and the
 * import route's path confinement (through the real Files deny list).
 */
import { describe, it, expect, afterEach } from "vitest";
import fs from "node:fs";
import http from "node:http";
import type { AddressInfo } from "node:net";
import os from "node:os";
import path from "node:path";
import {
  CONFIRM_TTL_MS,
  EXAMPLE_ACTIONS_FILE,
  LOG_FILE_MAX_BYTES,
  LOG_MEMORY,
  MUTATING_HTTP,
  createDesktopAgent,
  createJarvis,
  matchIntent,
  resolveOpenUrl,
  splitPlan,
  validateActions,
  type DesktopAgent,
  type DesktopReply,
  type JarvisIntent,
} from "./jarvis.js";
import { DATA_HOME_FILES } from "./builds/guard.js";
import { sensitivePaths } from "./providers/cli/kiro-agent.js";
import { startHarness, type Harness } from "./wave4-testing.js";

/** A javas-shaped intent map (generic targets; no internal URLs). */
const FIXTURE: JarvisIntent[] = [
  { name: "open-brief", phrases: ["open brief", "read brief", "show brief", "open morning brief", "show morning brief"], type: "open_url", url: "http://localhost:3033/morning-brief", say_ok: "Opening the morning brief." },
  { name: "open-slack", phrases: ["open slack", "open my slack"], type: "launch", command: ["slack"], say_ok: "Opening Slack." },
  { name: "refresh-credentials", phrases: ["refresh credentials", "refresh my credentials", "fix my credentials"], type: "http", method: "POST", path: "/api/slacker/credentials/refresh", confirm: true },
  { name: "start-shift", phrases: ["start my shift", "start shift"], type: "builtin", builtin: "start_shift", match_mode: "prefix_only", confirm: true },
  { name: "ask-kiro", phrases: ["kiro", "ask kiro", "hey kiro"], type: "builtin", builtin: "ask_kiro", requires_args: true },
  { name: "add-task", phrases: ["add task", "remind me to", "remind me"], type: "builtin", builtin: "add_task", requires_args: true, match_mode: "prefix_only" },
  { name: "build-next", phrases: ["build next", "start a build"], type: "http", method: "POST", path: "/api/pipeline/build-next", confirm: true },
  { name: "web-search", phrases: ["search for"], type: "open_url", url: "https://example.org/?q={args}", requires_args: true, match_mode: "prefix_only" },
  { name: "bad-link", phrases: ["open bad link"], type: "open_url", url: "javascript:alert(1)" },
  { name: "open-files", phrases: ["open files"], type: "builtin", builtin: "open_view", view: "files" },
  { name: "time", phrases: ["what time is it"], type: "builtin", builtin: "time" },
  { name: "plan", phrases: ["these are my actions", "do these"], type: "builtin", builtin: "plan", requires_args: true },
  { name: "help", phrases: ["help", "what can you do", "commands"], type: "builtin", builtin: "help" },
];

const m = (text: string) => {
  const r = matchIntent(FIXTURE, text);
  return { name: r.intent?.name ?? null, args: r.args };
};

describe("matchIntent (port of javas.py match_intent)", () => {
  it("pass 1: exact or prefix, longest phrase wins, args are the remainder", () => {
    expect(m("open morning brief")).toEqual({ name: "open-brief", args: "" });
    expect(m("open brief for today")).toEqual({ name: "open-brief", args: "for today" });
    expect(m("  OPEN SLACK  ")).toEqual({ name: "open-slack", args: "" });
    expect(m("kiro summarise STATE.md")).toEqual({ name: "ask-kiro", args: "summarise STATE.md" });
  });

  it("pass 2: a 2+ word phrase anywhere, on word boundaries, args after it stripped of ' ,.?!'", () => {
    expect(m("hey can you open slack, for me?")).toEqual({ name: "open-slack", args: "for me" });
    expect(m("reopen slacker")).toEqual({ name: null, args: "" });
    // A single-word phrase buried mid-sentence does not hijack the input.
    expect(m("i need help with this")).toEqual({ name: null, args: "" });
  });

  it("pass 3: in-order token subsequence for intents without args", () => {
    expect(m("refresh my aws credentials")).toEqual({ name: "refresh-credentials", args: "" });
    // requires_args intents never match by subsequence.
    expect(m("please ask the kiro")).toEqual({ name: null, args: "" });
  });

  it("prefix_only intents match only at the start", () => {
    expect(m("start my shift")).toEqual({ name: "start-shift", args: "" });
    expect(m("could you start my shift")).toEqual({ name: null, args: "" });
    expect(m("remind me to call home")).toEqual({ name: "add-task", args: "call home" });
  });
});

describe("splitPlan (port of PLAN_SPLIT_RE / PLAN_BULLET_RE)", () => {
  it("splits on commas, then, and-then, semicolons and new lines, dropping bullets", () => {
    expect(splitPlan("open slack, check vpn, then kiro summarise STATE.md")).toEqual(["open slack", "check vpn", "kiro summarise STATE.md"]);
    expect(splitPlan("1. help\n2) what time is it; - open files")).toEqual(["help", "what time is it", "open files"]);
    expect(splitPlan("")).toEqual([]);
  });
});

describe("validateActions (port of javas.py load_actions)", () => {
  it("accepts the shipped example and refuses what javas refuses, with its messages", () => {
    expect("intents" in validateActions(JSON.parse(fs.readFileSync(EXAMPLE_ACTIONS_FILE, "utf8")))).toBe(true);
    expect(validateActions({ intents: [] })).toEqual({ error: "actions.json: 'intents' must be a non-empty list" });
    expect(validateActions({ intents: [{ phrases: ["x"], type: "builtin", builtin: "help" }] })).toEqual({ error: "actions.json: every intent needs a string 'name'" });
    expect(validateActions({ intents: [{ name: "a", phrases: [" "], type: "builtin", builtin: "help" }] })).toEqual({ error: "intent a: 'phrases' must be non-empty strings" });
    expect(validateActions({ intents: [{ name: "a", phrases: ["x"], type: "launch" }] })).toEqual({ error: "intent a: launch needs a 'command' list" });
    expect(validateActions({ intents: [{ name: "a", phrases: ["x"], type: "http", method: "PUT", path: "/x" }] })).toEqual({ error: "intent a: http needs method GET/POST and a 'path'" });
    expect(validateActions({ intents: [{ name: "a", phrases: ["x"], type: "builtin", builtin: "format_disk" }] })).toEqual({ error: "intent a: unknown builtin" });
    expect(validateActions({ intents: [{ name: "a", phrases: ["x"], type: "shell" }] })).toEqual({ error: "intent a: unknown type 'shell'" });
  });
});

/* ------------------------------ dispatch ------------------------------- */

const tmpDirs: string[] = [];
let h: Harness | undefined;
afterEach(async () => {
  await h?.close();
  h = undefined;
  for (const d of tmpDirs.splice(0)) fs.rmSync(d, { recursive: true, force: true });
});

function tmp(prefix: string): string {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  tmpDirs.push(d);
  return d;
}

/** A fake desktop agent: records what was sent, answers with `reply`. */
function fakeDesktop(online: boolean, reply: DesktopReply = { ok: true, message: "Opened on the laptop." }) {
  const sent: { text: string; token?: string }[] = [];
  const agent: DesktopAgent = {
    online: async () => online,
    send: async (b) => {
      sent.push({ text: b.text, ...(b.token ? { token: b.token } : {}) });
      return reply;
    },
  };
  return { agent, sent };
}

function makeJarvis(opts: { online?: boolean; reply?: DesktopReply; now?: () => number; secrets?: string[] } = {}) {
  const home = tmp("jarvis-home-");
  fs.mkdirSync(path.join(home, "jarvis"));
  fs.writeFileSync(path.join(home, "jarvis", "actions.json"), JSON.stringify({ intents: FIXTURE }));
  const d = fakeDesktop(opts.online ?? false, opts.reply);
  const internalCalls: string[] = [];
  const j = createJarvis({
    home,
    config: { timezone: "UTC" },
    importGuard: { roots: () => [], refused: () => false },
    desktop: d.agent,
    internal: {
      pipeline: () => {
        internalCalls.push("pipeline");
        return { ok: true, navigate: "pipeline", message: "Builds: 1 ready for review, 0 running." };
      },
    },
    log: () => undefined,
    ...(opts.now ? { now: opts.now } : {}),
    ...(opts.secrets ? { secrets: opts.secrets } : {}),
  });
  const say = (text: string, extra: Record<string, unknown> = {}) => j.handleCommand({ text, ...extra });
  return { j, home, say, sent: d.sent, internalCalls };
}

describe("dispatch per type", () => {
  it("builtin: time, help, open_view, and ask_kiro hands off to Chat", async () => {
    const { say } = makeJarvis();
    const t = await say("what time is it");
    expect(t.matched?.name).toBe("time");
    expect(t.result).toMatchObject({ ok: true, via: "studio" });
    expect(t.result.message).toMatch(/^It's .+\.$/);
    const help = await say("help");
    expect(help.result.message).toContain("I know these commands:");
    expect(help.result.message).toContain("open slack  (Windows desktop agent)");
    expect((await say("open files")).result).toMatchObject({ ok: true, navigate: "files" });
    expect((await say("kiro what is on today")).result).toMatchObject({ ok: true, navigate: "chat" });
    expect((await say("kiro")).result).toEqual({ ok: false, message: "'kiro' needs more detail — say what, after the command." });
  });

  it("http: a mapped path runs the in-process Studio function; an unmapped one is no-studio-route (never gated)", async () => {
    const { say, internalCalls } = makeJarvis();
    // confirm: true, but it cannot run here, so it is not armed.
    const r = await say("fix my credentials");
    expect(r.result).toMatchObject({ ok: false, unsupported: "no-studio-route" });
    // build next is confirm-gated (javas "confirm": true), then reads the pipeline.
    const armed = await say("build next");
    expect(armed.result).toMatchObject({ ok: true, needsConfirm: true });
    expect(internalCalls).toEqual([]);
    const done = await say("confirm", { token: armed.result.token });
    expect(done.result).toMatchObject({ ok: true, navigate: "pipeline", signed: true, via: "studio" });
    expect(internalCalls).toEqual(["pipeline"]);
    // Review m3: the old intent RAN a build; here it only reads, and says so.
    expect(done.result.message).toBe("Builds: 1 ready for review, 0 running. Reads status only in Studio; run it from the Builds view.");
  });

  it("open_url: a loopback :3033 dashboard link becomes a view; others go to the browser as http(s) only", async () => {
    const { say } = makeJarvis();
    expect((await say("open morning brief")).result).toMatchObject({ ok: true, navigate: "brief" });
    expect((await say("search for cats & dogs")).result).toMatchObject({ ok: true, openUrl: "https://example.org/?q=cats%20%20dogs" });
    expect((await say("open bad link")).result).toEqual({ ok: false, message: "only http and https links are opened" });
    expect(resolveOpenUrl("{vault}\\tools")).toMatchObject({ error: expect.stringContaining("placeholder") });
    expect(resolveOpenUrl("http://127.0.0.1:3033/?view=ci-engine")).toEqual({ navigate: "ci-engine" });
  });

  it("launch with the desktop agent offline: unsupported windows-desktop, nothing sent", async () => {
    const { say, sent } = makeJarvis({ online: false });
    const r = await say("open slack");
    expect(r.matched).toEqual({ name: "open-slack", type: "launch", phrase: "open slack" });
    expect(r.result).toMatchObject({ ok: false, unsupported: "windows-desktop", hint: "Runs when the JARVIS desktop agent is online", via: "desktop" });
    expect(r.result.message).toContain("offline");
    // A desktop builtin is not gated here (the desktop agent gates it), and is not run either.
    expect((await say("start my shift")).result).toMatchObject({ unsupported: "windows-desktop" });
    expect(sent).toEqual([]);
  });

  it("launch with the desktop agent online: the original words are forwarded; its own gate round-trips", async () => {
    const { say, sent } = makeJarvis({ online: true, reply: { ok: true, message: "Confirm: start my shift? Say confirm or cancel.", needsConfirm: true, token: "abc123" } });
    const armed = await say("start my shift");
    expect(armed.result).toMatchObject({ needsConfirm: true, desktopToken: "abc123", via: "desktop" });
    await say("confirm", { desktopToken: "abc123" });
    expect(sent).toEqual([{ text: "start my shift" }, { text: "confirm", token: "abc123" }]);
  });
});

describe("signing gate (port of handle_command)", () => {
  it("cancel, a stale token, nothing pending, supersede and the 25 s expiry", async () => {
    let t = 1_000_000;
    const { say, internalCalls } = makeJarvis({ now: () => t });
    expect((await say("yes")).result).toEqual({ ok: false, message: "Nothing is waiting for a signature." });

    await say("build next");
    expect((await say("cancel.")).result).toEqual({ ok: true, message: "Cancelled: build next." });

    await say("build next");
    expect((await say("confirm", { token: "not-it" })).result.message).toBe("That confirmation was for an earlier request. Ask again.");

    await say("build next");
    await say("what time is it"); // supersedes: the pending build is dropped, not run
    expect((await say("confirm")).result.message).toBe("Nothing is waiting for a signature.");

    await say("build next");
    t += CONFIRM_TTL_MS + 1;
    expect((await say("confirm")).result.message).toBe("Nothing is waiting for a signature.");
    expect(internalCalls).toEqual([]);
  });

  it("a plan runs its local steps, reports free-form ones as not run", async () => {
    const { say } = makeJarvis();
    const r = await say("these are my actions: what time is it, then help, then frobnicate the widgets");
    expect(r.matched?.name).toBe("plan");
    expect(r.result.ok).toBe(false);
    const lines = r.result.message.split("\n");
    expect(lines[0]).toBe("Plan: 3 step(s).");
    expect(lines[1]).toMatch(/^done {2}what time is it: It's /);
    expect(lines[2]).toBe("done  help: I know these commands:");
    expect(lines[3]).toBe("not run  frobnicate the widgets (free-form steps went to the Kiro agent tier; ask in Chat)");
    // A plan holding a confirm-gated Studio step is gated as a whole.
    expect((await say("these are my actions: help, build next")).result).toMatchObject({ needsConfirm: true });
  });

  it("a plan step the desktop agent wants confirmed is reported as not run (review m9), not left hanging", async () => {
    const { say } = makeJarvis({ online: true, reply: { ok: true, message: "Confirm: open slack? Say confirm or cancel.", needsConfirm: true, token: "abc123" } });
    const r = await say("these are my actions: open slack, then what time is it");
    expect(r.result.ok).toBe(false);
    expect(r.result.needsConfirm).toBeUndefined();
    const lines = r.result.message.split("\n");
    expect(lines[1]).toBe("not run  open slack: Needs confirmation on your Windows laptop; not run");
    expect(lines[2]).toMatch(/^done {2}what time is it: It's /);
  });

  it("unmatched input says so plainly", async () => {
    const { say } = makeJarvis();
    expect((await say("frobnicate")).result).toEqual({ ok: false, unmatched: true, message: "No matching command — try 'help', or ask in Chat." });
    expect((await say("   ")).result).toEqual({ ok: false, message: "Say or type a command." });
  });
});

/* ------------------- the real desktop-agent client (m5) ------------------- */

const servers: http.Server[] = [];
afterEach(async () => {
  for (const s of servers.splice(0)) {
    s.closeAllConnections();
    await new Promise<void>((r) => s.close(() => r()));
  }
});

/** A loopback stand-in for the desktop agent; `root` answers GET /. */
async function fakeAgentServer(root: (res: http.ServerResponse) => void): Promise<number> {
  const s = http.createServer((req, res) => {
    if (req.url === "/intents") {
      res.writeHead(200, { "content-type": "application/json" });
      res.end(JSON.stringify({ ok: true, intents: [{ name: "open-slack", phrases: ["open slack"] }] }));
      return;
    }
    root(res);
  });
  servers.push(s);
  await new Promise<void>((r) => s.listen(0, "127.0.0.1", () => r()));
  return (s.address() as AddressInfo).port;
}

describe("desktop agent client: handshake, total deadline, configured port", () => {
  it("is online only when GET / identifies JARVIS (body mark or X-Jarvis header) and /intents answers", async () => {
    const hud = await fakeAgentServer((res) => {
      res.writeHead(200, { "content-type": "text/html" });
      res.end("<!doctype html><title>J.A.R.V.I.S</title>");
    });
    expect(await createDesktopAgent(hud).online()).toBe(true);
    const header = await fakeAgentServer((res) => {
      res.writeHead(200, { "x-jarvis": "1", "content-type": "application/json" });
      res.end("{}");
    });
    expect(await createDesktopAgent(header).online()).toBe(true);
    // Some other local app that happens to serve a valid-looking /intents.
    const other = await fakeAgentServer((res) => {
      res.writeHead(200, { "content-type": "text/html" });
      res.end("<title>Another app</title>");
    });
    expect(await createDesktopAgent(other).online()).toBe(false);
  });

  it("gives up after the total deadline even when the peer keeps trickling bytes", async () => {
    const slow = await fakeAgentServer((res) => {
      res.writeHead(200, { "content-type": "text/html" });
      const t = setInterval(() => res.write("."), 50);
      res.on("close", () => clearInterval(t));
    });
    const started = Date.now();
    expect(await createDesktopAgent(slow, { probeDeadlineMs: 300 }).online()).toBe(false);
    const took = Date.now() - started;
    expect(took).toBeGreaterThanOrEqual(250);
    expect(took).toBeLessThan(1500);
  });

  it("send() has a total deadline too", async () => {
    const s = http.createServer((_req, res) => {
      res.writeHead(200);
      const t = setInterval(() => res.write(" "), 50);
      res.on("close", () => clearInterval(t));
    });
    servers.push(s);
    await new Promise<void>((r) => s.listen(0, "127.0.0.1", () => r()));
    const port = (s.address() as AddressInfo).port;
    const started = Date.now();
    const r = await createDesktopAgent(port, { commandTimeoutMs: 300 }).send({ text: "open slack", source: "text" });
    expect(r).toEqual({ error: "no reply within 1 s (it may still be running on the laptop)" });
    expect(Date.now() - started).toBeLessThan(1500);
  });

  it("reads the port from config.jarvis.desktopAgentPort (loopback only), default 8765", async () => {
    const port = await fakeAgentServer((res) => {
      res.writeHead(200, { "content-type": "text/html" });
      res.end("J.A.R.V.I.S");
    });
    const home = tmp("jarvis-port-");
    const cfg: { jarvis?: { desktopAgentPort?: number } } = { jarvis: { desktopAgentPort: port } };
    const j = createJarvis({ home, config: cfg, importGuard: { roots: () => [], refused: () => false }, log: () => undefined });
    expect(await j.status()).toMatchObject({ desktopAgent: "online", desktopPort: port });
    cfg.jarvis = {};
    expect((await j.status()).desktopPort).toBe(8765);
    expect(MUTATING_HTTP["/api/morning-brief/run"]).toBe("Morning brief");
  });
});

describe("command log", () => {
  it("keeps the last 50 in memory, caps the file, redacts secrets, and survives a restart", async () => {
    const { home, say } = makeJarvis({ secrets: ["s3cr3t-value-123"] });
    await say("search for s3cr3t-value-123");
    for (let i = 0; i < 70; i++) await say(`what time is it ${"x".repeat(1900)} ${i}`);
    const logFile = path.join(home, "jarvis", "log.jsonl");
    expect(fs.statSync(logFile).size).toBeLessThanOrEqual(LOG_FILE_MAX_BYTES);
    expect(fs.readFileSync(logFile, "utf8")).not.toContain("s3cr3t-value-123");
    const again = createJarvis({ home, config: {}, importGuard: { roots: () => [], refused: () => false }, desktop: fakeDesktop(false).agent, log: () => undefined });
    const card = await again.cardSummary();
    expect(card).toMatchObject({ id: "jarvis", tone: "idle", status: "Desktop agent offline" });
    expect(card.metrics[1]!.value).toMatch(/^what time is it/);
  });

  it("GET /jarvis/log returns at most 50, newest first", async () => {
    h = await startHarness("jarvis-log");
    for (let i = 0; i < LOG_MEMORY + 5; i++) await h.api("POST", "/jarvis/command", { text: `help ${i}` });
    const r = await h.api<{ entries: { text: string }[] }>("GET", "/jarvis/log");
    expect(r.body.entries).toHaveLength(LOG_MEMORY);
    expect(r.body.entries[0]!.text).toBe(`help ${LOG_MEMORY + 4}`);
  });
});

describe("actions store and import confinement", () => {
  it("is guarded: in DATA_HOME_FILES and the kiro engine's sensitive paths", () => {
    expect(DATA_HOME_FILES).toContain("jarvis/actions.json");
    expect(sensitivePaths("/h", "/u")).toContain(path.join("/h", "jarvis", "actions.json"));
  });

  it("seeds from the example, then imports a file inside a workspace root", async () => {
    h = await startHarness("jarvis-import");
    const before = await h.api<{ source: string; intents: unknown[] }>("GET", "/jarvis/actions");
    expect(before.body.source).toBe("example");
    const first = await h.api<{ result: { ok: boolean; message: string } }>("POST", "/jarvis/command", { text: "what time is it" });
    expect(first.body.result.ok).toBe(true);
    const file = path.join(h.fx.root, "javas", "actions.json");
    fs.mkdirSync(path.dirname(file));
    fs.writeFileSync(file, JSON.stringify({ intents: FIXTURE }));
    const r = await h.api<{ imported: number; desktopOnly: number }>("POST", "/jarvis/actions/import", { path: file });
    expect(r.status).toBe(200);
    expect(r.body).toEqual({ imported: FIXTURE.length, desktopOnly: 3, source: "user" });
    expect((await h.api<{ source: string }>("GET", "/jarvis/actions")).body.source).toBe("user");
    const st = await h.api<{ desktopAgent: string; actions: number; voice: string }>("GET", "/jarvis/status");
    expect(st.body).toMatchObject({ actions: FIXTURE.length, voice: "browser" });
    expect(["online", "offline"]).toContain(st.body.desktopAgent);
  });

  it("refuses .., dot segments, relative paths, non-json, outside roots, protected and linked-out paths", async () => {
    h = await startHarness("jarvis-confine");
    const root = h.fx.root;
    const outside = tmp("jarvis-outside-");
    fs.writeFileSync(path.join(outside, "actions.json"), JSON.stringify({ intents: FIXTURE }));
    fs.mkdirSync(path.join(root, ".hidden"));
    fs.writeFileSync(path.join(root, ".hidden", "actions.json"), "{}");
    fs.writeFileSync(path.join(root, "notes.txt"), "x");
    fs.symlinkSync(path.join(outside, "actions.json"), path.join(root, "linked.json"));
    const status = async (p: unknown) => (await h!.api("POST", "/jarvis/actions/import", { path: p })).status;
    expect(await status(`${root}/sub/../../etc/actions.json`)).toBe(400);
    expect(await status(path.join(root, ".hidden", "actions.json"))).toBe(403);
    expect(await status("javas/actions.json")).toBe(400);
    expect(await status(path.join(root, "notes.txt"))).toBe(400);
    expect(await status(path.join(outside, "actions.json"))).toBe(403);
    expect(await status(path.join(root, "linked.json"))).toBe(403);
    expect(await status(path.join(h.home, "config.json"))).toBe(403);
    expect(await status(path.join(root, "missing.json"))).toBe(404);
    expect(await status(undefined)).toBe(400);
    // Nothing was written by a refused import.
    expect(fs.existsSync(path.join(h.home, "jarvis", "actions.json"))).toBe(false);
  });

  it("PUT validates with javas' rules before writing", async () => {
    h = await startHarness("jarvis-put");
    const bad = await h.api<{ error: string }>("PUT", "/jarvis/actions", { intents: [{ name: "a", phrases: ["x"], type: "shell" }] });
    expect(bad).toEqual({ status: 422, body: { error: "intent a: unknown type 'shell'" } });
    const ok = await h.api("PUT", "/jarvis/actions", { intents: FIXTURE.slice(0, 2) });
    expect(ok.status).toBe(200);
    expect(JSON.parse(fs.readFileSync(path.join(h.home, "jarvis", "actions.json"), "utf8")).intents).toHaveLength(2);
  });
});
