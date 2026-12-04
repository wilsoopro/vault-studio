/**
 * server/mcp/import.test.ts — S6: POST /api/mcp/import?source=kiro|claude and
 * "enable != usable" (the default agent + usedBy), over the built app.
 *
 * Proves, with fixture configs in a TEMP home (never the real one): the dry
 * run reports {found, conflicts} with value NAMES only and writes nothing;
 * stdio {command,args,env} and http/sse {url,headers} map; apply creates the
 * servers DISABLED with every value in secrets.json (never mcp-servers.json
 * or a response); only the fixed files are read (a decoy file is not); the
 * Kiro import also reads <root>/.kiro/settings/mcp.json; enabling with
 * defaultAgent adds the id to the default agent (saved, so it survives a
 * restart) and `usedBy` / the no-agent case are reported.
 *
 * Wave 9 merge (main's "Import from Kiro" tests, ported to this one
 * implementation): ~/.kiro/agents/*.json are read too, deduped by name with
 * a used-by count (settings definition wins, else the most used), the home
 * is shown as `~` (never inside a longer path), `~/` programs expand, a
 * server already added is flagged, review B2 (a secret in the launch line is
 * refused), the manager's `needs` gate, the token, and import-off.
 */
import { describe, it, expect, beforeEach, afterEach } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import type { Server } from "node:http";
import type { AddressInfo } from "node:net";
import { fileURLToPath } from "node:url";
import { createApp, type AppContext } from "../index.js";
import { studioPaths } from "../config.js";
import { ConfigSchema, type McpImportResult, type McpServerPublic } from "../../shared/types.js";
import { loadAgents } from "../agents/loader.js";
import { McpManager } from "./manager.js";
import { ToolRegistry } from "../tools/registry.js";
import { pluginDescription, SECRET_LAUNCH_SKIP } from "./import.js";

/** The home shown as `~` is followed by the platform separator (the product joins with path.join), so expectations are built the same way. */
const tilde = (...parts: string[]): string => path.join("~", ...parts);

const here = path.dirname(fileURLToPath(import.meta.url));
const fixture = path.join(here, "__fixtures__", "echo-server.mjs");
const KIRO_SECRET = "kiro-env-secret-4471aa";
const CLAUDE_SECRET = "claude-header-secret-90c1";

let home: string;
let userHome: string;
let root: string;
let server: Server;
let base: string;
let app: AppContext;

const writeJson = (file: string, data: unknown) => {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, JSON.stringify(data));
};

beforeEach(async () => {
  home = fs.mkdtempSync(path.join(os.tmpdir(), "vs-mcp-imp-"));
  userHome = fs.mkdtempSync(path.join(os.tmpdir(), "vs-mcp-imp-home-"));
  root = fs.mkdtempSync(path.join(os.tmpdir(), "vs-mcp-imp-root-"));
  const config = ConfigSchema.parse({ providers: { mock: { type: "mock" } }, defaultProvider: "mock", workspaceRoots: [home, root] });
  app = createApp({ config, paths: studioPaths(home), kiroAgentsDir: null, cliBaseEnv: { PATH: "" }, mcpImportHome: userHome });
  server = app.app.listen(0, "127.0.0.1");
  await new Promise<void>((r) => server.once("listening", () => r()));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});
afterEach(async () => {
  await app.mcp.closeAll();
  await new Promise<void>((r) => server.close(() => r()));
  for (const d of [home, userHome, root]) fs.rmSync(d, { recursive: true, force: true });
});

async function call(method: string, p: string, body?: unknown) {
  const res = await fetch(`${base}/api${p}`, {
    method,
    headers: { "content-type": "application/json", "x-vault-token": app.token },
    ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
  });
  const text = await res.text();
  return { status: res.status, text, body: (text ? JSON.parse(text) : {}) as Record<string, unknown> };
}

function kiroFixture() {
  writeJson(path.join(userHome, ".kiro", "settings", "mcp.json"), {
    mcpServers: {
      Echo_Server: { command: process.execPath, args: [fixture], env: { FIXTURE_TOKEN: KIRO_SECRET }, disabled: true },
      "bad-shell": { command: "sh", args: ["-c", "true"] },
      remote: { url: "https://mcp.example.com/mcp", headers: { Authorization: "Bearer ${MY_TOKEN}" } },
    },
  });
  writeJson(path.join(root, ".kiro", "settings", "mcp.json"), { mcpServers: { "proj-tool": { command: process.execPath, args: [fixture] } } });
  // A decoy next to the real file: it must never be read.
  writeJson(path.join(userHome, ".kiro", "settings", "other.json"), { mcpServers: { decoy: { command: process.execPath } } });
}

describe("POST /api/mcp/import", () => {
  it("kiro dry run: found + conflicts, names only, nothing written; the decoy file is never read", async () => {
    kiroFixture();
    await call("POST", "/mcp/servers", { id: "proj-tool", name: "Existing", transport: "stdio", command: process.execPath, args: [fixture] });
    const r = await call("POST", "/mcp/import?source=kiro", {});
    expect(r.status).toBe(200);
    const res = r.body as unknown as McpImportResult;
    expect(res.dryRun).toBe(true);
    expect(res.files).toEqual([tilde(".kiro", "settings", "mcp.json"), path.join(root, ".kiro", "settings", "mcp.json")]);
    expect(res.found.map((c) => c.id)).toEqual(["echo-server", "bad-shell", "remote", "proj-tool"]);
    expect(res.found.some((c) => c.id === "decoy")).toBe(false);
    const echo = res.found[0]!;
    expect(echo).toMatchObject({ name: "Echo_Server", transport: "stdio", envKeys: ["FIXTURE_TOKEN"], disabledInSource: true, from: tilde(".kiro", "settings", "mcp.json") });
    expect(echo.error).toBeUndefined();
    expect(res.found[1]!.error).toMatch(/"sh" cannot be used/);
    expect(res.found[2]).toMatchObject({ transport: "http", url: "https://mcp.example.com/mcp", headerKeys: ["Authorization"] });
    expect(res.found[2]!.warnings.join(" ")).toMatch(/not expanded/);
    expect(res.conflicts).toEqual([{ id: "proj-tool", reason: expect.stringMatching(/already exists/) }]);
    expect(r.text).not.toContain(KIRO_SECRET);
    // Nothing created by the dry run.
    expect(((await call("GET", "/mcp/servers")).body.servers as unknown[]).length).toBe(1);
  });

  it("kiro apply: importable servers created DISABLED, values only in secrets.json", async () => {
    kiroFixture();
    const r = await call("POST", "/mcp/import?source=kiro", { dryRun: false });
    expect(r.status).toBe(200);
    const created = (r.body as unknown as McpImportResult).created!;
    expect(created.map((s) => s.id).sort()).toEqual(["echo-server", "proj-tool", "remote"]);
    expect(created.every((s) => s.enabled === false)).toBe(true);
    expect(r.text).not.toContain(KIRO_SECRET);
    const paths = studioPaths(home);
    expect(fs.readFileSync(paths.mcpServersJson, "utf8")).not.toContain(KIRO_SECRET);
    expect(fs.readFileSync(paths.secretsJson, "utf8")).toContain(KIRO_SECRET);
    // An imported server works like a hand-made one.
    const t = await call("POST", "/mcp/servers/echo-server/test");
    expect(t.body).toMatchObject({ ok: true });
    // A second apply finds them all as conflicts and creates nothing.
    const again = (await call("POST", "/mcp/import?source=kiro", { dryRun: false })).body as unknown as McpImportResult;
    expect(again.created).toEqual([]);
    expect(again.conflicts.map((c) => c.id).sort()).toEqual(["echo-server", "proj-tool", "remote"]);
  });

  it("apply with ids imports only the chosen ones", async () => {
    kiroFixture();
    const r = (await call("POST", "/mcp/import?source=kiro", { dryRun: false, ids: ["remote"] })).body as unknown as McpImportResult;
    expect(r.created!.map((s) => s.id)).toEqual(["remote"]);
  });

  it("claude: reads only top-level mcpServers of ~/.claude.json; http and sse map to url + headers", async () => {
    writeJson(path.join(userHome, ".claude.json"), {
      projects: { "/some/project": { mcpServers: { "project-only": { command: "node" } } } },
      mcpServers: {
        api: { type: "http", url: "https://api.example.com/mcp", headers: { "X-Api-Key": CLAUDE_SECRET } },
        events: { type: "sse", url: "https://sse.example.com/sse" },
        local: { type: "stdio", command: process.execPath, args: [fixture] },
      },
    });
    const dry = await call("POST", "/mcp/import?source=claude", {});
    const res = dry.body as unknown as McpImportResult;
    expect(res.files).toEqual([tilde(".claude.json")]);
    expect(res.found.map((c) => [c.id, c.transport])).toEqual([["api", "http"], ["events", "http"], ["local", "stdio"]]);
    expect(res.found[1]!.warnings.join(" ")).toMatch(/SSE/);
    expect(dry.text).not.toContain(CLAUDE_SECRET);
    const applied = await call("POST", "/mcp/import?source=claude", { dryRun: false });
    expect(applied.text).not.toContain(CLAUDE_SECRET);
    expect(fs.readFileSync(studioPaths(home).mcpServersJson, "utf8")).not.toContain(CLAUDE_SECRET);
  });

  it("review B2 (wave 9 merge): a secret-looking argument skips the server and is never echoed or stored", async () => {
    const argSecret = "ghp_" + "a1B2c3D4e5F6g7H8i9J0k1L2m3N4o5P6q7R8";
    writeJson(path.join(userHome, ".claude.json"), { mcpServers: { gh: { command: process.execPath, args: [fixture, `--token=${argSecret}`] } } });
    const dry = await call("POST", "/mcp/import?source=claude", {});
    expect(dry.text).not.toContain(argSecret);
    const c = (dry.body as unknown as McpImportResult).found[0]!;
    expect(c.error).toBe(SECRET_LAUNCH_SKIP);
    const applied = (await call("POST", "/mcp/import?source=claude", { dryRun: false })).body as unknown as McpImportResult;
    expect(applied.created).toEqual([]);
    expect(fs.existsSync(studioPaths(home).mcpServersJson) ? fs.readFileSync(studioPaths(home).mcpServersJson, "utf8") : "").not.toContain(argSecret);
  });

  it("Fix2 (W1 MINOR 3): a per-root file is labelled, and a symlinked one (file or folder) is never read", async () => {
    kiroFixture();
    const dry = (await call("POST", "/mcp/import?source=kiro", {})).body as unknown as McpImportResult;
    const proj = dry.found.find((c) => c.id === "proj-tool")!;
    expect(proj.warnings).toContain("from a file inside a workspace folder: check the command");
    expect(dry.found.find((c) => c.id === "echo-server")!.warnings).not.toContain("from a file inside a workspace folder: check the command");
    // A symlink planted at <root>/.kiro/settings/mcp.json pointing at a file elsewhere.
    const elsewhere = path.join(userHome, "planted.json");
    writeJson(elsewhere, { mcpServers: { planted: { command: process.execPath } } });
    fs.rmSync(path.join(root, ".kiro", "settings", "mcp.json"));
    fs.symlinkSync(elsewhere, path.join(root, ".kiro", "settings", "mcp.json"));
    let r = (await call("POST", "/mcp/import?source=kiro", {})).body as unknown as McpImportResult;
    expect(r.found.some((c) => c.id === "planted")).toBe(false);
    expect(r.files).toEqual([tilde(".kiro", "settings", "mcp.json")]);
    // A symlinked settings folder leads out of the root the same way.
    fs.rmSync(path.join(root, ".kiro"), { recursive: true });
    fs.mkdirSync(path.join(userHome, "elsewhere-settings"));
    fs.copyFileSync(elsewhere, path.join(userHome, "elsewhere-settings", "mcp.json"));
    fs.mkdirSync(path.join(root, ".kiro"));
    fs.symlinkSync(path.join(userHome, "elsewhere-settings"), path.join(root, ".kiro", "settings"));
    r = (await call("POST", "/mcp/import?source=kiro", {})).body as unknown as McpImportResult;
    expect(r.found.some((c) => c.id === "planted")).toBe(false);
  });

  it("Fix2 (W1 MINOR 4): an http URL with a secret in its query string is stored without the query, with a warning", async () => {
    const qSecret = "abcd1234efgh5678ijkl";
    writeJson(path.join(userHome, ".claude.json"), {
      mcpServers: { q: { type: "http", url: `https://q.example.com/mcp?api_key=${qSecret}` }, plain: { type: "http", url: "https://p.example.com/mcp?region=eu" } },
    });
    const dry = await call("POST", "/mcp/import?source=claude", {});
    expect(dry.text).not.toContain(qSecret);
    const found = (dry.body as unknown as McpImportResult).found;
    expect(found[0]).toMatchObject({ url: "https://q.example.com/mcp" });
    expect(found[0]!.warnings.join(" ")).toMatch(/query string looks like it holds a secret/);
    // An ordinary query string is kept as written.
    expect(found[1]).toMatchObject({ url: "https://p.example.com/mcp?region=eu", warnings: [] });
    const applied = await call("POST", "/mcp/import?source=claude", { dryRun: false });
    expect(applied.status).toBe(200);
    expect(fs.readFileSync(studioPaths(home).mcpServersJson, "utf8")).not.toContain(qSecret);
  });

  it("Fix3 (W2 MINOR 4): a URL with user:pass@ is skipped with a reason and never stored; a key-looking path part warns", async () => {
    const pw = "pw" + "Zq81xYv";
    const pathKey = "k3yABCDEFGHIJ0123456789xyz";
    writeJson(path.join(userHome, ".claude.json"), {
      mcpServers: {
        creds: { type: "http", url: `https://bob:${pw}@c.example.com/mcp` },
        user: { type: "http", url: "https://tokenuser@u.example.com/mcp" },
        keyed: { type: "http", url: `https://k.example.com/v1/${pathKey}/mcp` },
        plain: { type: "http", url: "https://p.example.com/v1/mcp" },
      },
    });
    const dry = await call("POST", "/mcp/import?source=claude", {});
    expect(dry.text).not.toContain(pw);
    const found = (dry.body as unknown as McpImportResult).found;
    const byId = Object.fromEntries(found.map((c) => [c.id, c]));
    expect(byId["creds"]).toMatchObject({ url: "https://c.example.com/mcp", error: expect.stringMatching(/user name or password/) });
    expect(byId["user"]).toMatchObject({ url: "https://u.example.com/mcp", error: expect.stringMatching(/user name or password/) });
    expect(byId["keyed"]!.error).toBeUndefined();
    expect(byId["keyed"]!.warnings.join(" ")).toMatch(/URL path looks like a key/);
    expect(byId["plain"]).toMatchObject({ warnings: [] });
    expect(byId["plain"]!.error).toBeUndefined();
    const applied = await call("POST", "/mcp/import?source=claude", { dryRun: false });
    expect(applied.status).toBe(200);
    expect((applied.body as unknown as McpImportResult).created!.map((s) => s.id).sort()).toEqual(["keyed", "plain"]);
    const stored = fs.readFileSync(studioPaths(home).mcpServersJson, "utf8");
    expect(stored).not.toContain(pw);
    expect(stored).not.toContain("tokenuser");
  });

  it("missing files find nothing; a bad source or body is a 400", async () => {
    expect((await call("POST", "/mcp/import?source=kiro", {})).body).toMatchObject({ found: [], conflicts: [], files: [] });
    for (const [q, b] of [["source=vscode", {}], ["", {}], ["source=kiro", { dryRun: "no" }], ["source=kiro", { extra: 1 }]] as const) {
      const r = await call("POST", `/mcp/import?${q}`, b);
      expect(r.status, q).toBe(400);
      expect(typeof r.body.error).toBe("string");
    }
  });
});

describe("enable != usable: the default agent and usedBy", () => {
  const echo = { id: "echo", name: "Echo", transport: "stdio", command: process.execPath, args: [fixture] };
  const view = async (id: string) => ((await call("GET", "/mcp/servers")).body.servers as McpServerPublic[]).find((s) => s.id === id)!;

  it("a new server is used by no agent; enabled without defaultAgent it warns (usedBy empty)", async () => {
    await call("POST", "/mcp/servers", echo);
    expect((await view("echo")).usedBy).toEqual([]);
    const en = await call("POST", "/mcp/servers/echo/enable", { enabled: true });
    expect((en.body.server as McpServerPublic).usedBy).toEqual([]);
  });

  it("enable with defaultAgent adds the id to the default agent, saved so a reload (restart) keeps it", async () => {
    await call("POST", "/mcp/servers", echo);
    const en = await call("POST", "/mcp/servers/echo/enable", { enabled: true, defaultAgent: true });
    expect(en.status).toBe(200);
    expect((en.body.server as McpServerPublic).usedBy).toEqual(["general"]);
    const saved = JSON.parse(fs.readFileSync(path.join(studioPaths(home).agentsDir, "general.json"), "utf8")) as { mcpServers: string[]; tools: string[] };
    expect(saved.mcpServers).toEqual(["echo"]);
    // The rest of the built-in survives the override; a fresh load sees it.
    expect(saved.tools).toContain("read_file");
    const general = loadAgents({ agentsDir: studioPaths(home).agentsDir, kiroDir: null }).find((a) => a.name === "general")!;
    expect(general.mcpServers).toEqual(["echo"]);
    // Idempotent: a second enable does not duplicate the id.
    await call("POST", "/mcp/servers/echo/enable", { enabled: true, defaultAgent: true });
    expect(loadAgents({ agentsDir: studioPaths(home).agentsDir, kiroDir: null }).find((a) => a.name === "general")!.mcpServers).toEqual(["echo"]);
  });

  it("disable never touches the agent; default-agent add / remove; a '*' agent counts as using every server", async () => {
    await call("POST", "/mcp/servers", echo);
    await call("POST", "/mcp/servers/echo/enable", { enabled: false, defaultAgent: true });
    expect((await view("echo")).usedBy).toEqual([]);
    expect((await call("POST", "/mcp/servers/echo/default-agent", { add: true })).body.server).toMatchObject({ usedBy: ["general"] });
    expect((await call("POST", "/mcp/servers/echo/default-agent", { add: false })).body.server).toMatchObject({ usedBy: [] });
    expect((await call("POST", "/mcp/servers/nope/default-agent", { add: true })).status).toBe(404);
    expect((await call("POST", "/mcp/servers/echo/default-agent", { add: "yes" })).status).toBe(400);
    await call("POST", "/agents", { name: "all-in", mcpServers: ["*"] });
    expect((await view("echo")).usedBy).toEqual(["all-in"]);
  });
});

/* ---- wave 9 merge: main's "Import from Kiro" behaviours, on this one import ---- */

const ENV_SECRET = "kiro-env-value-55c1d";
const HEADER_SECRET = "kiro-header-value-90ab";

/** A Kiro home: global settings + agent files + junk the scan must survive (main's fixture). */
function seedKiroAgents(): void {
  const k = (rel: string, doc: unknown) => {
    const file = path.join(userHome, ".kiro", rel);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, typeof doc === "string" ? doc : JSON.stringify(doc));
  };
  k("settings/mcp.json", {
    mcpServers: {
      echo: { command: process.execPath, args: [fixture], env: { FIXTURE_TOKEN: ENV_SECRET } },
      "web-tools": { type: "http", url: "https://mcp.example.test/mcp", headers: { Authorization: HEADER_SECRET } },
      "home-tool": { command: path.join(userHome, "bin", "home-tool"), args: ["--config", path.join(userHome, ".config", "x.json")] },
    },
  });
  k("agents/a.json", { name: "a", mcpServers: { echo: { command: "other-echo", args: [], env: { OTHER: ENV_SECRET } }, shared: { command: "shared-mcp", args: ["serve"] } } });
  k("agents/b.json", {
    mcpServers: {
      echo: { command: process.execPath, args: [fixture], env: { FIXTURE_TOKEN: "another-value" } },
      shared: { command: "shared-mcp", args: ["serve"] },
      gdrive: { command: "npx", args: ["-y", "@modelcontextprotocol/server-gdrive"] },
      shelly: { command: "bash", args: ["-c", "run-it"] },
      Foo_Bar: { command: "foo-a" },
      "foo-bar": { command: "foo-b" },
      tilde: { command: "~/bin/tilde-mcp" },
      nested: { command: `/srv${userHome}/bin/tool` },
    },
  });
  k("agents/c.json", { mcpServers: { shared: { command: "shared-mcp", args: ["serve", "--v2"] } } });
  k("agents/broken.json", "{ not json");
  k("agents/no-servers.json", { name: "plain" });
  k("agents/ignored.lock", { mcpServers: { lockonly: { command: "x" } } });
}

describe("wave 9 merge: Kiro agent files", () => {
  const dry = async () => call("POST", "/mcp/import?source=kiro", {}) as Promise<{ status: number; text: string; body: unknown }>;

  it("dedupes by name, counts agent files, settings definition wins (else the most used), names only", async () => {
    seedKiroAgents();
    const r = await dry();
    const res = r.body as McpImportResult;
    const by = Object.fromEntries(res.found.map((c) => [c.name, c]));
    expect(Object.keys(by).sort()).toEqual(["Foo_Bar", "echo", "foo-bar", "gdrive", "home-tool", "nested", "shared", "shelly", "tilde", "web-tools"].sort());
    expect(by["echo"]).toMatchObject({ id: "echo", command: process.execPath, args: [fixture], envKeys: ["FIXTURE_TOKEN"], inSettings: true, referencedBy: 2, variants: 2 });
    expect(by["echo"]!.error).toBeUndefined();
    expect(by["shared"]).toMatchObject({ args: ["serve"], referencedBy: 3, variants: 2, inSettings: false, from: tilde(".kiro", "agents", "a.json") });
    expect(by["web-tools"]).toMatchObject({ transport: "http", headerKeys: ["Authorization"], referencedBy: 0, inSettings: true });
    for (const secret of [ENV_SECRET, HEADER_SECRET, "another-value"]) expect(r.text).not.toContain(secret);
    expect(r.text).not.toContain("lockonly");
    expect(res.files).toContain(tilde(".kiro", "agents", "b.json"));
  });

  it("flags what cannot be imported; two names on one id are a conflict", async () => {
    seedKiroAgents();
    const res = (await dry()).body as McpImportResult;
    const by = Object.fromEntries(res.found.map((c) => [c.name, c]));
    expect(by["gdrive"]!.error).toMatch(/refused|archived/i);
    expect(by["shelly"]!.error).toMatch(/bash/);
    expect(by["tilde"]!.error).toBeUndefined();
    expect(by["Foo_Bar"]!.id).toBe("foo-bar");
    expect(res.conflicts).toContainEqual({ id: "foo-bar", reason: expect.stringMatching(/two entries/) });
  });

  it("shows the home as ~ (never inside a longer path) and expands a ~/ program on apply", async () => {
    seedKiroAgents();
    const r = await dry();
    const by = Object.fromEntries((r.body as McpImportResult).found.map((c) => [c.name, c]));
    expect(by["home-tool"]).toMatchObject({ command: tilde("bin", "home-tool"), args: ["--config", tilde(".config", "x.json")] });
    expect(by["nested"]!.command).toBe(`/srv${userHome}/bin/tool`);
    expect(by["tilde"]!.command).toBe("~/bin/tilde-mcp");
    const applied = (await call("POST", "/mcp/import?source=kiro", { dryRun: false, ids: ["tilde"] })).body as unknown as McpImportResult;
    expect(applied.created!.map((s) => [s.id, s.command, s.enabled, s.source])).toEqual([["tilde", path.join(userHome, "bin", "tilde-mcp"), false, "kiro"]]);
  });

  it("flags a server already added", async () => {
    seedKiroAgents();
    await call("POST", "/mcp/servers", { id: "shared", name: "Mine", transport: "stdio", command: "shared-mcp" });
    const shared = ((await dry()).body as McpImportResult).found.find((c) => c.name === "shared")!;
    expect(shared.alreadyAdded).toBe(true);
    expect(((await dry()).body as McpImportResult).found.find((c) => c.name === "echo")!.alreadyAdded).toBe(false);
  });

  it("wave 9b (ported): a plugin-supplied description is attached by name, lower-case fallback", async () => {
    seedKiroAgents();
    // Plugins load when the app is created, so this test boots its own app over the same homes.
    const words = path.join(studioPaths(home).pluginsDir, "words");
    fs.mkdirSync(words, { recursive: true });
    fs.writeFileSync(
      path.join(words, "plugin.mjs"),
      `export default { title: "Words", mcpDescriptions() { return { echo: "Echoes things", foo_bar: "Lower-case key" }; } };`,
    );
    const config = ConfigSchema.parse({ providers: { mock: { type: "mock" } }, defaultProvider: "mock", workspaceRoots: [home, root] });
    const app2 = createApp({ config, paths: studioPaths(home), kiroAgentsDir: null, cliBaseEnv: { PATH: "" }, mcpImportHome: userHome });
    const report = await app2.pluginsReady;
    expect(report.loaded).toContain("words");
    const srv = app2.app.listen(0, "127.0.0.1");
    await new Promise<void>((r) => srv.once("listening", () => r()));
    try {
      const res = await fetch(`http://127.0.0.1:${(srv.address() as AddressInfo).port}/api/mcp/import?source=kiro`, {
        method: "POST",
        headers: { "content-type": "application/json", "x-vault-token": app2.token },
        body: "{}",
      });
      const by = Object.fromEntries(((await res.json()) as McpImportResult).found.map((c) => [c.name, c]));
      expect(by["echo"]!.description).toBe("Echoes things");
      expect(by["Foo_Bar"]!.description).toBe("Lower-case key");
      expect(by["shared"]!.description).toBeUndefined();
    } finally {
      await app2.mcp.closeAll();
      await new Promise<void>((r) => srv.close(() => r()));
    }
  });

  it("wave 9b: pluginDescription never returns an inherited key", () => {
    expect(pluginDescription("constructor", {})).toBeUndefined();
    expect(pluginDescription("Echo", { echo: "Echoes" })).toBe("Echoes");
    expect(pluginDescription("echo", {})).toBeUndefined();
  });

  it("review B2: a token in the launch line is refused; a secret query is stripped (S6 Fix2), never stored", async () => {
    writeJson(path.join(userHome, ".kiro", "settings", "mcp.json"), {
      mcpServers: {
        remote: { command: "mcp-remote", args: ["https://mcp.example.test", "--header", "Authorization: Bearer sk-live-0123456789abcdef0123456789abcdef"] },
        keyed: { type: "http", url: "https://mcp.example.test/mcp?api_key=0123456789abcdef0123456789abcdef" },
        plain: { command: "plain-mcp", args: ["--verbose"] },
      },
    });
    const r = await dry();
    expect(r.text).not.toContain("sk-live-0123456789abcdef");
    expect(r.text).not.toContain("0123456789abcdef0123456789abcdef");
    const by = Object.fromEntries((r.body as McpImportResult).found.map((c) => [c.name, c]));
    expect(by["remote"]!.error).toBe(SECRET_LAUNCH_SKIP);
    expect(by["keyed"]).toMatchObject({ url: "https://mcp.example.test/mcp" });
    expect(by["plain"]!.error).toBeUndefined();
    const applied = (await call("POST", "/mcp/import?source=kiro", { dryRun: false, ids: ["remote", "plain"] })).body as unknown as McpImportResult;
    expect(applied.created!.map((s) => s.id)).toEqual(["plain"]);
    expect(fs.readFileSync(studioPaths(home).mcpServersJson, "utf8")).not.toContain("sk-live-0123456789abcdef");
  });

  it("the import routes need the token", async () => {
    const res = await fetch(`${base}/api/mcp/import?source=kiro`, { method: "POST", headers: { "content-type": "application/json" }, body: "{}" });
    expect(res.status).toBe(401);
  });
});

describe("wave 9 merge: import off, and the manager's value-name gate", () => {
  it("is off when the app is built without Kiro and no import home: empty preview, apply 404", async () => {
    const d = fs.mkdtempSync(path.join(os.tmpdir(), "vs-mcp-imp-off-"));
    const config = ConfigSchema.parse({ providers: { mock: { type: "mock" } }, defaultProvider: "mock", workspaceRoots: [d] });
    const off = createApp({ config, paths: studioPaths(d), kiroAgentsDir: null, cliBaseEnv: { PATH: "" } });
    const s = off.app.listen(0, "127.0.0.1");
    await new Promise<void>((r) => s.once("listening", () => r()));
    const at = `http://127.0.0.1:${(s.address() as AddressInfo).port}/api/mcp/import?source=kiro`;
    const post = (b: unknown) => fetch(at, { method: "POST", headers: { "content-type": "application/json", "x-vault-token": off.token }, body: JSON.stringify(b) });
    try {
      expect(await (await post({})).json()).toEqual({ source: "kiro", dryRun: true, files: [], found: [], conflicts: [] });
      expect((await post({ dryRun: false })).status).toBe(404);
    } finally {
      await off.mcp.closeAll();
      await new Promise<void>((r) => s.close(() => r()));
      fs.rmSync(d, { recursive: true, force: true });
    }
  });

  it("a recorded value name gates enabling until filled; removing it or a case-insensitive header fills it", async () => {
    const mgr = new McpManager({ file: path.join(home, "m.json"), secretsFile: path.join(home, "s.json"), registry: new ToolRegistry(), log: () => {} });
    try {
      mgr.create({ id: "echo", name: "Echo", transport: "stdio", command: process.execPath, args: [fixture] }, { needs: ["FIXTURE_TOKEN"], source: "kiro" });
      expect(mgr.get("echo")).toMatchObject({ missing: ["FIXTURE_TOKEN"], source: "kiro" });
      await expect(mgr.setEnabled("echo", true)).rejects.toThrow(/FIXTURE_TOKEN/);
      expect(mgr.update("echo", { env: { FIXTURE_TOKEN: "typed-by-the-owner" } }).missing).toEqual([]);
      expect((await mgr.setEnabled("echo", true)).status.connected).toBe(true);
      mgr.create({ id: "gone", name: "Gone", transport: "stdio", command: process.execPath }, { needs: ["A_KEY"] });
      expect(mgr.update("gone", { env: { A_KEY: null } }).missing).toEqual([]);
      mgr.create({ id: "web", name: "Web", transport: "http", url: "https://mcp.example.test/mcp" }, { needs: ["Authorization"] });
      expect(mgr.update("web", { headers: { authorization: "typed-by-the-owner" } }).missing).toEqual([]);
    } finally {
      await mgr.closeAll();
    }
  });
});
