/**
 * server/s5-auth.test.ts — S5 auth hardening, over real HTTP against createApp
 * (mock provider): the per-port cookie with Max-Age, the legacy cookie still
 * read, POST/GET /logout, and per-device tokens with list + revoke.
 */
import { describe, it, expect, afterEach } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import type { Server } from "node:http";
import type { AddressInfo } from "node:net";
import { createApp } from "./index.js";
import { studioPaths } from "./config.js";
import { ConfigSchema } from "../shared/types.js";
import { createDeviceStore, DeviceSaveError } from "./devices.js";

const HTML = "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8";

interface Booted {
  home: string;
  server: Server;
  base: string;
  port: number;
  token: string;
}
const booted: Booted[] = [];

async function boot(extra: Record<string, unknown> = {}): Promise<Booted> {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), "vs-s5-home-"));
  const config = ConfigSchema.parse({ providers: { mock: { type: "mock" } }, defaultProvider: "mock", workspaceRoots: [home], ...extra });
  const allowedOrigins = new Set<string>();
  const ctx = createApp({ config, paths: studioPaths(home), kiroAgentsDir: null, allowedOrigins });
  const server = ctx.app.listen(0, "127.0.0.1");
  await new Promise<void>((resolve) => server.once("listening", () => resolve()));
  const port = (server.address() as AddressInfo).port;
  const base = `http://127.0.0.1:${port}`;
  allowedOrigins.add(base);
  const b = { home, server, base, port, token: ctx.token };
  booted.push(b);
  return b;
}

afterEach(async () => {
  for (const b of booted.splice(0)) {
    await new Promise<void>((resolve) => b.server.close(() => resolve()));
    fs.rmSync(b.home, { recursive: true, force: true });
  }
});

/** Every Set-Cookie line of a response. */
function setCookies(res: Response): string[] {
  return res.headers.getSetCookie();
}

/** The value a response set for cookie `name` (undefined when not set). */
function cookieValue(res: Response, name: string): string | undefined {
  for (const line of setCookies(res)) {
    const [pair] = line.split(";");
    const [k, ...v] = pair!.split("=");
    if (k === name) return decodeURIComponent(v.join("="));
  }
  return undefined;
}

/** Pair a phone on `b`: mint a code with the master token and spend it. Returns the phone's cookie value. */
async function pairPhone(b: Booted, ua = "Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) Mobile"): Promise<string> {
  const code = (await (await fetch(`${b.base}/api/pair`, { method: "POST", headers: { "x-vault-token": b.token } })).json()) as { code: string };
  const res = await fetch(`${b.base}/pair?code=${code.code}`, { headers: { accept: HTML, "user-agent": ua }, redirect: "manual" });
  expect(res.status).toBe(303);
  const v = cookieValue(res, `vault_token_${b.port}`);
  expect(v).toMatch(/^[0-9a-f]{64}$/);
  return v!;
}

const health = (b: Booted, cookie: string) => fetch(`${b.base}/api/health`, { headers: { cookie } }).then((r) => r.status);

describe("S5 item 1: the sign-in cookie is per port and has a Max-Age", () => {
  it("is named vault_token_<port>, HttpOnly + SameSite=Strict, and kept 30 days by default", async () => {
    const b = await boot();
    const res = await fetch(`${b.base}/login?token=${b.token}`);
    const line = setCookies(res).find((l) => l.startsWith(`vault_token_${b.port}=`));
    expect(line).toBeDefined();
    expect(line).toContain("HttpOnly");
    expect(line).toContain("SameSite=Strict");
    expect(line).toContain(`Max-Age=${30 * 86_400}`);
    expect(cookieValue(res, `vault_token_${b.port}`)).toBe(b.token);
  });

  it("auth.cookieDays sets the Max-Age; 0 = a session cookie (no Max-Age)", async () => {
    const week = await boot({ auth: { cookieDays: 7 } });
    const r7 = await fetch(`${week.base}/login?token=${week.token}`);
    expect(setCookies(r7).join("\n")).toContain(`Max-Age=${7 * 86_400}`);
    const sess = await boot({ auth: { cookieDays: 0 } });
    const r0 = await fetch(`${sess.base}/login?token=${sess.token}`);
    expect(setCookies(r0).join("\n")).not.toMatch(/Max-Age/i);
  });

  it("two servers on different ports do not clobber: one browser cookie jar holds both and each still authenticates", async () => {
    const a = await boot();
    const b = await boot();
    const ca = cookieValue(await fetch(`${a.base}/login?token=${a.token}`), `vault_token_${a.port}`)!;
    const cb = cookieValue(await fetch(`${b.base}/login?token=${b.token}`), `vault_token_${b.port}`)!;
    // A browser keeps cookies per HOST, so it sends both to both ports.
    const jar = `vault_token_${a.port}=${ca}; vault_token_${b.port}=${cb}`;
    expect(await health(a, jar)).toBe(200);
    expect(await health(b, jar)).toBe(200);
    // The pre-S5 shared name would have been overwritten by the second sign-in:
    // a's token under the legacy name no longer authenticates b, and vice versa.
    expect(await health(b, `vault_token=${ca}`)).toBe(401);
  });

  it("still reads the legacy vault_token cookie (one release), and a stale legacy cookie does not hide a valid port cookie", async () => {
    const b = await boot();
    expect(await health(b, `vault_token=${b.token}`)).toBe(200);
    expect(await health(b, `vault_token=stale; vault_token_${b.port}=${b.token}`)).toBe(200);
    expect(await health(b, `vault_token_${b.port}=wrong`)).toBe(401);
  });
});

describe("S5 item 2: /logout", () => {
  it("POST /logout expires this port's cookie and the legacy one; the master token keeps working", async () => {
    const b = await boot();
    const res = await fetch(`${b.base}/logout`, { method: "POST", headers: { origin: b.base, cookie: `vault_token_${b.port}=${b.token}` } });
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ ok: true, revokedDevices: 0 });
    const lines = setCookies(res);
    for (const name of [`vault_token_${b.port}`, "vault_token"]) {
      const line = lines.find((l) => l.startsWith(`${name}=;`));
      expect(line, name).toContain("Max-Age=0");
    }
    expect(await health(b, `vault_token_${b.port}=${b.token}`)).toBe(200);
  });

  it("GET /logout (the Vite proxy / a plain link) redirects a browser to /login", async () => {
    const b = await boot();
    const res = await fetch(`${b.base}/logout`, { headers: { accept: HTML }, redirect: "manual" });
    expect(res.status).toBe(303);
    expect(res.headers.get("location")).toBe("/login");
    expect(setCookies(res).some((l) => l.startsWith(`vault_token_${b.port}=;`))).toBe(true);
  });

  it("refuses a cross-origin POST (403) and does not revoke the device", async () => {
    const b = await boot();
    const phone = await pairPhone(b);
    const res = await fetch(`${b.base}/logout`, { method: "POST", headers: { origin: "http://evil.example", cookie: `vault_token_${b.port}=${phone}` } });
    expect(res.status).toBe(403);
    expect(await health(b, `vault_token_${b.port}=${phone}`)).toBe(200);
  });

  it("a paired phone that logs out is revoked: its token is refused afterwards", async () => {
    const b = await boot();
    const phone = await pairPhone(b);
    const res = await fetch(`${b.base}/logout`, { method: "POST", headers: { origin: b.base, cookie: `vault_token_${b.port}=${phone}` } });
    expect(await res.json()).toEqual({ ok: true, revokedDevices: 1 });
    expect(await health(b, `vault_token_${b.port}=${phone}`)).toBe(401);
    expect(await health(b, `vault_token_${b.port}=${b.token}`)).toBe(200);
  });
});

describe("S5 item 3: paired devices get their own token, listed and revocable", () => {
  it("lists the device without any token or digest; revoke -> 401 for it, master unaffected", async () => {
    const b = await boot();
    const phone = await pairPhone(b);
    const master = { "x-vault-token": b.token };
    const listRes = await fetch(`${b.base}/api/auth/devices`, { headers: master });
    const raw = await listRes.text();
    expect(raw).not.toContain(phone);
    expect(raw).not.toContain(b.token);
    expect(raw).not.toContain("digest");
    const list = JSON.parse(raw) as { devices: { id: string; name: string; lastSeen: number }[]; current: string | null };
    expect(list.current).toBeNull();
    expect(list.devices).toHaveLength(1);
    expect(list.devices[0]!.name).toBe("iPhone");
    // The phone sees itself as `current`.
    const mine = (await (await fetch(`${b.base}/api/auth/devices`, { headers: { cookie: `vault_token_${b.port}=${phone}` } })).json()) as { current: string };
    expect(mine.current).toBe(list.devices[0]!.id);

    const del = await fetch(`${b.base}/api/auth/devices/${list.devices[0]!.id}`, { method: "DELETE", headers: master });
    expect(del.status).toBe(200);
    expect(await health(b, `vault_token_${b.port}=${phone}`)).toBe(401);
    expect(await health(b, `vault_token_${b.port}=${b.token}`)).toBe(200);
    const again = await fetch(`${b.base}/api/auth/devices/${list.devices[0]!.id}`, { method: "DELETE", headers: master });
    expect(again.status).toBe(404);
    const bad = await fetch(`${b.base}/api/auth/devices/not-an-id`, { method: "DELETE", headers: master });
    expect(bad.status).toBe(400);
    expect(((await bad.json()) as { error: string }).error).toMatch(/device id/);
  });

  it("Fix2 (W1 MAJOR 3): a device cannot pair another device or revoke another one; it may revoke itself; master can do both", async () => {
    const b = await boot();
    const phoneA = await pairPhone(b);
    const phoneB = await pairPhone(b, "Mozilla/5.0 (Linux; Android 14) Mobile");
    const asA = { cookie: `vault_token_${b.port}=${phoneA}` };
    const master = { "x-vault-token": b.token };
    const pair = await fetch(`${b.base}/api/pair`, { method: "POST", headers: asA });
    expect(pair.status).toBe(403);
    expect(((await pair.json()) as { error: string }).error).toMatch(/master token/);
    const list = (await (await fetch(`${b.base}/api/auth/devices`, { headers: master })).json()) as { devices: { id: string }[] };
    const idA = ((await (await fetch(`${b.base}/api/auth/devices`, { headers: asA })).json()) as { current: string }).current;
    const idB = list.devices.map((d) => d.id).find((id) => id !== idA)!;
    // Device A may not revoke device B: B stays signed in.
    expect((await fetch(`${b.base}/api/auth/devices/${idB}`, { method: "DELETE", headers: asA })).status).toBe(403);
    expect(await health(b, `vault_token_${b.port}=${phoneB}`)).toBe(200);
    // Master may pair and revoke B; A may revoke itself.
    expect((await fetch(`${b.base}/api/pair`, { method: "POST", headers: master })).status).toBe(200);
    expect((await fetch(`${b.base}/api/auth/devices/${idB}`, { method: "DELETE", headers: master })).status).toBe(200);
    expect(await health(b, `vault_token_${b.port}=${phoneB}`)).toBe(401);
    expect((await fetch(`${b.base}/api/auth/devices/${idA}`, { method: "DELETE", headers: asA })).status).toBe(200);
    expect(await health(b, `vault_token_${b.port}=${phoneA}`)).toBe(401);
  });

  it("devices.json is 0600 and holds a digest, never the device token", async () => {
    const b = await boot();
    const phone = await pairPhone(b);
    const file = path.join(b.home, "devices.json");
    if (process.platform !== "win32") expect(fs.statSync(file).mode & 0o777).toBe(0o600); // NTFS has no POSIX mode bits
    const text = fs.readFileSync(file, "utf8");
    expect(text).not.toContain(phone);
    expect(text).not.toContain(b.token);
  });

  it("a new master token (rotation) drops every paired device", () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "vs-s5-dev-"));
    try {
      const file = path.join(dir, "devices.json");
      const one = createDeviceStore({ file, masterToken: "a".repeat(64), log: () => {} });
      const { token } = one.issue({ userAgent: "x" });
      expect(one.match(token)).toBeDefined();
      expect(createDeviceStore({ file, masterToken: "a".repeat(64), log: () => {} }).match(token)).toBeDefined();
      const rotated = createDeviceStore({ file, masterToken: "b".repeat(64), log: () => {} });
      expect(rotated.list()).toEqual([]);
      expect(rotated.match(token)).toBeUndefined();
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it("Fix2 (W1 NIT 1): a revoke whose save fails stays revoked in memory and throws DeviceSaveError", () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "vs-s5-dev-"));
    try {
      const file = path.join(dir, "devices.json");
      const logs: string[] = [];
      const store = createDeviceStore({ file, masterToken: "a".repeat(64), log: (m) => logs.push(m) });
      const { id, token } = store.issue({ userAgent: "x" });
      fs.renameSync(file, `${file}.before`);
      fs.mkdirSync(file);
      expect(() => store.revoke(id)).toThrow(DeviceSaveError);
      expect(store.match(token)).toBeUndefined();
      expect(logs.join("\n")).toMatch(/revoked until restart/);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
});
