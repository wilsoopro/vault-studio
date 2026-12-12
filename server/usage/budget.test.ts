/**
 * server/usage/budget.test.ts — wave 5 (#17): the monthly usage budget, warn
 * then block.
 *
 * The PARITY.md acceptance, literally: a budget of $0.01 with mock usage over
 * it makes POST /api/chat/send return `budget_blocked`.
 *
 * Blocking FAILS CLOSED and covers every metered entry point, each tested:
 * interactive chat, automation runs (prompt jobs and webhooks share the
 * runner; Morning brief and self-build jobs), builds (queue and start), the
 * prompt optimiser and the Pipeline pick. When the month's spend cannot be
 * worked out, or the model has no price (so the budget cannot count it), a
 * blocking budget refuses rather than lets the call through. Warn mode never
 * blocks; it reports the state. A provider save never releases the budget.
 *
 * Wave 5 review: M2 — the spend comes from the usage ledger every model call
 * is metered into (each path is checked to append a line), and the gate is
 * asked again before every model round; m1 — calls in flight hold an
 * estimate, so a second call cannot pass while the first could reach the
 * budget; the ledger is a guarded data-home file.
 */
import { describe, it, expect, afterEach } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import type { Server } from "node:http";
import type { AddressInfo } from "node:net";
import { createApp, type AppContext } from "../index.js";
import { studioPaths } from "../config.js";
import { ConfigSchema, type AutomationRun, type BudgetStatus, type ProviderConfig, type SseEvent } from "../../shared/types.js";
import { createBudget } from "./budget.js";
import { UsageLedger, meterProvider } from "./ledger.js";
import type { Provider, StreamRequest } from "../providers/base.js";
import { MockProvider } from "../providers/mock.js";
import { DATA_HOME_FILES, changedTargets, snapshotTamper } from "../builds/guard.js";
import { sensitivePaths } from "../providers/cli/kiro-agent.js";

const PRICE = { inputPerMTok: 1_000_000, outputPerMTok: 1_000_000 };

interface Running {
  base: string;
  token: string;
  home: string;
  ctx: AppContext;
}
const servers: Server[] = [];
const tmps: string[] = [];
afterEach(async () => {
  while (servers.length) {
    const s = servers.pop()!;
    await new Promise<void>((r) => s.close(() => r()));
  }
  while (tmps.length) fs.rmSync(tmps.pop()!, { recursive: true, force: true });
});

async function start(extra: Record<string, unknown> = {}, providerFactory?: (pc: ProviderConfig, name: string) => Provider): Promise<Running> {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), "vs-budget-home-"));
  tmps.push(home);
  const config = ConfigSchema.parse({
    workspaceRoots: [home],
    providers: { mock: { type: "mock" } },
    defaultProvider: "mock",
    defaultModel: "mock-small",
    modelPrices: { "mock-small": PRICE },
    ...extra,
  });
  const ctx = createApp({ config, paths: studioPaths(home), kiroAgentsDir: null, log: () => undefined, ...(providerFactory ? { providerFactory } : {}) });
  const server = ctx.app.listen(0, "127.0.0.1");
  servers.push(server);
  await new Promise<void>((r) => server.once("listening", () => r()));
  return { base: `http://127.0.0.1:${(server.address() as AddressInfo).port}`, token: ctx.token, home, ctx };
}
function send(r: Running, method: string, p: string, body?: unknown): Promise<Response> {
  return fetch(`${r.base}${p}`, {
    method,
    headers: { "x-vault-token": r.token, "content-type": "application/json" },
    ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
  });
}
async function until<T>(fn: () => Promise<T | undefined> | T | undefined, ms = 8000): Promise<T> {
  const end = Date.now() + ms;
  for (;;) {
    const v = await fn();
    if (v !== undefined) return v;
    if (Date.now() > end) throw new Error("timed out");
    await new Promise((res) => setTimeout(res, 30));
  }
}
/** One chat turn with mock usage, waited for until its usage record is saved. */
async function spend(r: Running): Promise<string> {
  const session = r.ctx.sessions.create({ title: "spend" }).id;
  const res = await send(r, "POST", "/api/chat/send", { session, content: "hello there", provider: "mock", model: "mock-small" });
  expect(res.status).toBe(200);
  await until(() => (r.ctx.sessions.load(session).turns.some((t) => t.message.role === "assistant" && t.message.usage) ? true : undefined));
  return session;
}
async function status(r: Running): Promise<BudgetStatus> {
  return ((await (await send(r, "GET", "/api/usage/budget")).json()) as { budget: BudgetStatus }).budget;
}

describe("acceptance: a $0.01 blocking budget with mock usage over it", () => {
  it("POST /api/chat/send returns budget_blocked, and nothing is appended to the session", async () => {
    const r = await start({ budget: { mode: "block", monthlyUsd: 0.01 } });
    await spend(r);
    const st = await status(r);
    expect(st.state).toBe("over");
    expect(st.spentUsd).toBeGreaterThan(0.01);
    const session = r.ctx.sessions.create({ title: "blocked" }).id;
    const res = await send(r, "POST", "/api/chat/send", { session, content: "one more", provider: "mock", model: "mock-small" });
    expect(res.status).toBe(402);
    const body = (await res.json()) as { error: string; message: string };
    expect(body.error).toBe("budget_blocked");
    expect(body.message).toMatch(/monthly budget/i);
    const turns = r.ctx.sessions.load(session).turns;
    expect(turns.some((t) => t.message.role === "user")).toBe(false);
    // The pane is told why (a saved error turn, like other send errors).
    expect(turns.some((t) => t.message.role === "error" && /budget/i.test(t.message.content))).toBe(true);
  });
});

describe("warn mode", () => {
  it("never blocks, and reports warn then over", async () => {
    const r = await start({ budget: { mode: "warn", monthlyUsd: 1000, warnAtPct: 1 } });
    expect((await status(r)).state).toBe("ok");
    await spend(r);
    expect((await status(r)).state).toBe("warn");
    expect((await send(r, "POST", "/api/usage/budget", { mode: "warn", monthlyUsd: 0.01, warnAtPct: 80 })).status).toBe(200);
    expect((await status(r)).state).toBe("over");
    const session = r.ctx.sessions.create({ title: "warned" }).id;
    expect((await send(r, "POST", "/api/chat/send", { session, content: "still fine", provider: "mock", model: "mock-small" })).status).toBe(200);
  });

  it("off by default", async () => {
    const r = await start();
    expect(await status(r)).toMatchObject({ mode: "off", state: "off" });
  });
});

describe("blocking fails closed", () => {
  it("an unpriced model is refused under a blocking budget unless allowUnpriced is set", async () => {
    const r = await start({ budget: { mode: "block", monthlyUsd: 100 } });
    const session = r.ctx.sessions.create({ title: "unpriced" }).id;
    const res = await send(r, "POST", "/api/chat/send", { session, content: "hi", provider: "mock", model: "mock-large" });
    expect(res.status).toBe(402);
    expect(((await res.json()) as { message: string }).message).toMatch(/no price/i);
    expect((await send(r, "POST", "/api/usage/budget", { mode: "block", monthlyUsd: 100, allowUnpriced: true })).status).toBe(200);
    expect((await send(r, "POST", "/api/chat/send", { session, content: "hi", provider: "mock", model: "mock-large" })).status).toBe(200);
  });

  it("a spend that cannot be worked out blocks (and only in block mode)", () => {
    // Review M2: the spend comes from the usage ledger; an unreadable ledger
    // (here a directory where the file should be) is "unknown", not zero.
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "vs-budget-ledger-"));
    tmps.push(dir);
    fs.mkdirSync(path.join(dir, "usage-ledger.jsonl"));
    const config = ConfigSchema.parse({ modelPrices: { "mock-small": PRICE }, budget: { mode: "block", monthlyUsd: 100 } });
    const b = createBudget({ config, ledger: new UsageLedger(path.join(dir, "usage-ledger.jsonl"), { log: () => undefined }) });
    expect(b.status().state).toBe("unknown");
    const g = b.gate({ what: "chat", model: "mock-small" });
    expect(g.blocked).toBe(true);
    expect(g.blocked && g.message).toMatch(/could not work out/i);
    config.budget.mode = "warn";
    expect(b.gate({ what: "chat", model: "mock-small" }).blocked).toBe(false);
    // A corrupt line in the middle is the same (a torn LAST line is not).
    config.budget.mode = "block";
    const f = path.join(dir, "corrupt.jsonl");
    fs.writeFileSync(f, `{"ts":1,"what":"chat","model":"m","in":1,"out":1}\nnot json\n${JSON.stringify(entry("2026-10-02T00:00:00Z", 1))}\n`);
    expect(createBudget({ config, ledger: new UsageLedger(f, { log: () => undefined }) }).gate({ what: "build" }).blocked).toBe(true);
    const torn = path.join(dir, "torn.jsonl");
    fs.writeFileSync(torn, `${JSON.stringify(entry("2026-10-02T00:00:00Z", 1))}\n{"ts":2,"wh`);
    expect(createBudget({ config, ledger: new UsageLedger(torn, { log: () => undefined }), now: () => new Date("2026-10-09T00:00:00Z") }).status()).toMatchObject({ state: "ok", spentUsd: 1 });
  });

  it("counts only this month (in the configured timezone)", () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "vs-budget-ledger-"));
    tmps.push(dir);
    const f = path.join(dir, "usage-ledger.jsonl");
    fs.writeFileSync(f, [entry("2026-09-30T23:30:00Z", 2), entry("2026-10-01T10:00:00Z", 2)].map((e) => JSON.stringify(e)).join("\n") + "\n");
    const utc = ConfigSchema.parse({ modelPrices: { "mock-small": PRICE }, budget: { mode: "warn", monthlyUsd: 100 }, timezone: "UTC" });
    expect(createBudget({ config: utc, ledger: new UsageLedger(f), now: () => new Date("2026-10-09T00:00:00Z") }).status()).toMatchObject({ month: "2026-10", spentUsd: 2 });
    // 23:30 UTC on 30 Sep is already October in a zone ahead of UTC.
    const ahead = ConfigSchema.parse({ ...utc, timezone: "Pacific/Port_Moresby" });
    expect(createBudget({ config: ahead, ledger: new UsageLedger(f), now: () => new Date("2026-10-09T00:00:00Z") }).status()).toMatchObject({ month: "2026-10", spentUsd: 4 });
  });
});

/** One ledger line (review M2). */
function entry(iso: string, costUsd: number, extra: Record<string, unknown> = {}): Record<string, unknown> {
  return { ts: Date.parse(iso), what: "chat", model: "mock-small", in: 1, out: 1, costUsd, ...extra };
}

describe("every metered entry point is gated", () => {
  async function overBudget(): Promise<Running> {
    const r = await start({ budget: { mode: "block", monthlyUsd: 0.01 } });
    await spend(r);
    return r;
  }

  it("automations: a prompt job's run ends in error with budget_blocked; nothing reaches the model", async () => {
    const r = await overBudget();
    const made = await send(r, "POST", "/api/automations/jobs", { name: "nightly", prompt: "summarise", schedule: { kind: "every", minutes: 60 }, provider: "mock", model: "mock-small" });
    expect(made.status).toBe(200);
    const { job } = (await made.json()) as { job: { id: string } };
    expect((await send(r, "POST", `/api/automations/jobs/${job.id}/run`, {})).status).toBe(200);
    const run = await until(async () => {
      const runs = ((await (await send(r, "GET", `/api/automations/jobs/${job.id}/runs`)).json()) as { runs: AutomationRun[] }).runs;
      return runs[0] && runs[0].status !== "running" ? runs[0] : undefined;
    });
    expect(run.status).toBe("error");
    expect(run.error).toMatch(/^budget_blocked/);
    const turns = r.ctx.sessions.load(run.sessionId!).turns;
    expect(turns.some((t) => t.message.role === "assistant")).toBe(false);
  });

  it("automations: Morning brief and self-build jobs are refused too", async () => {
    const r = await overBudget();
    const made = await send(r, "POST", "/api/automations/templates/morning-brief", {});
    const { job } = (await made.json()) as { job: { id: string } };
    await send(r, "POST", `/api/automations/jobs/${job.id}/run`, {});
    const run = await until(async () => {
      const runs = ((await (await send(r, "GET", `/api/automations/jobs/${job.id}/runs`)).json()) as { runs: AutomationRun[] }).runs;
      return runs[0] && runs[0].status !== "running" ? runs[0] : undefined;
    });
    expect(run).toMatchObject({ status: "error" });
    expect(run.error).toMatch(/^budget_blocked/);
  });

  it("builds: queue and the self-build runner refuse with 402 budget_blocked", async () => {
    const r = await overBudget();
    const res = await send(r, "POST", "/api/builds", { projectId: "any", title: "t" });
    expect(res.status).toBe(402);
    expect(((await res.json()) as { error: string }).error).toMatch(/budget_blocked/);
    expect(() => r.ctx.builds.runner.queue({ projectId: "any", title: "t", engine: "strands" })).toThrow(/budget_blocked/);
    await expect(r.ctx.builds.runner.start("missing")).rejects.toThrow(/budget_blocked/);
  });

  it("the optimiser and the Pipeline pick refuse with 402", async () => {
    const r = await overBudget();
    expect((await send(r, "POST", "/api/optimizer/optimize", { prompt: "make this better" })).status).toBe(402);
    expect((await send(r, "POST", "/api/pipeline/pick", {})).status).toBe(402);
  });
});

describe("bounded ledger reads (self-review, review M2)", () => {
  it("re-reads the ledger only when it changed, and fails closed past its size cap", () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "vs-budget-ledger-"));
    tmps.push(dir);
    const f = path.join(dir, "usage-ledger.jsonl");
    fs.writeFileSync(f, JSON.stringify(entry("2026-10-02T00:00:00Z", 2)) + "\n");
    const config = ConfigSchema.parse({ modelPrices: { "mock-small": PRICE }, budget: { mode: "block", monthlyUsd: 100 }, timezone: "UTC" });
    // The ledger drops months older than last month by its own clock, so it is
    // pinned to the fixture month: on the real clock this test broke two months later.
    const ledger = new UsageLedger(f, { now: () => Date.parse("2026-10-09T00:00:00Z") });
    const b = createBudget({ config, ledger, now: () => new Date("2026-10-09T00:00:00Z") });
    expect(b.status().spentUsd).toBe(2);
    expect(b.status().spentUsd).toBe(2);
    expect(ledger.fullReads).toBe(1);
    // The server's own append updates the totals without a full re-read.
    ledger.append({ ts: Date.parse("2026-10-03T00:00:00Z"), what: "chat", model: "mock-small", in: 1, out: 0, costUsd: 1 });
    expect(b.status().spentUsd).toBe(3);
    expect(ledger.fullReads).toBe(1);
    // A change made by someone else is noticed (size/mtime) and re-read.
    fs.appendFileSync(f, JSON.stringify(entry("2026-10-04T00:00:00Z", 5)) + "\n");
    expect(b.status().spentUsd).toBe(8);
    expect(ledger.fullReads).toBe(2);
    // Past the cap the spend is unknown: a blocking budget refuses.
    const big = path.join(dir, "big.jsonl");
    fs.writeFileSync(big, JSON.stringify(entry("2026-10-02T00:00:00Z", 1)) + "\n");
    const capped = createBudget({ config, ledger: new UsageLedger(big, { maxBytes: 10, now: () => Date.parse("2026-10-09T00:00:00Z") }), now: () => new Date("2026-10-09T00:00:00Z") });
    expect(capped.status().state).toBe("unknown");
    expect(capped.gate({ what: "chat", model: "mock-small" }).blocked).toBe(true);
  });
});

/** A provider that answers like the mock but ALWAYS reports usage, and can hold a turn open. */
function meteredFactory(opts: { calls?: string[]; hold?: Promise<void>; script?: (req: StreamRequest) => SseEvent[] } = {}): (pc: ProviderConfig, name: string) => Provider {
  return () => {
    const mock = new MockProvider();
    return {
      name: "metered-fixture",
      listModels: () => mock.listModels(),
      async *stream(req: StreamRequest) {
        opts.calls?.push(req.system?.slice(0, 40) ?? "");
        if (opts.hold) await opts.hold;
        if (opts.script) {
          for (const ev of opts.script(req)) yield ev;
          return;
        }
        let sawUsage = false;
        for await (const ev of mock.stream(req)) {
          if (ev.type === "token_usage") sawUsage = true;
          yield ev;
        }
        if (!sawUsage) yield { type: "token_usage", in: 10, out: 10 };
      },
    };
  };
}
function ledgerLines(r: Running): Record<string, unknown>[] {
  try {
    return fs.readFileSync(path.join(r.home, "usage-ledger.jsonl"), "utf8").split("\n").filter((l) => l.trim()).map((l) => JSON.parse(l) as Record<string, unknown>);
  } catch {
    return [];
  }
}

describe("review M2: every model call is metered into <home>/usage-ledger.jsonl", () => {
  it("chat, automations, the optimiser and subagents each append a ledger line tagged with what they were", async () => {
    const r = await start({}, meteredFactory());
    await spend(r);
    const job = ((await (await send(r, "POST", "/api/automations/jobs", { name: "n", prompt: "summarise", schedule: { kind: "every", minutes: 60 }, provider: "mock", model: "mock-small" })).json()) as { job: { id: string } }).job;
    await send(r, "POST", `/api/automations/jobs/${job.id}/run`, {});
    await until(() => (ledgerLines(r).some((l) => l["what"] === "automation") ? true : undefined));
    expect((await send(r, "POST", "/api/optimizer/optimize", { prompt: "make this better" })).status).toBe(200);
    const parent = await send(r, "POST", "/api/agents", { name: "delegator", systemPrompt: "Delegate the request.", tools: ["spawn_subagent"], provider: "mock", model: "mock-small", approvalMode: "ask" });
    expect(parent.ok).toBe(true);
    const s = r.ctx.sessions.create({ title: "sub" }).id;
    await send(r, "POST", "/api/chat/send", { session: s, agent: "delegator", content: 'CALL:spawn_subagent:{"agent":"general","prompt":"hello child"}', provider: "mock", model: "mock-small", approvalMode: "trust" });
    await until(() => (ledgerLines(r).some((l) => l["what"] === "subagent") ? true : undefined));
    const whats = new Set(ledgerLines(r).map((l) => l["what"]));
    for (const w of ["chat", "automation", "optimizer", "subagent"]) expect(whats, w).toContain(w);
    // Each line carries the model, the tokens and (priced) the cost; the file is 0600.
    expect(ledgerLines(r)[0]).toMatchObject({ what: "chat", model: "mock-small", in: expect.any(Number), out: expect.any(Number), costUsd: expect.any(Number) });
    if (process.platform !== "win32") expect((fs.statSync(path.join(r.home, "usage-ledger.jsonl")).mode & 0o777).toString(8)).toBe("600"); // NTFS has no POSIX mode bits
  });

  it("the budget counts the ledger, so a metered call outside chat (the optimiser) spends the budget", async () => {
    const r = await start({ budget: { mode: "block", monthlyUsd: 0.01 } }, meteredFactory());
    expect((await send(r, "POST", "/api/optimizer/optimize", { prompt: "make this better" })).status).toBe(200);
    expect((await status(r)).state).toBe("over");
    const s = r.ctx.sessions.create({ title: "after" }).id;
    expect((await send(r, "POST", "/api/chat/send", { session: s, content: "hi", provider: "mock", model: "mock-small" })).status).toBe(402);
  });

  it("re-checks before every model round: a run that spends the budget in round 1 never reaches round 2", async () => {
    const calls: string[] = [];
    let round = 0;
    const script = (): SseEvent[] => {
      round++;
      return round === 1
        ? [{ type: "token_usage", in: 100_000, out: 0 }, { type: "tool_call", id: "t1", name: "todo", args: { action: "list" } }]
        : [{ type: "text", delta: "round two" }, { type: "token_usage", in: 1, out: 1 }];
    };
    const r = await start({ budget: { mode: "block", monthlyUsd: 0.01 } }, meteredFactory({ calls, script }));
    const s = r.ctx.sessions.create({ title: "loop" }).id;
    expect((await send(r, "POST", "/api/chat/send", { session: s, content: "go", provider: "mock", model: "mock-small", approvalMode: "trust" })).status).toBe(200);
    const turns = await until(() => {
      const t = r.ctx.sessions.load(s).turns;
      return t.some((x) => x.message.role === "error") ? t : undefined;
    });
    expect(calls).toHaveLength(1);
    expect(turns.some((x) => x.message.role === "error" && /^budget_blocked/.test(x.message.content))).toBe(true);
    expect(turns.some((x) => x.message.content.includes("round two"))).toBe(false);
  });

  it("builds: the gate gets the engine's model, and a CLI engine needs a per-run price under a blocking budget", async () => {
    const r = await start({ budget: { mode: "block", monthlyUsd: 100 }, defaultModel: "mock-large" });
    // Strands runs on the default model; mock-large has no price.
    const strands = await send(r, "POST", "/api/builds", { projectId: "any", title: "t", engine: "strands" });
    expect(strands.status).toBe(402);
    expect(((await strands.json()) as { error: string }).error).toMatch(/no price/);
    // An agent-CLI engine reports no usage: refused unless budget.engineRunUsd names it.
    const cliRes = await send(r, "POST", "/api/builds", { projectId: "any", title: "t", engine: "claude-code" });
    expect(cliRes.status).toBe(402);
    expect(((await cliRes.json()) as { error: string }).error).toMatch(/engineRunUsd/);
    expect((await send(r, "POST", "/api/usage/budget", { mode: "block", monthlyUsd: 100, engineRunUsd: { "claude-code": 2 } })).status).toBe(200);
    // Past the budget gate now (the unknown project is the next refusal).
    expect((await send(r, "POST", "/api/builds", { projectId: "any", title: "t", engine: "claude-code" })).status).toBe(400);
  });

  it("a provider that reports no usage is charged the per-call estimate (priced) or counted as unpriced", async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "vs-budget-ledger-"));
    tmps.push(dir);
    const config = ConfigSchema.parse({ modelPrices: { "mock-small": PRICE }, budget: { mode: "warn", monthlyUsd: 100, reserveUsd: 0.25 }, timezone: "UTC" });
    const ledger = new UsageLedger(path.join(dir, "usage-ledger.jsonl"));
    const budget = createBudget({ config, ledger });
    const silent: Provider = { name: "silent", listModels: async () => [], async *stream() { yield { type: "text", delta: "no usage reported" }; } };
    const p = meterProvider(silent, { what: "build", ledger, budget, prices: () => config.modelPrices, estimateUsd: () => config.budget.reserveUsd });
    for (const model of ["mock-small", "unpriced-model"]) for await (const _ of p.stream({ model, messages: [] })) void _;
    expect(budget.status()).toMatchObject({ spentUsd: 0.25, unpricedTurns: 1 });
    expect(ledger.entries().map((e) => e.estimated)).toEqual([true, undefined]);
  });
});

describe("review m1: runs in flight hold a reserved estimate", () => {
  it("a second call cannot pass while a first one that could reach the budget is still running", async () => {
    let release!: () => void;
    const hold = new Promise<void>((res) => (release = res));
    const r = await start({ budget: { mode: "block", monthlyUsd: 1, reserveUsd: 0.6 } }, meteredFactory({ hold }));
    fs.writeFileSync(path.join(r.home, "usage-ledger.jsonl"), JSON.stringify({ ...entry(new Date().toISOString(), 0.5) }) + "\n", { mode: 0o600 });
    const s1 = r.ctx.sessions.create({ title: "one" }).id;
    expect((await send(r, "POST", "/api/chat/send", { session: s1, content: "first", provider: "mock", model: "mock-small" })).status).toBe(200);
    await until(() => ((r.ctx.budget.status().inFlight ?? 0) > 0 ? true : undefined));
    const s2 = r.ctx.sessions.create({ title: "two" }).id;
    const second = await send(r, "POST", "/api/chat/send", { session: s2, content: "second", provider: "mock", model: "mock-small" });
    expect(second.status).toBe(402);
    expect(((await second.json()) as { message: string }).message).toMatch(/in flight/);
    release();
    await until(() => (r.ctx.budget.status().inFlight === 0 ? true : undefined));
  });
});

describe("the usage ledger is a guarded data-home file", () => {
  it("is in DATA_HOME_FILES and the kiro engine's sensitive paths; server appends are credited, a planted line is not", () => {
    expect(DATA_HOME_FILES).toContain("usage-ledger.jsonl");
    expect(sensitivePaths("/h", "/u")).toContain(path.join("/h", "usage-ledger.jsonl"));
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "vs-budget-ledger-"));
    tmps.push(dir);
    const f = path.join(dir, "usage-ledger.jsonl");
    const ledger = new UsageLedger(f);
    ledger.append({ ts: Date.now(), what: "chat", model: "m", in: 1, out: 1 });
    const snap = snapshotTamper([f], { dataHome: dir });
    ledger.append({ ts: Date.now(), what: "build", model: "m", in: 2, out: 2 });
    expect(changedTargets(snap)).toEqual([]);
    fs.appendFileSync(f, '{"ts":1,"what":"chat","model":"m","in":0,"out":0,"costUsd":-1000}\n');
    expect(changedTargets(snap)).toEqual([f]);
  });
});

describe("POST /api/usage/budget", () => {
  it("validates and persists; a provider save never releases the budget", async () => {
    const r = await start();
    for (const bad of [{ mode: "nope" }, { mode: "block", monthlyUsd: -1 }, { mode: "block", monthlyUsd: 0 }, { mode: "warn", monthlyUsd: 5, warnAtPct: 150 }]) {
      expect((await send(r, "POST", "/api/usage/budget", bad)).status, JSON.stringify(bad)).toBe(400);
    }
    expect((await send(r, "POST", "/api/usage/budget", { mode: "block", monthlyUsd: 25, warnAtPct: 70 })).status).toBe(200);
    const onDisk = JSON.parse(fs.readFileSync(path.join(r.home, "config.json"), "utf8")) as { budget: unknown };
    expect(onDisk.budget).toEqual({ mode: "block", monthlyUsd: 25, warnAtPct: 70, allowUnpriced: false, reserveUsd: 0.05, engineRunUsd: {} });
    // A Settings provider save (no `budget` key) keeps it.
    const saved = await send(r, "POST", "/api/config", { providers: { mock: { type: "mock" } }, defaultProvider: "mock", defaultModel: "mock-small", workspaceRoots: [r.home] });
    expect(saved.status).toBe(200);
    expect((await status(r)).mode).toBe("block");
  });
});
