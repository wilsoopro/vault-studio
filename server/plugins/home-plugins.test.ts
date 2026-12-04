/**
 * server/plugins/home-plugins.test.ts — wave 9: the staged LOCAL home
 * plugins under `<repo>/.home-plugins/` (git-excluded; they are not part of
 * the repo) load through the real loader, register as Apps, and their
 * summary() always resolves to a valid status.
 *
 * Skipped when the staging folder is absent, so the repo gate stays portable.
 * Hermetic: each plugin's data folder and the bot's status URL point at
 * empty temp folders and a closed loopback port (fetch failure is part of
 * what is checked), so nothing real is read.
 */
import { describe, it, expect, beforeAll, afterAll } from "vitest";
import express from "express";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import type { AddressInfo } from "node:net";
import { fileURLToPath } from "node:url";
import { PluginRegistry, SUMMARY_STATES } from "./api.js";
import { loadHomePlugins } from "./loader.js";

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..");
const staging = path.join(repoRoot, ".home-plugins");
const STAGED = ["carrybot", "kiro-guard"].filter((id) => fs.existsSync(path.join(staging, id, "plugin.mjs")));

const ENV_KEYS = ["VAULT_CARRYBOT_DIR", "VAULT_CARRYBOT_URL", "VAULT_KIRO_GUARD_DIR"] as const;

describe.skipIf(STAGED.length === 0)("staged home plugins (.home-plugins)", () => {
  let tmp: string;
  let reg: PluginRegistry;
  const saved: Partial<Record<(typeof ENV_KEYS)[number], string | undefined>> = {};

  beforeAll(async () => {
    tmp = fs.mkdtempSync(path.join(os.tmpdir(), "vs-home-plugins-"));
    for (const k of ENV_KEYS) saved[k] = process.env[k];
    process.env.VAULT_CARRYBOT_DIR = path.join(tmp, "no-bot");
    // Port 1 on loopback: nothing listens, so the fetch fails fast.
    process.env.VAULT_CARRYBOT_URL = "http://127.0.0.1:1/";
    process.env.VAULT_KIRO_GUARD_DIR = path.join(tmp, "no-guard", "repo");
    const plugins = path.join(tmp, "plugins");
    fs.mkdirSync(plugins);
    for (const id of STAGED) fs.cpSync(path.join(staging, id), path.join(plugins, id), { recursive: true });
    reg = new PluginRegistry();
    const report = await loadHomePlugins(plugins, reg, () => {});
    expect(report.rejected).toEqual([]);
    expect(report.loaded.sort()).toEqual([...STAGED].sort());
  });

  afterAll(() => {
    for (const k of ENV_KEYS) {
      if (saved[k] === undefined) delete process.env[k];
      else process.env[k] = saved[k];
    }
    fs.rmSync(tmp, { recursive: true, force: true });
  });

  it("each registers as an App with a panel and a summary", () => {
    for (const id of STAGED) {
      const info = reg.list().find((p) => p.id === id);
      expect(info, id).toMatchObject({ source: "home", hasPanel: true, hasSummary: true, nav: { section: "Apps" } });
    }
  });

  it("each summary() resolves to a valid state, even with no data and no bot", async () => {
    for (const id of STAGED) {
      const s = await reg.summary(id, 3000, () => {});
      expect(s, id).toBeDefined();
      expect(SUMMARY_STATES, id).toContain(s!.state);
      expect(s!.headline.length, id).toBeGreaterThan(0);
    }
    if (STAGED.includes("carrybot")) expect((await reg.summary("carrybot", 3000, () => {}))?.state).toBe("error");
    if (STAGED.includes("kiro-guard")) expect(await reg.summary("kiro-guard", 3000, () => {})).toMatchObject({ state: "off", headline: "Project folder not found" });
  });

  it("each serves a sandboxed panel and a read-only /status", async () => {
    const app = express();
    app.use("/api/plugins", reg.router());
    const server = app.listen(0, "127.0.0.1");
    await new Promise<void>((r) => server.once("listening", () => r()));
    try {
      const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}/api/plugins`;
      for (const id of STAGED) {
        const panel = await fetch(`${base}/${id}/panel`);
        expect(panel.status, id).toBe(200);
        expect(panel.headers.get("content-security-policy"), id).toContain("sandbox allow-scripts");
        const status = await fetch(`${base}/${id}/status`);
        expect(status.status, id).toBe(200);
        const body = JSON.stringify(await status.json());
        // Home paths never reach the browser.
        expect(body, id).not.toContain(os.homedir());
        // No write routes.
        expect((await fetch(`${base}/${id}/status`, { method: "POST" })).status, id).toBe(404);
      }
    } finally {
      await new Promise<void>((r) => server.close(() => r()));
    }
  });
});
