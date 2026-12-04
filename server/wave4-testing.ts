/**
 * server/wave4-testing.ts — a shared harness for the wave 4 tests (Command
 * Centre snapshot, saved commands, Command Deck gaps, Pipeline). Not a test
 * file itself (vitest only collects *.test.ts).
 *
 * It boots a real app on a loopback port with a temp data home inside a temp
 * workspace root (a git fixture repo lives there too), the mock provider and
 * no Kiro agent import, and gives typed JSON helpers that carry the UI token.
 */
import fs from "node:fs";
import path from "node:path";
import type { Server } from "node:http";
import type { AddressInfo } from "node:net";
import { createApp, type AppContext, type CreateAppOptions } from "./index.js";
import { studioPaths } from "./config.js";
import { ConfigSchema } from "../shared/types.js";
import { makeFixtureRepo, type FixtureRepo } from "./builds/testing.js";

export interface Harness {
  fx: FixtureRepo;
  home: string;
  base: string;
  token: string;
  ctx: AppContext;
  logs: string[];
  api: <T = Record<string, unknown>>(method: string, p: string, body?: unknown) => Promise<{ status: number; body: T }>;
  close: () => Promise<void>;
}

export interface HarnessOptions {
  /** Extra config keys merged over the defaults (mock provider, workspace root = the temp root). */
  config?: Record<string, unknown>;
  /** Extra createApp options (engines, provider factory, ...); a function gets the fixture repo first. */
  app?: Partial<CreateAppOptions> | ((fx: FixtureRepo) => Partial<CreateAppOptions>);
  /** Files to write into the data home before the app is built (relative path -> content). */
  homeFiles?: Record<string, string>;
}

export async function startHarness(prefix: string, opts: HarnessOptions = {}): Promise<Harness> {
  const fx = makeFixtureRepo(prefix);
  const home = path.join(fx.root, "home");
  fs.mkdirSync(home);
  for (const [rel, content] of Object.entries(opts.homeFiles ?? {})) {
    const abs = path.join(home, rel);
    fs.mkdirSync(path.dirname(abs), { recursive: true });
    fs.writeFileSync(abs, content);
  }
  const logs: string[] = [];
  const config = ConfigSchema.parse({
    providers: { mock: { type: "mock" } },
    defaultProvider: "mock",
    defaultModel: "mock-small",
    workspaceRoots: [fx.root],
    ...(opts.config ?? {}),
  });
  const ctx = createApp({
    config,
    paths: studioPaths(home),
    kiroAgentsDir: null,
    sandbox: () => ({ mode: "none" }),
    log: (m) => logs.push(m),
    historyHome: fx.root,
    // Overhaul review M1: the Files view's credential deny list reads this
    // home, never the real one (whose ~/.kiro may hold the temp folder).
    userHome: fx.root,
    ...(typeof opts.app === "function" ? opts.app(fx) : (opts.app ?? {})),
  });
  await ctx.pluginsReady;
  const server: Server = ctx.app.listen(0, "127.0.0.1");
  await new Promise<void>((r) => server.once("listening", () => r()));
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  const api = async <T = Record<string, unknown>>(method: string, p: string, body?: unknown): Promise<{ status: number; body: T }> => {
    const res = await fetch(`${base}/api${p}`, {
      method,
      headers: { "x-vault-token": ctx.token, "content-type": "application/json" },
      ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
    });
    return { status: res.status, body: (await res.json().catch(() => ({}))) as T };
  };
  return {
    fx,
    home,
    base,
    token: ctx.token,
    ctx,
    logs,
    api,
    close: async () => {
      await ctx.close();
      server.closeAllConnections();
      await new Promise<void>((r) => server.close(() => r()));
      fx.cleanup();
    },
  };
}

/** Poll `check` every 25 ms until it returns a value (or throw after `ms`). */
export async function waitFor<T>(check: () => Promise<T | undefined>, ms = 5000): Promise<T> {
  const until = Date.now() + ms;
  for (;;) {
    const v = await check();
    if (v !== undefined) return v;
    if (Date.now() > until) throw new Error("waitFor timed out");
    await new Promise((r) => setTimeout(r, 25));
  }
}
