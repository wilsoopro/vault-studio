import { describe, it, expect } from "vitest";
import express from "express";
import type { AddressInfo } from "node:net";
import { PluginRegistry, SUMMARY_TIMEOUT_MS, type PanelPlugin } from "./api.js";
import { examplePanel, examplePanelData } from "./examplePanel.js";

const EXAMPLE_INFO = {
  id: "example",
  title: "Example Panel",
  hasPanel: true,
  source: "builtin",
  hasSummary: true,
  nav: { section: "Apps", icon: "PuzzlePiece", order: 1000 },
};

describe("PluginRegistry", () => {
  it("registers and lists the example panel", () => {
    const reg = new PluginRegistry();
    reg.register(examplePanel);
    expect(reg.list()).toEqual([EXAMPLE_INFO]);
    expect(reg.get("example")).toBe(examplePanel);
  });

  it("wave 9: a plugin without nav or summary lists hasSummary false and no nav key", () => {
    const reg = new PluginRegistry();
    reg.register({ id: "plain", title: "Plain" });
    expect(reg.list()).toEqual([{ id: "plain", title: "Plain", hasPanel: false, source: "builtin", hasSummary: false }]);
    expect(Object.keys(reg.list()[0]!)).not.toContain("nav");
  });

  it("rejects a duplicate id", () => {
    const reg = new PluginRegistry();
    reg.register(examplePanel);
    expect(() => reg.register(examplePanel)).toThrow(/already registered/);
  });

  it("example panel data is stable", () => {
    expect(examplePanelData().items).toContain("sessions");
  });

  it("serves the catalogue and the mounted route over HTTP", async () => {
    const reg = new PluginRegistry();
    reg.register(examplePanel);
    const app = express();
    app.use("/api/plugins", reg.router());

    // Bind to an ephemeral loopback port, exercise, then close — no lingering server.
    const server = app.listen(0, "127.0.0.1");
    await new Promise<void>((resolve) => server.once("listening", () => resolve()));
    try {
      const port = (server.address() as AddressInfo).port;
      const base = `http://127.0.0.1:${port}`;
      const catalogue = (await (await fetch(`${base}/api/plugins`)).json()) as { plugins: unknown[] };
      expect(catalogue.plugins).toEqual([EXAMPLE_INFO]);
      const data = (await (await fetch(`${base}/api/plugins/example/data`)).json()) as { message: string };
      expect(data.message).toContain("example panel");
      // Wave 9: the summary route.
      const sum = await fetch(`${base}/api/plugins/example/summary`);
      expect(sum.status).toBe(200);
      expect(sum.headers.get("cache-control")).toBe("no-store");
      expect(await sum.json()).toEqual({ state: "ok", headline: "The example app is loaded.", detail: "3 demo items." });
      expect((await fetch(`${base}/api/plugins/nope/summary`)).status).toBe(404);
    } finally {
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  });
});

describe("PluginRegistry.summary (wave 9)", () => {
  const quiet = () => {};
  function regWith(summary: PanelPlugin["summary"]): PluginRegistry {
    const reg = new PluginRegistry();
    reg.register({ id: "s", title: "S", ...(summary ? { summary } : {}) });
    return reg;
  }

  it("caps a call at 3 s by default", () => {
    expect(SUMMARY_TIMEOUT_MS).toBe(3000);
  });

  it("is undefined for an unknown plugin or one with no summary hook", async () => {
    expect(await regWith(undefined).summary("s", 50, quiet)).toBeUndefined();
    expect(await regWith(undefined).summary("nope", 50, quiet)).toBeUndefined();
  });

  it("passes a valid summary through, trimming and capping its text", async () => {
    const reg = regWith(async () => ({ state: "warn", headline: `  ${"h".repeat(300)}  `, detail: "   ", extra: 1 }));
    const s = await reg.summary("s", 50, quiet);
    expect(s).toEqual({ state: "warn", headline: "h".repeat(160) });
  });

  it("a slow summary becomes state error and never rejects", async () => {
    const lines: string[] = [];
    const reg = regWith(() => new Promise((r) => setTimeout(() => r({ state: "ok", headline: "late" }), 500)));
    const s = await reg.summary("s", 30, (m) => lines.push(m));
    expect(s).toEqual({ state: "error", headline: "Status unavailable", detail: "timed out after 30 ms" });
    expect(lines.join("\n")).toContain("plugin s: summary failed");
  });

  it("a throwing summary (sync or async) becomes state error", async () => {
    expect(
      await regWith(() => {
        throw new Error("sync boom");
      }).summary("s", 50, quiet),
    ).toEqual({ state: "error", headline: "Status unavailable", detail: "sync boom" });
    expect(await regWith(async () => Promise.reject(new Error("async boom"))).summary("s", 50, quiet)).toMatchObject({ state: "error", detail: "async boom" });
  });

  it("junk (wrong state, empty headline, not an object) becomes state error", async () => {
    for (const junk of [{ state: "great", headline: "x" }, { state: "ok", headline: "  " }, "ok", null, 42, [{ state: "ok", headline: "x" }]]) {
      const s = await regWith(() => junk).summary("s", 50, quiet);
      expect(s, JSON.stringify(junk)).toMatchObject({ state: "error", headline: "Status unavailable" });
    }
  });

  it("the summary route answers error (200) for a failing hook, not a 500", async () => {
    const reg = regWith(() => {
      throw new Error("route boom");
    });
    const app = express();
    app.use("/api/plugins", reg.router());
    const server = app.listen(0, "127.0.0.1");
    await new Promise<void>((resolve) => server.once("listening", () => resolve()));
    const origWarn = console.warn;
    console.warn = () => {};
    try {
      const port = (server.address() as AddressInfo).port;
      const res = await fetch(`http://127.0.0.1:${port}/api/plugins/s/summary`);
      expect(res.status).toBe(200);
      expect(await res.json()).toEqual({ state: "error", headline: "Status unavailable", detail: "route boom" });
    } finally {
      console.warn = origWarn;
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  });
});
