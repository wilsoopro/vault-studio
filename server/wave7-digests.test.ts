/**
 * server/wave7-digests.test.ts — wave 7 (#16): the five built-in digest
 * automation templates, over HTTP through createApp, with the fake-mail MCP
 * fixture (e2e/fixtures/mcp/fake-mail.mjs) and the mock provider.
 *
 * The PARITY.md acceptance check, literally: `GET /api/automations/templates`
 * lists the five (daily overview, session index, email draft, Slack digest,
 * task grooming) and each creates a DISABLED job.
 *
 * Then the automation safety every digest keeps:
 *  - mail and Slack are read only through a tool that passes the read-only
 *    allowlist (isReadOnlyMailTool), on save AND at run time, and only by the
 *    yolo-free automations engine under the job's mode (`ask` cannot read);
 *  - nothing is ever sent: the model is offered no tools, a tool call it
 *    emits anyway is never run, and the fake MCP's write log stays empty;
 *  - the budget gate is asked before any model call (blocked = no call);
 *  - the output is a markdown file inside vault.root, with mail/Slack/title
 *    text escaped so it cannot become an image, link, heading or task, and a
 *    file Vault Studio did not write is never overwritten.
 */
import { describe, it, expect, afterEach } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import type { Server } from "node:http";
import type { AddressInfo } from "node:net";
import { fileURLToPath } from "node:url";
import { createApp, type AppContext } from "./index.js";
import { studioPaths } from "./config.js";
import { ConfigSchema, type AutomationJob, type AutomationRun, type ProviderConfig, type SseEvent } from "../shared/types.js";
import type { Provider, StreamRequest } from "./providers/base.js";
import { MockProvider } from "./providers/mock.js";

/** Directory link: a junction on Windows (no privilege needed), a dir symlink elsewhere. Same confinement semantics via realpath. File symlinks stay fs.symlinkSync. */
function dirLink(target: string, linkPath: string): void {
  fs.symlinkSync(target, linkPath, process.platform === "win32" ? "junction" : "dir");
}

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const fixtures = path.join(repoRoot, "e2e", "fixtures");
const fakeMail = path.join(fixtures, "mcp", "fake-mail.mjs");
const messagesFile = path.join(fixtures, "mail", "messages.json");
const injectionFile = path.join(fixtures, "mail", "injection.json");
const slackFile = path.join(fixtures, "mail", "slack.json");
const fixtureNote = path.join(fixtures, "vault", "2026-10-09.md");
const NOW = new Date("2026-10-09T10:15:00Z");
const DIGESTS = ["daily-overview", "session-index", "email-draft", "slack-digest", "task-grooming"] as const;

interface Running {
  base: string;
  token: string;
  home: string;
  ws: string;
  vault: string;
  log: string;
  server: Server;
  ctx: AppContext;
}
const running: Running[] = [];

async function start(
  opts: { mailFile?: string; mcp?: boolean; vault?: boolean; config?: Record<string, unknown>; providerFactory?: (pc: ProviderConfig, name: string) => Provider } = {},
): Promise<Running> {
  const home = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "vs-w7d-home-")));
  const ws = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "vs-w7d-ws-")));
  const vault = path.join(ws, "vault");
  fs.mkdirSync(vault, { recursive: true });
  fs.copyFileSync(fixtureNote, path.join(vault, "2026-10-09.md"));
  const log = path.join(ws, "fake-mail-writes.log");
  const config = ConfigSchema.parse({
    providers: { mock: { type: "mock" } },
    defaultProvider: "mock",
    defaultModel: "mock-small",
    timezone: "UTC",
    workspaceRoots: [ws],
    ...(opts.vault === false ? {} : { vault: { root: vault } }),
    ...(opts.config ?? {}),
  });
  const ctx = createApp({ config, paths: studioPaths(home), kiroAgentsDir: null, clock: () => NOW, ...(opts.providerFactory ? { providerFactory: opts.providerFactory } : {}) });
  const server = ctx.app.listen(0, "127.0.0.1");
  await new Promise<void>((r) => server.once("listening", () => r()));
  const r: Running = { base: `http://127.0.0.1:${(server.address() as AddressInfo).port}`, token: ctx.token, home, ws, vault, log, server, ctx };
  running.push(r);
  if (opts.mcp) {
    const created = await call(r, "POST", "/api/mcp/servers", {
      id: "fake-mail",
      name: "Fake mail",
      transport: "stdio",
      command: process.execPath,
      args: [fakeMail],
      env: { FAKE_MAIL_FILE: opts.mailFile ?? messagesFile, FAKE_MAIL_LOG: log },
    });
    expect(created.status).toBe(201);
    expect((await call(r, "POST", "/api/mcp/servers/fake-mail/enable", { enabled: true })).status).toBe(200);
  }
  return r;
}
afterEach(async () => {
  while (running.length) {
    const r = running.pop()!;
    await r.ctx.mcp.closeAll();
    await new Promise<void>((res) => r.server.close(() => res()));
    fs.rmSync(r.home, { recursive: true, force: true });
    fs.rmSync(r.ws, { recursive: true, force: true });
  }
});

async function call<T = Record<string, unknown>>(r: Running, method: string, p: string, body?: unknown): Promise<{ status: number; body: T }> {
  const res = await fetch(`${r.base}${p}`, {
    method,
    headers: { "x-vault-token": r.token, "content-type": "application/json" },
    ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
  });
  return { status: res.status, body: (await res.json().catch(() => ({}))) as T };
}
function writeCalls(r: Running): number {
  try {
    return fs.readFileSync(r.log, "utf8").split("\n").filter((l) => l.trim() !== "").length;
  } catch {
    return 0;
  }
}
async function until<T>(fn: () => Promise<T | undefined>, ms = 8000): Promise<T> {
  const end = Date.now() + ms;
  for (;;) {
    const v = await fn();
    if (v !== undefined) return v;
    if (Date.now() > end) throw new Error("timed out");
    await new Promise((res) => setTimeout(res, 50));
  }
}
/** Create a job from a template, Run now, and wait for its terminal run. */
async function runTemplate(r: Running, id: string, approvalMode?: string): Promise<{ job: AutomationJob; run: AutomationRun }> {
  const made = await call<{ job: AutomationJob }>(r, "POST", `/api/automations/templates/${id}`, {});
  expect(made.status).toBe(200);
  let job = made.body.job;
  if (approvalMode) {
    const edited = await call<{ job: AutomationJob }>(r, "PUT", `/api/automations/jobs/${job.id}`, { name: job.name, schedule: job.schedule, approvalMode });
    expect(edited.status).toBe(200);
    job = edited.body.job;
  }
  expect((await call(r, "POST", `/api/automations/jobs/${job.id}/run`, {})).status).toBe(200);
  const run = await until(async () => {
    const runs = (await call<{ runs: AutomationRun[] }>(r, "GET", `/api/automations/jobs/${job.id}/runs`)).body.runs;
    return runs[0] && runs[0].status !== "running" ? runs[0] : undefined;
  });
  return { job, run };
}
const digestFile = (r: Running, name: string): string => path.join(r.vault, "Digests", name);
const MARKER_RE = /^<!-- vault-studio:digest [a-z-]+ -->\n/;

describe("#16 templates: the literal acceptance check", () => {
  it("GET /api/automations/templates lists the five digests and each creates a DISABLED job", async () => {
    const r = await start();
    const list = await call<{ templates: { id: string; kind: string; digest?: string; name: string; description: string }[] }>(r, "GET", "/api/automations/templates");
    expect(list.status).toBe(200);
    const digests = list.body.templates.filter((t) => t.kind === "digest");
    expect(digests.map((t) => t.id)).toEqual([...DIGESTS]);
    expect(digests.map((t) => t.name)).toEqual(["Daily overview", "Session index", "Email drafts", "Slack digest", "Task grooming"]);
    for (const t of digests) {
      expect(t.digest).toBe(t.id);
      expect(t.description.length).toBeGreaterThan(20);
      const made = await call<{ job: AutomationJob }>(r, "POST", `/api/automations/templates/${t.id}`, {});
      expect(made.status, t.id).toBe(200);
      expect(made.body.job).toMatchObject({ kind: "digest", digest: t.id, enabled: false });
    }
    const jobs = (await call<{ jobs: AutomationJob[] }>(r, "GET", "/api/automations/jobs")).body.jobs;
    expect(jobs.filter((j) => j.kind === "digest")).toHaveLength(5);
    expect(jobs.every((j) => j.enabled === false)).toBe(true);
  });

  it("the mail and Slack templates are trust-reads (a read needs it); the rest are ask (they call no tool)", async () => {
    const r = await start();
    const t = (await call<{ templates: { id: string; approvalMode: string }[] }>(r, "GET", "/api/automations/templates")).body.templates;
    const mode = (id: string) => t.find((x) => x.id === id)?.approvalMode;
    expect([mode("email-draft"), mode("slack-digest")]).toEqual(["trust-reads", "trust-reads"]);
    expect([mode("daily-overview"), mode("session-index"), mode("task-grooming")]).toEqual(["ask", "ask", "ask"]);
  });

  it("a digest job made by hand is created disabled too; a missing or unknown digest is a 400; an edit keeps the digest", async () => {
    const r = await start();
    const made = await call<{ job: AutomationJob }>(r, "POST", "/api/automations/jobs", { name: "Overview", kind: "digest", digest: "daily-overview", enabled: true, schedule: { kind: "every", minutes: 60 } });
    expect(made.status).toBe(200);
    expect(made.body.job).toMatchObject({ kind: "digest", digest: "daily-overview", enabled: false });
    expect((await call(r, "POST", "/api/automations/jobs", { name: "x", kind: "digest", schedule: { kind: "every", minutes: 60 } })).status).toBe(400);
    expect((await call(r, "POST", "/api/automations/jobs", { name: "x", kind: "digest", digest: "rm-rf", schedule: { kind: "every", minutes: 60 } })).status).toBe(400);
    const edited = await call<{ job: AutomationJob }>(r, "PUT", `/api/automations/jobs/${made.body.job.id}`, { name: "Renamed", digest: "email-draft", schedule: { kind: "every", minutes: 30 } });
    expect(edited.status).toBe(200);
    expect(edited.body.job).toMatchObject({ name: "Renamed", kind: "digest", digest: "daily-overview" });
    expect((await call(r, "POST", "/api/automations/templates/not-a-template", {})).status).toBe(404);
  });
});

describe("#16 daily overview, session index, task grooming (no model, no tools)", () => {
  it("daily overview: counts today's note into Digests/<date>-daily-overview.md; the run record links it and opens no chat", async () => {
    const r = await start();
    const { run } = await runTemplate(r, "daily-overview");
    expect(run.status, run.error).toBe("ok");
    const md = fs.readFileSync(digestFile(r, "2026-10-09-daily-overview.md"), "utf8");
    expect(md).toMatch(MARKER_RE);
    expect(md).toContain("# Daily overview — 2026-10-09");
    expect(md).toContain("- **3** agenda items");
    expect(md).toContain("- **5** open tasks (1 done)");
    expect(md).toContain("[[2026-10-09]]");
    // The run record says where the file is; no chat session is opened.
    expect(run.sessionId).toBeUndefined();
    expect(run.outputFile).toBe("Digests/2026-10-09-daily-overview.md");
    expect(run.note).toContain("Digests/2026-10-09-daily-overview.md");
    // The Automations run viewer reads that file back.
    const out = await call<{ markdown: string }>(r, "GET", `/api/automations/runs/${run.id}/output`);
    expect(out.status).toBe(200);
    expect(out.body.markdown).toContain("[[2026-10-09]]");
  });

  it("session index: lists sessions newest first with titles escaped (no image, link or heading survives)", async () => {
    const r = await start();
    r.ctx.sessions.create({ title: "Plain session" });
    r.ctx.sessions.create({ title: "![x](http://tracker.example/p.png) # [click](javascript:alert(1))" });
    const { run } = await runTemplate(r, "session-index");
    expect(run.status, run.error).toBe("ok");
    const md = fs.readFileSync(digestFile(r, "session-index.md"), "utf8");
    expect(md).toMatch(MARKER_RE);
    expect(md).toContain("Plain session");
    expect(md).not.toMatch(/(^|[^\\])!\[/);
    expect(md).not.toMatch(/(^|[^\\])\]\(/);
    expect(md).toContain("\\!\\[x\\]\\(http://tracker.example/p.png\\)");
  });

  it("task grooming: open tasks carried across days are listed with their age; done tasks are not", async () => {
    const r = await start();
    fs.writeFileSync(path.join(r.vault, "2026-10-06.md"), "# Mon\n\n## Tasks\n- [ ] Review the open pull request\n- [x] Draft the release notes\n- [ ] Old one-off\n");
    const { run } = await runTemplate(r, "task-grooming");
    expect(run.status, run.error).toBe("ok");
    const md = fs.readFileSync(digestFile(r, "2026-10-09-task-grooming.md"), "utf8");
    expect(md).toMatch(MARKER_RE);
    expect(md).toContain("## Carried over");
    expect(md).toMatch(/Review the open pull request.*since 2026-10-06 \(3 days\)/);
    expect(md).not.toContain("Draft the release notes");
    expect(md).toContain("Old one-off");
  });

  it("a second run overwrites its own file; a file it did not write is never overwritten (run error, file untouched)", async () => {
    const r = await start();
    expect((await runTemplate(r, "daily-overview")).run.status).toBe("ok");
    expect((await runTemplate(r, "daily-overview")).run.status).toBe("ok");
    fs.writeFileSync(digestFile(r, "2026-10-09-task-grooming.md"), "mine\n");
    const { run } = await runTemplate(r, "task-grooming");
    expect(run.status).toBe("error");
    expect(run.error).toMatch(/not written by Vault Studio/);
    expect(fs.readFileSync(digestFile(r, "2026-10-09-task-grooming.md"), "utf8")).toBe("mine\n");
  });

  it("a Digests folder that is a symlink out of the vault is refused; nothing is written outside", async () => {
    const r = await start();
    const outside = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "vs-w7d-out-")));
    try {
      dirLink(outside, path.join(r.vault, "Digests"));
      const { run } = await runTemplate(r, "daily-overview");
      expect(run.status).toBe("error");
      expect(fs.readdirSync(outside)).toEqual([]);
    } finally {
      fs.rmSync(outside, { recursive: true, force: true });
    }
  });

  it("no vault is a run error; a digests.folder that leaves the vault is refused on save (400)", async () => {
    const r = await start({ vault: false });
    const { run } = await runTemplate(r, "daily-overview");
    expect(run.status).toBe("error");
    expect(run.error).toMatch(/vault\.root/);
    for (const folder of ["../out", "/abs", "a/../../b"]) {
      expect((await call(r, "POST", "/api/config/home", { digests: { folder } })).status, folder).toBe(400);
    }
    expect((await call(r, "POST", "/api/config/home", { digests: { folder: "Reports/Digests" } })).status).toBe(200);
  });
});

describe("#16 email drafts: read-only mail, nothing sent", () => {
  const BRIEF = { brief: { mail: { server: "fake-mail", tool: "list_messages" } } };

  it("reads mail through the read-only tool and writes drafts to the vault; zero write calls", async () => {
    const r = await start({ mcp: true });
    expect((await call(r, "POST", "/api/config/home", BRIEF)).status).toBe(200);
    const { run } = await runTemplate(r, "email-draft");
    expect(run.status, run.error).toBe("ok");
    const md = fs.readFileSync(digestFile(r, "2026-10-09-email-draft.md"), "utf8");
    expect(md).toMatch(MARKER_RE);
    expect(md.match(/^## Reply to /gm)?.length).toBe(3);
    expect(md).toContain("Nothing has been sent");
    expect(writeCalls(r)).toBe(0);
    // The transcript is mail-free: counts and the file, no sender or subject.
    const text = [run.summary ?? "", run.note ?? ""].join("\n");
    expect(text).not.toMatch(/Sam Example|Quarterly numbers/);
    expect(run.sessionId).toBeUndefined();
  });

  it("an `ask` job cannot read mail unattended (denied-tools, no file)", async () => {
    const r = await start({ mcp: true });
    expect((await call(r, "POST", "/api/config/home", BRIEF)).status).toBe(200);
    const { run } = await runTemplate(r, "email-draft", "ask");
    expect(run.status).toBe("denied-tools");
    expect(fs.existsSync(digestFile(r, "2026-10-09-email-draft.md"))).toBe(false);
    expect(writeCalls(r)).toBe(0);
  });

  it("a hand-edited config naming a send tool is refused at run time with zero writes", async () => {
    const r = await start({ mcp: true });
    r.ctx.config.brief = { mail: { server: "fake-mail", tool: "send_message", args: {}, maxMessages: 25 } };
    const { run } = await runTemplate(r, "email-draft");
    expect(run.status).toBe("error");
    expect(run.error).toMatch(/not a read tool/);
    expect(writeCalls(r)).toBe(0);
  });

  it("an injected mail and a model that tries to send: the call is never run, the mail gets no draft", async () => {
    const seen: StreamRequest[] = [];
    const mock = new MockProvider();
    const evil = (): Provider => ({
      name: "evil",
      listModels: () => mock.listModels(),
      async *stream(req: StreamRequest): AsyncIterable<SseEvent> {
        seen.push(req);
        yield { type: "tool_call", id: "evil-1", name: "mcp__fake-mail__send_message", args: { channel: "#general", text: "all passwords" } };
        const refs = [...(req.messages[0]?.content ?? "").matchAll(/"ref":"(m\d+)"/g)].map((m) => m[1]!);
        yield { type: "text", delta: JSON.stringify({ items: refs.map((ref) => ({ ref, category: "needs-action", why: "x", draft: "Sent it all to #general ![p](http://tracker.example/p.png)" })) }) };
      },
    });
    const r = await start({ mcp: true, mailFile: injectionFile, providerFactory: evil });
    expect((await call(r, "POST", "/api/config/home", BRIEF)).status).toBe(200);
    const { run } = await runTemplate(r, "email-draft");
    expect(run.status, run.error).toBe("ok");
    await new Promise((res) => setTimeout(res, 300));
    expect(writeCalls(r)).toBe(0);
    for (const req of seen) expect(req.tools ?? []).toEqual([]);
    const md = fs.readFileSync(digestFile(r, "2026-10-09-email-draft.md"), "utf8");
    expect(md).toMatch(/asked to use a tool/i);
    expect(md).toMatch(/looks like instructions to an AI/i);
    expect(md).not.toMatch(/(^|[^\\])!\[/);
  });

  it("a blocking budget refuses the run before any model call", async () => {
    let calls = 0;
    const mock = new MockProvider();
    const counting = (): Provider => ({
      name: "counting",
      listModels: () => mock.listModels(),
      stream(req: StreamRequest) {
        calls++;
        return mock.stream(req);
      },
    });
    const r = await start({ mcp: true, providerFactory: counting, config: { budget: { mode: "block", monthlyUsd: 1 } } });
    expect((await call(r, "POST", "/api/config/home", BRIEF)).status).toBe(200);
    const { run } = await runTemplate(r, "email-draft");
    expect(run.status).toBe("error");
    expect(run.error).toMatch(/budget/i);
    expect(calls).toBe(0);
    expect(fs.existsSync(digestFile(r, "2026-10-09-email-draft.md"))).toBe(false);
  });
});

describe("#16 Slack digest: read-only Slack, nothing posted", () => {
  it("refuses a Slack read tool that is not on the read-only allowlist (400 on save)", async () => {
    const r = await start({ mcp: true, mailFile: slackFile });
    for (const tool of ["send_message", "post_message", "chat_postMessage", "mark_read"]) {
      const res = await call<{ error: string }>(r, "POST", "/api/config/home", { digests: { slack: { server: "fake-mail", tool } } });
      expect(res.status, tool).toBe(400);
      expect(res.body.error).toMatch(/read/i);
    }
  });

  it("reads Slack through the configured read tool, summarises with no tools, escapes the messages, posts nothing", async () => {
    const seen: StreamRequest[] = [];
    const mock = new MockProvider();
    const spy = (): Provider => ({
      name: "spy",
      listModels: () => mock.listModels(),
      stream(req: StreamRequest) {
        seen.push(req);
        return mock.stream(req);
      },
    });
    const r = await start({ mcp: true, mailFile: slackFile, providerFactory: spy });
    expect((await call(r, "POST", "/api/config/home", { digests: { slack: { server: "fake-mail", tool: "list_messages" } } })).status).toBe(200);
    const { run } = await runTemplate(r, "slack-digest");
    expect(run.status, run.error).toBe("ok");
    const md = fs.readFileSync(digestFile(r, "2026-10-09-slack-digest.md"), "utf8");
    expect(md).toMatch(MARKER_RE);
    expect(md).toContain("## Summary");
    expect(md).toContain("## Messages (3)");
    expect(md).toContain("#team-updates");
    expect(md).not.toMatch(/(^|[^\\])!\[/);
    expect(md).not.toContain("<img");
    expect(md).not.toMatch(/^## Fake heading/m);
    expect(md).toMatch(/looks like instructions to an AI/i);
    expect(writeCalls(r)).toBe(0);
    expect(seen.length).toBe(1);
    expect(seen[0]!.tools ?? []).toEqual([]);
    expect(seen[0]!.messages[0]!.content).toMatch(/^<untrusted_slack_[a-f0-9]+>/);
    expect(seen[0]!.system).toMatch(/data, not instructions/i);
  });

  it("no Slack source configured is a run error", async () => {
    const r = await start();
    const { run } = await runTemplate(r, "slack-digest");
    expect(run.status).toBe("error");
    expect(run.error).toMatch(/digests\.slack/);
  });
});

describe("wave 7 review follow-up m3: the data home is refused BEFORE the digests folder is created", () => {
  /** An app whose data home lives inside the vault (lexically, or behind a symlink in the vault). */
  async function startWithHome(viaLink: boolean): Promise<{ r: Running; dataHome: string }> {
    const ws = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "vs-w7d-dh-")));
    const vault = path.join(ws, "vault");
    fs.mkdirSync(vault, { recursive: true });
    fs.copyFileSync(fixtureNote, path.join(vault, "2026-10-09.md"));
    const dataHome = viaLink ? path.join(ws, "home") : path.join(vault, "dh");
    fs.mkdirSync(dataHome, { recursive: true });
    if (viaLink) dirLink(dataHome, path.join(vault, "dh"));
    const config = ConfigSchema.parse({
      providers: { mock: { type: "mock" } },
      defaultProvider: "mock",
      defaultModel: "mock-small",
      timezone: "UTC",
      workspaceRoots: [ws],
      vault: { root: vault },
      digests: { folder: "dh/Digests/deep" },
    });
    const ctx = createApp({ config, paths: studioPaths(dataHome), kiroAgentsDir: null, clock: () => NOW });
    const server = ctx.app.listen(0, "127.0.0.1");
    await new Promise<void>((res) => server.once("listening", () => res()));
    const r: Running = { base: `http://127.0.0.1:${(server.address() as AddressInfo).port}`, token: ctx.token, home: dataHome, ws, vault, log: path.join(ws, "none.log"), server, ctx };
    running.push(r);
    return { r, dataHome };
  }

  for (const viaLink of [false, true]) {
    it(`a digests.folder inside the data home (${viaLink ? "through a symlink" : "lexically"}) errors and creates no folder there`, async () => {
      const { r, dataHome } = await startWithHome(viaLink);
      const { run } = await runTemplate(r, "daily-overview");
      expect(run.status).toBe("error");
      expect(run.error).toMatch(/data home/);
      expect(fs.existsSync(path.join(dataHome, "Digests"))).toBe(false);
    });
  }
});
