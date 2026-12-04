/**
 * server/catalog.test.ts — wave 7 (#27): the read-only skills/steering
 * catalogue.
 *
 * The bundled catalogue (catalog/manifest.json + catalog/{skills,steering})
 * is listed and its text served as plain text. Nothing here writes anything:
 * there is no install route, and the HTTP surface answers GET only. Every
 * entry must be a regular file inside the catalogue folder whose sha256
 * matches the manifest; a changed, linked, oversized or escaping entry is
 * listed as a problem and its text is not served. Text is cleaned (control
 * and bidi characters) and redacted before it leaves the server.
 */
import { describe, it, expect, afterEach } from "vitest";
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import type { Server } from "node:http";
import type { AddressInfo } from "node:net";
import { createApp } from "./index.js";
import { studioPaths } from "./config.js";
import { ConfigSchema } from "../shared/types.js";
import { CATALOG_DIR, CATALOG_MAX_FILE_BYTES, loadCatalog, readCatalogText } from "./catalog.js";

const temps: string[] = [];
function tempDir(prefix: string): string {
  const d = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), prefix)));
  temps.push(d);
  return d;
}
const servers: Server[] = [];
afterEach(async () => {
  while (servers.length) {
    const s = servers.pop()!;
    await new Promise<void>((r) => s.close(() => r()));
  }
  while (temps.length) fs.rmSync(temps.pop()!, { recursive: true, force: true });
});

const sha = (s: string | Buffer): string => crypto.createHash("sha256").update(s).digest("hex");

/** A catalogue folder with the given files; the manifest hashes each one unless `hash` overrides. */
function fixtureCatalog(files: { id: string; kind: "skill" | "steering"; path: string; text?: string; hash?: string }[]): string {
  const dir = tempDir("vs-cat-");
  const entries = files.map((f) => {
    if (f.text !== undefined) {
      fs.mkdirSync(path.dirname(path.join(dir, f.path)), { recursive: true });
      fs.writeFileSync(path.join(dir, f.path), f.text);
    }
    return { id: f.id, kind: f.kind, title: f.id, description: `About ${f.id}.`, path: f.path, sha256: f.hash ?? sha(f.text ?? "") };
  });
  fs.writeFileSync(path.join(dir, "manifest.json"), JSON.stringify({ version: "1", entries }));
  return dir;
}

describe("the bundled catalogue", () => {
  it("lists skills and steering guides, every one verified against the manifest", () => {
    const cat = loadCatalog(CATALOG_DIR);
    expect(cat.problems).toEqual([]);
    const kinds = new Set(cat.entries.map((e) => e.kind));
    expect(kinds).toEqual(new Set(["skill", "steering"]));
    expect(cat.entries.length).toBeGreaterThanOrEqual(5);
    for (const e of cat.entries) {
      expect(e.verified, e.id).toBe(true);
      expect(e.id).toMatch(/^[a-z0-9][a-z0-9-]{0,63}$/);
      expect(e.title.length).toBeGreaterThan(0);
      expect(e.description.length).toBeGreaterThan(10);
      const t = readCatalogText(CATALOG_DIR, e.id);
      expect(t.ok, e.id).toBe(true);
      if (t.ok) expect(t.text.length).toBeGreaterThan(100);
    }
  });

  it("the bundled texts are generic: no model id, host or absolute path", () => {
    for (const e of loadCatalog(CATALOG_DIR).entries) {
      const t = readCatalogText(CATALOG_DIR, e.id);
      if (!t.ok) throw new Error(t.error);
      expect(t.text, e.id).not.toMatch(/anthropic\.|claude-|gpt-|https?:\/\/(?!example\.)/i);
      expect(t.text, e.id).not.toMatch(/(^|\s)\/(home|Users|local)\//);
    }
  });
});

describe("catalogue integrity", () => {
  it("a file changed since the manifest was written is listed unverified and its text is withheld (409)", () => {
    const dir = fixtureCatalog([{ id: "a", kind: "skill", path: "skills/a/SKILL.md", text: "# A\nok\n", hash: sha("# A\noriginal\n") }]);
    const cat = loadCatalog(dir);
    expect(cat.entries[0]).toMatchObject({ id: "a", verified: false });
    expect(cat.entries[0]!.problem).toMatch(/changed/);
    const t = readCatalogText(dir, "a");
    expect(t).toMatchObject({ ok: false, status: 409 });
  });

  it("a manifest path that escapes the folder, is absolute, or names a symlink is refused", () => {
    const outside = tempDir("vs-cat-out-");
    fs.writeFileSync(path.join(outside, "x.md"), "secret\n");
    const dir = fixtureCatalog([
      { id: "up", kind: "steering", path: "../x.md", hash: sha("secret\n") },
      { id: "abs", kind: "steering", path: path.join(outside, "x.md"), hash: sha("secret\n") },
      { id: "link", kind: "steering", path: "steering/link.md", hash: sha("secret\n") },
    ]);
    fs.mkdirSync(path.join(dir, "steering"));
    fs.symlinkSync(path.join(outside, "x.md"), path.join(dir, "steering", "link.md"));
    const cat = loadCatalog(dir);
    expect(cat.entries.map((e) => e.verified)).toEqual([false, false, false]);
    for (const id of ["up", "abs", "link"]) {
      const t = readCatalogText(dir, id);
      expect(t.ok, id).toBe(false);
      if (!t.ok) expect(t.error).not.toContain("secret");
    }
  });

  it("an oversized file is refused; bad ids and kinds in the manifest are dropped with a problem", () => {
    const big = "x".repeat(CATALOG_MAX_FILE_BYTES + 1);
    const dir = fixtureCatalog([{ id: "big", kind: "skill", path: "skills/big.md", text: big }]);
    expect(loadCatalog(dir).entries[0]!.verified).toBe(false);
    expect(readCatalogText(dir, "big").ok).toBe(false);
    const bad = tempDir("vs-cat-bad-");
    fs.writeFileSync(
      path.join(bad, "manifest.json"),
      JSON.stringify({ version: "1", entries: [{ id: "../x", kind: "skill", title: "t", description: "d", path: "a.md", sha256: sha("") }, { id: "ok", kind: "agent", title: "t", description: "d", path: "a.md", sha256: sha("") }] }),
    );
    const cat = loadCatalog(bad);
    expect(cat.entries).toEqual([]);
    expect(cat.problems.length).toBe(2);
  });

  it("served text has control and bidi characters removed and secrets redacted", () => {
    const key = "AKIA" + "IOSFODNN7EXAMPLE";
    const text = `# T\nline\u202E reversed\u0007 bell\nkey ${key}\n`;
    const dir = fixtureCatalog([{ id: "t", kind: "steering", path: "steering/t.md", text }]);
    const t = readCatalogText(dir, "t");
    expect(t.ok).toBe(true);
    if (!t.ok) return;
    expect(t.text).not.toMatch(/[\u202E\u0007]/);
    expect(t.text).not.toContain(key);
    expect(t.text).toContain("[redacted]");
    expect(t.text).toContain("# T\nline reversed bell\n");
  });

  it("an unknown id is a 404 and a malformed one a 400; a missing manifest is an empty catalogue with a problem", () => {
    expect(readCatalogText(CATALOG_DIR, "no-such-entry")).toMatchObject({ ok: false, status: 404 });
    expect(readCatalogText(CATALOG_DIR, "../manifest")).toMatchObject({ ok: false, status: 400 });
    const empty = tempDir("vs-cat-empty-");
    const cat = loadCatalog(empty);
    expect(cat.entries).toEqual([]);
    expect(cat.problems[0]).toMatch(/manifest/);
  });
});

describe("catalogue HTTP routes are read-only", () => {
  async function boot(): Promise<{ base: string; token: string; home: string }> {
    const home = tempDir("vs-cat-home-");
    const root = tempDir("vs-cat-root-");
    const ctx = createApp({ config: ConfigSchema.parse({ providers: { mock: { type: "mock" } }, workspaceRoots: [root] }), paths: studioPaths(home), kiroAgentsDir: null });
    const server = ctx.app.listen(0, "127.0.0.1");
    await new Promise<void>((r) => server.once("listening", () => r()));
    servers.push(server);
    return { base: `http://127.0.0.1:${(server.address() as AddressInfo).port}`, token: ctx.token, home };
  }

  it("GET /api/catalog lists the entries and GET /api/catalog/:id returns one entry's text", async () => {
    const { base, token } = await boot();
    const h = { "x-vault-token": token };
    const list = (await (await fetch(`${base}/api/catalog`, { headers: h })).json()) as { entries: { id: string; kind: string; verified: boolean }[]; problems: string[] };
    expect(list.entries.length).toBeGreaterThanOrEqual(5);
    expect(list.problems).toEqual([]);
    const id = list.entries.find((e) => e.kind === "steering")!.id;
    const one = await fetch(`${base}/api/catalog/${id}`, { headers: h });
    expect(one.status).toBe(200);
    const body = (await one.json()) as { entry: { id: string }; text: string };
    expect(body.entry.id).toBe(id);
    expect(body.text.length).toBeGreaterThan(100);
    expect((await fetch(`${base}/api/catalog/nope`, { headers: h })).status).toBe(404);
    // Unauthenticated: refused like the rest of /api.
    expect((await fetch(`${base}/api/catalog`)).status).toBe(401);
  });

  it("there is no write route: POST, PUT and DELETE are not found, and nothing in the data home changes", async () => {
    const { base, token, home } = await boot();
    const before = fs.readdirSync(home).sort();
    const h = { "x-vault-token": token, "content-type": "application/json" };
    for (const method of ["POST", "PUT", "DELETE"]) {
      for (const p of ["/api/catalog", "/api/catalog/git-safety", "/api/catalog/git-safety/install"]) {
        const res = await fetch(`${base}${p}`, { method, headers: h, body: method === "DELETE" ? undefined : "{}" });
        expect(res.status, `${method} ${p}`).toBe(404);
      }
    }
    expect(fs.readdirSync(home).sort()).toEqual(before);
  });
});
