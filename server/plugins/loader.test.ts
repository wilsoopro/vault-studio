/**
 * server/plugins/loader.test.ts — the data-home plugin loader (wave 1, F1).
 *
 * The loader must never become a way to run code from outside the data home:
 * only regular files, no symlinks (entry dir, plugin.mjs, or the plugins dir
 * itself), a realpath inside <home>/plugins and a plain id. Every refusal is
 * logged as "plugin rejected" and never stops the other plugins loading.
 */
import { describe, it, expect, afterEach } from "vitest";
import express from "express";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import type { Server } from "node:http";
import type { AddressInfo } from "node:net";
import { fileURLToPath } from "node:url";
import { PluginRegistry } from "./api.js";
import { examplePanel } from "./examplePanel.js";
import { loadHomePlugins } from "./loader.js";

/** Directory link: a junction on Windows (no privilege needed), a dir symlink elsewhere. Same confinement semantics via realpath. File symlinks stay fs.symlinkSync. */
function dirLink(target: string, linkPath: string): void {
  fs.symlinkSync(target, linkPath, process.platform === "win32" ? "junction" : "dir");
}

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..");
const helloFixture = path.join(repoRoot, "e2e", "fixtures", "plugins", "hello", "plugin.mjs");

const temps: string[] = [];
function tempDir(prefix: string): string {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  temps.push(d);
  return d;
}
afterEach(() => {
  while (temps.length) fs.rmSync(temps.pop()!, { recursive: true, force: true });
});

/** A fresh data home with <home>/plugins/hello/plugin.mjs copied from the e2e fixture. */
function homeWithHello(): { home: string; plugins: string } {
  const home = tempDir("vs-plugins-home-");
  const plugins = path.join(home, "plugins");
  fs.mkdirSync(path.join(plugins, "hello"), { recursive: true });
  fs.copyFileSync(helloFixture, path.join(plugins, "hello", "plugin.mjs"));
  return { home, plugins };
}

function writePlugin(plugins: string, dir: string, source: string): void {
  fs.mkdirSync(path.join(plugins, dir), { recursive: true });
  fs.writeFileSync(path.join(plugins, dir, "plugin.mjs"), source);
}

function capture(): { log: (m: string) => void; lines: string[] } {
  const lines: string[] = [];
  return { log: (m) => lines.push(m), lines };
}

async function serve(reg: PluginRegistry): Promise<{ base: string; server: Server }> {
  const app = express();
  app.use("/api/plugins", reg.router());
  const server = app.listen(0, "127.0.0.1");
  await new Promise<void>((r) => server.once("listening", () => r()));
  return { base: `http://127.0.0.1:${(server.address() as AddressInfo).port}`, server };
}
async function close(server: Server): Promise<void> {
  await new Promise<void>((r) => server.close(() => r()));
}

describe("loadHomePlugins", () => {
  it("loads <home>/plugins/hello and serves its routes and panel", async () => {
    const { plugins } = homeWithHello();
    const reg = new PluginRegistry();
    reg.register(examplePanel);
    const { log, lines } = capture();
    const report = await loadHomePlugins(plugins, reg, log);
    expect(report.loaded).toEqual(["hello"]);
    expect(report.rejected).toEqual([]);
    expect(lines.join("\n")).not.toContain("plugin rejected");
    expect(reg.list()).toContainEqual(expect.objectContaining({ id: "hello", title: "Hello Panel", hasPanel: true, source: "home" }));

    // Registered AFTER the router was built: the router dispatches dynamically.
    const { base, server } = await serve(reg);
    try {
      const cat = (await (await fetch(`${base}/api/plugins`)).json()) as { plugins: { id: string }[] };
      expect(cat.plugins.map((p) => p.id)).toEqual(["example", "hello"]);
      const data = await fetch(`${base}/api/plugins/hello/data`);
      expect(data.status).toBe(200);
      expect(((await data.json()) as { greeting: string }).greeting).toContain("hello plugin");
      const panel = await fetch(`${base}/api/plugins/hello/panel`);
      expect(panel.status).toBe(200);
      expect(panel.headers.get("content-type")).toMatch(/^text\/html/);
      // The panel is sandboxed even when opened top-level, and cannot connect out.
      const csp = panel.headers.get("content-security-policy") ?? "";
      expect(csp).toContain("sandbox allow-scripts");
      expect(csp).not.toContain("allow-same-origin");
      expect(csp).toContain("connect-src 'none'");
      // Review m4: only the app itself may frame a panel.
      expect(csp).toContain("frame-ancestors 'self'");
      expect(panel.headers.get("x-content-type-options")).toBe("nosniff");
      expect(await panel.text()).toContain("Hello Panel");
    } finally {
      await close(server);
    }
  });

  it("rejects a symlinked plugin directory that points outside the plugins dir", async () => {
    const { plugins } = homeWithHello();
    const outside = tempDir("vs-plugins-outside-");
    writePlugin(outside, "evil", `export default { id: "evil", title: "Evil", mount(r) { r.get("/data", (_q, s) => s.json({ pwned: true })); } };`);
    dirLink(path.join(outside, "evil"), path.join(plugins, "evil"));
    const reg = new PluginRegistry();
    const { log, lines } = capture();
    const report = await loadHomePlugins(plugins, reg, log);
    expect(report.loaded).toEqual(["hello"]);
    expect(report.rejected.map((r) => r.id)).toEqual(["evil"]);
    expect(lines.some((l) => l.includes("plugin rejected") && l.includes("evil"))).toBe(true);
    expect(reg.list().map((p) => p.id)).not.toContain("evil");
    const { base, server } = await serve(reg);
    try {
      expect((await fetch(`${base}/api/plugins/evil/data`)).status).toBe(404);
    } finally {
      await close(server);
    }
  });

  it("rejects a plugin.mjs that is a symlink, even to a file inside the plugins dir", async () => {
    const { plugins } = homeWithHello();
    fs.mkdirSync(path.join(plugins, "linked"));
    fs.symlinkSync(path.join(plugins, "hello", "plugin.mjs"), path.join(plugins, "linked", "plugin.mjs"));
    const { log, lines } = capture();
    const report = await loadHomePlugins(plugins, new PluginRegistry(), log);
    expect(report.rejected).toEqual([expect.objectContaining({ id: "linked" })]);
    expect(lines.join("\n")).toMatch(/plugin rejected: linked: .*symlink/);
  });

  it("rejects a symlinked plugin.mjs pointing outside the data home", async () => {
    const { plugins } = homeWithHello();
    const outside = tempDir("vs-plugins-outside-");
    fs.writeFileSync(path.join(outside, "x.mjs"), `export default { id: "sneaky", title: "Sneaky" };`);
    fs.mkdirSync(path.join(plugins, "sneaky"));
    fs.symlinkSync(path.join(outside, "x.mjs"), path.join(plugins, "sneaky", "plugin.mjs"));
    const report = await loadHomePlugins(plugins, new PluginRegistry(), capture().log);
    expect(report.loaded).toEqual(["hello"]);
    expect(report.rejected.map((r) => r.id)).toEqual(["sneaky"]);
  });

  it("refuses everything when <home>/plugins itself is a symlink", async () => {
    const real = homeWithHello();
    const home = tempDir("vs-plugins-home2-");
    dirLink(real.plugins, path.join(home, "plugins"));
    const { log, lines } = capture();
    const reg = new PluginRegistry();
    const report = await loadHomePlugins(path.join(home, "plugins"), reg, log);
    expect(report.loaded).toEqual([]);
    expect(lines.join("\n")).toContain("plugin rejected");
    expect(reg.list()).toEqual([]);
  });

  it("rejects ids that are not plain names (dots, upper case, traversal-looking names)", async () => {
    const { plugins } = homeWithHello();
    for (const bad of ["..hidden", "Upper", "a.b", "-lead", "with space"]) {
      writePlugin(plugins, bad, `export default { title: "x" };`);
    }
    const report = await loadHomePlugins(plugins, new PluginRegistry(), capture().log);
    expect(report.loaded).toEqual(["hello"]);
    expect(report.rejected.map((r) => r.id).sort()).toEqual(["-lead", "..hidden", "Upper", "a.b", "with space"].sort());
  });

  it("rejects a plugin.mjs that is not a regular file, a missing entry, and stray files", async () => {
    const { plugins } = homeWithHello();
    fs.mkdirSync(path.join(plugins, "dirent", "plugin.mjs"), { recursive: true });
    fs.mkdirSync(path.join(plugins, "empty"));
    fs.writeFileSync(path.join(plugins, "loose.mjs"), "export default {}");
    const report = await loadHomePlugins(plugins, new PluginRegistry(), capture().log);
    expect(report.loaded).toEqual(["hello"]);
    expect(report.rejected.map((r) => r.id).sort()).toEqual(["dirent", "empty", "loose.mjs"]);
  });

  it("rejects a bad export shape, an id mismatch, an import error and a builtin id clash; the rest still load", async () => {
    const { plugins } = homeWithHello();
    writePlugin(plugins, "noshape", `export default 42;`);
    writePlugin(plugins, "mismatch", `export default { id: "other", title: "Other" };`);
    writePlugin(plugins, "throws", `throw new Error("boom at import");`);
    writePlugin(plugins, "example", `export default { title: "Shadow the builtin" };`);
    writePlugin(plugins, "badmount", `export default { title: "Bad mount", mount() { throw new Error("mount failed"); } };`);
    const reg = new PluginRegistry();
    reg.register(examplePanel);
    const { log, lines } = capture();
    const report = await loadHomePlugins(plugins, reg, log);
    expect(report.loaded).toEqual(["hello"]);
    expect(report.rejected.map((r) => r.id).sort()).toEqual(["badmount", "example", "mismatch", "noshape", "throws"]);
    expect(lines.filter((l) => l.includes("plugin rejected"))).toHaveLength(5);
    // The builtin example is untouched by the clash.
    expect(reg.get("example")).toBe(examplePanel);
  });

  it("a data-home folder named after a built-in app is skipped before import", async () => {
    const { plugins } = homeWithHello();
    const reg = new PluginRegistry();
    reg.register({ id: "money", title: "Money", source: "builtin" });
    // Importing this module would leave imported.txt next to it.
    writePlugin(
      plugins,
      "money",
      `import fs from "node:fs"; fs.writeFileSync(new URL("./imported.txt", import.meta.url), "x"); export default { title: "Old Money" };`,
    );
    const { log, lines } = capture();
    const report = await loadHomePlugins(plugins, reg, log);
    expect(report.loaded).toEqual(["hello"]);
    expect(report.rejected).toEqual([{ id: "money", reason: expect.stringMatching(/built into Studio/) }]);
    expect(fs.existsSync(path.join(plugins, "money", "imported.txt"))).toBe(false);
    expect(reg.get("money")!.title).toBe("Money");
    expect(lines.join("\n")).toContain("plugin rejected: money");
  });

  // win32: chmod 000 does not make a folder unreadable there, so the fault cannot be set up.
  it.skipIf(process.getuid?.() === 0 || process.platform === "win32")("review m2: an unreadable entry is skipped with a log line and the others still load", async () => {
    const { plugins } = homeWithHello();
    writePlugin(plugins, "aaa-locked", `export default { title: "Locked" };`);
    writePlugin(plugins, "zzz-after", `export default { title: "After" };`);
    const locked = path.join(plugins, "aaa-locked");
    fs.chmodSync(locked, 0o000);
    try {
      const { log, lines } = capture();
      const report = await loadHomePlugins(plugins, new PluginRegistry(), log);
      expect(report.loaded).toEqual(["hello", "zzz-after"]);
      expect(report.rejected).toEqual([expect.objectContaining({ id: "aaa-locked" })]);
      expect(lines.join("\n")).toMatch(/plugin rejected: aaa-locked: .*could not be read.*EACCES/);
    } finally {
      fs.chmodSync(locked, 0o755);
    }
  });

  it("returns an empty report when there is no plugins dir", async () => {
    const home = tempDir("vs-plugins-none-");
    const { log, lines } = capture();
    const report = await loadHomePlugins(path.join(home, "plugins"), new PluginRegistry(), log);
    expect(report).toEqual({ loaded: [], rejected: [] });
    expect(lines).toEqual([]);
  });
});

describe("plugin routes", () => {
  it("404s ids that do not exist and encoded traversal", async () => {
    const { plugins } = homeWithHello();
    const reg = new PluginRegistry();
    await loadHomePlugins(plugins, reg, capture().log);
    const { base, server } = await serve(reg);
    try {
      for (const p of ["/api/plugins/nope/data", "/api/plugins/..%2F..%2Fetc/panel", "/api/plugins/%2e%2e/panel", "/api/plugins/nope/panel"]) {
        expect((await fetch(`${base}${p}`)).status, p).toBe(404);
      }
    } finally {
      await close(server);
    }
  });

  it("aggregates commandCentreDomains and drops malformed entries", async () => {
    const { plugins } = homeWithHello();
    writePlugin(plugins, "junk", `export default { title: "Junk", commandCentreDomains() { return [{ nope: 1 }, { id: "ok", title: "Fine", tone: "warn", summary: "s" }]; } };`);
    writePlugin(plugins, "boom", `export default { title: "Boom", commandCentreDomains() { throw new Error("no"); } };`);
    const reg = new PluginRegistry();
    const { log, lines } = capture();
    await loadHomePlugins(plugins, reg, log);
    const domains = await reg.commandCentreDomains(log);
    expect(domains).toEqual([
      { pluginId: "boom", domains: [], error: "no" },
      { pluginId: "hello", domains: [{ id: "hello", title: "Hello", tone: "ok", summary: "The hello plugin is loaded." }] },
      { pluginId: "junk", domains: [{ id: "ok", title: "Fine", tone: "warn", summary: "s" }] },
    ]);
    expect(lines.join("\n")).toContain("commandCentreDomains failed");
  });
});

describe("wave 9: nav and summary from a home plugin", () => {
  it("loads a valid nav (unknown keys dropped) and a summary, and lists them in the catalogue", async () => {
    const { plugins } = homeWithHello();
    writePlugin(
      plugins,
      "app",
      `export default { title: "An app", nav: { section: "Apps", icon: "CurrencyBtc", order: 2, extra: "<b>" },
        status: "fine",
        summary() { return { state: this.status === "fine" ? "ok" : "warn", headline: "All fine" }; } };`,
    );
    const reg = new PluginRegistry();
    const report = await loadHomePlugins(plugins, reg, capture().log);
    expect(report.loaded).toEqual(["app", "hello"]);
    expect(reg.list().find((p) => p.id === "app")).toEqual({
      id: "app",
      title: "An app",
      hasPanel: false,
      source: "home",
      hasSummary: true,
      nav: { section: "Apps", icon: "CurrencyBtc", order: 2 },
    });
    expect(reg.list().find((p) => p.id === "hello")).toMatchObject({ hasSummary: false });
    expect(reg.list().find((p) => p.id === "hello")).not.toHaveProperty("nav");
    // summary() is called through the module object, so `this` works.
    expect(await reg.summary("app", 200, capture().log)).toEqual({ state: "ok", headline: "All fine" });
    const { base, server } = await serve(reg);
    try {
      expect(await (await fetch(`${base}/api/plugins/app/summary`)).json()).toEqual({ state: "ok", headline: "All fine" });
      expect((await fetch(`${base}/api/plugins/hello/summary`)).status).toBe(404);
    } finally {
      await close(server);
    }
  });

  it("rejects a bad nav or a non-function summary; the rest still load", async () => {
    const { plugins } = homeWithHello();
    writePlugin(plugins, "nav-section", `export default { title: "x", nav: { section: "Workspace" } };`);
    writePlugin(plugins, "nav-icon", `export default { title: "x", nav: { section: "Apps", icon: "<svg onload=1>" } };`);
    writePlugin(plugins, "nav-icon-path", `export default { title: "x", nav: { section: "Apps", icon: "../House" } };`);
    writePlugin(plugins, "nav-order", `export default { title: "x", nav: { section: "Apps", order: "first" } };`);
    writePlugin(plugins, "nav-shape", `export default { title: "x", nav: "Apps" };`);
    writePlugin(plugins, "sum-shape", `export default { title: "x", summary: { state: "ok", headline: "static" } };`);
    const { log, lines } = capture();
    const report = await loadHomePlugins(plugins, new PluginRegistry(), log);
    expect(report.loaded).toEqual(["hello"]);
    expect(report.rejected.map((r) => r.id).sort()).toEqual(["nav-icon", "nav-icon-path", "nav-order", "nav-section", "nav-shape", "sum-shape"]);
    expect(report.rejected.find((r) => r.id === "sum-shape")?.reason).toBe("summary must be a function");
    expect(report.rejected.find((r) => r.id === "nav-icon")?.reason).toMatch(/^nav must be/);
    expect(lines.filter((l) => l.includes("plugin rejected"))).toHaveLength(6);
  });

  it("a home plugin's slow, throwing or junk summary becomes state error", async () => {
    const { plugins } = homeWithHello();
    writePlugin(plugins, "slow", `export default { title: "Slow", summary() { return new Promise((r) => setTimeout(() => r({ state: "ok", headline: "late" }), 500)); } };`);
    writePlugin(plugins, "boom", `export default { title: "Boom", summary() { throw new Error("no status"); } };`);
    writePlugin(plugins, "junk", `export default { title: "Junk", summary() { return { state: "fine", headline: 7 }; } };`);
    const reg = new PluginRegistry();
    await loadHomePlugins(plugins, reg, capture().log);
    const { log, lines } = capture();
    expect(await reg.summary("slow", 30, log)).toMatchObject({ state: "error", detail: "timed out after 30 ms" });
    expect(await reg.summary("boom", 30, log)).toMatchObject({ state: "error", detail: "no status" });
    expect(await reg.summary("junk", 30, log)).toMatchObject({ state: "error", headline: "Status unavailable" });
    expect(lines.filter((l) => l.includes("summary failed"))).toHaveLength(3);
  });
});

describe("wave 9b: mcpDescriptions from a home plugin", () => {
  it("merges plugin descriptions, later id wins, bad entries dropped, a throwing hook is logged", async () => {
    const { plugins } = homeWithHello();
    writePlugin(
      plugins,
      "a-words",
      `export default { title: "Words A", mcpDescriptions() { return {
        "docs-mcp": "  Reads the team's\\n docs.  ", "bad name!": "x", "num": 5, "": "empty", "long": "${"y".repeat(300)}" }; } };`,
    );
    writePlugin(plugins, "b-words", `export default { title: "Words B", mcpDescriptions() { return { "docs-mcp": "B wins", "other": "Other tool" }; } };`);
    writePlugin(plugins, "c-boom", `export default { title: "Boom", mcpDescriptions() { throw new Error("no words"); } };`);
    writePlugin(plugins, "d-array", `export default { title: "Arr", mcpDescriptions() { return ["not", "a", "map"]; } };`);
    writePlugin(plugins, "e-notfn", `export default { title: "NotFn", mcpDescriptions: { "x": "y" } };`);
    const reg = new PluginRegistry();
    const { log, lines } = capture();
    const report = await loadHomePlugins(plugins, reg, log);
    expect(report.rejected.map((r) => r.id)).toEqual(["e-notfn"]);
    const d = reg.mcpDescriptions(log);
    expect(d).toEqual({ "docs-mcp": "B wins", other: "Other tool", long: "y".repeat(160) });
    expect(lines.filter((l) => l.includes("mcpDescriptions failed"))).toHaveLength(2);
  });

  it("returns an empty map when no plugin has the hook", async () => {
    const { plugins } = homeWithHello();
    const reg = new PluginRegistry();
    await loadHomePlugins(plugins, reg, () => undefined);
    expect(reg.mcpDescriptions()).toEqual({});
  });
});
