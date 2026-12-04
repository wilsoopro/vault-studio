/**
 * server/usage/api.test.ts — the Usage report HTTP surface over the built app.
 *
 * GET /api/usage reads the already-persisted sessions (their assistant turns'
 * usage records) and returns the aggregated report. It is behind the same token
 * auth as the rest of /api. These tests pin the two headline ATs over HTTP
 * (totals equal the sum of persisted usage records; unknown-usage turns are
 * counted as unknown, not zero-cost) and that configured prices drive the cost.
 */
import { describe, it, expect, beforeEach, afterEach } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import type { Server } from "node:http";
import type { AddressInfo } from "node:net";
import { createApp } from "../index.js";
import { studioPaths } from "../config.js";
import { SessionStore } from "../session/store.js";
import { ConfigSchema, type BudgetStatus, type UsageReport } from "../../shared/types.js";
import { startHarness, waitFor, type Harness } from "../wave4-testing.js";

let home: string;
let server: Server;
let base: string;
let token: string;
let paths: ReturnType<typeof studioPaths>;

function boot(config = ConfigSchema.parse({ providers: { mock: { type: "mock" } }, defaultProvider: "mock" })): void {
  const ctx = createApp({ config, paths, kiroAgentsDir: null });
  token = ctx.token;
  server = ctx.app.listen(0, "127.0.0.1");
}

beforeEach(() => {
  home = fs.mkdtempSync(path.join(os.tmpdir(), "vs-usage-home-"));
  paths = studioPaths(home);
});

afterEach(async () => {
  if (server) await new Promise<void>((resolve) => server.close(() => resolve()));
  fs.rmSync(home, { recursive: true, force: true });
});

const H = () => ({ "x-vault-token": token, "content-type": "application/json" });

async function getUsage(): Promise<{ status: number; report: UsageReport }> {
  const res = await fetch(`${base}/api/usage`, { headers: H() });
  const body = (await res.json().catch(() => ({}))) as { report: UsageReport };
  return { status: res.status, report: body.report };
}

/** Seed sessions on disk the way the chat loop does (meta + assistant turns). */
function seedSessions(): void {
  const sessions = new SessionStore(paths.sessionsDir);
  const s1 = sessions.create({ title: "coder chat", agent: "coder", provider: "bedrock", model: "m1" });
  sessions.append(s1.id, { role: "user", content: "hi" });
  sessions.append(s1.id, { role: "assistant", content: "a", usage: { in: 100, out: 10 } });
  sessions.append(s1.id, { role: "assistant", content: "b", usage: { in: 200, out: 20 } });
  sessions.append(s1.id, { role: "assistant", content: "c" }); // no usage -> unknown

  const s2 = sessions.create({ title: "writer chat", agent: "writer", provider: "anthropic", model: "m2" });
  sessions.append(s2.id, { role: "assistant", content: "d", usage: { in: 5, out: 7 } });
}

describe("usage API", () => {
  it("requires auth", async () => {
    boot();
    await new Promise<void>((resolve) => server.once("listening", () => resolve()));
    base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    const res = await fetch(`${base}/api/usage`, { method: "GET" });
    expect(res.status).toBe(401);
  });

  it("totals equal the sum of persisted usage records (headline AT)", async () => {
    seedSessions();
    boot();
    await new Promise<void>((resolve) => server.once("listening", () => resolve()));
    base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;

    const { status, report } = await getUsage();
    expect(status).toBe(200);
    // 100 + 200 + 5 = 305 in; 10 + 20 + 7 = 37 out; 3 usage records.
    expect(report.totals.inTokens).toBe(305);
    expect(report.totals.outTokens).toBe(37);
    expect(report.totals.turnsWithUsage).toBe(3);
    expect(report.bySession.reduce((n, g) => n + g.inTokens, 0)).toBe(305);
    expect(report.byAgent.map((g) => g.key).sort()).toEqual(["coder", "writer"]);
  });

  it("counts a turn without usage as unknown, not zero-cost (headline AT)", async () => {
    seedSessions();
    boot();
    await new Promise<void>((resolve) => server.once("listening", () => resolve()));
    base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;

    const { report } = await getUsage();
    // Session s1 had 2 usage turns + 1 without; across both sessions that is one
    // unknown turn total. No prices configured -> no cost anywhere.
    expect(report.totals.turnsUnknown).toBe(1);
    expect(report.totals.turns).toBe(4);
    expect(report.hasPrices).toBe(false);
    expect(report.totals.costUsd).toBeUndefined();
  });

  it("estimates cost from configured per-model prices", async () => {
    seedSessions();
    boot(
      ConfigSchema.parse({
        providers: { mock: { type: "mock" } },
        defaultProvider: "mock",
        // 1 USD / token for m1 only; m2 left unpriced.
        modelPrices: { m1: { inputPerMTok: 1_000_000, outputPerMTok: 1_000_000 } },
      }),
    );
    await new Promise<void>((resolve) => server.once("listening", () => resolve()));
    base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;

    const { report } = await getUsage();
    expect(report.hasPrices).toBe(true);
    const m1 = report.byModel.find((g) => g.key === "m1")!;
    // (100 + 200) in + (10 + 20) out = 330 tokens * 1 USD = 330.
    expect(m1.costUsd).toBeCloseTo(330, 6);
    const m2 = report.byModel.find((g) => g.key === "m2")!;
    expect(m2.costUsd).toBe(0);
    expect(m2.costPartial).toBe(true);
  });

  it("round-trips modelPrices through GET/POST /api/config", async () => {
    boot();
    await new Promise<void>((resolve) => server.once("listening", () => resolve()));
    base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;

    const save = await fetch(`${base}/api/config`, {
      method: "POST",
      headers: H(),
      body: JSON.stringify({
        providers: { mock: { type: "mock" } },
        defaultProvider: "mock",
        modelPrices: { m1: { inputPerMTok: 3, outputPerMTok: 6 } },
      }),
    });
    expect(save.status).toBe(200);

    const get = await fetch(`${base}/api/config`, { headers: H() });
    const cfg = (await get.json()) as { modelPrices?: Record<string, { inputPerMTok: number; outputPerMTok: number }> };
    expect(cfg.modelPrices).toEqual({ m1: { inputPerMTok: 3, outputPerMTok: 6 } });
  });
});

/* ------------------------------------------------------------------ *
 * Overhaul W1-A: price import, unpriced models, and the budget using them
 * ------------------------------------------------------------------ */

const PER_TOKEN = 1_000_000; // 1 USD per token: one mock turn spends well over a cent.

async function chat(h: Harness, model: string, content = "hello there"): Promise<Response> {
  const session = h.ctx.sessions.create({ title: "w1a" }).id;
  return fetch(`${h.base}/api/chat/send`, {
    method: "POST",
    headers: { "x-vault-token": h.token, "content-type": "application/json" },
    body: JSON.stringify({ session, content, provider: "mock", model }),
  });
}

describe("POST /api/usage/prices/import", () => {
  let h: Harness | undefined;
  afterEach(async () => {
    await h?.close();
    h = undefined;
  });

  it("requires auth", async () => {
    h = await startHarness("vs-w1a-auth-");
    const res = await fetch(`${h.base}/api/usage/prices/import`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ modelPrices: {} }) });
    expect(res.status).toBe(401);
  });

  it("merges the Vault Studio shape and the dashboard shape into modelPrices, persisted to config.json", async () => {
    h = await startHarness("vs-w1a-merge-", { config: { modelPrices: { kept: { inputPerMTok: 9, outputPerMTok: 9 } } } });
    const a = await h.api<{ imported: number; total: number; shape: string }>("POST", "/usage/prices/import", { modelPrices: { "m-a": { inputPerMTok: 3, outputPerMTok: 15 } } });
    expect(a).toEqual({ status: 200, body: expect.objectContaining({ imported: 1, total: 2, shape: "studio" }) });
    const b = await h.api<{ imported: number; total: number; shape: string; prices: unknown }>("POST", "/usage/prices/import", {
      usage: { prices: { "m-a": { inputPer1M: 1, outputPer1M: 2, currency: "USD", asOf: "2026-10-03" }, "m-b": { inputPer1M: 0.5, outputPer1M: 4 } } },
    });
    expect(b.status).toBe(200);
    expect(b.body).toMatchObject({ imported: 2, total: 3, shape: "dashboard", prices: { "m-a": { inputPerMTok: 1, outputPerMTok: 2 } } });
    const expected = { kept: { inputPerMTok: 9, outputPerMTok: 9 }, "m-a": { inputPerMTok: 1, outputPerMTok: 2 }, "m-b": { inputPerMTok: 0.5, outputPerMTok: 4 } };
    expect((await h.api<{ modelPrices: unknown }>("GET", "/config")).body.modelPrices).toEqual(expected);
    const onDisk = JSON.parse(fs.readFileSync(studioPaths(h.home).configJson, "utf8")) as { modelPrices: unknown };
    expect(onDisk.modelPrices).toEqual(expected);
    // The bare map is accepted too.
    expect((await h.api("POST", "/usage/prices/import", { "m-c": { inputPer1M: 1, outputPer1M: 1 } })).body).toMatchObject({ imported: 1, total: 4, shape: "map" });
  });

  it("refuses a negative or non-number price with 400 and changes nothing", async () => {
    h = await startHarness("vs-w1a-bad-");
    const neg = await h.api<{ error: string }>("POST", "/usage/prices/import", { usage: { prices: { ok: { inputPer1M: 1, outputPer1M: 1 }, bad: { inputPer1M: -2, outputPer1M: 1 } } } });
    expect(neg.status).toBe(400);
    expect(neg.body.error).toMatch(/negative/);
    const nan = await h.api<{ error: string }>("POST", "/usage/prices/import", { modelPrices: { m: { inputPerMTok: "free", outputPerMTok: 1 } } });
    expect(nan.status).toBe(400);
    expect((await h.api<{ modelPrices: unknown }>("GET", "/config")).body.modelPrices).toEqual({});
  });

  it("GET /api/usage lists models in use with no price, and an import clears them", async () => {
    h = await startHarness("vs-w1a-unpriced-");
    const s = h.ctx.sessions.create({ title: "x", provider: "mock", model: "m-unpriced" });
    h.ctx.sessions.append(s.id, { role: "assistant", content: "a", usage: { in: 1, out: 1 } });
    const before = await h.api<{ report: UsageReport }>("GET", "/usage");
    expect(before.body.report.unpricedModels).toEqual({ count: 1, ids: ["m-unpriced"] });
    await h.api("POST", "/usage/prices/import", { modelPrices: { "m-unpriced": { inputPerMTok: 1, outputPerMTok: 1 } } });
    expect((await h.api<{ report: UsageReport }>("GET", "/usage")).body.report.unpricedModels).toEqual({ count: 0, ids: [] });
  });
});

describe("a blocking budget with imported prices", () => {
  let h: Harness | undefined;
  afterEach(async () => {
    await h?.close();
    h = undefined;
  });

  it("refuses a priced model over the cap with 402 budget_blocked", async () => {
    h = await startHarness("vs-w1a-block-", { config: { budget: { mode: "block", monthlyUsd: 0.01, warnAtPct: 80 } } });
    const imp = await h.api("POST", "/usage/prices/import", { usage: { prices: { "mock-small": { inputPer1M: PER_TOKEN, outputPer1M: PER_TOKEN } } } });
    expect(imp.status).toBe(200);
    expect((await chat(h, "mock-small")).status).toBe(200);
    await waitFor(async () => ((await h!.api<{ budget: BudgetStatus }>("GET", "/usage/budget")).body.budget.state === "over" ? true : undefined));
    const res = await chat(h, "mock-small", "one more");
    expect(res.status).toBe(402);
    expect(((await res.json()) as { error: string }).error).toBe("budget_blocked");
  });

  it("allowUnpriced lets an unpriced model through in block mode (and refuses it without)", async () => {
    h = await startHarness("vs-w1a-allow-", { config: { budget: { mode: "block", monthlyUsd: 100, warnAtPct: 80, allowUnpriced: true } } });
    await h.api("POST", "/usage/prices/import", { modelPrices: { "mock-small": { inputPerMTok: 1, outputPerMTok: 1 } } });
    expect((await chat(h, "mock-large")).status).toBe(200);
    expect((await h.api("POST", "/usage/budget", { allowUnpriced: false })).status).toBe(200);
    const refused = await chat(h, "mock-large");
    expect(refused.status).toBe(402);
    expect(((await refused.json()) as { message: string }).message).toMatch(/no price/i);
  });
});
