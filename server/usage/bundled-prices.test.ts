/**
 * server/usage/bundled-prices.test.ts — S1 onboarding: the shipped public
 * price file and GET /api/usage/prices/bundled.
 *
 * The file must parse with the SAME converter the import route applies (so
 * "Load bundled prices" can never half-apply), and the route serves it as
 * stored, token-gated, read-only.
 */
import { afterEach, describe, expect, it } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import express from "express";
import type { Server } from "node:http";
import type { AddressInfo } from "node:net";
import { BUNDLED_PRICES_FILE, createUsage } from "./api.js";
import { convertPriceImport } from "./prices.js";
import { startHarness, type Harness } from "../wave4-testing.js";

const bundled = JSON.parse(fs.readFileSync(BUNDLED_PRICES_FILE, "utf8")) as { asOf: string; source: string; modelPrices: Record<string, unknown> };

describe("docs/prices/bedrock-public.json", () => {
  it("is in the Studio modelPrices shape with asOf and source, and passes the import converter", () => {
    expect(path.basename(BUNDLED_PRICES_FILE)).toBe("bedrock-public.json");
    expect(bundled.asOf).toBe("2026-10-03");
    expect(bundled.source).toBe("AWS Bedrock public pricing");
    const r = convertPriceImport(bundled);
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.shape).toBe("studio");
    expect(Object.keys(r.prices)).toHaveLength(76);
    for (const p of Object.values(r.prices)) {
      expect(p.inputPerMTok).toBeGreaterThanOrEqual(0);
      expect(p.outputPerMTok).toBeGreaterThanOrEqual(0);
    }
  });
});

describe("GET /api/usage/prices/bundled", () => {
  let h: Harness | undefined;
  let server: Server | undefined;
  afterEach(async () => {
    await h?.close();
    h = undefined;
    if (server) await new Promise<void>((resolve) => server!.close(() => resolve()));
    server = undefined;
  });

  it("requires auth", async () => {
    h = await startHarness("vs-s1-bundled-auth-");
    const res = await fetch(`${h.base}/api/usage/prices/bundled`);
    expect(res.status).toBe(401);
  });

  it("serves the file as stored; posting it to the import route prices all 76 models", async () => {
    h = await startHarness("vs-s1-bundled-load-");
    const got = await h.api<typeof bundled>("GET", "/usage/prices/bundled");
    expect(got.status).toBe(200);
    expect(got.body).toEqual(bundled);
    // Nothing is saved by the GET.
    expect((await h.api<{ modelPrices: unknown }>("GET", "/config")).body.modelPrices).toEqual({});
    const imp = await h.api<{ imported: number; total: number; shape: string }>("POST", "/usage/prices/import", got.body);
    expect(imp.status).toBe(200);
    expect(imp.body).toMatchObject({ imported: 76, total: 76, shape: "studio" });
    expect((await h.api<{ report: { hasPrices: boolean } }>("GET", "/usage")).body.report.hasPrices).toBe(true);
  });

  async function serve(file: string): Promise<string> {
    const app = express();
    const api = express.Router();
    createUsage({ sessions: { list: () => [], load: () => { throw new Error("none"); } }, prices: () => ({}), bundledPricesFile: file }).registerApiRoutes(api);
    app.use("/api", api);
    server = app.listen(0, "127.0.0.1");
    await new Promise<void>((resolve) => server!.once("listening", () => resolve()));
    return `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  }

  it("answers 404 when no file ships and 500 when the file fails the converter", async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "vs-s1-bundled-"));
    try {
      const base = await serve(path.join(dir, "missing.json"));
      const missing = await fetch(`${base}/api/usage/prices/bundled`);
      expect(missing.status).toBe(404);
      expect(((await missing.json()) as { error: string }).error).toMatch(/no bundled price file/);
      await new Promise<void>((resolve) => server!.close(() => resolve()));
      const bad = path.join(dir, "bad.json");
      fs.writeFileSync(bad, JSON.stringify({ modelPrices: { m: { inputPerMTok: -1, outputPerMTok: 1 } } }));
      const base2 = await serve(bad);
      const invalid = await fetch(`${base2}/api/usage/prices/bundled`);
      expect(invalid.status).toBe(500);
      expect(((await invalid.json()) as { error: string }).error).toMatch(/invalid/);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
});
