/**
 * server/pairing.test.ts — one-time phone pairing codes (qr-pair).
 *
 * Pure units: the in-memory code store (128-bit, base64url, single use, 120 s
 * TTL, at most 5 live, every lookup compares against EVERY live code), the
 * per-IP failure limiter for GET /pair, and VAULT_STUDIO_PUBLIC_URL parsing.
 * The HTTP routes are covered in server/login.test.ts.
 */
import { describe, it, expect } from "vitest";
import crypto from "node:crypto";
import { ConfigSchema } from "../shared/types.js";
import { parsePublicUrl, resolveListen } from "./auth.js";
import { createFailureLimiter, createPairingStore, PAIR_MAX_LIVE, PAIR_TTL_MS } from "./pairing.js";

/** A controllable clock. */
function clock(start = 1_000_000) {
  let t = start;
  return { now: () => t, advance: (ms: number) => (t += ms) };
}

describe("pairing store: codes", () => {
  it("defaults: 120 s TTL and 5 live codes", () => {
    expect(PAIR_TTL_MS).toBe(120_000);
    expect(PAIR_MAX_LIVE).toBe(5);
  });

  it("issues a 128-bit base64url code with an expiry TTL ms from now", () => {
    const c = clock();
    const store = createPairingStore({ now: c.now });
    const { code, expiresAt } = store.issue();
    // 16 random bytes -> 22 base64url characters, no padding.
    expect(code).toMatch(/^[A-Za-z0-9_-]{22}$/);
    expect(Buffer.from(code, "base64url")).toHaveLength(16);
    expect(expiresAt).toBe(c.now() + PAIR_TTL_MS);
  });

  it("draws the code from the injected crypto source (16 bytes)", () => {
    const asked: number[] = [];
    const store = createPairingStore({
      randomBytes: (n) => {
        asked.push(n);
        return Buffer.alloc(n, 7);
      },
    });
    expect(store.issue().code).toBe(Buffer.alloc(16, 7).toString("base64url"));
    expect(asked).toEqual([16]);
  });

  it("issues a different code each time", () => {
    const store = createPairingStore({});
    const codes = new Set(Array.from({ length: 5 }, () => store.issue().code));
    expect(codes.size).toBe(5);
  });

  it("a code works exactly once", () => {
    const store = createPairingStore({});
    const { code } = store.issue();
    expect(store.consume(code)).toBe(true);
    expect(store.consume(code)).toBe(false);
    expect(store.liveCount()).toBe(0);
  });

  it("an unknown, empty or malformed code is refused", () => {
    const store = createPairingStore({});
    store.issue();
    for (const bad of ["", "nope", "A".repeat(22), "x".repeat(4096)]) expect(store.consume(bad), bad).toBe(false);
    expect(store.liveCount()).toBe(1);
  });

  it("a code is valid until its TTL and refused from the TTL on", () => {
    const c = clock();
    const store = createPairingStore({ now: c.now });
    const a = store.issue();
    const b = store.issue();
    c.advance(PAIR_TTL_MS - 1);
    expect(store.consume(a.code)).toBe(true);
    c.advance(1);
    expect(store.consume(b.code)).toBe(false);
    // The expired code is gone, not merely refused.
    expect(store.liveCount()).toBe(0);
  });

  it("keeps at most 5 live codes: a 6th evicts the oldest", () => {
    const c = clock();
    const store = createPairingStore({ now: c.now });
    const issued = Array.from({ length: PAIR_MAX_LIVE + 1 }, () => {
      c.advance(10);
      return store.issue().code;
    });
    expect(store.liveCount()).toBe(PAIR_MAX_LIVE);
    expect(store.consume(issued[0]!)).toBe(false);
    for (const code of issued.slice(1)) expect(store.consume(code)).toBe(true);
  });

  it("expired codes do not count towards the cap", () => {
    const c = clock();
    const store = createPairingStore({ now: c.now });
    for (let i = 0; i < PAIR_MAX_LIVE; i++) store.issue();
    c.advance(PAIR_TTL_MS);
    const fresh = store.issue();
    expect(store.liveCount()).toBe(1);
    expect(store.consume(fresh.code)).toBe(true);
  });
});

describe("pairing store: constant-time lookup", () => {
  /** A counting comparator (same contract as crypto.timingSafeEqual). */
  function counting() {
    const calls: number[] = [];
    const compare = (a: Buffer, b: Buffer): boolean => {
      calls.push(a.length, b.length);
      return crypto.timingSafeEqual(a, b);
    };
    return { calls, compare };
  }

  it("compares against EVERY live code, hit or miss, first or last, with equal-length buffers", () => {
    const { calls, compare } = counting();
    const store = createPairingStore({ compare });
    const codes = Array.from({ length: PAIR_MAX_LIVE }, () => store.issue().code);

    calls.length = 0;
    expect(store.consume("not-a-real-code")).toBe(false);
    expect(calls.length / 2).toBe(PAIR_MAX_LIVE);

    calls.length = 0;
    expect(store.consume(codes[0]!)).toBe(true); // first: no early exit
    expect(calls.length / 2).toBe(PAIR_MAX_LIVE);

    calls.length = 0;
    expect(store.consume(codes[PAIR_MAX_LIVE - 1]!)).toBe(true); // last
    expect(calls.length / 2).toBe(PAIR_MAX_LIVE - 1);

    // Every comparison is between fixed-length digests, whatever was presented.
    calls.length = 0;
    store.consume("x".repeat(500));
    expect(new Set(calls)).toEqual(new Set([32]));
  });
});

describe("pairing failure limiter", () => {
  it("blocks a key after 10 failures inside a minute and frees it after the window", () => {
    const c = clock();
    const lim = createFailureLimiter({ now: c.now });
    for (let i = 0; i < 9; i++) lim.recordFailure("1.2.3.4");
    expect(lim.blocked("1.2.3.4")).toBe(false);
    lim.recordFailure("1.2.3.4");
    expect(lim.blocked("1.2.3.4")).toBe(true);
    // Another key is unaffected.
    expect(lim.blocked("5.6.7.8")).toBe(false);
    c.advance(60_000);
    expect(lim.blocked("1.2.3.4")).toBe(false);
  });

  it("honours a custom max/window", () => {
    const c = clock();
    const lim = createFailureLimiter({ max: 2, windowMs: 1000, now: c.now });
    lim.recordFailure("k");
    expect(lim.blocked("k")).toBe(false);
    lim.recordFailure("k");
    expect(lim.blocked("k")).toBe(true);
    c.advance(1000);
    expect(lim.blocked("k")).toBe(false);
  });

  it("bounds its memory: tracks at most maxKeys keys", () => {
    const lim = createFailureLimiter({ maxKeys: 3 });
    for (const k of ["a", "b", "c", "d", "e"]) lim.recordFailure(k);
    expect(lim.size()).toBeLessThanOrEqual(3);
  });
});

describe("VAULT_STUDIO_PUBLIC_URL", () => {
  it("is undefined when unset or blank", () => {
    expect(parsePublicUrl(undefined)).toBeUndefined();
    expect(parsePublicUrl("")).toBeUndefined();
    expect(parsePublicUrl("   ")).toBeUndefined();
  });

  it("accepts an exact http(s) origin (trimmed)", () => {
    expect(parsePublicUrl("https://vault.example.com")).toBe("https://vault.example.com");
    expect(parsePublicUrl(" http://localhost:13033 ")).toBe("http://localhost:13033");
  });

  it("requires https for a non-loopback host (the sign-in cookie would cross the network in clear)", () => {
    for (const bad of ["http://vault.example.com", "http://192.168.1.10:5480", "http://10.0.0.5", "http://localhost.example.com"]) {
      expect(() => parsePublicUrl(bad), bad).toThrow(/VAULT_STUDIO_PUBLIC_URL.*https/);
    }
    // Plain http stays allowed for loopback, where nothing leaves the machine.
    for (const ok of ["http://127.0.0.1:5480", "http://localhost:13033", "http://[::1]:5480"]) {
      expect(parsePublicUrl(ok), ok).toBe(ok);
    }
    expect(parsePublicUrl("https://192.168.1.10:5480")).toBe("https://192.168.1.10:5480");
    expect(() => resolveListen(ConfigSchema.parse({}), { VAULT_STUDIO_PUBLIC_URL: "http://vault.example.com" })).toThrow(/https/);
  });

  it("refuses anything that is not an exact origin, naming the variable", () => {
    for (const bad of [
      "vault.example.com",
      "https://vault.example.com/",
      "https://vault.example.com/app",
      "https://vault.example.com?x=1",
      "https://user:pw@vault.example.com",
      "ftp://vault.example.com",
      "HTTPS://VAULT.EXAMPLE.COM",
      "https://*.example.com",
      "https://a.example.com,https://b.example.com",
    ]) {
      expect(() => parsePublicUrl(bad), bad).toThrow(/VAULT_STUDIO_PUBLIC_URL/);
    }
  });

  it("resolveListen reports it and adds it to the Origin allowlist (the phone's page calls /api from it)", () => {
    const r = resolveListen(ConfigSchema.parse({ port: 3033 }), { VAULT_STUDIO_PUBLIC_URL: "https://vault.example.com" });
    expect(r.publicUrl).toBe("https://vault.example.com");
    expect(r.allowedOrigins.has("https://vault.example.com")).toBe(true);
    const none = resolveListen(ConfigSchema.parse({ port: 3033 }), {});
    expect(none.publicUrl).toBeUndefined();
    expect(() => resolveListen(ConfigSchema.parse({}), { VAULT_STUDIO_PUBLIC_URL: "nope" })).toThrow(/VAULT_STUDIO_PUBLIC_URL/);
  });
});
