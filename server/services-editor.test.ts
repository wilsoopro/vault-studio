/**
 * server/services-editor.test.ts — S3: the Services editor routes (POST /
 * PUT / DELETE /api/services, GET /api/services/:id/entry) write
 * <home>/services.json atomically, through serverWrite (so the build tamper
 * guard credits the write to the server, not a build), audited fail-closed,
 * and only after the same checks Start runs: the strict schema (no host, the
 * launcher is an argv array, never a shell string), the cwd rule (inside a
 * workspace root, outside the data home) and the argv refusal layers. A file
 * that cannot be parsed is never overwritten; untouched entries are kept.
 */
import { describe, it, expect, afterEach } from "vitest";
import fs from "node:fs";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { startHarness, waitFor, type Harness } from "./wave4-testing.js";
import { changedTargets, snapshotTamper } from "./builds/guard.js";
import { readAudit } from "./approval/audit.js";
import { studioPaths } from "./config.js";
import type { ServiceEntry, ServiceView } from "../shared/types.js";

let h: Harness | undefined;
afterEach(async () => {
  if (h) {
    const list = await h.api<{ services: ServiceView[] }>("GET", "/services").catch(() => undefined);
    for (const s of list?.body.services ?? []) if (s.running) await h.api("POST", `/services/${s.id}/stop`, {});
  }
  await h?.close();
  h = undefined;
});

function freePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const s = net.createServer();
    s.on("error", reject);
    s.listen(0, "127.0.0.1", () => {
      const a = s.address();
      const port = typeof a === "object" && a ? a.port : 0;
      s.close(() => resolve(port));
    });
  });
}

const file = (hh: Harness) => path.join(hh.home, "services.json");
const stored = (hh: Harness): unknown => JSON.parse(fs.readFileSync(file(hh), "utf8"));

/** A tiny listener script (a FILE, so `node <file>` passes the argv rule). */
function serviceScript(dir: string): string {
  const f = path.join(dir, "svc.mjs");
  fs.writeFileSync(f, ['import net from "node:net";', "const s = net.createServer((c) => c.end());", 's.listen(Number(process.argv[2]), "127.0.0.1");', 'process.on("SIGTERM", () => s.close(() => process.exit(0)));'].join("\n"));
  return f;
}

describe("S3: the Services editor", () => {
  it("add, read, edit and remove round trip: atomic 0600 writes, audited, no temp file left", async () => {
    h = await startHarness("vs-svc-edit-");
    const entry = { id: "notes-app", label: "Notes app", port: 3000, argv: ["npm", "run", "dev"], cwd: "repo" };
    const add = await h.api("POST", "/services", entry);
    expect(add.status).toBe(201);
    expect(stored(h)).toEqual([entry]);
    if (process.platform !== "win32") expect(fs.statSync(file(h)).mode & 0o777).toBe(0o600);
    expect(fs.readdirSync(h.home).filter((n) => n.endsWith(".tmp"))).toEqual([]);
    const tile = (await h.api<{ services: ServiceView[] }>("GET", "/services")).body.services[0]!;
    expect(tile).toMatchObject({ id: "notes-app", label: "Notes app", launchable: true, argv: ["npm", "run", "dev"] });
    expect((await h.api("GET", "/services/notes-app/entry")).body).toEqual({ entry });

    const put = await h.api("PUT", "/services/notes-app", { ...entry, id: undefined, label: "Notes", port: 3001, confirm: true });
    expect(put.status).toBe(200);
    expect(stored(h)).toEqual([{ ...entry, label: "Notes", port: 3001, confirm: true }]);

    expect((await h.api("DELETE", "/services/notes-app")).status).toBe(200);
    expect(stored(h)).toEqual([]);
    expect((await h.api("DELETE", "/services/notes-app")).status).toBe(404);
    expect((await h.api("PUT", "/services/notes-app", entry)).status).toBe(404);
    const rows = readAudit(studioPaths(h.home).auditLog).filter((r) => r.tool === "service-edit");
    expect(rows.map((r) => (r.args as { action: string }).action)).toEqual(["add", "edit", "remove"]);
  });

  it("refuses shell strings, a host, a cwd outside the roots or in the data home, a denylisted argv, a duplicate and an id change", async () => {
    h = await startHarness("vs-svc-edit-refuse-");
    expect((await h.api("POST", "/services", { id: "ok", port: 3000 })).status).toBe(201);
    const before = fs.readFileSync(file(h), "utf8");
    const outside = fs.mkdtempSync(path.join(os.tmpdir(), "vs-svc-out-"));
    try {
      const cases: [Record<string, unknown>, RegExp][] = [
        [{ id: "a", port: 1, argv: "npm run dev" }, /argv must be an argv array/],
        [{ id: "a", port: 1, argv: ["npm run dev"] }, /argv must be an argv array/],
        [{ id: "a", port: 1, command: "npm run dev" }, /never a shell command line/],
        [{ id: "a", port: 1, host: "10.0.0.1" }, /no host/],
        [{ id: "a", port: 1, argv: ["npm", "start"], cwd: outside }, /inside one of workspaceRoots/],
        [{ id: "a", port: 1, argv: ["npm", "start"], cwd: h.home }, /data home/],
        [{ id: "a", port: 1, argv: ["sh", "-c", "npm start"] }, /refused/],
        [{ id: "a", port: 1, argv: ["sudo", "npm", "start"] }, /refused/],
        [{ id: "a", port: 0 }, /port/],
        [{ id: "Bad Id", port: 1 }, /id/],
      ];
      for (const [body, msg] of cases) {
        const r = await h.api<{ error: string }>("POST", "/services", body);
        expect(r.status, JSON.stringify(body)).toBe(400);
        expect(r.body.error).toMatch(msg);
      }
      expect((await h.api("POST", "/services", { id: "ok", port: 4000 })).status).toBe(409);
      expect((await h.api("PUT", "/services/ok", { id: "renamed", port: 4000 })).status).toBe(400);
      expect((await h.api("PUT", "/services/ok", { port: 4000, argv: "npm start" })).status).toBe(400);
      expect(fs.readFileSync(file(h), "utf8")).toBe(before);
    } finally {
      fs.rmSync(outside, { recursive: true, force: true });
    }
  });

  it("never overwrites a file it cannot parse, and keeps the file's shape and the entries it did not touch", async () => {
    h = await startHarness("vs-svc-edit-keep-");
    fs.writeFileSync(file(h), "{ not json");
    const r = await h.api<{ error: string }>("POST", "/services", { id: "a", port: 1 });
    expect(r.status).toBe(409);
    expect(r.body.error).toMatch(/fix it by hand/);
    expect(fs.readFileSync(file(h), "utf8")).toBe("{ not json");
    const invalid = { id: "broken", port: 1, host: "10.0.0.1" };
    fs.writeFileSync(file(h), JSON.stringify({ note: "mine", services: [invalid] }));
    expect((await h.api("POST", "/services", { id: "a", port: 1 })).status).toBe(201);
    expect(stored(h)).toEqual({ note: "mine", services: [invalid, { id: "a", port: 1 }] });
    expect((await h.api("GET", "/services/broken/entry")).status).toBe(422);
    // Removing the invalid entry is allowed (it is how the user clears it).
    expect((await h.api("DELETE", "/services/broken")).status).toBe(200);
    expect(stored(h)).toEqual({ note: "mine", services: [{ id: "a", port: 1 }] });
  });

  it("an argv element sent back as shown (redacted) keeps its stored value", async () => {
    h = await startHarness("vs-svc-edit-redact-");
    const secretArg = "Bearer abcdefghijklmnopqrstuvwxyz0123";
    expect((await h.api("POST", "/services", { id: "api", port: 1, argv: ["npm", "start", secretArg] })).status).toBe(201);
    const shown = (await h.api<{ entry: ServiceEntry }>("GET", "/services/api/entry")).body.entry;
    expect(shown.argv![2]).not.toContain("abcdefghij");
    expect((await h.api("PUT", "/services/api", { ...shown, label: "API" })).status).toBe(200);
    expect(stored(h)).toEqual([{ id: "api", port: 1, label: "API", argv: ["npm", "start", secretArg] }]);
    // An argument inserted before it shifts its position; it is still restored.
    expect((await h.api("PUT", "/services/api", { ...shown, label: "API", argv: ["npm", "run", "start", shown.argv![2]] })).status).toBe(200);
    expect((stored(h) as ServiceEntry[])[0]!.argv).toEqual(["npm", "run", "start", secretArg]);
  });

  it("refuses removing a service while it runs from here", async () => {
    h = await startHarness("vs-svc-edit-run-");
    const port = await freePort();
    const script = serviceScript(h.fx.repo);
    expect((await h.api("POST", "/services", { id: "svc", port, argv: ["node", script, String(port)], cwd: "repo" })).status).toBe(201);
    expect((await h.api("POST", "/services/svc/start", {})).status).toBe(200);
    await waitFor(async () => ((await h!.api<{ services: ServiceView[] }>("GET", "/services")).body.services[0]?.online ? true : undefined));
    const del = await h.api<{ error: string }>("DELETE", "/services/svc");
    expect(del.status).toBe(409);
    expect(del.body.error).toMatch(/stop it before removing it/);
  });

  it("an editor write during a build does not trip the tamper guard; any other write does", async () => {
    h = await startHarness("vs-svc-edit-guard-");
    const snap = snapshotTamper([file(h)], { dataHome: h.home });
    expect((await h.api("POST", "/services", { id: "a", port: 1 })).status).toBe(201);
    expect(changedTargets(snap)).toEqual([]);
    fs.writeFileSync(file(h), JSON.stringify([{ id: "planted", port: 1, argv: ["true"] }]));
    expect(changedTargets(snap)).toEqual([file(h)]);
  });
});
