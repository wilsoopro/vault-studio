/**
 * server/mcp/presets.test.ts — fix round F1 (n2): every preset launches a
 * PINNED package version (from final/RESEARCH.md section 3) instead of
 * whatever `@latest` / an unpinned `npx -y` resolves to today, and carries
 * that version so the UI can show it.
 */
import { describe, it, expect } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { MCP_PRESETS, deprecationOf, getPreset, loadLocalPresets, presetProgram } from "./presets.js";
import { McpManager } from "./manager.js";
import { readSecretRefs } from "../secrets.js";
import { ToolRegistry } from "../tools/registry.js";

describe("MCP presets are pinned", () => {
  it("Microsoft 365 runs @softeria/ms-365-mcp-server@0.159.1", () => {
    const p = getPreset("ms365-outlook")!;
    expect(p.args).toContain("@softeria/ms-365-mcp-server@0.159.1");
    expect(p.version).toBe("0.159.1");
    expect(p.setupNote).toContain("@softeria/ms-365-mcp-server@0.159.1");
  });

  it("Google Workspace runs workspace-mcp==2.0.1", () => {
    const p = getPreset("google-workspace")!;
    expect(p.args.join(" ")).toContain("workspace-mcp==2.0.1");
    expect(p.version).toBe("2.0.1");
  });

  it("Microsoft 365 full access runs the same pinned server without --read-only, and its sign-in asks for the same tools", () => {
    const p = getPreset("ms365-outlook-full")!;
    expect(p.args).toContain("@softeria/ms-365-mcp-server@0.159.1");
    expect(p.args).not.toContain("--read-only");
    expect(p.version).toBe("0.159.1");
    expect(p.setupNote).toContain("@softeria/ms-365-mcp-server@0.159.1 --preset outlook --login");
    expect(p.env.every((f) => !f.required)).toBe(true);
  });

  it("Google (Gmail, Calendar, Drive, Docs, Sheets) runs workspace-mcp==2.0.1 over stdio and starts read-only", () => {
    const p = getPreset("google")!;
    expect(p.args.join(" ")).toContain("workspace-mcp==2.0.1");
    expect(p.version).toBe("2.0.1");
    // The services and the read-only switch come from env fields, so no flag may override them.
    expect(p.args).not.toContain("--read-only");
    expect(p.args).not.toContain("--tools");
    expect(p.args.slice(-2)).toEqual(["--transport", "stdio"]);
    const env = Object.fromEntries(p.env.map((f) => [f.key, f]));
    expect(env["WORKSPACE_MCP_READ_ONLY"]?.default).toBe("true");
    expect(env["WORKSPACE_MCP_TOOLS"]?.default).toBe("gmail,calendar,drive,docs,sheets");
    expect(env["WORKSPACE_MCP_TOOL_TIER"]?.default).toBe("extended");
    expect(p.env.filter((f) => f.required).map((f) => f.key)).toEqual(["GOOGLE_OAUTH_CLIENT_ID", "GOOGLE_OAUTH_CLIENT_SECRET"]);
  });

  it("AWS runs awslabs.aws-api-mcp-server@1.5.6", () => {
    const p = getPreset("aws-account")!;
    expect(p.args).toContain("awslabs.aws-api-mcp-server@1.5.6");
    expect(p.version).toBe("1.5.6");
  });

  it("AWS asks for a region and a profile name as plain text: neither is a secret", () => {
    const fields = getPreset("aws-account")!.env ?? [];
    expect(fields.filter((f) => f.plain).map((f) => f.key)).toEqual(["AWS_REGION", "AWS_API_MCP_PROFILE_NAME", "READ_OPERATIONS_ONLY", "REQUIRE_MUTATION_CONSENT"]);
  });
  it("no field whose name looks like a secret is ever marked plain", () => {
    const secretLooking = /TOKEN|SECRET|PASSWORD|PASSWD|KEY|PAT\b|AUTH|COOKIE|CREDENTIAL|SESSION|BEARER/i;
    const plain = MCP_PRESETS.flatMap((p) => [...(p.env ?? []), ...(p.headers ?? [])]).filter((f) => f.plain);
    expect(plain.length).toBeGreaterThan(0);
    // The one name the pattern would catch by accident: an OAuth client id is public by design.
    const known = new Set(["GOOGLE_OAUTH_CLIENT_ID"]);
    expect(plain.filter((f) => secretLooking.test(f.key) && !known.has(f.key)).map((f) => f.key)).toEqual([]);
  });
  it("pins every plain field of every preset: a new one needs an edit here", () => {
    // A name pattern can miss a secret, so the whole list is written out. Before
    // adding a key, check its value is safe to show on screen as typed.
    const plainByPreset = Object.fromEntries(
      MCP_PRESETS.map((p) => [p.id, [...(p.env ?? []), ...(p.headers ?? [])].filter((f) => f.plain === true).map((f) => f.key)]),
    );
    expect(plainByPreset).toEqual({
      "ms365-outlook": ["MS365_MCP_CLIENT_ID", "MS365_MCP_TENANT_ID"],
      "ms365-outlook-full": ["MS365_MCP_CLIENT_ID", "MS365_MCP_TENANT_ID"],
      "google-workspace": ["GOOGLE_OAUTH_CLIENT_ID"],
      google: ["GOOGLE_OAUTH_CLIENT_ID", "USER_GOOGLE_EMAIL", "WORKSPACE_MCP_TOOLS", "WORKSPACE_MCP_TOOL_TIER", "WORKSPACE_MCP_READ_ONLY"],
      "aws-account": ["AWS_REGION", "AWS_API_MCP_PROFILE_NAME", "READ_OPERATIONS_ONLY", "REQUIRE_MUTATION_CONSENT"],
      github: [],
      slack: ["SLACK_TEAM_ID", "SLACK_CHANNEL_IDS"],
    });
  });
  it("the fields that hold a secret stay masked", () => {
    const masked = MCP_PRESETS.flatMap((p) => [...(p.env ?? []), ...(p.headers ?? [])]).filter((f) => f.plain !== true).map((f) => f.key);
    expect([...new Set(masked)].sort()).toEqual(["Authorization", "GOOGLE_OAUTH_CLIENT_SECRET", "MS365_MCP_CLIENT_SECRET", "SLACK_BOT_TOKEN"]);
  });
  it("no preset launches an unpinned or @latest package", () => {
    for (const p of MCP_PRESETS) {
      expect(p.args.join(" "), p.id).not.toMatch(/@latest/);
      // S6: a hosted (http) preset launches nothing, so it has no version to pin.
      if (p.transport === "http") expect(p.version, p.id).toBeUndefined();
      else expect(p.version, p.id).toMatch(/^\d+\.\d+\.\d+$/);
    }
  });
});

describe("S6 presets refresh (librarian research 2026-10-10)", () => {
  it("GitHub is GitHub's hosted server over http with a bearer token header, not the archived npx package", () => {
    const p = getPreset("github")!;
    expect(p.transport).toBe("http");
    expect(p.url).toBe("https://api.githubcopilot.com/mcp/");
    expect(p.command).toBeUndefined();
    expect(p.args).toEqual([]);
    expect(p.headers).toEqual([expect.objectContaining({ key: "Authorization", required: true, valuePrefix: "Bearer " })]);
  });

  it("Slack runs the maintained @zencoderai/slack-mcp-server, pinned", () => {
    const p = getPreset("slack")!;
    expect(p.args).toContain("@zencoderai/slack-mcp-server@0.0.1");
    expect(p.version).toBe("0.0.1");
    expect(p.env.filter((f) => f.required).map((f) => f.key)).toEqual(["SLACK_BOT_TOKEN", "SLACK_TEAM_ID"]);
  });

  it("no preset launches an archived package, and none is currently marked deprecated", () => {
    for (const p of MCP_PRESETS) {
      const line = [p.command ?? "", ...p.args].join(" ");
      expect(line, p.id).not.toMatch(/@modelcontextprotocol\/server-(github|slack|gdrive)/);
      expect(deprecationOf(p.command, p.args), p.id).toBeUndefined();
      expect(p.deprecated, p.id).toBeUndefined();
    }
  });

  it("every preset validates: each is created (disabled) once its required fields are filled", () => {
    const home = fs.mkdtempSync(path.join(os.tmpdir(), "vs-mcp-presets-"));
    try {
      const mgr = new McpManager({ file: path.join(home, "mcp-servers.json"), secretsFile: path.join(home, "secrets.json"), registry: new ToolRegistry(), log: () => {} });
      for (const p of MCP_PRESETS) {
        const fill = (fields: readonly { key: string; required: boolean }[] | undefined) =>
          Object.fromEntries((fields ?? []).filter((f) => f.required).map((f) => [f.key, `value-for-${f.key}`]));
        const s = mgr.createFromPreset(p.id, p.transport === "http" ? { headers: fill(p.headers) } : { env: fill(p.env) });
        expect(s, p.id).toMatchObject({ id: p.id, enabled: false, missing: [], transport: p.transport });
      }
      // The bearer prefix is added once, never twice.
      const refs = readSecretRefs(path.join(home, "secrets.json"));
      expect(refs["secret://mcp/github/header/Authorization"]).toBe("Bearer value-for-Authorization");
      mgr.remove("github");
      mgr.createFromPreset("github", { headers: { Authorization: "Bearer already-prefixed" } });
      expect(readSecretRefs(path.join(home, "secrets.json"))["secret://mcp/github/header/Authorization"]).toBe("Bearer already-prefixed");
      // An http preset's required header is enforced like an env field.
      mgr.remove("github");
      expect(mgr.createFromPreset("github", {}).missing).toEqual(["Authorization"]);
    } finally {
      fs.rmSync(home, { recursive: true, force: true });
    }
  });

  it("a server that launches an archived (still runnable) package is flagged deprecated in its view", () => {
    const home = fs.mkdtempSync(path.join(os.tmpdir(), "vs-mcp-dep-"));
    try {
      const mgr = new McpManager({ file: path.join(home, "mcp-servers.json"), secretsFile: path.join(home, "secrets.json"), registry: new ToolRegistry(), log: () => {} });
      const s = mgr.create({ id: "old-github", name: "Old GitHub", transport: "stdio", command: "npx", args: ["-y", "@modelcontextprotocol/server-github"] });
      expect(s.deprecated).toMatch(/archived; use the GitHub preset/);
      expect(mgr.create({ id: "fine", name: "Fine", transport: "stdio", command: "npx", args: ["-y", "@zencoderai/slack-mcp-server@0.0.1"] }).deprecated).toBeUndefined();
    } finally {
      fs.rmSync(home, { recursive: true, force: true });
    }
  });
});

describe("Feature C: local preset pack (loadLocalPresets)", () => {
  function withHome(contents: string | null): { home: string; logs: string[] } {
    const home = fs.mkdtempSync(path.join(os.tmpdir(), "vs-local-presets-"));
    if (contents !== null) fs.writeFileSync(path.join(home, "mcp-presets.local.json"), contents);
    return { home, logs: [] };
  }

  it("returns [] and logs nothing when the file is absent", () => {
    const { home, logs } = withHome(null);
    try {
      expect(loadLocalPresets(home, (m) => logs.push(m))).toEqual([]);
      expect(logs).toEqual([]);
    } finally {
      fs.rmSync(home, { recursive: true, force: true });
    }
  });

  it("loads a valid stdio entry and marks it source:local", () => {
    const { home, logs } = withHome(
      JSON.stringify({
        presets: [
          {
            id: "acme-notes",
            name: "Acme Notes",
            description: "Read your Acme notes.",
            transport: "stdio",
            command: "acme-notes-mcp",
            args: ["--read-only"],
            env: [{ key: "ACME_TOKEN", label: "Your token", required: true }],
            setupNote: "Install acme-notes-mcp first.",
          },
        ],
      }),
    );
    try {
      const got = loadLocalPresets(home, (m) => logs.push(m));
      expect(got).toHaveLength(1);
      expect(got[0]).toMatchObject({ id: "acme-notes", transport: "stdio", command: "acme-notes-mcp", source: "local" });
      expect(got[0]!.env).toEqual([{ key: "ACME_TOKEN", label: "Your token", required: true }]);
      expect(logs).toEqual([]);
    } finally {
      fs.rmSync(home, { recursive: true, force: true });
    }
  });

  it("validates an http entry (url + headers) like a user-added server", () => {
    const { home } = withHome(
      JSON.stringify({
        presets: [
          { id: "acme-http", name: "Acme HTTP", transport: "http", url: "https://mcp.example.com/", headers: [{ key: "Authorization", label: "Token", required: true }] },
        ],
      }),
    );
    try {
      const got = loadLocalPresets(home);
      expect(got).toHaveLength(1);
      expect(got[0]).toMatchObject({ id: "acme-http", transport: "http", url: "https://mcp.example.com/", source: "local" });
      expect(got[0]!.headers).toEqual([{ key: "Authorization", label: "Token", required: true }]);
    } finally {
      fs.rmSync(home, { recursive: true, force: true });
    }
  });

  it("skips an invalid entry (bad id) with a logged reason but keeps the valid ones", () => {
    const { home, logs } = withHome(
      JSON.stringify({
        presets: [
          { id: "BAD ID", name: "Bad", transport: "stdio", command: "x" },
          { id: "good-one", name: "Good", transport: "stdio", command: "good-mcp" },
        ],
      }),
    );
    try {
      const got = loadLocalPresets(home, (m) => logs.push(m));
      expect(got.map((p) => p.id)).toEqual(["good-one"]);
      expect(logs.join("\n")).toMatch(/skipped local preset #1/);
    } finally {
      fs.rmSync(home, { recursive: true, force: true });
    }
  });

  it("skips a local entry that clashes with a built-in id (built-in wins)", () => {
    const { home, logs } = withHome(
      JSON.stringify({ presets: [{ id: "github", name: "Mine", transport: "stdio", command: "mine-mcp" }] }),
    );
    try {
      expect(loadLocalPresets(home, (m) => logs.push(m))).toEqual([]);
      expect(logs.join("\n")).toMatch(/a built-in preset already uses that id/);
    } finally {
      fs.rmSync(home, { recursive: true, force: true });
    }
  });

  it("returns [] with a warning when the JSON is malformed or the wrong shape", () => {
    const bad = withHome("{ not json");
    const wrong = withHome(JSON.stringify({ servers: [] }));
    try {
      const badLogs: string[] = [];
      expect(loadLocalPresets(bad.home, (m) => badLogs.push(m))).toEqual([]);
      expect(badLogs.join("\n")).toMatch(/not valid JSON/);
      const wrongLogs: string[] = [];
      expect(loadLocalPresets(wrong.home, (m) => wrongLogs.push(m))).toEqual([]);
      expect(wrongLogs.join("\n")).toMatch(/expected \{ "presets"/);
    } finally {
      fs.rmSync(bad.home, { recursive: true, force: true });
      fs.rmSync(wrong.home, { recursive: true, force: true });
    }
  });
});

describe("presets that launch a program by name", () => {
  const mgrIn = (home: string) =>
    new McpManager({ file: path.join(home, "mcp-servers.json"), secretsFile: path.join(home, "secrets.json"), registry: new ToolRegistry(), log: () => {} });

  it("presets() says whether a bare program is on this machine's PATH, and leaves npx/uvx/http presets alone", () => {
    const home = fs.mkdtempSync(path.join(os.tmpdir(), "vs-mcp-bare-path-"));
    const bin = path.join(home, "bin");
    fs.mkdirSync(bin);
    fs.writeFileSync(
      path.join(home, "mcp-presets.local.json"),
      JSON.stringify({
        presets: [
          { id: "my-tool", name: "My tool", transport: "stdio", command: "my-tool-mcp" },
          { id: "other-tool", name: "Other", transport: "stdio", command: "other-tool-mcp" },
        ],
      }),
    );
    // Both forms so the lookup finds it on Linux/macOS and on Windows (PATHEXT).
    fs.writeFileSync(path.join(bin, "my-tool-mcp"), "#!/bin/sh\nexit 0\n", { mode: 0o755 });
    fs.writeFileSync(path.join(bin, "my-tool-mcp.exe"), "");
    const savedPath = process.env.PATH;
    try {
      process.env.PATH = bin;
      const list = mgrIn(home).presets();
      const byId = Object.fromEntries(list.map((p) => [p.id, p]));
      expect(byId["my-tool"]!.installed).toBe(true);
      expect(byId["other-tool"]!.installed).toBe(false);
      expect(byId["ms365-outlook"]!.installed).toBeUndefined(); // npx launcher
      expect(byId["github"]!.installed).toBeUndefined(); // http
      // The local pack sits after the built-in presets.
      expect(list.findIndex((p) => p.id === "my-tool")).toBeGreaterThan(list.findIndex((p) => p.id === "slack"));
    } finally {
      process.env.PATH = savedPath;
      fs.rmSync(home, { recursive: true, force: true });
    }
  });

  it("presetProgram: the program name of a launch command, none for npx/uvx launchers", () => {
    expect(presetProgram("my-tool-mcp")).toBe("my-tool-mcp");
    expect(presetProgram("/home/me/.local/bin/my-tool-mcp")).toBe("my-tool-mcp");
    expect(presetProgram("C:\\Tools\\my-tool-mcp.exe")).toBe("my-tool-mcp");
    expect(presetProgram("npx")).toBeUndefined();
    expect(presetProgram("uvx")).toBeUndefined();
    expect(presetProgram(undefined)).toBeUndefined();
  });
});
