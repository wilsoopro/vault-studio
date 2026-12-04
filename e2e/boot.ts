/**
 * e2e/boot.ts — launch a Vault Studio server for the Playwright suite.
 *
 * Run via tsx by the e2e worker fixture. It writes a mock-provider config into
 * the temp VAULT_STUDIO_HOME, picks a free loopback port (so the server's Origin
 * allowlist matches the port the browser actually talks to), serves the built
 * SPA from dist/, and prints a single `VAULT_E2E_READY {json}` line with the
 * chosen port and the data-home token. SIGTERM/SIGINT close the server cleanly.
 *
 * Env:
 *   VAULT_STUDIO_HOME  (required) temp data home
 *   WORKSPACE_ROOT     (optional) workspace root; defaults to the home
 */
import fs from "node:fs";
import net from "node:net";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { createApp, installShutdownHandlers } from "../server/index.js";
import { loadConfig, studioPaths } from "../server/config.js";
import type { BuildEngine } from "../server/builds/engines/types.js";

function freePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const s = net.createServer();
    s.on("error", reject);
    s.listen(0, "127.0.0.1", () => {
      const addr = s.address();
      const port = typeof addr === "object" && addr ? addr.port : 0;
      s.close(() => resolve(port));
    });
  });
}

async function main(): Promise<void> {
  const home = process.env["VAULT_STUDIO_HOME"];
  if (!home) throw new Error("VAULT_STUDIO_HOME is required");
  const root = process.env["WORKSPACE_ROOT"] ?? home;
  fs.mkdirSync(home, { recursive: true });
  fs.mkdirSync(root, { recursive: true });

  // User config lives in the data home (never in the repo). A default model is
  // set HERE (user config), not in code, so the composer can send immediately.
  // bedrock + anthropic are present (unconfigured) so the Settings editor has
  // real provider cards to edit; `mock` stays the default so chat works offline.
  // Written only when absent, so a test can replace it (e.g. an empty-provider
  // first-run config) and have the replacement survive a restart.
  const configPath = path.join(home, "config.json");
  if (!fs.existsSync(configPath)) {
    fs.writeFileSync(
      configPath,
      JSON.stringify({
        providers: {
          mock: { type: "mock" },
          bedrock: { type: "bedrock", region: "us-east-1" },
          anthropic: { type: "anthropic" },
        },
        defaultProvider: "mock",
        defaultModel: "mock-small",
        approvalDefault: "ask",
        workspaceRoots: [root],
        yolo: { durations: [15, 30, 60], defaultDuration: 30 },
      }),
    );
    // S7: a fresh home would open the setup wizard over every spec; mark it
    // finished here. e2e/setup-wizard.spec.ts deletes this file to start fresh.
    fs.writeFileSync(path.join(home, "setup.json"), JSON.stringify({ completedAt: new Date().toISOString() }), { mode: 0o600 });
  }
  // A sample file for file-reading tool scenarios.
  fs.writeFileSync(path.join(root, "notes.txt"), "hello from vault studio\n");

  const port = Number(process.env["PORT"]) || (await freePort());
  const config = loadConfig({ home });
  // Pin the port so buildAllowedOrigins (inside createApp) matches the real
  // origin the browser uses.
  config.port = port;
  const paths = studioPaths(home);
  const webDistDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "dist");
  // Phase 3 item 6: an OFFLINE fake build engine appended to the real ones so
  // the Command Centre / CI Engine specs can drive a build to `ready` with no
  // model, CLI or network. It edits README.md and adds a file (a real diff for
  // the diff viewer) and sleeps briefly so the running states are observable.
  const fakeEngine: BuildEngine = {
    id: "e2e-fake",
    label: "E2E fake engine (offline)",
    async preflight() {
      return { ok: true };
    },
    async run(ctx) {
      ctx.trace("engine", "plan: append a line to README.md and add hello.txt");
      await new Promise((r) => setTimeout(r, 300));
      ctx.phase("building");
      let readme = "";
      try {
        readme = ctx.files.read("README.md");
      } catch {
        /* no README yet: the write below creates it */
      }
      ctx.files.write("README.md", `${readme}\nEdited by the e2e fake engine.\n`);
      ctx.trace("tool", "write_file", { path: "README.md" });
      ctx.files.write("hello.txt", `hello from build ${ctx.build.id}\n`);
      ctx.trace("tool", "write_file", { path: "hello.txt" });
      // Wave 3 review (M1): a build titled with "userscript" also adds one
      // narrow and one every-site userscript, for the Accept-screen list.
      if (ctx.build.title.includes("userscript")) {
        const us = (name: string, match: string) =>
          ["// ==UserScript==", `// @name         ${name}`, "// @version      0.1.0", `// @match        ${match}`, "// @connect      api.example.com", "// @grant        GM_xmlhttpRequest", "// ==/UserScript==", "void 0;", ""].join("\n");
        ctx.files.write("tools/narrow.user.js", us("Narrow helper", "https://reports.example.com/*"));
        ctx.files.write("tools/wide.user.js", us("Wide helper", "*://*/*"));
      }
      return { summary: "Appended a line to README.md and added hello.txt.", plan: "1. Append to README.md\n2. Add hello.txt" };
    },
  };
  // Fix round F1 (M3): pin "no OS sandbox" so the self-build acknowledgement
  // flow behaves the same whether or not bwrap is installed on the host.
  // Wave 3 (#11): Insights reads the FIXTURE home's assistant histories,
  // never the real ones of whoever runs the suite (override with
  // VAULT_STUDIO_HISTORY_HOME, e.g. for the screenshot instance).
  const historyHome = process.env["VAULT_STUDIO_HISTORY_HOME"] ?? path.resolve(path.dirname(fileURLToPath(import.meta.url)), "fixtures", "home");
  // Wave 9: the MCP import reads the same fixture home's .kiro config.
  // Calendar Hub: no real toasts in e2e. Each desktop notification is one
  // JSON line in <home>/desktop-notify.log, so a spec can count them.
  const notifyLog = path.join(home, "desktop-notify.log");
  const desktopNotifier = async (n: { title: string; body: string }): Promise<{ ok: boolean; detail: string }> => {
    fs.appendFileSync(notifyLog, JSON.stringify({ at: Date.now(), title: n.title, body: n.body }) + "\n", { mode: 0o600 });
    return { ok: true, detail: "recorded (e2e)" };
  };
  const ctx = createApp({
    config,
    paths,
    kiroAgentsDir: null,
    mcpImportHome: historyHome,
    webDistDir,
    extraBuildEngines: [fakeEngine],
    sandbox: () => ({ mode: "none" }),
    historyHome,
    // The e2e spec serves its ICS feed from a local http://127.0.0.1 server.
    icsAllowLoopbackHttp: true,
    desktopNotifier,
  });

  // Wave 1 (F1): list data-home plugins before READY, so a spec sees them on its first request.
  await ctx.pluginsReady;

  const server = ctx.app.listen(port, "127.0.0.1", () => {
    // Start the automations scheduler so the e2e server matches production.
    ctx.scheduler.start();
    ctx.evolveScheduler.start();
    // Calendar Hub: the same scheduled sync and reminder tick as production.
    ctx.calendarHub.start();
    // Item 8: servers the user enabled in Settings > MCP (none in a fresh home).
    void ctx.mcp.connectEnabled();
    process.stdout.write(`VAULT_E2E_READY ${JSON.stringify({ port, token: ctx.token })}\n`);
  });

  // Same SIGTERM/SIGINT handling as production main(): stop the schedulers, close
  // the listener and drop open SSE connections so a restart is prompt.
  installShutdownHandlers({
    server,
    scheduler: { stop: () => { ctx.scheduler.stop(); ctx.evolveScheduler.stop(); ctx.calendarHub.stop(); ctx.sessionLifecycle.stop(); void ctx.mcp.closeAll(); } },
    // Fix round F1 (M4): same drain as production main(): cancel running builds and wait (bounded).
    drain: async () => {
      ctx.builds.runner.cancelActive("the server is shutting down");
      await ctx.builds.runner.whenIdle(3000);
    },
  });
}

main().catch((err) => {
  process.stderr.write(`boot failed: ${(err as Error).message}\n`);
  process.exit(1);
});
