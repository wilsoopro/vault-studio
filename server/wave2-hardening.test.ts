/**
 * server/wave2-hardening.test.ts — wave 2 review fixes that are not about the
 * brief run itself:
 *  - MAJOR 2: the app's HTML is served with `img-src 'self' data: blob:`, so
 *    no remote image (a tracking pixel in rendered text) can load, while the
 *    plugin panel keeps its own stricter CSP;
 *  - MINOR 7: briefs/ and dismissals.json are guarded data-home paths, and
 *    the server's own writes to them never trip a running build's guard;
 *  - MINOR 10: session files are 0600.
 */
import { describe, it, expect, afterEach } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import type { Server } from "node:http";
import type { AddressInfo } from "node:net";
import { createApp } from "./index.js";
import { studioPaths } from "./config.js";
import { ConfigSchema, type BriefRecord } from "../shared/types.js";
import { DATA_HOME_FILES, changedTargets, protectedDataHomePaths, snapshotTamper } from "./builds/guard.js";
import { BriefStore } from "./brief/store.js";
import { DismissalStore } from "./inbox.js";
import { SessionStore } from "./session/store.js";

const tmps: string[] = [];
function tmp(prefix: string): string {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  tmps.push(d);
  return d;
}
let server: Server | undefined;
afterEach(async () => {
  if (server) await new Promise<void>((r) => server!.close(() => r()));
  server = undefined;
  while (tmps.length) fs.rmSync(tmps.pop()!, { recursive: true, force: true });
});

describe("MAJOR 2: img-src CSP on the app's HTML", () => {
  it("the SPA (index and fallback) carries img-src 'self' data: blob:; the plugin panel keeps its own CSP", async () => {
    const home = tmp("vs-csp-home-");
    const dist = tmp("vs-csp-dist-");
    fs.writeFileSync(path.join(dist, "index.html"), "<!doctype html><title>x</title>");
    const plugin = path.join(home, "plugins", "hello");
    fs.mkdirSync(plugin, { recursive: true });
    fs.copyFileSync(new URL("../e2e/fixtures/plugins/hello/plugin.mjs", import.meta.url), path.join(plugin, "plugin.mjs"));
    const ctx = createApp({ config: ConfigSchema.parse({ workspaceRoots: [home] }), paths: studioPaths(home), kiroAgentsDir: null, webDistDir: dist, log: () => undefined });
    await ctx.pluginsReady;
    server = ctx.app.listen(0, "127.0.0.1");
    await new Promise<void>((r) => server!.once("listening", () => r()));
    const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    for (const p of ["/", "/index.html", "/some/deep/route"]) {
      const res = await fetch(base + p);
      expect(res.status, p).toBe(200);
      expect(res.headers.get("content-security-policy"), p).toMatch(/img-src 'self' data: blob:/);
    }
    const panel = await fetch(`${base}/api/plugins/hello/panel`, { headers: { "x-vault-token": ctx.token } });
    expect(panel.status).toBe(200);
    expect(panel.headers.get("content-security-policy") ?? "").toMatch(/connect-src 'none'/);
  });
});

describe("MINOR 7: briefs/ and dismissals.json are guarded, and server writes do not trip a build", () => {
  it("lists them in DATA_HOME_FILES (so agent file tools may not write them)", () => {
    expect(DATA_HOME_FILES).toEqual(expect.arrayContaining(["briefs", "dismissals.json"]));
    expect(protectedDataHomePaths("/h")).toEqual(expect.arrayContaining([path.join("/h", "briefs"), path.join("/h", "dismissals.json")]));
  });

  it("a brief run or a dismissal during a build is credited to the server; a planted file is not", () => {
    const home = tmp("vs-guard-home-");
    const briefs = path.join(home, "briefs");
    const dismissals = path.join(home, "dismissals.json");
    const store = new BriefStore(briefs, () => undefined);
    const record: BriefRecord = {
      date: "2026-10-09",
      generatedAt: 1,
      source: { server: "s", tool: "list_messages" },
      triage: "fallback",
      messageCount: 0,
      items: [],
      banners: [],
      markdown: "# x\n",
    };
    store.put(record);
    const ds = new DismissalStore(dismissals, () => new Date("2026-10-09T00:00:00Z"));
    ds.dismiss("2026-10-09", "email:0123456789abcdef");
    const snap = snapshotTamper([briefs, dismissals], { dataHome: home });
    store.put({ ...record, date: "2026-10-10", generatedAt: 2 });
    ds.dismiss("2026-10-09", "slack:0123456789abcdef");
    expect(changedTargets(snap)).toEqual([]);
    fs.writeFileSync(path.join(briefs, "2026-10-11.json"), "{}");
    expect(changedTargets(snap)).toEqual([briefs]);
  });
});

describe("MINOR 10: session files are 0600", () => {
  it("creates and appends with mode 0600", () => {
    const dir = tmp("vs-sess-");
    const s = new SessionStore(dir);
    const meta = s.create({ title: "x" });
    s.append(meta.id, { role: "user", content: "hi" });
    const mode = fs.statSync(path.join(dir, `${meta.id}.jsonl`)).mode & 0o777;
    if (process.platform !== "win32") expect(mode.toString(8)).toBe("600"); // NTFS has no POSIX mode bits
    const forked = s.fork(meta.id);
    if (process.platform !== "win32") expect((fs.statSync(path.join(dir, `${forked.id}.jsonl`)).mode & 0o777).toString(8)).toBe("600");
  });
});
