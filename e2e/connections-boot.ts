/** A real, empty app for connection-flow checks. No credentials or seeded activity. */
import path from "node:path";
import { fileURLToPath } from "node:url";
import { createApp, installShutdownHandlers } from "../server/index.js";
import { loadConfig, studioPaths } from "../server/config.js";

const home = process.env["VAULT_STUDIO_HOME"];
if (!home) throw new Error("Isolated data home required");
const config = loadConfig({ home });
config.workspaceRoots = [home];
const ctx = createApp({ config, paths: studioPaths(home), kiroAgentsDir: null, mcpImportHome: null, historyHome: home, webDistDir: path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "dist") });
await ctx.pluginsReady;
const server = ctx.app.listen(0, "127.0.0.1", () => {
  const a = server.address();
  if (!a || typeof a === "string") throw new Error("No listener");
  process.stdout.write(`CONNECTIONS_READY ${JSON.stringify({ base: `http://127.0.0.1:${a.port}`, token: ctx.token })}\n`);
});
installShutdownHandlers({ server, scheduler: { stop: () => { ctx.scheduler.stop(); ctx.evolveScheduler.stop(); ctx.sessionLifecycle.stop(); void ctx.mcp.closeAll(); } } });
