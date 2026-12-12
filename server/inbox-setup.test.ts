/**
 * server/inbox-setup.test.ts — Inbox set up: the schedule helpers, the vault scaffold, and every
 * action through the routes. Nothing here starts a real server, reads mail or posts to Slack.
 */
import fs from "node:fs";
import http from "node:http";
import type { AddressInfo } from "node:net";
import os from "node:os";
import path from "node:path";
import express from "express";
import { afterEach, describe, expect, it } from "vitest";
import type { InboxSetupView, SetupActionResult } from "../shared/inbox-setup.js";
import { ConfigSchema, type AutomationJob, type Config } from "../shared/types.js";
import type { AuditEntry } from "./approval/audit.js";
import { briefProvider, createInboxSetup, cronFor, daysText, scaffoldVault, scheduleOfCron } from "./inbox-setup.js";

const temps: string[] = [];
function tempDir(prefix: string): string {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  temps.push(d);
  return d;
}
afterEach(() => {
  for (const d of temps.splice(0)) fs.rmSync(d, { recursive: true, force: true });
});

describe("schedule and vault helpers (pure)", () => {
  it("writes and reads the schedule as cron", () => {
    expect(cronFor("06:00", [1, 2, 3, 4, 5])).toBe("0 6 * * 1-5");
    expect(cronFor("07:30", [1, 3, 5])).toBe("30 7 * * 1,3,5");
    expect(cronFor("21:05", [1, 2, 3, 4, 5, 6, 7])).toBe("5 21 * * *");
    expect(cronFor("06:00", [6, 7])).toBe("0 6 * * 0,6");
    expect(scheduleOfCron("0 6 * * 1-5")).toEqual({ time: "06:00", days: [1, 2, 3, 4, 5] });
    expect(scheduleOfCron("30 7 * * 1,3,5")).toEqual({ time: "07:30", days: [1, 3, 5] });
    expect(scheduleOfCron("0 6 * * 0,6")).toEqual({ time: "06:00", days: [6, 7] });
    expect(scheduleOfCron("*/5 * * * *")).toBeUndefined();
    expect(scheduleOfCron("0 6 1 * *")).toBeUndefined();
    expect(daysText([1, 2, 3, 4, 5])).toBe("weekdays");
    expect(daysText([1, 2, 3, 4, 5, 6, 7])).toBe("every day");
    expect(daysText([1, 3, 5])).toBe("Mon, Wed, Fri");
  });

  it("runs the brief on Bedrock first, and never on a personal CLI sign-in", () => {
    const providers = (p: Record<string, string>) => Object.fromEntries(Object.entries(p).map(([k, type]) => [k, { type }])) as unknown as Config["providers"];
    expect(briefProvider({ providers: providers({ bedrock: "bedrock", claude: "cli" }), defaultProvider: "bedrock" })).toEqual({ id: "bedrock", isApi: true });
    expect(briefProvider({ providers: providers({ work: "bedrock", claude: "cli" }), defaultProvider: "claude" })).toEqual({ id: "work", isApi: true });
    expect(briefProvider({ providers: providers({ api: "anthropic" }), defaultProvider: "api" })).toEqual({ id: "api", isApi: true });
    expect(briefProvider({ providers: providers({ claude: "cli" }), defaultProvider: "claude" })).toEqual({ id: "claude", isApi: false });
  });

  it("makes the vault's folders and starter notes once, never overwriting, and refuses a link", () => {
    const ws = tempDir("vs-isetup-vault-");
    const vault = path.join(ws, "Vault");
    expect(scaffoldVault(vault, "2026-11-16")).toEqual(["Vault/", "Daily/", "Digests/", "README.md", "Daily/2026-11-16.md"]);
    expect(fs.readFileSync(path.join(vault, "Daily", "2026-11-16.md"), "utf8")).toContain("## Quick Capture");
    fs.writeFileSync(path.join(vault, "README.md"), "mine");
    expect(scaffoldVault(vault, "2026-11-16")).toEqual([]);
    expect(fs.readFileSync(path.join(vault, "README.md"), "utf8")).toBe("mine");
    expect(scaffoldVault(vault, "2026-11-17")).toEqual(["Daily/2026-11-17.md"]);
    const elsewhere = tempDir("vs-isetup-elsewhere-");
    const linked = path.join(ws, "Linked");
    try {
      fs.symlinkSync(elsewhere, linked, process.platform === "win32" ? "junction" : "dir");
    } catch {
      return; // this host cannot make a directory link
    }
    expect(() => scaffoldVault(linked, "2026-11-16")).toThrow(/is a link/);
    expect(fs.readdirSync(elsewhere)).toEqual([]);
  });
});

/* ---------------------------------- routes ---------------------------------- */

interface Harness {
  config: Config;
  audits: AuditEntry[];
  saves: Record<string, unknown>[];
  jobs: AutomationJob[];
  invalidated: string[];
  ws: string;
  call(method: string, p: string, body?: unknown, headers?: Record<string, string>): Promise<{ status: number; body: Record<string, unknown> }>;
}

let server: http.Server | undefined;
afterEach(async () => {
  await new Promise<void>((r) => (server ? server.close(() => r()) : r()));
  server = undefined;
});

async function start(
  opts: {
    auditFails?: boolean;
    providers?: Record<string, string>;
    defaultProvider?: string;
    jobs?: AutomationJob[];
    config?: Record<string, unknown>;
  } = {},
): Promise<Harness> {
  const ws = tempDir("vs-isetup-ws-");
  const providers = Object.fromEntries(Object.entries(opts.providers ?? { bedrock: "bedrock" }).map(([k, type]) => [k, type === "cli" ? { type, cli: "claude" } : { type }]));
  const config = ConfigSchema.parse({ providers, defaultProvider: opts.defaultProvider ?? "bedrock", workspaceRoots: [ws], timezone: "UTC", ...(opts.config ?? {}) });
  const audits: AuditEntry[] = [];
  const saves: Record<string, unknown>[] = [];
  const jobs = [...(opts.jobs ?? [])];
  const invalidated: string[] = [];
  const mod = createInboxSetup({
    config,
    saveHome: (patch) => {
      const parsed = ConfigSchema.safeParse({ ...config, ...patch });
      if (!parsed.success) return { ok: false, error: parsed.error.issues.map((i) => i.message).join("; ") };
      Object.assign(config, parsed.data);
      saves.push(patch);
      return { ok: true };
    },
    automations: { listJobs: () => jobs, putJob: (j) => { const i = jobs.findIndex((x) => x.id === j.id); if (i >= 0) jobs[i] = j; else jobs.push(j); }, invalidate: (id) => invalidated.push(id) },
    paused: () => false,
    audit: (e) => {
      if (opts.auditFails) throw new Error("disk full");
      audits.push(e);
    },
    secrets: () => [],
    log: () => undefined,
    now: () => new Date("2026-11-16T01:00:00Z"),
  });
  const app = express();
  app.use(express.json());
  app.use((req, res, next) => {
    res.locals["auth"] = req.headers["x-test-device"] ? { kind: "device", deviceId: "phone-1" } : { kind: "master" };
    next();
  });
  const api = express.Router();
  mod.registerApiRoutes(api);
  app.use("/api", api);
  server = app.listen(0, "127.0.0.1");
  await new Promise<void>((r) => server!.once("listening", () => r()));
  const port = (server.address() as AddressInfo).port;
  const call: Harness["call"] = (method, p, body, headers = {}) =>
    new Promise((resolve, reject) => {
      const data = body === undefined ? undefined : JSON.stringify(body);
      const r = http.request({ host: "127.0.0.1", port, method, path: `/api${p}`, headers: { "content-type": "application/json", ...(data ? { "content-length": String(Buffer.byteLength(data)) } : {}), ...headers } }, (res) => {
        let text = "";
        res.setEncoding("utf8");
        res.on("data", (c: string) => (text += c));
        res.on("end", () => resolve({ status: res.statusCode ?? 0, body: text ? (JSON.parse(text) as Record<string, unknown>) : {} }));
      });
      r.on("error", reject);
      if (data) r.write(data);
      r.end();
    });
  return { config, audits, saves, jobs, invalidated, ws, call };
}

const stepOf = (v: unknown, id: string) => (v as InboxSetupView).steps.find((s) => s.id === id)!;
const viewOf = (b: Record<string, unknown>) => (b as unknown as SetupActionResult).view;

describe("routes", () => {
  it("a fresh install: both steps one click away", async () => {
    const h = await start();
    const r = await h.call("GET", "/inbox-setup");
    expect(r.status).toBe(200);
    const v = r.body as unknown as InboxSetupView;
    expect(v.steps.map((s) => [s.id, s.state, s.action?.id])).toEqual([
      ["vault", "todo", "create-vault"],
      ["schedule", "todo", "schedule"],
    ]);
    expect(v).toMatchObject({ done: 0, total: 2, fromThisComputer: true, schedule: { time: "06:00", days: [1, 2, 3, 4, 5], enabled: false, provider: "bedrock", providerIsApi: true } });
    expect(v).not.toHaveProperty("slack");
  });

  it("what is missing from this computer is a step for you, with nothing to click", async () => {
    const h = await start({ providers: { claude: "cli" }, defaultProvider: "claude" });
    const v = (await h.call("GET", "/inbox-setup")).body as unknown as InboxSetupView;
    expect(v.steps.map((s) => [s.id, s.state, s.action?.id])).toEqual([
      ["vault", "todo", "create-vault"],
      ["schedule", "blocked", undefined],
    ]);
    expect(stepOf(v, "schedule").detail).toContain("The Daily brief needs an AI service with a key, such as AWS Bedrock.");
  });

  it("create-vault: a small vault in the workspace, saved as the vault; a second press changes nothing", async () => {
    const h = await start();
    const r = await h.call("POST", "/inbox-setup/create-vault", {});
    expect(r.status).toBe(200);
    const vault = path.join(fs.realpathSync(h.ws), "Vault");
    expect(h.config.vault).toEqual({ root: vault, dailyDir: "Daily" });
    expect(fs.existsSync(path.join(vault, "Daily", "2026-11-16.md"))).toBe(true);
    expect(fs.existsSync(path.join(vault, "Digests"))).toBe(true);
    expect(stepOf(viewOf(r.body), "vault").state).toBe("done");
    const again = await h.call("POST", "/inbox-setup/create-vault", {});
    expect(again.body["message"]).toContain("everything was already there");
  });

  it("schedule: turns on the newest Daily brief job on Bedrock, without adding a third", async () => {
    const job = (id: string, updatedAt: number): AutomationJob => ({ id, name: "Daily brief", kind: "morning-brief", prompt: "", schedule: { kind: "cron", expr: "30 7 * * 1-5" }, approvalMode: "trust-reads", enabled: false, createdAt: 1, updatedAt });
    const h = await start({ jobs: [job("j-old", 1), job("j-new", 2)] });
    expect((await h.call("POST", "/inbox-setup/schedule", { time: "25:00", days: [1] })).status).toBe(400);
    expect((await h.call("POST", "/inbox-setup/schedule", { time: "06:00", days: [] })).status).toBe(400);
    const r = await h.call("POST", "/inbox-setup/schedule", { time: "06:00", days: [1, 2, 3, 4, 5] });
    expect(r.status).toBe(200);
    expect(r.body["message"]).toBe("The Daily brief runs weekdays at 06:00 on bedrock.");
    expect(h.jobs.map((j) => [j.id, j.enabled])).toEqual([["j-old", false], ["j-new", true]]);
    expect(h.jobs[1]).toMatchObject({ schedule: { kind: "cron", expr: "0 6 * * 1-5" }, provider: "bedrock", approvalMode: "trust-reads" });
    expect(h.invalidated).toEqual(["j-new"]);
    expect(viewOf(r.body).schedule).toMatchObject({ enabled: true, time: "06:00", days: [1, 2, 3, 4, 5] });
    expect(stepOf(viewOf(r.body), "schedule")).toMatchObject({ state: "done" });
    expect(h.audits.at(-1)?.args).toEqual({ action: "schedule", time: "06:00", days: [1, 2, 3, 4, 5] });
  });

  it("schedule with no job adds the Daily brief job; with only a personal CLI sign-in it is refused", async () => {
    const h = await start();
    expect((await h.call("POST", "/inbox-setup/schedule", { time: "07:15", days: [1, 3, 5] })).status).toBe(200);
    expect(h.jobs).toEqual([expect.objectContaining({ kind: "morning-brief", name: "Daily brief", enabled: true, provider: "bedrock", schedule: { kind: "cron", expr: "15 7 * * 1,3,5" } })]);
    const cli = await start({ providers: { claude: "cli" }, defaultProvider: "claude" });
    const r = await cli.call("POST", "/inbox-setup/schedule", { time: "06:00", days: [1] });
    expect(r.status).toBe(422);
    expect(cli.jobs).toEqual([]);
  });

  it("this computer only: a paired phone or a published address starts nothing; the audit is fail-closed", async () => {
    const h = await start();
    const phone = await h.call("POST", "/inbox-setup/schedule", { time: "06:00", days: [1] }, { "x-test-device": "1" });
    expect(phone.status).toBe(403);
    expect(String(phone.body["error"])).toContain("paired phone");
    expect((await h.call("POST", "/inbox-setup/create-vault", {}, { host: "studio.example.net" })).status).toBe(403);
    expect(((await h.call("GET", "/inbox-setup", undefined, { "x-test-device": "1" })).body as unknown as InboxSetupView).fromThisComputer).toBe(false);
    expect(h.audits).toEqual([]);
    expect(h.jobs).toEqual([]);
    expect((await h.call("POST", "/inbox-setup/nonsense", {})).status).toBe(404);
    expect((await h.call("POST", "/inbox-setup/create-vault", { extra: 1 })).status).toBe(400);
    for (const removed of ["connect-outlook", "connect-slack", "find-dm", "send-test", "confirm-dm"]) {
      expect((await h.call("POST", `/inbox-setup/${removed}`, {})).status).toBe(404);
    }

    const broken = await start({ auditFails: true });
    const r = await broken.call("POST", "/inbox-setup/create-vault", {});
    expect(r.status).toBe(500);
    expect(String(r.body["error"])).toContain("audit log could not be written");
    expect(fs.existsSync(path.join(broken.ws, "Vault"))).toBe(false);
  });
});
