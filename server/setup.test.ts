/**
 * server/setup.test.ts — S7: GET /api/setup/status and POST /api/setup/complete.
 * A fresh home reads as not finished with every step open; then each step is
 * done through the EXISTING routes (provider save + test, bundled prices,
 * budget, roots, vault) and the status follows; finishing writes setup.json
 * (0600) and the status reads complete. Also: a provider edited after its
 * test reads untested again, a damaged setup.json re-opens the wizard, the
 * CLI probe runs only for ?cli=1, and the routes are token-gated.
 */
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { ConfigSchema, type SetupStatus } from "../shared/types.js";
import { loadConfig } from "./config.js";
import { MockProvider } from "./providers/mock.js";
import { createSetup, providerFingerprint } from "./setup.js";
import { startHarness, type Harness } from "./wave4-testing.js";

let h: Harness;
/** A folder outside the first root and the fake user home: the root the wizard picks. */
let picked: string;

beforeEach(async () => {
  h = await startHarness("vs-setup-", {
    config: {
      providers: { mock: { type: "mock" }, bedrock: { type: "bedrock", region: "us-east-1" } },
      // The shipped default: the repo folder (".", resolved against the server's cwd).
      workspaceRoots: ["."],
    },
    app: (fx) => ({ userHome: path.join(fx.root, "fakehome"), providerFactory: () => new MockProvider() }),
  });
  fs.mkdirSync(path.join(h.fx.root, "fakehome"), { recursive: true });
  picked = fs.realpathSync(fs.mkdtempSync(path.join(path.dirname(h.fx.root), "vs-setup-picked-")));
  fs.mkdirSync(path.join(picked, "notes"));
});

afterEach(async () => {
  await h.close();
  fs.rmSync(picked, { recursive: true, force: true });
});

const status = async (q = ""): Promise<SetupStatus> => {
  const r = await h.api<SetupStatus>("GET", `/setup/status${q}`);
  expect(r.status).toBe(200);
  return r.body;
};

describe("setup status: fresh home, then every step through the existing routes", () => {
  it("starts incomplete with each step open, follows each write, and completes", async () => {
    const fresh = await status();
    expect(fresh.complete).toBe(false);
    expect(fresh.completedAt).toBeNull();
    expect(fresh.steps.provider).toEqual({ name: "mock", type: "mock", configured: true, tested: false, done: false });
    expect(fresh.steps.prices).toEqual({ count: 0, done: false });
    expect(fresh.steps.budget).toEqual({ mode: "off", monthlyUsd: 0, done: false });
    expect(fresh.steps.folders).toEqual({ roots: 1, custom: false, brain: 0, done: false });
    expect(fresh.steps.safety).toEqual({ chosen: false, done: false });
    expect(fresh.steps.vault).toEqual({ set: false, done: false });
    expect(fresh.steps.cli).toEqual({ checked: false, loggedIn: [], chat: [], done: false });
    expect(fs.existsSync(path.join(h.home, "setup.json"))).toBe(false);

    // Step 1: switch the default to bedrock (saved, not tested yet), then test it.
    const providers = { mock: { type: "mock" }, bedrock: { type: "bedrock", region: "eu-west-1", profile: "work" } };
    expect((await h.api("POST", "/config", { providers, defaultProvider: "bedrock", approvalDefault: "ask" })).status).toBe(200);
    expect((await status()).steps.provider).toEqual({ name: "bedrock", type: "bedrock", configured: true, tested: false, done: false });
    const t = await h.api<{ ok: boolean }>("POST", "/providers/test", { name: "bedrock", provider: providers.bedrock });
    expect(t.body.ok).toBe(true);
    expect((await status()).steps.provider).toEqual({ name: "bedrock", type: "bedrock", configured: true, tested: true, done: true });
    // The test is remembered without completing the wizard.
    expect((await status()).complete).toBe(false);

    // Step 2: bundled prices + a warn budget of $50.
    const bundled = await h.api<Record<string, unknown>>("GET", "/usage/prices/bundled");
    expect((await h.api("POST", "/usage/prices/import", bundled.body)).status).toBe(200);
    expect((await h.api("POST", "/usage/budget", { mode: "warn", monthlyUsd: 50 })).status).toBe(200);
    // Step 3: a picked root replaces the repo default, then the vault inside it.
    expect((await h.api("PUT", "/config/roots", { workspaceRoots: [picked] })).status).toBe(200);
    expect((await h.api("POST", "/config/home", { vault: { root: path.join(picked, "notes") } })).status).toBe(200);

    const mid = await status();
    expect(mid.steps.prices.done).toBe(true);
    expect(mid.steps.prices.count).toBeGreaterThan(0);
    expect(mid.steps.budget).toEqual({ mode: "warn", monthlyUsd: 50, done: true });
    expect(mid.steps.folders).toEqual({ roots: 1, custom: true, brain: 0, done: true });
    expect(mid.steps.vault).toEqual({ set: true, done: true });
    expect(mid.complete).toBe(false);

    // Step 5: Done.
    const done = await h.api<SetupStatus>("POST", "/setup/complete", {});
    expect(done.status).toBe(200);
    expect(done.body.complete).toBe(true);
    expect(done.body.completedAt).toMatch(/^\d{4}-\d{2}-\d{2}T/);
    const file = path.join(h.home, "setup.json");
    if (process.platform !== "win32") expect(fs.statSync(file).mode & 0o777).toBe(0o600); // NTFS has no POSIX mode bits
    const onDisk = JSON.parse(fs.readFileSync(file, "utf8")) as { completedAt: string; tested: Record<string, { fp: string }> };
    expect(Object.keys(onDisk.tested)).toEqual(["bedrock"]);
    expect(JSON.stringify(onDisk)).not.toMatch(/eu-west-1|work/);
    expect((await status()).complete).toBe(true);
    // No new key in config.json.
    expect(fs.readFileSync(path.join(h.home, "config.json"), "utf8")).not.toMatch(/"setup"|completedAt/);
  });

  it("an edit to a tested provider's settings shows it untested again", async () => {
    const providers = { mock: { type: "mock" }, bedrock: { type: "bedrock", region: "us-east-1" } };
    await h.api("POST", "/config", { providers, defaultProvider: "bedrock", approvalDefault: "ask" });
    await h.api("POST", "/providers/test", { name: "bedrock" });
    expect((await status()).steps.provider.tested).toBe(true);
    await h.api("POST", "/config", { providers: { ...providers, bedrock: { type: "bedrock", region: "us-west-2" } }, defaultProvider: "bedrock", approvalDefault: "ask" });
    expect((await status()).steps.provider.tested).toBe(false);
  });

  it("a failed test is not recorded", async () => {
    await h.close();
    h = await startHarness("vs-setup-fail-", {
      config: { providers: { mock: { type: "mock" }, bedrock: { type: "bedrock" } }, defaultProvider: "bedrock" },
      app: {
        providerFactory: () => {
          throw new Error("no credentials");
        },
      },
    });
    const t = await h.api<{ ok: boolean }>("POST", "/providers/test", { name: "bedrock" });
    expect(t.body.ok).toBe(false);
    expect((await status()).steps.provider.tested).toBe(false);
    expect(fs.existsSync(path.join(h.home, "setup.json"))).toBe(false);
  });

  it("a damaged setup.json reads as not finished; the complete route takes an empty object only", async () => {
    fs.writeFileSync(path.join(h.home, "setup.json"), "{not json");
    expect((await status()).complete).toBe(false);
    expect(h.logs.some((l) => l.includes("setup.json is not valid"))).toBe(true);
    expect((await h.api("POST", "/setup/complete", { completedAt: "2000-01-01" })).status).toBe(400);
    expect((await h.api("POST", "/setup/complete", {})).body).toMatchObject({ complete: true });
  });

  it("is token-gated", async () => {
    expect((await fetch(`${h.base}/api/setup/status`)).status).toBe(401);
    expect((await fetch(`${h.base}/api/setup/complete`, { method: "POST" })).status).toBe(401);
    expect((await fetch(`${h.base}/api/setup/safety`, { method: "POST" })).status).toBe(401);
  });
});

describe("the five-step wizard: the safety flag and the folders step", () => {
  const file = () => path.join(h.home, "setup.json");
  const onDisk = () => JSON.parse(fs.readFileSync(file(), "utf8")) as Record<string, unknown>;

  it("POST /setup/safety records the choice; finishing alone does not", async () => {
    // Skip-all: finished, the shipped mode, no safety choice.
    expect((await h.api<SetupStatus>("POST", "/setup/complete", {})).body.steps.safety).toEqual({ chosen: false, done: false });
    expect(onDisk()).toMatchObject({ wizard: 2 });
    expect(onDisk()["safetyChosenAt"]).toBeUndefined();

    expect((await h.api("POST", "/setup/safety", { safetyChosenAt: "2000-01-01" })).status).toBe(400);
    const r = await h.api<SetupStatus>("POST", "/setup/safety", {});
    expect(r.status).toBe(200);
    expect(r.body.steps.safety).toEqual({ chosen: true, done: true });
    expect(String(onDisk()["safetyChosenAt"])).toMatch(/^\d{4}-\d{2}-\d{2}T/);
    // It keeps what was already there, and the file stays private.
    expect(typeof onDisk()["completedAt"]).toBe("string");
    if (process.platform !== "win32") expect(fs.statSync(file()).mode & 0o777).toBe(0o600); // NTFS has no POSIX mode bits
    expect((await status()).steps.safety.chosen).toBe(true);
  });

  it("the choice is recorded without finishing setup", async () => {
    expect((await h.api<SetupStatus>("POST", "/setup/safety", {})).body).toMatchObject({ complete: false, steps: { safety: { chosen: true } } });
  });

  it("back-compat: a setup.json the older wizard wrote still reads, and counts the safety level as chosen", async () => {
    // Exactly what the four-step wizard wrote: no `wizard`, no `safetyChosenAt`.
    fs.writeFileSync(file(), JSON.stringify({ completedAt: "2026-11-30T08:00:00.000Z", tested: {} }), { mode: 0o600 });
    const s = await status();
    expect(s).toMatchObject({ complete: true, completedAt: "2026-11-30T08:00:00.000Z" });
    expect(s.steps.safety).toEqual({ chosen: true, done: true });
    expect(h.logs.some((l) => l.includes("setup.json is not valid"))).toBe(false);
    // Recording a choice later keeps the old fields.
    await h.api("POST", "/setup/safety", {});
    expect(onDisk()).toMatchObject({ completedAt: "2026-11-30T08:00:00.000Z", tested: {} });
  });

  it("back-compat: running the five-step wizard again over an older setup.json keeps the safety level counted", async () => {
    fs.writeFileSync(file(), JSON.stringify({ completedAt: "2026-11-30T08:00:00.000Z" }), { mode: 0o600 });
    // Skip-all in the new wizard: only the finish is posted.
    const done = await h.api<SetupStatus>("POST", "/setup/complete", {});
    expect(done.body.steps.safety.chosen).toBe(true);
    expect(onDisk()).toMatchObject({ wizard: 2, safetyChosenAt: "2026-11-30T08:00:00.000Z" });
    expect(onDisk()["completedAt"]).not.toBe("2026-11-30T08:00:00.000Z");
  });

  it("a mode other than the shipped one counts as chosen", async () => {
    const providers = { mock: { type: "mock" } };
    await h.api("POST", "/config", { providers, defaultProvider: "mock", approvalDefault: "trust-reads" });
    expect((await status()).steps.safety.chosen).toBe(true);
  });

  it("a Vault Brain folder inside the shipped root counts as folders added", async () => {
    expect((await status()).steps.folders.done).toBe(false);
    // The roots are still only the folder Studio ships with, so `custom` stays false.
    const config = ConfigSchema.parse({ workspaceRoots: ["."], brain: { roots: [path.join(process.cwd(), "notes")] } });
    const setup = createSetup({ config, file: file() });
    expect((await setup.status()).steps.folders).toEqual({ roots: 1, custom: false, brain: 1, done: true });
  });
});

describe("createSetup (unit)", () => {
  const dirs: string[] = [];
  afterEach(() => {
    for (const d of dirs.splice(0)) fs.rmSync(d, { recursive: true, force: true });
  });

  it.each(["schema defaults", "shipped example"])("leaves %s unconfigured and untested on a fresh home", async (source) => {
    const config = source === "schema defaults" ? ConfigSchema.parse({}) : loadConfig({ home: h.home });
    const file = path.join(h.home, "setup.json");
    const setup = createSetup({ config, file });
    const fresh = await setup.status();
    expect(fresh.complete).toBe(false);
    expect(fresh.steps.provider).toEqual({ name: "bedrock", type: null, configured: false, tested: false, done: false });
    expect(fs.existsSync(file)).toBe(false);
  });

  it.each(["mock", "bedrock"])("never marks a mock provider named %s ready, even after a recorded test", async (name) => {
    const provider = { type: "mock" as const };
    const config = ConfigSchema.parse({ providers: { [name]: provider }, defaultProvider: name });
    const setup = createSetup({ config, file: path.join(h.home, "setup.json") });
    const expected = { name, type: "mock", configured: true, tested: false, done: false };
    expect((await setup.status()).steps.provider).toEqual(expected);
    setup.recordTest(name, provider);
    expect(setup.read().tested?.[name]?.fp).toBe(providerFingerprint(provider));
    expect((await setup.status()).steps.provider).toEqual(expected);
  });

  it("probes the CLIs only when asked and lists the signed-in ones", async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "vs-setup-unit-"));
    dirs.push(dir);
    const config = ConfigSchema.parse({ providers: { mock: { type: "mock" } }, workspaceRoots: [dir], cliTools: { kiro: { chatEnabled: true } } });
    let calls = 0;
    const setup = createSetup({
      config,
      file: path.join(dir, "setup.json"),
      probeClis: async () => {
        calls++;
        return [
          { id: "claude", installed: true, auth: "login-needed" },
          { id: "kiro", installed: true, auth: "ok" },
          { id: "codex", installed: false, auth: "ok" },
        ];
      },
    });
    const plain = await setup.status();
    expect(calls).toBe(0);
    expect(plain.steps.cli).toEqual({ checked: false, loggedIn: [], chat: ["kiro"], done: false });
    expect(plain.steps.folders.custom).toBe(true);
    const probed = await setup.status({ probeCli: true });
    expect(calls).toBe(1);
    expect(probed.steps.cli).toEqual({ checked: true, loggedIn: ["kiro"], chat: ["kiro"], done: true });
  });

  it("fingerprints settings, not secrets", () => {
    const a = providerFingerprint({ type: "anthropic", apiKey: "k1" });
    expect(providerFingerprint({ type: "anthropic", apiKey: "k2" })).toBe(a);
    expect(providerFingerprint({ type: "anthropic" })).not.toBe(a);
    expect(providerFingerprint({ type: "openai-compatible", baseURL: "http://localhost:11434/v1" })).not.toBe(providerFingerprint({ type: "openai-compatible", baseURL: "http://localhost:1234/v1" }));
  });
});
