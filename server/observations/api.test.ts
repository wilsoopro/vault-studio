/**
 * server/observations/api.test.ts — the observations HTTP surface over the built
 * app: auth, listing, limit, clear, and on-disk redaction. The capture itself is
 * exercised by capture.test.ts; here we seed the store directly (via the data
 * home file) and assert the read/clear routes behave.
 *
 * Probe secrets are assembled from parts so this source carries no forbidden
 * literal (the repo-wide leak-scan reads test files too).
 */
import { describe, it, expect, beforeEach, afterEach } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import type { Server } from "node:http";
import type { AddressInfo } from "node:net";
import { createApp } from "../index.js";
import { studioPaths } from "../config.js";
import { ConfigSchema, type Observation } from "../../shared/types.js";
import { ObservationStore } from "./store.js";

const AWS_KEY = "AKIA" + "ABCDEFGHIJKLMNOP";

let home: string;
let server: Server;
let base: string;
let token: string;
let paths: ReturnType<typeof studioPaths>;

beforeEach(async () => {
  home = fs.mkdtempSync(path.join(os.tmpdir(), "vs-observations-home-"));
  paths = studioPaths(home);
  const config = ConfigSchema.parse({ providers: { mock: { type: "mock" } }, defaultProvider: "mock" });
  const ctx = createApp({ config, paths, kiroAgentsDir: null });
  token = ctx.token;
  server = ctx.app.listen(0, "127.0.0.1");
  await new Promise<void>((resolve) => server.once("listening", () => resolve()));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});

afterEach(async () => {
  await new Promise<void>((resolve) => server.close(() => resolve()));
  fs.rmSync(home, { recursive: true, force: true });
});

const H = () => ({ "x-vault-token": token, "content-type": "application/json" });

async function api<T>(method: string, p: string): Promise<{ status: number; body: T }> {
  const res = await fetch(`${base}${p}`, { method, headers: H() });
  return { status: res.status, body: (await res.json().catch(() => ({}))) as T };
}

describe("observations API", () => {
  it("requires auth", async () => {
    const res = await fetch(`${base}/api/observations`, { method: "GET" });
    expect(res.status).toBe(401);
  });

  it("lists seeded observations newest-first and honours a limit", async () => {
    const store = new ObservationStore(paths.observationsJson);
    for (let i = 0; i < 5; i++) store.record({ session: "s", tool: `t_${i}`, outcome: "ok", args: { i }, result: "" });

    const all = await api<{ observations: Observation[] }>("GET", "/api/observations");
    expect(all.status).toBe(200);
    expect(all.body.observations).toHaveLength(5);
    expect(all.body.observations[0]!.tool).toBe("t_4");

    const two = await api<{ observations: Observation[] }>("GET", "/api/observations?limit=2");
    expect(two.body.observations).toHaveLength(2);
  });

  it("clears observations", async () => {
    const store = new ObservationStore(paths.observationsJson);
    store.record({ session: "s", tool: "t", outcome: "ok", args: {}, result: "" });
    const del = await api<{ ok: boolean }>("DELETE", "/api/observations");
    expect(del.body.ok).toBe(true);
    const after = await api<{ observations: Observation[] }>("GET", "/api/observations");
    expect(after.body.observations).toEqual([]);
  });

  it("never serves a secret that was in a captured arg (redacted on write)", async () => {
    const store = new ObservationStore(paths.observationsJson);
    store.record({ session: "s", tool: "http", outcome: "ok", args: { key: AWS_KEY }, result: "" });
    const raw = fs.readFileSync(paths.observationsJson, "utf8");
    expect(raw).not.toContain(AWS_KEY);
    const res = await api<{ observations: Observation[] }>("GET", "/api/observations");
    expect(JSON.stringify(res.body)).not.toContain(AWS_KEY);
  });
});
