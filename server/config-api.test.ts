import { describe, it, expect, afterEach } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import type { Server } from "node:http";
import type { AddressInfo } from "node:net";
import { fileURLToPath } from "node:url";
import { createApp, type CreateAppOptions } from "./index.js";
import { studioPaths } from "./config.js";
import { readSecrets, SECRET_MASK } from "./secrets.js";
import { ConfigSchema, type ProviderConfig } from "../shared/types.js";
import type { Provider } from "./providers/base.js";
import { MockProvider } from "./providers/mock.js";

interface Running {
  base: string;
  token: string;
  home: string;
  root: string;
  server: Server;
}

const running: Running[] = [];

async function startApp(
  configInput: Record<string, unknown>,
  extra: Partial<CreateAppOptions> = {},
): Promise<Running> {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), "vs-cfgapi-home-"));
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "vs-cfgapi-root-"));
  const config = ConfigSchema.parse({ workspaceRoots: [root], ...configInput });
  const paths = studioPaths(home);
  const ctx = createApp({ config, paths, kiroAgentsDir: null, ...extra });
  const server = ctx.app.listen(0, "127.0.0.1");
  await new Promise<void>((resolve) => server.once("listening", () => resolve()));
  const r: Running = {
    base: `http://127.0.0.1:${(server.address() as AddressInfo).port}`,
    token: ctx.token,
    home,
    root,
    server,
  };
  running.push(r);
  return r;
}

afterEach(async () => {
  while (running.length) {
    const r = running.pop()!;
    await new Promise<void>((resolve) => r.server.close(() => resolve()));
    fs.rmSync(r.home, { recursive: true, force: true });
    fs.rmSync(r.root, { recursive: true, force: true });
  }
});

function auth(token: string, body?: unknown): RequestInit {
  return {
    method: body === undefined ? "GET" : "POST",
    headers: { "x-vault-token": token, "content-type": "application/json" },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  };
}

describe("config + providers API", () => {
  it("GET /api/config exposes editable fields, a masked key flag, and needsSetup", async () => {
    const { base, token } = await startApp({
      providers: { bedrock: { type: "bedrock", region: "us-east-1" }, mock: { type: "mock" } },
      defaultProvider: "mock",
    });
    const body = (await (await fetch(`${base}/api/config`, auth(token))).json()) as {
      providers: Record<string, { type: string; region?: string; hasApiKey: boolean }>;
      needsSetup: boolean;
      defaultModel: unknown;
    };
    expect(body.providers.bedrock!.region).toBe("us-east-1");
    expect(body.providers.bedrock!.hasApiKey).toBe(false);
    expect(body.needsSetup).toBe(false);
    expect(body.defaultModel).toBeNull();
    expect(JSON.stringify(body)).not.toContain("apiKey");
  });

  it("POST /api/config accepts the GET's defaultModel:null round-trip (D2)", async () => {
    const { base, token } = await startApp({
      providers: { mock: { type: "mock" } },
      defaultProvider: "mock",
    });
    // GET serialises an absent default as null.
    const got = (await (await fetch(`${base}/api/config`, auth(token))).json()) as {
      providers: Record<string, { type: string }>;
      defaultProvider: string;
      defaultModel: unknown;
      approvalDefault: string;
    };
    expect(got.defaultModel).toBeNull();
    // POSTing that exact body back must NOT be rejected (previously 400).
    const res = await fetch(
      `${base}/api/config`,
      auth(token, {
        providers: got.providers,
        defaultProvider: got.defaultProvider,
        defaultModel: null,
        approvalDefault: got.approvalDefault,
      }),
    );
    expect(res.status).toBe(200);
    const after = (await (await fetch(`${base}/api/config`, auth(token))).json()) as { defaultModel: unknown };
    expect(after.defaultModel).toBeNull();
  });

  it("POST /api/config persists edits and applies them without a restart", async () => {
    const { base, token, home } = await startApp({
      providers: { mock: { type: "mock" } },
      defaultProvider: "mock",
    });
    const next = {
      providers: {
        mock: { type: "mock" },
        bedrock: { type: "bedrock", region: "eu-west-1", profile: "builder", roleArn: "arn:aws:iam::ACCOUNT:role/x" },
      },
      defaultProvider: "bedrock",
      defaultModel: "some.model.id",
      approvalDefault: "ask",
      workspaceRoots: ["."],
    };
    const saveRes = await fetch(`${base}/api/config`, auth(token, next));
    expect(saveRes.status).toBe(200);
    // Same running server reflects the change immediately (no restart).
    const after = (await (await fetch(`${base}/api/config`, auth(token))).json()) as {
      providers: Record<string, { region?: string; profile?: string; roleArn?: string }>;
      defaultProvider: string;
      defaultModel: string;
    };
    expect(after.defaultProvider).toBe("bedrock");
    expect(after.defaultModel).toBe("some.model.id");
    expect(after.providers.bedrock!.region).toBe("eu-west-1");
    expect(after.providers.bedrock!.profile).toBe("builder");
    expect(after.providers.bedrock!.roleArn).toBe("arn:aws:iam::ACCOUNT:role/x");
    // And it was persisted to config.json on disk.
    const onDisk = JSON.parse(fs.readFileSync(studioPaths(home).configJson, "utf8"));
    expect(onDisk.defaultProvider).toBe("bedrock");
  });

  it("routes an apiKey to the 0600 secret store, never config.json, and never echoes it", async () => {
    const { base, token, home } = await startApp({
      providers: { mock: { type: "mock" } },
      defaultProvider: "mock",
    });
    const paths = studioPaths(home);
    const secretValue = "sk-super-secret-value-xyz";
    await fetch(
      `${base}/api/config`,
      auth(token, {
        providers: { mock: { type: "mock" }, anthropic: { type: "anthropic", apiKey: secretValue } },
        defaultProvider: "mock",
      }),
    );
    // Key is in secrets.json (0600), NOT in config.json, NOT echoed by GET.
    expect(readSecrets(paths.secretsJson).anthropic?.apiKey).toBe(secretValue);
    if (process.platform !== "win32") expect(fs.statSync(paths.secretsJson).mode & 0o777).toBe(0o600); // NTFS has no POSIX mode bits
    expect(fs.readFileSync(paths.configJson, "utf8")).not.toContain(secretValue);
    const cfg = (await (await fetch(`${base}/api/config`, auth(token))).json()) as {
      providers: Record<string, { hasApiKey: boolean }>;
    };
    expect(cfg.providers.anthropic!.hasApiKey).toBe(true);
    expect(JSON.stringify(cfg)).not.toContain(secretValue);

    // A masked key leaves the stored secret unchanged.
    await fetch(
      `${base}/api/config`,
      auth(token, {
        providers: { mock: { type: "mock" }, anthropic: { type: "anthropic", apiKey: SECRET_MASK } },
        defaultProvider: "mock",
      }),
    );
    expect(readSecrets(paths.secretsJson).anthropic?.apiKey).toBe(secretValue);

    // An empty key clears the stored secret.
    await fetch(
      `${base}/api/config`,
      auth(token, {
        providers: { mock: { type: "mock" }, anthropic: { type: "anthropic", apiKey: "" } },
        defaultProvider: "mock",
      }),
    );
    expect(readSecrets(paths.secretsJson).anthropic).toBeUndefined();
    const cfg2 = (await (await fetch(`${base}/api/config`, auth(token))).json()) as {
      providers: Record<string, { hasApiKey: boolean }>;
    };
    expect(cfg2.providers.anthropic!.hasApiKey).toBe(false);
  });

  it("POST /api/providers/test returns ok + models for a reachable provider", async () => {
    const { base, token } = await startApp({
      providers: { mock: { type: "mock" } },
      defaultProvider: "mock",
    });
    const res = await fetch(`${base}/api/providers/test`, auth(token, { name: "mock" }));
    const body = (await res.json()) as { ok: boolean; models: { id: string }[] };
    expect(body.ok).toBe(true);
    expect(body.models.map((m) => m.id)).toContain("mock-small");
  });

  it("POST /api/providers/test-chat sends one real prompt through a saved provider", async () => {
    const { base, token } = await startApp({ providers: { mock: { type: "mock" } }, defaultProvider: "mock" });
    const res = await fetch(`${base}/api/providers/test-chat`, auth(token, { name: "mock", model: "mock-small" }));
    expect(res.status).toBe(200);
    const body = (await res.json()) as { ok: boolean; reply?: string; error?: string };
    expect(body.ok).toBe(true);
    expect(body.reply).toBeTruthy();
  });

  it("POST /api/providers/test-chat is metered: the budget gate can refuse it", async () => {
    const { base, token } = await startApp({
      providers: { mock: { type: "mock" } },
      defaultProvider: "mock",
      budget: { mode: "block", monthlyUsd: 0.000001, reserveUsd: 1 },
    });
    const res = await fetch(`${base}/api/providers/test-chat`, auth(token, { name: "mock", model: "mock-small" }));
    const body = (await res.json()) as { ok: boolean; error?: string };
    expect(body.ok).toBe(false);
    expect(body.error).toMatch(/budget/i);
  });

  it("POST /api/providers/test-chat refuses an unsaved provider or a missing model", async () => {
    const { base, token } = await startApp({ providers: { mock: { type: "mock" } }, defaultProvider: "mock" });
    const a = await fetch(`${base}/api/providers/test-chat`, auth(token, { name: "nope", model: "m" }));
    expect(a.status).toBe(400);
    const b = await fetch(`${base}/api/providers/test-chat`, auth(token, { name: "mock" }));
    expect(b.status).toBe(400);
  });

  it("GET /api/tools/aws returns CLI + profile-name facts and needs the token", async () => {
    const { base, token } = await startApp({ providers: { mock: { type: "mock" } }, defaultProvider: "mock" });
    const res = await fetch(`${base}/api/tools/aws`, auth(token));
    expect(res.status).toBe(200);
    const body = (await res.json()) as { cli: { installed: boolean }; configFile: string; profiles: string[] };
    expect(typeof body.cli.installed).toBe("boolean");
    expect(["found", "missing", "unreadable"]).toContain(body.configFile);
    expect(Array.isArray(body.profiles)).toBe(true);
    const anon = await fetch(`${base}/api/tools/aws`);
    expect(anon.status).toBe(401);
  });

  it("POST /api/providers/test reports the exact error on a failed connection (AWS SDK mocked)", async () => {
    // Inject a provider factory that mocks the Bedrock AWS SDK: listModels
    // rejects as it would with bad/expired credentials. No real network/creds.
    const providerFactory = (pc: ProviderConfig): Provider => {
      if (pc.type === "bedrock") {
        return {
          name: "bedrock",
          async listModels() {
            throw new Error("ExpiredTokenException: the security token is expired");
          },
          async *stream() {
            /* unused in this test */
          },
        };
      }
      return new MockProvider();
    };
    const { base, token } = await startApp(
      { providers: { bedrock: { type: "bedrock", region: "us-east-1" } }, defaultProvider: "bedrock" },
      { providerFactory },
    );
    const res = await fetch(`${base}/api/providers/test`, auth(token, { name: "bedrock" }));
    expect(res.status).toBe(200);
    const body = (await res.json()) as { ok: boolean; error: string };
    expect(body.ok).toBe(false);
    expect(body.error).toContain("ExpiredToken");
  });

  it("first run with no provider: starts, needsSetup is true, chat explains instead of crashing", async () => {
    const { base, token } = await startApp({ providers: {}, defaultProvider: "mock" });
    // App is up and the config endpoint flags setup.
    const cfg = (await (await fetch(`${base}/api/config`, auth(token))).json()) as { needsSetup: boolean };
    expect(cfg.needsSetup).toBe(true);

    // A chat send returns a clear error (and would stream one), no crash.
    const created = (await (
      await fetch(`${base}/api/sessions`, auth(token, { title: "First run" }))
    ).json()) as { id: string };
    const sendRes = await fetch(
      `${base}/api/chat/send`,
      auth(token, { session: created.id, content: "hello", agent: "general" }),
    );
    expect(sendRes.status).toBe(400);
    const body = (await sendRes.json()) as { error: string };
    expect(body.error).toMatch(/no provider is configured/i);

    // Server is still alive after the error.
    const health = await fetch(`${base}/api/health`, auth(token));
    expect(health.status).toBe(200);
  });

  it("CLI settings: /api/cli is token-gated, saves without writing API keys, and survives a /config save that omits it", async () => {
    const { base, token, home } = await startApp(
      {
        providers: { mock: { type: "mock" }, anth: { type: "anthropic", apiKey: "sk-test-secret-value" } },
        defaultProvider: "mock",
      },
      // Hermetic: no real CLI on PATH is probed by this test.
      { cliBaseEnv: { PATH: os.tmpdir() } },
    );
    expect((await fetch(`${base}/api/cli`)).status).toBe(401);
    const list = (await (await fetch(`${base}/api/cli`, auth(token))).json()) as { clis: { id: string }[] };
    expect(list.clis.map((c) => c.id)).toEqual(["claude", "antigravity", "codex", "kiro"]);

    const save = await fetch(`${base}/api/cli/kiro`, auth(token, { engineEnabled: true }));
    expect(save.status).toBe(200);
    const raw = fs.readFileSync(studioPaths(home).configJson, "utf8");
    expect(JSON.parse(raw).cliTools.kiro.engineEnabled).toBe(true);
    // Persisting CLI settings never writes an in-memory API key to config.json.
    expect(raw).not.toContain("sk-test-secret-value");

    // The Settings page's provider save does not carry cliTools: it must not wipe them.
    const res = await fetch(`${base}/api/config`, auth(token, { providers: { mock: { type: "mock" } }, defaultProvider: "mock" }));
    expect(res.status).toBe(200);
    const cfg = (await (await fetch(`${base}/api/config`, auth(token))).json()) as { cliTools: Record<string, { engineEnabled: boolean }> };
    expect(cfg.cliTools.kiro!.engineEnabled).toBe(true);
  });

  it("two accounts for one CLI: a cli entry's binaryPath / configDir are checked, saved, echoed and droppable", async () => {
    const { base, token, home } = await startApp({ providers: { mock: { type: "mock" } }, defaultProvider: "mock" }, { cliBaseEnv: { PATH: os.tmpdir() } });
    const ownDir = path.resolve(os.tmpdir(), "vs-cfgapi-own", ".claude-personal");
    // An absolute program path in the shape this operating system accepts.
    const ownProgram = process.platform === "win32" ? "C:\\tools\\claude-personal\\claude.exe" : "/opt/tools/claude-personal/claude";
    const post = (providers: Record<string, unknown>) => fetch(`${base}/api/config`, auth(token, { providers: { mock: { type: "mock" }, ...providers }, defaultProvider: "mock" }));

    // Refused: a relative folder, a folder inside the data home, a CLI without a config variable, a shell as the program.
    expect((await post({ cp: { type: "cli", cli: "claude", configDir: "relative/.claude" } })).status).toBe(400);
    expect((await post({ cp: { type: "cli", cli: "claude", configDir: path.join(home, "claude") } })).status).toBe(400);
    expect((await post({ cp: { type: "cli", cli: "kiro", configDir: ownDir } })).status).toBe(400);
    expect((await post({ cp: { type: "cli", cli: "claude", binaryPath: "cmd" } })).status).toBe(400);
    expect(await (await post({ cp: { type: "cli", cli: "claude", binaryPath: "sh" } })).json()).toMatchObject({ error: expect.stringContaining("providers.cp") });

    // Accepted: saved to config.json (trimmed) and echoed by GET /api/config; a non-cli entry drops the fields.
    const ok = await post({
      cp: { type: "cli", cli: "claude", configDir: `  ${ownDir}  `, binaryPath: ` ${ownProgram} ` },
      bed: { type: "bedrock", region: "us-east-1", configDir: ownDir },
    });
    expect(ok.status).toBe(200);
    const saved = JSON.parse(fs.readFileSync(studioPaths(home).configJson, "utf8")) as { providers: Record<string, Record<string, unknown>> };
    expect(saved.providers.cp).toEqual({ type: "cli", cli: "claude", configDir: ownDir, binaryPath: ownProgram });
    expect(saved.providers.bed).toEqual({ type: "bedrock", region: "us-east-1" });
    const pub = (await (await fetch(`${base}/api/config`, auth(token))).json()) as { providers: Record<string, Record<string, unknown>> };
    expect(pub.providers.cp).toMatchObject({ configDir: ownDir, binaryPath: ownProgram });

    // Blank = not set: both fields are removed again.
    expect((await post({ cp: { type: "cli", cli: "claude", configDir: "", binaryPath: "   " } })).status).toBe(200);
    const cleared = JSON.parse(fs.readFileSync(studioPaths(home).configJson, "utf8")) as { providers: Record<string, Record<string, unknown>> };
    expect(cleared.providers.cp).toEqual({ type: "cli", cli: "claude" });
  });

  it("F3 (m2): POST /api/config cannot set a CLI's wrapper passthrough (config.json-only) nor bypass the binaryPath check", async () => {
    const { base, token, home } = await startApp(
      { providers: { mock: { type: "mock" } }, defaultProvider: "mock", cliTools: { kiro: { engineEnabled: false, passthrough: { home: [".toolbox"], env: [] } } } },
      { cliBaseEnv: { PATH: os.tmpdir() } },
    );
    // A cliTools object carrying a passthrough: saved, but the passthrough
    // that config.json already holds is kept and the request's is ignored.
    const res = await fetch(
      `${base}/api/config`,
      auth(token, {
        providers: { mock: { type: "mock" } },
        defaultProvider: "mock",
        cliTools: { kiro: { engineEnabled: true, passthrough: { home: [".evil"], env: ["EVIL_DIR"] } }, claude: { engineEnabled: false, passthrough: { home: [".x"] } } },
      }),
    );
    expect(res.status).toBe(200);
    const saved = JSON.parse(fs.readFileSync(studioPaths(home).configJson, "utf8")) as { cliTools: Record<string, { engineEnabled: boolean; passthrough?: unknown }> };
    expect(saved.cliTools.kiro!.engineEnabled).toBe(true);
    expect(saved.cliTools.kiro!.passthrough).toEqual({ home: [".toolbox"], env: [] });
    expect(saved.cliTools.claude!.passthrough).toBeUndefined();
    expect(JSON.stringify(saved)).not.toContain(".evil");

    // A binaryPath the /api/cli route refuses is refused here too.
    for (const bad of ["bash", "relative/kiro", "kiro --yolo"]) {
      const r = await fetch(`${base}/api/config`, auth(token, { providers: { mock: { type: "mock" } }, defaultProvider: "mock", cliTools: { kiro: { engineEnabled: true, binaryPath: bad } } }));
      expect(r.status, bad).toBe(400);
    }
    expect(fs.readFileSync(studioPaths(home).configJson, "utf8")).not.toContain("bash");
  });

  it("a /config save that omits the assistant settings keeps them", async () => {
    const { base, token, home } = await startApp({ providers: { mock: { type: "mock" } }, defaultProvider: "mock", jarvis: { desktopAgentPort: 6001, aiAssist: false } });
    const res = await fetch(`${base}/api/config`, auth(token, { providers: { mock: { type: "mock" } }, defaultProvider: "mock", defaultModel: "mock-1" }));
    expect(res.status, await res.clone().text()).toBe(200);
    const saved = JSON.parse(fs.readFileSync(studioPaths(home).configJson, "utf8")) as { jarvis?: unknown; defaultModel?: string };
    expect(saved.defaultModel).toBe("mock-1");
    expect(saved.jarvis).toEqual({ desktopAgentPort: 6001, aiAssist: false });
  });

  it("a provider of type cli is accepted by /api/config and listed with its CLI", async () => {
    const { base, token } = await startApp({ providers: { mock: { type: "mock" } }, defaultProvider: "mock" });
    const res = await fetch(
      `${base}/api/config`,
      auth(token, { providers: { mock: { type: "mock" }, "kiro-chat": { type: "cli", cli: "kiro" } }, defaultProvider: "mock" }),
    );
    expect(res.status).toBe(200);
    const cfg = (await (await fetch(`${base}/api/config`, auth(token))).json()) as { providers: Record<string, { type: string; cli?: string }> };
    expect(cfg.providers["kiro-chat"]).toMatchObject({ type: "cli", cli: "kiro" });
  });
});

/*
 * Fix3 (review W2 NEW 2): the setup wizard's provider save is the real
 * providerSaveBody (web/src/lib/setup-wizard.ts) posted to POST /api/config.
 * It is imported by a computed path so the server's tsc does not follow it
 * into the web tree (whose "@shared" alias only vite / vitest resolve).
 */
type ProviderSaveBody = (config: unknown, name: string, input: Record<string, unknown>, model?: string) => Record<string, unknown>;
async function wizardSaveBody(): Promise<ProviderSaveBody> {
  const file = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "web", "src", "lib", "setup-wizard.ts");
  const mod = (await import(/* @vite-ignore */ file)) as { providerSaveBody: ProviderSaveBody };
  return mod.providerSaveBody;
}

describe("Fix3 (W2 NEW 2): the wizard's provider save leaves the rest of config.json as it was", () => {
  it("roots, budget, cliTools, prices, other providers and their stored keys are unchanged", async () => {
    const root2 = fs.mkdtempSync(path.join(os.tmpdir(), "vs-cfgapi-root2-"));
    try {
      const input = {
        providers: { mock: { type: "mock" }, anthropic: { type: "anthropic" }, bedrock: { type: "bedrock", region: "eu-west-1", profile: "builder" } },
        defaultProvider: "bedrock",
        defaultModel: "some.model.id",
        approvalDefault: "trust-reads",
        port: 5599,
        yolo: { durations: [5, 10], defaultDuration: 10 },
        budget: { mode: "warn", monthlyUsd: 42, warnAtPct: 70, allowUnpriced: true },
        cliTools: { claude: { engineEnabled: true }, kiro: { engineEnabled: false, agentName: "my-agent" } },
        modelPrices: { "some.model.id": { inputPerMTok: 3, outputPerMTok: 15 } },
        displayName: "Sam",
        timezone: "Europe/London",
        retention: { sessionsDays: 90 },
        auth: { cookieDays: 7 },
        killSwitch: true,
        health: { probes: [{ kind: "provider" }, { kind: "disk", warnBelowPct: 20 }] },
      };
      // userHome = the tmp dir: when TMPDIR sits under a dot folder of the real
      // home (the agent sandbox puts it under ~/.kiro), root2 would otherwise be
      // refused as a hidden entry under the home. Same trick as wave4-testing.
      const { base, token, home, root } = await startApp(input, { userHome: os.tmpdir() });
      const paths = studioPaths(home);
      // A stored key for ANOTHER provider (anthropic): the wizard never sends it.
      fs.writeFileSync(paths.secretsJson, JSON.stringify({ anthropic: { apiKey: "sk-other-provider-key-value" } }), { mode: 0o600 });
      const secretsBefore = fs.readFileSync(paths.secretsJson, "utf8");
      // Two roots, set through the roots route so they are the ones in force.
      const rootsRes = await fetch(`${base}/api/config/roots`, { ...auth(token, { workspaceRoots: [root, root2] }), method: "PUT" });
      expect(rootsRes.status, await rootsRes.clone().text()).toBe(200);
      const before = JSON.parse(fs.readFileSync(paths.configJson, "utf8")) as Record<string, unknown>;

      const cfg = (await (await fetch(`${base}/api/config`, auth(token))).json()) as Record<string, unknown>;
      const providerSaveBody = await wizardSaveBody();
      const body = providerSaveBody(cfg, "local", { type: "openai-compatible", baseURL: "http://127.0.0.1:11434/v1" }, "llama3");
      const res = await fetch(`${base}/api/config`, auth(token, body));
      expect(res.status, await res.clone().text()).toBe(200);

      const after = JSON.parse(fs.readFileSync(paths.configJson, "utf8")) as Record<string, unknown>;
      const expected = {
        ...before,
        providers: { ...(before["providers"] as Record<string, unknown>), local: { type: "openai-compatible", baseURL: "http://127.0.0.1:11434/v1" } },
        defaultProvider: "local",
        defaultModel: "llama3",
      };
      expect(after).toEqual(expected);
      // The spot checks the review named, so a failure says which one moved.
      expect(after["workspaceRoots"]).toEqual(before["workspaceRoots"]);
      expect((after["workspaceRoots"] as string[]).length).toBe(2);
      expect(after["budget"]).toEqual(ConfigSchema.parse(input).budget);
      expect(after["cliTools"]).toEqual(ConfigSchema.parse(input).cliTools);
      expect(after["modelPrices"]).toEqual(input.modelPrices);
      expect(fs.readFileSync(paths.secretsJson, "utf8")).toBe(secretsBefore);
    } finally {
      fs.rmSync(root2, { recursive: true, force: true });
    }
  });
});
