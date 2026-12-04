/** Read-only UI evaluation against a real, newly empty application state. */
import express from "express";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { ConfigSchema } from "../shared/types.js";
import { studioPaths } from "./config.js";
import { createApp } from "./index.js";

const READS = new Set([
  "/api/config", "/api/providers", "/api/agents", "/api/sessions", "/api/plugins",
  "/api/setup/status", "/api/assets/intro", "/api/builds", "/api/automations/jobs",
  "/api/lessons", "/api/notes/daily", "/api/brief", "/api/inbox", "/api/commands",
  "/api/presets", "/api/files/roots",
  "/api/communications/status", "/api/communications/sources", "/api/communications/rules",
  "/api/communications/previews", "/api/communications/drafts", "/api/communications/connectors",
]);
const DATED_READS = new Set(["/api/notes/daily", "/api/brief", "/api/inbox"]);

/** Exact allowlist: never infer safety from GET alone (CLI/model probes use GET). */
export function previewReadAllowed(method: string, rawUrl: string): boolean {
  if (method !== "GET") return false;
  let url: URL;
  try { url = new URL(rawUrl, "http://127.0.0.1"); } catch { return false; }
  if (!READS.has(url.pathname)) return false;
  if (!url.search) return true;
  return DATED_READS.has(url.pathname) && [...url.searchParams.keys()].length === 1 &&
    /^\d{4}-\d{2}-\d{2}$/.test(url.searchParams.get("date") ?? "");
}

export async function startPreview(): Promise<void> {
  const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
  const dist = path.join(root, "dist");
  const home = fs.mkdtempSync(path.join(os.tmpdir(), "vault-studio-preview-"));
  const cleanup = (): void => { fs.rmSync(home, { recursive: true, force: true }); };
  process.once("exit", cleanup);
  // Parse code defaults, not config.example.json, user config or environment overrides.
  const workspace = path.join(home, "empty-workspace");
  fs.mkdirSync(workspace);
  const config = ConfigSchema.parse({
    providers: {}, workspaceRoots: [workspace], killSwitch: true, cliTools: {},
    insights: { sources: [] }, health: { probes: [] },
  });
  const origins = new Set<string>();
  const ctx = createApp({
    config, paths: studioPaths(home), allowedOrigins: origins,
    kiroAgentsDir: null, mcpImportHome: null, historyHome: home, userHome: home,
    cliBaseEnv: { PATH: "" }, buildEngines: [], sandbox: () => ({ mode: "none" }),
    providerFactory: () => { throw new Error("Providers are disabled in read-only preview."); },
  });
  await ctx.pluginsReady;
  // No scheduler, retention worker, MCP connections or CLI detection is started.
  const app = express();
  app.disable("x-powered-by");
  let host = "";
  const denied = "Read-only preview: this action is disabled. See START-HERE.md for the separate full app and its risks.";
  app.use((req, res, next) => {
    if (req.headers.host !== host || (req.headers.origin && req.headers.origin !== `http://${host}`)) {
      res.status(403).json({ error: "Preview accepts only its exact loopback host and origin." });
      return;
    }
    res.setHeader("Cache-Control", "no-store");
    res.setHeader("Referrer-Policy", "no-referrer");
    res.setHeader("X-Content-Type-Options", "nosniff");
    res.setHeader("Content-Security-Policy", "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; font-src 'self' data:; connect-src 'self'; frame-src 'none'; frame-ancestors 'none'; base-uri 'none'; form-action 'self'");
    next();
  });
  app.use((req, res, next) => {
    if (req.method === "GET" && req.path === "/login") return ctx.app(req, res, next);
    if (req.path.startsWith("/api")) {
      if (!previewReadAllowed(req.method, req.originalUrl)) return void res.status(403).json({ error: denied });
      return ctx.app(req, res, next);
    }
    if (req.method !== "GET" && req.method !== "HEAD") return void res.status(403).json({ error: denied });
    next();
  });
  app.use("/assets", express.static(path.join(dist, "assets"), { dotfiles: "deny", index: false }));
  app.get("/", (_req, res) => {
    const banner = '<aside id="preview-banner" role="note" style="position:relative;flex:none;z-index:1;background:#ffe2a6;color:#281900;padding:8px 14px;font:13px/1.4 system-ui;text-align:center">Read-only local preview. No accounts or personal files connected. Uploads, saves, CLI checks and agent actions are blocked. <a href="/__preview-help" target="_blank" rel="noreferrer">Full-app instructions</a></aside><style>body{display:flex!important;flex-direction:column;height:100dvh!important}#root{height:auto!important;flex:1;min-height:0}</style>';
    res.type("html").send(fs.readFileSync(path.join(dist, "index.html"), "utf8").replace("<body>", `<body>${banner}`));
  });
  app.get("/__preview-help", (_req, res) => res.type("text/plain").send(fs.readFileSync(path.join(root, "START-HERE.md"), "utf8")));
  app.use((_req, res) => { res.status(403).json({ error: denied }); });
  const server = app.listen(0, "127.0.0.1", () => {
    const address = server.address();
    if (!address || typeof address === "string") throw new Error("No preview listener");
    host = `127.0.0.1:${address.port}`;
    origins.add(`http://${host}`);
    console.log(`\nREAD-ONLY LOCAL PREVIEW\nOpen this private local link:\nhttp://${host}/?token=${encodeURIComponent(ctx.token)}&intro=skip&view=connections\n\nNo provider login, CLI detection, uploads or agent actions.\nTemporary empty state: ${home}\nCtrl+C stops the preview and removes that state. Do not share the sign-in link.\n`);
  });
  server.on("error", (err) => { console.error(err.message); process.exit(1); });
  const stop = (): void => {
    void ctx.close().then(() => {
      server.closeAllConnections();
      server.close(() => process.exit(0));
    }).catch((err: unknown) => { console.error(err); process.exit(1); });
  };
  // Local parent-only IPC allows cross-platform smoke tests to stop gracefully.
  if (process.send) process.on("message", (message) => { if (message === "preview-stop") stop(); });
  process.once("SIGINT", stop);
  process.once("SIGTERM", stop);
}
