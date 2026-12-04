/**
 * server/login.test.ts — the friendlier /login and the phone pairing routes
 * (qr-pair), driven over real HTTP against createApp (mock provider).
 *
 * /login: a browser (Accept: text/html) is redirected 303 to / on success and
 * gets a small sign-in page on failure; any other caller keeps the old JSON
 * {ok:true} / 401. POST /login takes the token from a form body and refuses a
 * cross-origin post. /api/pair + GET /pair: a one-time code that sets the same
 * cookie, refuses reuse with a vague page, and is rate-limited on failures.
 */
import { describe, it, expect, beforeEach, afterEach } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import type { Server } from "node:http";
import type { AddressInfo } from "node:net";
import { createApp } from "./index.js";
import { studioPaths } from "./config.js";
import { ConfigSchema } from "../shared/types.js";
import { PAIR_EXPIRED_MESSAGE as PAIR_EXPIRED, requestIsHttps } from "./login.js";

const HTML = "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8";

let home: string;
let server: Server;
let base: string;
let token: string;
let allowedOrigins: Set<string>;

async function boot(publicUrl?: string): Promise<void> {
  home = fs.mkdtempSync(path.join(os.tmpdir(), "vs-login-home-"));
  const config = ConfigSchema.parse({ providers: { mock: { type: "mock" } }, defaultProvider: "mock", workspaceRoots: [home] });
  // The allowlist is filled in once the ephemeral port is known (the Set is held by reference).
  allowedOrigins = new Set<string>();
  const ctx = createApp({ config, paths: studioPaths(home), kiroAgentsDir: null, allowedOrigins, ...(publicUrl ? { publicUrl } : {}) });
  token = ctx.token;
  server = ctx.app.listen(0, "127.0.0.1");
  await new Promise<void>((resolve) => server.once("listening", () => resolve()));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  allowedOrigins.add(base);
}

async function shutdown(): Promise<void> {
  await new Promise<void>((resolve) => server.close(() => resolve()));
  fs.rmSync(home, { recursive: true, force: true });
}

/** S5: the sign-in cookie's name for this test server (`vault_token_<port>`). */
function cookieName(): string {
  return `vault_token_${new URL(base).port}`;
}

/** The sign-in cookie value from a response, if one was set (S5: the per-port name). */
function cookieOf(res: Response): string | undefined {
  const raw = res.headers.get("set-cookie") ?? "";
  const m = new RegExp(`(?:^|,\\s*)${cookieName()}=([^;]*)`).exec(raw);
  return m && m[1] !== "" ? decodeURIComponent(m[1]!) : undefined;
}

/** S5: a paired phone's cookie holds its OWN device token (64 hex), never the master token. */
function expectDeviceCookie(res: Response): string {
  const v = cookieOf(res);
  expect(v).toMatch(/^[0-9a-f]{64}$/);
  expect(v).not.toBe(token);
  return v!;
}

/** Issue a pairing code over the authenticated API. */
async function pair(headers: Record<string, string> = {}): Promise<{ status: number; body: { code: string; url: string; expiresAt: number; expiresInMs: number } }> {
  const res = await fetch(`${base}/api/pair`, { method: "POST", headers: { "x-vault-token": token, origin: base, ...headers } });
  return { status: res.status, body: (await res.json()) as { code: string; url: string; expiresAt: number; expiresInMs: number } };
}

describe("/login (GET)", () => {
  beforeEach(() => boot());
  afterEach(() => shutdown());

  it("a JSON caller keeps the old contract: 200 {ok:true} + cookie, 401 JSON on a bad token", async () => {
    const ok = await fetch(`${base}/login?token=${token}`);
    expect(ok.status).toBe(200);
    expect(await ok.json()).toEqual({ ok: true });
    expect(cookieOf(ok)).toBe(token);
    const bad = await fetch(`${base}/login?token=wrong`);
    expect(bad.status).toBe(401);
    expect(await bad.json()).toEqual({ error: "invalid token" });
    expect(cookieOf(bad)).toBeUndefined();
    const none = await fetch(`${base}/login`);
    expect(none.status).toBe(401);
  });

  it("a browser is redirected 303 to / with the HttpOnly SameSite=Strict cookie", async () => {
    const res = await fetch(`${base}/login?token=${token}`, { headers: { accept: HTML }, redirect: "manual" });
    expect(res.status).toBe(303);
    expect(res.headers.get("location")).toBe("/");
    expect(cookieOf(res)).toBe(token);
    const cookie = res.headers.get("set-cookie")!;
    expect(cookie).toContain("HttpOnly");
    expect(cookie).toContain("SameSite=Strict");
    expect(res.headers.get("cache-control")).toContain("no-store");
  });

  it("a browser with no token gets the sign-in page with a POST form (token in the body, not the URL)", async () => {
    const res = await fetch(`${base}/login`, { headers: { accept: HTML } });
    expect(res.status).toBe(200);
    expect(res.headers.get("content-type")).toMatch(/text\/html/);
    const html = await res.text();
    expect(html).toMatch(/<form[^>]*method="post"[^>]*action="\/login"/);
    expect(html).toMatch(/<input[^>]*type="password"[^>]*name="token"/);
    // Clickjacking + no third-party anything on the page that takes the token.
    expect(res.headers.get("content-security-policy")).toContain("frame-ancestors 'none'");
    expect(res.headers.get("content-security-policy")).toContain("form-action 'self'");
  });

  it("a browser with a bad token gets 401 + the sign-in page saying it did not work, and no cookie", async () => {
    const res = await fetch(`${base}/login?token=wrong`, { headers: { accept: HTML }, redirect: "manual" });
    expect(res.status).toBe(401);
    const html = await res.text();
    expect(html).toMatch(/didn.t work/i);
    expect(html).toContain('name="token"');
    expect(html).not.toContain("wrong"); // the presented value is never echoed
    expect(cookieOf(res)).toBeUndefined();
  });
});

describe("/login (POST, paste-your-token form)", () => {
  beforeEach(() => boot());
  afterEach(() => shutdown());

  const form = (t: string) => new URLSearchParams({ token: t }).toString();
  const formHeaders = (extra: Record<string, string> = {}) => ({ "content-type": "application/x-www-form-urlencoded", accept: HTML, ...extra });

  it("a same-origin form post with the right token sets the cookie and 303s to /", async () => {
    const res = await fetch(`${base}/login`, { method: "POST", body: form(token), headers: formHeaders({ origin: base }), redirect: "manual" });
    expect(res.status).toBe(303);
    expect(res.headers.get("location")).toBe("/");
    expect(cookieOf(res)).toBe(token);
  });

  it("falls back to the Referer's origin when no Origin header is sent", async () => {
    const res = await fetch(`${base}/login`, { method: "POST", body: form(token), headers: formHeaders({ referer: `${base}/login` }), redirect: "manual" });
    expect(res.status).toBe(303);
  });

  it("a wrong token re-shows the form with 401 and no cookie", async () => {
    const res = await fetch(`${base}/login`, { method: "POST", body: form("wrong"), headers: formHeaders({ origin: base }), redirect: "manual" });
    expect(res.status).toBe(401);
    expect(await res.text()).toMatch(/didn.t work/i);
    expect(cookieOf(res)).toBeUndefined();
  });

  it("refuses a cross-origin post (CSRF) with 403 even with the right token", async () => {
    const res = await fetch(`${base}/login`, { method: "POST", body: form(token), headers: formHeaders({ origin: "http://evil.example" }), redirect: "manual" });
    expect(res.status).toBe(403);
    expect(cookieOf(res)).toBeUndefined();
  });

  it("refuses a post with neither Origin nor Referer, and one whose Referer is foreign", async () => {
    // A sandboxed iframe / file:// page sends Origin: null — never an allowed origin.
    const nullOrigin = await fetch(`${base}/login`, { method: "POST", body: form(token), headers: formHeaders({ origin: "null" }), redirect: "manual" });
    expect(nullOrigin.status).toBe(403);
    expect(cookieOf(nullOrigin)).toBeUndefined();
    const none = await fetch(`${base}/login`, { method: "POST", body: form(token), headers: formHeaders(), redirect: "manual" });
    expect(none.status).toBe(403);
    const foreign = await fetch(`${base}/login`, { method: "POST", body: form(token), headers: formHeaders({ referer: "http://evil.example/x" }), redirect: "manual" });
    expect(foreign.status).toBe(403);
    expect(cookieOf(none)).toBeUndefined();
  });

  it("a JSON caller posting JSON gets {ok:true} / 401 JSON", async () => {
    const ok = await fetch(`${base}/login`, { method: "POST", body: JSON.stringify({ token }), headers: { "content-type": "application/json", origin: base } });
    expect(ok.status).toBe(200);
    expect(await ok.json()).toEqual({ ok: true });
    const bad = await fetch(`${base}/login`, { method: "POST", body: JSON.stringify({ token: "nope" }), headers: { "content-type": "application/json", origin: base } });
    expect(bad.status).toBe(401);
    expect(await bad.json()).toEqual({ error: "invalid token" });
  });
});

describe("/api/pair + GET /pair", () => {
  afterEach(() => shutdown());

  it("/api/pair requires auth and the normal Origin check", async () => {
    await boot();
    expect((await fetch(`${base}/api/pair`, { method: "POST" })).status).toBe(401);
    const foreign = await fetch(`${base}/api/pair`, { method: "POST", headers: { "x-vault-token": token, origin: "http://evil.example" } });
    expect(foreign.status).toBe(403);
  });

  it("returns {code, url, expiresAt} with the url on the request's own origin when no public URL is set", async () => {
    await boot();
    const before = Date.now();
    const { status, body } = await pair();
    expect(status).toBe(200);
    expect(body.code).toMatch(/^[A-Za-z0-9_-]{22}$/);
    expect(body.url).toBe(`${base}/pair?code=${body.code}`);
    expect(body.expiresAt).toBeGreaterThanOrEqual(before + 120_000);
    expect(body.expiresInMs).toBe(120_000);
    // The master token never appears in the pairing response (and so never in the QR).
    expect(JSON.stringify(body)).not.toContain(token);
  });

  it("with no Origin header the url is built from the Host", async () => {
    await boot();
    const res = await fetch(`${base}/api/pair`, { method: "POST", headers: { "x-vault-token": token } });
    const body = (await res.json()) as { url: string; code: string };
    expect(body.url).toBe(`${base}/pair?code=${body.code}`);
  });

  it("uses VAULT_STUDIO_PUBLIC_URL (publicUrl) for the url when set", async () => {
    await boot("https://vault.example.com");
    const { body } = await pair();
    expect(body.url).toBe(`https://vault.example.com/pair?code=${body.code}`);
  });

  it("GET /pair with a live code sets the phone's OWN device cookie and 303s to /; the same code is then refused", async () => {
    await boot();
    const { body } = await pair();
    const first = await fetch(`${base}/pair?code=${body.code}`, { headers: { accept: HTML }, redirect: "manual" });
    expect(first.status).toBe(303);
    expect(first.headers.get("location")).toBe("/");
    // S5: a device token, not the master token.
    const deviceToken = expectDeviceCookie(first);
    expect(first.headers.get("set-cookie")).toContain("HttpOnly");
    expect(first.headers.get("cache-control")).toContain("no-store");
    expect(first.headers.get("referrer-policy")).toBe("no-referrer");

    // The cookie it set authenticates the API.
    const health = await fetch(`${base}/api/health`, { headers: { cookie: `${cookieName()}=${encodeURIComponent(deviceToken)}` } });
    expect(health.status).toBe(200);

    const again = await fetch(`${base}/pair?code=${body.code}`, { headers: { accept: HTML }, redirect: "manual" });
    expect(again.status).toBe(410);
    expect(cookieOf(again)).toBeUndefined();
    expect(await again.text()).toContain("This code has expired - make a new one on your PC");
  });

  it("an unknown, missing or malformed code gets the same vague page (no reason given)", async () => {
    await boot();
    const pages: string[] = [];
    for (const q of ["?code=nope", "", "?code=", "?code=a&code=b"]) {
      const res = await fetch(`${base}/pair${q}`, { headers: { accept: HTML }, redirect: "manual" });
      expect(res.status, q).toBe(410);
      expect(cookieOf(res)).toBeUndefined();
      pages.push(await res.text());
    }
    expect(new Set(pages).size).toBe(1);
    expect(pages[0]).toContain("This code has expired - make a new one on your PC");
    expect(pages[0]).not.toMatch(/used|invalid|unknown|not found/i);
  });

  it("rate-limits failures: after 10 bad codes in a minute even a live code is refused (429, same page)", async () => {
    await boot();
    const { body } = await pair();
    for (let i = 0; i < 10; i++) {
      const res = await fetch(`${base}/pair?code=bad${i}`, { headers: { accept: HTML }, redirect: "manual" });
      expect(res.status).toBe(410);
    }
    const blocked = await fetch(`${base}/pair?code=${body.code}`, { headers: { accept: HTML }, redirect: "manual" });
    expect(blocked.status).toBe(429);
    expect(cookieOf(blocked)).toBeUndefined();
    expect(await blocked.text()).toContain("This code has expired - make a new one on your PC");
    // The blocked attempt did NOT burn the live code: it still exists for after the window.
    // (We cannot wait a minute here; the limiter's window is unit-tested in pairing.test.ts.)
  });

  it("a HEAD request (link preview / prefetch) does not spend the code", async () => {
    await boot();
    const { body } = await pair();
    const head = await fetch(`${base}/pair?code=${body.code}`, { method: "HEAD", redirect: "manual" });
    expect(head.status).toBe(200);
    expect(cookieOf(head)).toBeUndefined();
    const real = await fetch(`${base}/pair?code=${body.code}`, { redirect: "manual" });
    expect(real.status).toBe(303);
  });

  it("caps live codes at 5: the 6th evicts the oldest", async () => {
    await boot();
    const codes: string[] = [];
    for (let i = 0; i < 6; i++) codes.push((await pair()).body.code);
    const oldest = await fetch(`${base}/pair?code=${codes[0]}`, { redirect: "manual" });
    expect(oldest.status).toBe(410);
    const newest = await fetch(`${base}/pair?code=${codes[5]}`, { redirect: "manual" });
    expect(newest.status).toBe(303);
  });
});

describe("GET /pair: speculative loads never spend a code", () => {
  afterEach(() => shutdown());

  // Each header a browser uses to mark a prefetch/prerender (a link preview,
  // a speculation rule, Firefox's link prefetch). The phone's real tap sends none.
  const speculative: [string, Record<string, string>][] = [
    ["Sec-Purpose: prefetch", { "sec-purpose": "prefetch" }],
    ["Sec-Purpose: prefetch;prerender", { "sec-purpose": "prefetch;prerender" }],
    ["Sec-Purpose: prerender", { "sec-purpose": "prerender" }],
    ["Sec-Purpose: prefetch;anonymous-client-ip", { "sec-purpose": "prefetch;anonymous-client-ip" }],
    ["Purpose: prefetch", { purpose: "prefetch" }],
    ["X-Moz: prefetch", { "x-moz": "prefetch" }],
  ];

  for (const [name, headers] of speculative) {
    it(`${name}: 200 neutral page, no cookie, and the code still works afterwards`, async () => {
      await boot();
      const { body } = await pair();
      const pre = await fetch(`${base}/pair?code=${body.code}`, { headers: { accept: HTML, ...headers }, redirect: "manual" });
      expect(pre.status).toBe(200);
      expect(cookieOf(pre)).toBeUndefined();
      expect(pre.headers.get("cache-control")).toContain("no-store");
      const html = await pre.text();
      expect(html).toMatch(/open (this|the) link/i);
      // Neutral: neither the success nor the failure wording.
      expect(html).not.toContain(PAIR_EXPIRED);
      // The real open still succeeds: the speculative load did not consume the code.
      const real = await fetch(`${base}/pair?code=${body.code}`, { headers: { accept: HTML }, redirect: "manual" });
      expect(real.status).toBe(303);
      expectDeviceCookie(real);
    });
  }

  it("a non-speculative Sec-Purpose value is treated as a real open", async () => {
    await boot();
    const { body } = await pair();
    const res = await fetch(`${base}/pair?code=${body.code}`, { headers: { "sec-purpose": "other" }, redirect: "manual" });
    expect(res.status).toBe(303);
  });

  it("speculative loads of bad codes are not counted as rate-limit failures", async () => {
    await boot();
    for (let i = 0; i < 15; i++) {
      const res = await fetch(`${base}/pair?code=bad${i}`, { headers: { "sec-purpose": "prefetch" }, redirect: "manual" });
      expect(res.status).toBe(200);
    }
    // 15 > the 10/min limit: had they counted, this real open would be 429.
    const { body } = await pair();
    const real = await fetch(`${base}/pair?code=${body.code}`, { redirect: "manual" });
    expect(real.status).toBe(303);
  });
});

describe("the sign-in cookie's Secure flag", () => {
  afterEach(() => shutdown());

  it("is NOT set for plain http on loopback (an ssh-forwarded localhost must keep working)", async () => {
    await boot();
    const viaLogin = await fetch(`${base}/login?token=${token}`);
    expect(viaLogin.headers.get("set-cookie")).not.toMatch(/;\s*Secure/i);
    const { body } = await pair();
    const viaPair = await fetch(`${base}/pair?code=${body.code}`, { redirect: "manual" });
    expectDeviceCookie(viaPair);
    expect(viaPair.headers.get("set-cookie")).not.toMatch(/;\s*Secure/i);
  });

  it("IS set when a loopback proxy (the tunnel) says the request was https", async () => {
    await boot();
    const xfp = { "x-forwarded-proto": "https" };
    const viaLogin = await fetch(`${base}/login?token=${token}`, { headers: xfp });
    expect(viaLogin.headers.get("set-cookie")).toMatch(/;\s*Secure/);
    const { body } = await pair();
    const viaPair = await fetch(`${base}/pair?code=${body.code}`, { headers: xfp, redirect: "manual" });
    expectDeviceCookie(viaPair);
    expect(viaPair.headers.get("set-cookie")).toMatch(/;\s*Secure/);
    const viaForm = await fetch(`${base}/login`, {
      method: "POST",
      body: new URLSearchParams({ token }).toString(),
      headers: { ...xfp, "content-type": "application/x-www-form-urlencoded", origin: base },
      redirect: "manual",
    });
    expect(viaForm.headers.get("set-cookie")).toMatch(/;\s*Secure/);
  });
});

describe("requestIsHttps", () => {
  const req = (o: { secure?: boolean; peer?: string; xfp?: string | string[] }) =>
    ({
      secure: o.secure ?? false,
      socket: { remoteAddress: o.peer },
      headers: o.xfp === undefined ? {} : { "x-forwarded-proto": o.xfp },
    }) as unknown as import("express").Request;

  it("trusts a TLS socket", () => {
    expect(requestIsHttps(req({ secure: true, peer: "203.0.113.9" }))).toBe(true);
  });

  it("trusts X-Forwarded-Proto: https only from a loopback peer", () => {
    for (const peer of ["127.0.0.1", "::1", "::ffff:127.0.0.1", "127.5.6.7"]) {
      expect(requestIsHttps(req({ peer, xfp: "https" })), peer).toBe(true);
    }
    for (const peer of ["203.0.113.9", "192.168.1.10", "::ffff:10.0.0.1", undefined]) {
      expect(requestIsHttps(req({ peer, xfp: "https" })), String(peer)).toBe(false);
    }
  });

  it("reads the first X-Forwarded-Proto hop and ignores other values", () => {
    expect(requestIsHttps(req({ peer: "127.0.0.1", xfp: "https, http" }))).toBe(true);
    expect(requestIsHttps(req({ peer: "127.0.0.1", xfp: "HTTPS" }))).toBe(true);
    expect(requestIsHttps(req({ peer: "127.0.0.1", xfp: "http" }))).toBe(false);
    expect(requestIsHttps(req({ peer: "127.0.0.1", xfp: ["https"] }))).toBe(false);
    expect(requestIsHttps(req({ peer: "127.0.0.1" }))).toBe(false);
  });
});
