/**
 * server/usage/ledger-integrity.test.ts — wave 5 re-review fixes for the
 * usage ledger:
 *
 *  - M2-bis: a ledger that is deleted, truncated or rewritten never lowers
 *    the spend. The ledger keeps an in-memory monotonic floor per month and
 *    an HMAC'd checkpoint (<home>/usage-checkpoint.json, key in
 *    secrets.json); the spend is the larger of the disk sum, the floor and a
 *    valid checkpoint, and Usage shows an integrity warning. The ledger and
 *    checkpoint are learning files, so a build's tamper is quarantined and
 *    restored. Literal checks: delete → still 402; truncate → still 402;
 *    restart after deletion with the checkpoint present → still 402.
 *  - m-a: an append after a torn final line writes a newline first, a torn
 *    line is skipped and counted (never "unknown"), and only a corrupt
 *    middle line makes the spend unknown, with a one-click repair that uses
 *    the checkpoint as the floor.
 *  - m-b: the file never grows without bound: raw entries are capped per
 *    month and older ones collapse into one summary row per model and day;
 *    a ledger over its read cap is compacted rather than left to grow.
 */
import { describe, it, expect, afterEach } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import type { Server } from "node:http";
import type { AddressInfo } from "node:net";
import { createApp, type AppContext } from "../index.js";
import { studioPaths } from "../config.js";
import { ConfigSchema, type BudgetStatus, type UsageLedgerEntry } from "../../shared/types.js";
import { UsageLedger, UsageCheckpoint, LEDGER_LIMITS } from "./ledger.js";
import { DATA_HOME_FILES, LEARNING_FILES, changedTargets, quarantineLearningChanges, snapshotTamper } from "../builds/guard.js";
import { sensitivePaths } from "../providers/cli/kiro-agent.js";

const PRICE = { inputPerMTok: 1_000_000, outputPerMTok: 1_000_000 };
const tmps: string[] = [];
const servers: Server[] = [];
afterEach(async () => {
  while (servers.length) {
    const s = servers.pop()!;
    await new Promise<void>((r) => s.close(() => r()));
  }
  while (tmps.length) fs.rmSync(tmps.pop()!, { recursive: true, force: true });
});
function tmp(prefix: string): string {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  tmps.push(d);
  return d;
}

interface Running {
  base: string;
  token: string;
  home: string;
  ctx: AppContext;
  server: Server;
}
async function start(home: string, extra: Record<string, unknown> = {}): Promise<Running> {
  const config = ConfigSchema.parse({
    workspaceRoots: [home],
    providers: { mock: { type: "mock" } },
    defaultProvider: "mock",
    defaultModel: "mock-small",
    modelPrices: { "mock-small": PRICE },
    timezone: "UTC",
    budget: { mode: "block", monthlyUsd: 0.01 },
    ...extra,
  });
  const ctx = createApp({ config, paths: studioPaths(home), kiroAgentsDir: null, log: () => undefined });
  const server = ctx.app.listen(0, "127.0.0.1");
  servers.push(server);
  await new Promise<void>((r) => server.once("listening", () => r()));
  return { base: `http://127.0.0.1:${(server.address() as AddressInfo).port}`, token: ctx.token, home, ctx, server };
}
async function stop(r: Running): Promise<void> {
  servers.splice(servers.indexOf(r.server), 1);
  await new Promise<void>((res) => r.server.close(() => res()));
}
function send(r: Running, method: string, p: string, body?: unknown): Promise<Response> {
  return fetch(`${r.base}${p}`, { method, headers: { "x-vault-token": r.token, "content-type": "application/json" }, ...(body !== undefined ? { body: JSON.stringify(body) } : {}) });
}
async function status(r: Running): Promise<BudgetStatus> {
  return ((await (await send(r, "GET", "/api/usage/budget")).json()) as { budget: BudgetStatus }).budget;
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
/** Spend past the $0.01 budget with one chat turn, and wait until the budget says so. */
async function overspend(r: Running): Promise<void> {
  const s = r.ctx.sessions.create({ title: "spend" }).id;
  expect((await send(r, "POST", "/api/chat/send", { session: s, content: "hello there", provider: "mock", model: "mock-small" })).status).toBe(200);
  await until(async () => ((await status(r)).state === "over" ? true : undefined));
}
async function chat(r: Running): Promise<number> {
  const s = r.ctx.sessions.create({ title: "again" }).id;
  return (await send(r, "POST", "/api/chat/send", { session: s, content: "one more", provider: "mock", model: "mock-small" })).status;
}
const ledgerFile = (r: Running) => path.join(r.home, "usage-ledger.jsonl");
const entry = (iso: string, costUsd?: number, extra: Partial<UsageLedgerEntry> = {}): UsageLedgerEntry => ({ ts: Date.parse(iso), what: "chat", model: "mock-small", in: 1, out: 1, ...(costUsd !== undefined ? { costUsd } : {}), ...extra });

describe("M2-bis: a deleted, truncated or rewritten ledger never lowers the spend", () => {
  it("delete the ledger mid-month: the block still returns 402, with an integrity warning", async () => {
    const r = await start(tmp("vs-li-del-"));
    await overspend(r);
    fs.rmSync(ledgerFile(r));
    expect(await chat(r)).toBe(402);
    const st = await status(r);
    expect(st.state).toBe("over");
    expect((st.integrity ?? []).join(" ")).toMatch(/vanished|removed|deleted/i);
  });

  it("truncate it: still 402", async () => {
    const r = await start(tmp("vs-li-trunc-"));
    await overspend(r);
    fs.truncateSync(ledgerFile(r), 0);
    expect(await chat(r)).toBe(402);
    expect(((await status(r)).integrity ?? []).join(" ")).toMatch(/shr|truncat/i);
  });

  it("rewritten under a new inode with fewer lines: still 402", async () => {
    const r = await start(tmp("vs-li-rewrite-"));
    await overspend(r);
    const f = ledgerFile(r);
    fs.writeFileSync(`${f}.x`, "");
    fs.renameSync(`${f}.x`, f);
    expect(await chat(r)).toBe(402);
  });

  it("restart after deletion with the checkpoint present: still 402", async () => {
    const home = tmp("vs-li-restart-");
    const a = await start(home);
    await overspend(a);
    await stop(a);
    const cp = path.join(home, "usage-checkpoint.json");
    expect(fs.existsSync(cp)).toBe(true);
    if (process.platform !== "win32") expect((fs.statSync(cp).mode & 0o777).toString(8)).toBe("600"); // NTFS has no POSIX mode bits
    fs.rmSync(path.join(home, "usage-ledger.jsonl"));
    const b = await start(home);
    expect(await chat(b)).toBe(402);
    const st = await status(b);
    expect(st.state).toBe("over");
    expect((st.integrity ?? []).join(" ")).toMatch(/checkpoint/i);
  });

  it("a checkpoint that fails its HMAC is ignored and reported; a forged lower total cannot lift the block", async () => {
    const home = tmp("vs-li-hmac-");
    const a = await start(home);
    await overspend(a);
    await stop(a);
    const cp = path.join(home, "usage-checkpoint.json");
    const doc = JSON.parse(fs.readFileSync(cp, "utf8")) as Record<string, unknown>;
    fs.writeFileSync(cp, JSON.stringify({ ...doc, total: 0 }));
    // The ledger is intact, so the spend still comes from it; the forged checkpoint only warns.
    const b = await start(home);
    expect(await chat(b)).toBe(402);
    expect(((await status(b)).integrity ?? []).join(" ")).toMatch(/signature/i);
  });

  it("the ledger and the checkpoint are guarded learning files: a build's tamper is quarantined and the server's version restored", () => {
    for (const f of ["usage-ledger.jsonl", "usage-checkpoint.json"]) {
      expect(DATA_HOME_FILES).toContain(f);
      expect(LEARNING_FILES).toContain(f);
      expect(sensitivePaths("/h", "/u")).toContain(path.join("/h", f));
    }
    const home = tmp("vs-li-guard-");
    const f = path.join(home, "usage-ledger.jsonl");
    // Clock pinned to the fixture month (the ledger prunes older months by its own clock).
    const ledger = new UsageLedger(f, { checkpoint: new UsageCheckpoint(path.join(home, "usage-checkpoint.json"), () => Buffer.alloc(32, 7)), now: () => Date.parse("2026-10-09T00:00:00Z") });
    ledger.append(entry("2026-10-02T00:00:00Z", 1));
    const before = fs.readFileSync(f, "utf8");
    expect(before).not.toBe("");
    const targets = [f, path.join(home, "usage-checkpoint.json")];
    const snap = snapshotTamper(targets, { dataHome: home });
    fs.writeFileSync(f, "");
    const changed = changedTargets(snap);
    expect(changed).toEqual([f]);
    const q = quarantineLearningChanges(snap, changed, "b1", () => undefined);
    expect(q.restored).toEqual(["usage-ledger.jsonl"]);
    expect(fs.readFileSync(f, "utf8")).toBe(before);
  });
});

describe("m-a: torn lines and corrupt lines", () => {
  it("an append after a torn final line writes a newline first; the torn line is skipped and counted", () => {
    const dir = tmp("vs-li-torn-");
    const f = path.join(dir, "usage-ledger.jsonl");
    fs.writeFileSync(f, `${JSON.stringify(entry("2026-10-02T00:00:00Z", 1))}\n{"ts":2,"wh`);
    // Clock pinned to the fixture month (the ledger prunes older months by its own clock).
    const ledger = new UsageLedger(f, { now: () => Date.parse("2026-10-09T00:00:00Z") });
    ledger.append(entry("2026-10-03T00:00:00Z", 2));
    expect(fs.readFileSync(f, "utf8")).toBe(`${JSON.stringify(entry("2026-10-02T00:00:00Z", 1))}\n{"ts":2,"wh\n${JSON.stringify(entry("2026-10-03T00:00:00Z", 2))}\n`);
    const fresh = new UsageLedger(f);
    expect(fresh.monthTotals("2026-10", "UTC")).toMatchObject({ spentUsd: 3, count: 2 });
    expect(fresh.tornLines).toBe(1);
    expect(fresh.repairable()).toBe(false);
  });

  it("a corrupt middle line makes the spend unknown; repair drops it, with the checkpoint as the floor", async () => {
    const r = await start(tmp("vs-li-repair-"));
    await overspend(r);
    const f = ledgerFile(r);
    const lines = fs.readFileSync(f, "utf8").split("\n").filter(Boolean);
    fs.writeFileSync(f, ["garbage that is not json", ...lines].join("\n") + "\n");
    const st = await status(r);
    expect(st.state).toBe("unknown");
    expect(st.repairable).toBe(true);
    expect(await chat(r)).toBe(402);
    const res = await send(r, "POST", "/api/usage/ledger/repair", {});
    expect(res.status).toBe(200);
    expect(fs.readFileSync(f, "utf8")).not.toContain("garbage");
    expect((await status(r)).state).toBe("over");
    expect(await chat(r)).toBe(402);
  });

  it("repair is refused without a valid checkpoint for this month", async () => {
    const r = await start(tmp("vs-li-norepair-"));
    await overspend(r);
    fs.rmSync(path.join(r.home, "usage-checkpoint.json"));
    const f = ledgerFile(r);
    fs.writeFileSync(f, `not json\n${fs.readFileSync(f, "utf8")}`);
    expect((await send(r, "POST", "/api/usage/ledger/repair", {})).status).toBe(409);
    expect(fs.readFileSync(f, "utf8")).toContain("not json");
  });
});

describe("m-b: the ledger never grows without bound", () => {
  it("100k appends in one month: bounded file, raw rows capped, older ones collapsed to one row per model and day, totals kept", () => {
    const dir = tmp("vs-li-100k-");
    const f = path.join(dir, "usage-ledger.jsonl");
    // The tamper-guard bookkeeping is the server's; here it is a plain write so 100k appends stay fast.
    const ledger = new UsageLedger(f, { write: (_p, fn) => fn(), now: () => Date.parse("2026-10-24T00:00:00Z") });
    const start = Date.parse("2026-10-01T00:00:00Z");
    const models = ["mock-small", "mock-large"];
    for (let i = 0; i < 100_000; i++) {
      ledger.append({ ts: start + i * 20_000, what: "chat", model: models[i % 2]!, in: 1, out: 1, ...(i % 2 === 0 ? { costUsd: 0.001 } : {}) });
    }
    const size = fs.statSync(f).size;
    expect(size).toBeLessThan(1024 * 1024);
    const rows = fs.readFileSync(f, "utf8").split("\n").filter(Boolean).map((l) => JSON.parse(l) as UsageLedgerEntry);
    expect(rows.filter((e) => !e.summary).length).toBeLessThanOrEqual(LEDGER_LIMITS.maxRawPerMonth);
    const summaries = rows.filter((e) => e.summary);
    expect(summaries.length).toBeGreaterThan(0);
    // One summary row per model and day.
    const keys = summaries.map((e) => `${new Date(e.ts).toISOString().slice(0, 10)}|${e.model}`);
    expect(new Set(keys).size).toBe(keys.length);
    const t = new UsageLedger(f).monthTotals("2026-10", "UTC");
    expect(t.count).toBe(100_000);
    expect(t.unpriced).toBe(50_000);
    expect(t.spentUsd).toBeCloseTo(50, 6);
  }, 120_000);

  it("months before the previous one are dropped", () => {
    const dir = tmp("vs-li-old-");
    const f = path.join(dir, "usage-ledger.jsonl");
    fs.writeFileSync(f, [entry("2026-06-02T00:00:00Z", 5), entry("2026-09-02T00:00:00Z", 1), entry("2026-10-02T00:00:00Z", 1)].map((e) => JSON.stringify(e)).join("\n") + "\n");
    const ledger = new UsageLedger(f, { now: () => Date.parse("2026-10-09T00:00:00Z") });
    ledger.append(entry("2026-10-03T00:00:00Z", 1));
    expect(fs.readFileSync(f, "utf8")).not.toContain(String(Date.parse("2026-06-02T00:00:00Z")));
    expect(ledger.monthTotals("2026-10", "UTC").spentUsd).toBe(2);
  });

  it("a ledger over its read cap is compacted instead of left to grow (and the spend stays known)", () => {
    const dir = tmp("vs-li-cap-");
    const f = path.join(dir, "usage-ledger.jsonl");
    const lines: string[] = [];
    for (let i = 0; i < 3000; i++) lines.push(JSON.stringify(entry(new Date(Date.parse("2026-10-01T00:00:00Z") + i * 60_000).toISOString(), 0.01)));
    for (let i = 0; i < 2000; i++) lines.push(JSON.stringify(entry("2026-03-01T00:00:00Z", 9)));
    fs.writeFileSync(f, lines.join("\n") + "\n");
    expect(fs.statSync(f).size).toBeGreaterThan(200_000);
    const ledger = new UsageLedger(f, { maxBytes: 200_000, now: () => Date.parse("2026-10-09T00:00:00Z") });
    const t = ledger.monthTotals("2026-10", "UTC");
    expect(t.count).toBe(3000);
    expect(t.spentUsd).toBeCloseTo(30, 6);
    expect(fs.statSync(f).size).toBeLessThan(200_000);
  });
});
