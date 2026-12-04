/**
 * server/dev-origins.test.ts — S6 (gap 7): in dev the browser's Origin is the
 * Vite dev server (http://localhost:5173), which the API refused. Its origins
 * join the allowlist ONLY when NODE_ENV is not "production" AND the operator
 * asked for it (--dev-origins or VAULT_STUDIO_DEV_ORIGINS=1); and the Vite
 * proxy follows VAULT_STUDIO_PORT instead of a hardcoded 5480.
 */
import { afterEach, describe, expect, it, vi } from "vitest";
import { ConfigSchema } from "../shared/types.js";
import { DEV_ORIGINS, devOriginsWanted, resolveListen } from "./auth.js";

const cfg = ConfigSchema.parse({});

describe("dev origins", () => {
  it("are off by default, with or without NODE_ENV", () => {
    for (const env of [{}, { NODE_ENV: "development" }, { NODE_ENV: "production" }]) {
      const r = resolveListen(cfg, env, ["node", "server/index.ts"]);
      expect(r.devOrigins).toBe(false);
      for (const o of DEV_ORIGINS) expect(r.allowedOrigins.has(o)).toBe(false);
    }
  });

  it("join the allowlist with --dev-origins or VAULT_STUDIO_DEV_ORIGINS=1 outside production", () => {
    expect(DEV_ORIGINS).toEqual(["http://localhost:5173", "http://127.0.0.1:5173"]);
    for (const [env, argv] of [
      [{}, ["node", "server/index.ts", "--dev-origins"]],
      [{ VAULT_STUDIO_DEV_ORIGINS: "1" }, ["node", "server/index.ts"]],
      [{ NODE_ENV: "development", VAULT_STUDIO_DEV_ORIGINS: "1" }, []],
    ] as const) {
      const r = resolveListen(cfg, env, argv);
      expect(r.devOrigins).toBe(true);
      for (const o of DEV_ORIGINS) expect(r.allowedOrigins.has(o)).toBe(true);
    }
  });

  it("never in production, even when asked", () => {
    expect(devOriginsWanted({ NODE_ENV: "production", VAULT_STUDIO_DEV_ORIGINS: "1" }, ["--dev-origins"])).toBe(false);
    // Only the exact value 1 counts.
    expect(devOriginsWanted({ VAULT_STUDIO_DEV_ORIGINS: "true" }, [])).toBe(false);
  });
});

describe("vite dev proxy", () => {
  afterEach(() => {
    vi.unstubAllEnvs();
    vi.resetModules();
  });
  const targets = async () => {
    const mod = (await import("../vite.config.js")) as { default: { server: { proxy: Record<string, { target: string }> } } };
    return Object.fromEntries(Object.entries(mod.default.server.proxy).map(([k, v]) => [k, v.target]));
  };

  it("targets 5480 by default and VAULT_STUDIO_PORT when set; /logout stays proxied", async () => {
    vi.stubEnv("VAULT_STUDIO_PORT", "");
    const def = await targets();
    expect(def["/api"]).toBe("http://127.0.0.1:5480");
    expect(Object.keys(def).sort()).toEqual(["/api", "/login", "/logout", "/pair"]);
    vi.resetModules();
    vi.stubEnv("VAULT_STUDIO_PORT", "5490");
    expect(new Set(Object.values(await targets()))).toEqual(new Set(["http://127.0.0.1:5490"]));
  });

  it("refuses an invalid port", async () => {
    vi.stubEnv("VAULT_STUDIO_PORT", "not-a-port");
    await expect(targets()).rejects.toThrow(/VAULT_STUDIO_PORT/);
  });
});
