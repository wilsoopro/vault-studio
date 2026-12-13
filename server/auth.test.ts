import { describe, it, expect, beforeEach, afterEach } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import {
  ensureToken,
  resolveBindHost,
  isLoopbackHost,
  extractToken,
  tokensMatch,
  buildAllowedOrigins,
  requireAuth,
} from "./auth.js";
import { loadConfig, resolveHome, studioPaths } from "./config.js";

let tmp: string;

beforeEach(() => {
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), "vs-auth-"));
});
afterEach(() => {
  fs.rmSync(tmp, { recursive: true, force: true });
});

/** Minimal fake Express req/res for middleware tests (no network). */
function fakeReq(headers: Record<string, string> = {}, query: Record<string, string> = {}) {
  return { headers, query } as unknown as import("express").Request;
}
function fakeRes() {
  const res: {
    statusCode?: number;
    body?: unknown;
    status: (c: number) => typeof res;
    json: (b: unknown) => typeof res;
  } = {
    status(c: number) {
      this.statusCode = c;
      return this;
    },
    json(b: unknown) {
      this.body = b;
      return this;
    },
  };
  return res;
}

describe("auth: token generation", () => {
  it("creates a 64-hex-char token with 0600 perms on first run", () => {
    const tokenPath = path.join(tmp, "token");
    const token = ensureToken(tokenPath);
    expect(token).toMatch(/^[0-9a-f]{64}$/);
    const mode = fs.statSync(tokenPath).mode & 0o777;
    if (process.platform !== "win32") expect(mode).toBe(0o600); // NTFS has no POSIX mode bits
  });

  it("returns the same token on a second call (idempotent)", () => {
    const tokenPath = path.join(tmp, "token");
    const a = ensureToken(tokenPath);
    const b = ensureToken(tokenPath);
    expect(a).toBe(b);
  });
});

describe("auth: bind host policy", () => {
  it("allows loopback hosts", () => {
    expect(isLoopbackHost("127.0.0.1")).toBe(true);
    expect(resolveBindHost({ bindHost: "127.0.0.1", allowRemote: false }).remote).toBe(false);
  });

  it("refuses non-loopback bind without allowRemote", () => {
    expect(() => resolveBindHost({ bindHost: "0.0.0.0", allowRemote: false })).toThrow(/non-loopback/);
  });

  it("permits non-loopback bind when allowRemote is true", () => {
    const r = resolveBindHost({ bindHost: "0.0.0.0", allowRemote: true });
    expect(r.remote).toBe(true);
  });
});

describe("auth: token extraction + comparison", () => {
  it("reads token from header, cookie, then query", () => {
    expect(extractToken(fakeReq({ "x-vault-token": "hdr" }))).toBe("hdr");
    expect(extractToken(fakeReq({ cookie: "vault_token=cke" }))).toBe("cke");
    expect(extractToken(fakeReq({}, { token: "qry" }))).toBe("qry");
    expect(extractToken(fakeReq({}))).toBeUndefined();
  });

  it("compares tokens in constant time, length-safe", () => {
    expect(tokensMatch("abc", "abc")).toBe(true);
    expect(tokensMatch("abc", "abd")).toBe(false);
    expect(tokensMatch("abc", "abcd")).toBe(false);
  });
});

describe("auth: requireAuth middleware", () => {
  const token = "deadbeef";
  const allowedOrigins = buildAllowedOrigins("127.0.0.1", 5480, false);
  const mw = requireAuth({ token, allowedOrigins });

  it("rejects a disallowed Origin with 403", () => {
    const res = fakeRes();
    let nexted = false;
    mw(fakeReq({ origin: "http://evil.example", "x-vault-token": token }), res as never, () => {
      nexted = true;
    });
    expect(res.statusCode).toBe(403);
    expect(nexted).toBe(false);
  });

  it("rejects a missing/bad token with 401", () => {
    const res = fakeRes();
    mw(fakeReq({ "x-vault-token": "wrong" }), res as never, () => {});
    expect(res.statusCode).toBe(401);
  });

  it("passes a valid token with an allowed Origin", () => {
    const res = fakeRes();
    let nexted = false;
    mw(fakeReq({ origin: "http://localhost:5480", "x-vault-token": token }), res as never, () => {
      nexted = true;
    });
    expect(nexted).toBe(true);
    expect(res.statusCode).toBeUndefined();
  });

  it("passes a valid token with NO Origin header (curl/same-process)", () => {
    const res = fakeRes();
    let nexted = false;
    mw(fakeReq({ "x-vault-token": token }), res as never, () => {
      nexted = true;
    });
    expect(nexted).toBe(true);
  });
});

describe("config: resolveHome + loadConfig", () => {
  it("resolves VAULT_STUDIO_HOME from env, else ~/.vault-studio", () => {
    expect(resolveHome({ VAULT_STUDIO_HOME: "/x/y" })).toBe(path.resolve("/x/y"));
    expect(resolveHome({})).toBe(path.join(os.homedir(), ".vault-studio"));
  });

  it("merges user config.json over example defaults", () => {
    const home = tmp;
    fs.writeFileSync(
      studioPaths(home).configJson,
      JSON.stringify({ port: 9999, approvalDefault: "trust" }),
    );
    // No example path -> schema defaults supply the rest.
    const cfg = loadConfig({ home, examplePath: path.join(tmp, "nope.json") });
    expect(cfg.port).toBe(9999);
    expect(cfg.approvalDefault).toBe("trust");
    expect(cfg.bindHost).toBe("127.0.0.1");
    expect(cfg.defaultModel).toBeUndefined();
  });

  it("first run (empty home, shipped example) selects Bedrock without configuring any provider", () => {
    const cfg = loadConfig({ home: tmp });
    expect(cfg.defaultProvider).toBe("bedrock");
    expect(cfg.providers).toEqual({});
    expect(cfg.defaultModel).toBeUndefined();
  });
});
