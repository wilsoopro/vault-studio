/**
 * server/mcp/api.ts — Settings > MCP routes (phase 3, item 8), on the
 * token-gated /api router like every other route.
 *
 *   GET    /mcp/servers               every server: value NAMES only + live status
 *   POST   /mcp/servers               create (always disabled) {id,name,transport,command?,args?,url?,env?,headers?,builds?}
 *   PUT    /mcp/servers/:id           edit; env/headers: string = set, null = remove, mask/omitted = keep
 *   DELETE /mcp/servers/:id           remove (closes it, drops its secret refs)
 *   POST   /mcp/servers/:id/test      connect + list tools with a timeout -> McpTestResult
 *   POST   /mcp/servers/:id/enable    {enabled: boolean, defaultAgent?: boolean} -> connect + register tools / close + unregister;
 *                                     defaultAgent=true also adds the id to the default agent's MCP allow list (S6)
 *   POST   /mcp/servers/:id/connect   {defaultAgent?: boolean} -> test, then enable ONLY if the test passed
 *                                     -> McpConnectResult {server, test, enabled}; a failed test leaves it disabled
 *   POST   /mcp/servers/:id/default-agent  {add: boolean} -> add / remove the id on the default agent's allow list (S6)
 *   GET    /mcp/presets               built-in presets (licence + docs)
 *   POST   /mcp/presets/:id           create a server from a preset {id?,name?,env?,headers?} (disabled)
 *   POST   /mcp/import?source=kiro|claude  {dryRun?: boolean = true, ids?: string[]} (S6):
 *                                     dry run -> {found, conflicts}; apply -> also {created} (all DISABLED).
 *                                     Wave 9 merge: this is the one import route (main's /mcp/import/kiro
 *                                     pair was folded into it); candidates carry referencedBy / inSettings /
 *                                     variants / alreadyAdded for the checklist.
 *
 * No response ever carries an env or header value: the manager stores them
 * as `secret://` refs in the 0600 secrets store. Errors are redacted. Server
 * views on these routes carry `usedBy` (S6): the agents whose allow list
 * includes the server.
 */
import os from "node:os";
import type { Request, Response, Router } from "express";
import { z } from "zod/v3";
import type { AgentSpec, McpConnectResult, McpImportCandidate, McpImportResult, McpServerPublic } from "../../shared/types.js";
import { DEFAULT_AGENT_NAME } from "../agents/loader.js";
import { redactString } from "../redact.js";
import type { ToolRegistry } from "../tools/registry.js";
import { pluginDescription, scanImport } from "./import.js";
import { McpError, McpManager } from "./manager.js";
import { SETTINGS_PATHS as SP } from "../../shared/settings-paths.js";

export interface CreateMcpDeps {
  file: string;
  secretsFile: string;
  registry: ToolRegistry;
  secrets?: string[];
  log?: (msg: string) => void;
  /**
   * S6: the agents (for `usedBy`) and how to save one (for "Make available
   * to the default agent": a saved user agent overrides the built-in by name,
   * so the change survives a restart). Omitted = no usedBy, and the
   * default-agent route answers 501.
   */
  agents?: { list: () => AgentSpec[]; save: (spec: AgentSpec) => AgentSpec };
  /**
   * S6: the home whose ~/.kiro and ~/.claude.json the import reads (default
   * os.homedir(); tests pass a temp dir). Wave 9 merge (main's rule): null
   * turns the import off, so hermetic tests never read the real home.
   */
  importHome?: () => string | null;
  /** S6: workspace roots whose <root>/.kiro/settings/mcp.json the Kiro import also reads (read live). */
  workspaceRoots?: () => readonly string[];
  /** Wave 9b: plugin-supplied MCP descriptions, read at request time (plugins load after createMcp). */
  descriptions?: () => Readonly<Record<string, string>>;
}

export interface Mcp {
  manager: McpManager;
  registerApiRoutes: (api: Router) => void;
  /** Boot: connect enabled servers (main() and the e2e boot call it; unit tests do not). */
  connectEnabled: () => Promise<void>;
  closeAll: () => Promise<void>;
}

export function createMcp(deps: CreateMcpDeps): Mcp {
  const secrets = deps.secrets ?? [];
  const manager = new McpManager({
    file: deps.file,
    secretsFile: deps.secretsFile,
    registry: deps.registry,
    secrets,
    ...(deps.log ? { log: deps.log } : {}),
  });

  const fail = (res: Response, err: unknown): void => {
    const status = err instanceof McpError ? err.status : 500;
    const message = redactString((err as Error)?.message ?? String(err), { secrets });
    if (status === 500) (deps.log ?? console.warn)(`[mcp] ${message}`);
    res.status(status).json({ error: message });
  };
  const h =
    (fn: (req: Request, res: Response) => unknown) =>
    async (req: Request, res: Response): Promise<void> => {
      try {
        await fn(req, res);
      } catch (err) {
        fail(res, err);
      }
    };
  const id = (req: Request): string => String((req.params as Record<string, string>)["id"] ?? "");
  const body = (req: Request): Record<string, unknown> => (req.body && typeof req.body === "object" ? (req.body as Record<string, unknown>) : {});
  const zodMsg = (err: z.ZodError) => err.issues.map((i) => `${i.path.join(".") || "body"}: ${i.message}`).join("; ");
  const parse = <T>(schema: z.ZodType<T, z.ZodTypeDef, unknown>, value: unknown): T => {
    const p = schema.safeParse(value);
    if (!p.success) throw new McpError(zodMsg(p.error));
    return p.data;
  };

  /* ---------------------- S6: which agent uses a server ---------------------- */

  const agentList = (): AgentSpec[] => deps.agents?.list() ?? [];
  const usedBy = (serverId: string, agents: AgentSpec[]): string[] =>
    agents.filter((a) => (a.mcpServers ?? []).some((s) => s === "*" || s === serverId)).map((a) => a.name);
  const withUse = (s: McpServerPublic, agents: AgentSpec[] = agentList()): McpServerPublic =>
    deps.agents ? { ...s, usedBy: usedBy(s.id, agents) } : s;

  /**
   * Add (or remove) `serverId` on the default agent's MCP allow list, by
   * saving that agent as a user agent (which overrides a built-in of the same
   * name and survives a restart). A no-op when nothing would change.
   */
  function setOnDefaultAgent(serverId: string, add: boolean): void {
    if (!deps.agents) throw new McpError("agents are not available here", 501);
    const agents = deps.agents.list();
    const agent = agents.find((a) => a.name === DEFAULT_AGENT_NAME) ?? agents[0];
    if (!agent) throw new McpError("there is no default agent", 404);
    const list = agent.mcpServers ?? [];
    if (add) {
      if (list.includes("*") || list.includes(serverId)) return;
      deps.agents.save({ ...agent, mcpServers: [...list, serverId] });
      return;
    }
    if (list.includes("*")) throw new McpError(`the ${agent.name} agent allows every server (*); change that in the agent editor`, 409);
    if (!list.includes(serverId)) return;
    deps.agents.save({ ...agent, mcpServers: list.filter((s) => s !== serverId) });
  }

  /* --------------------------- S6: import servers --------------------------- */

  const ImportQuery = z.object({ source: z.enum(["kiro", "claude"]) });
  const ImportBody = z
    .object({ dryRun: z.boolean().default(true), ids: z.array(z.string().max(64)).max(200).optional() })
    .strict();

  function runImport(req: Request): McpImportResult {
    const { source } = parse(ImportQuery, req.query);
    const { dryRun, ids } = parse(ImportBody, body(req));
    const home = deps.importHome ? deps.importHome() : os.homedir();
    // Wave 9 merge (main's rule): import off = an empty preview, and apply is refused.
    if (home === null) {
      if (dryRun) return { source, dryRun, files: [], found: [], conflicts: [] };
      throw new McpError("Import is turned off here", 404);
    }
    const scan = scanImport(source, home, deps.workspaceRoots?.() ?? [], (m) => (deps.log ?? console.warn)(`[mcp] import: ${m}`));
    const existing = new Set(manager.list().map((s) => s.id));
    const seen = new Set<string>();
    const conflicts: McpImportResult["conflicts"] = [];
    const found: McpImportCandidate[] = [];
    const importable: typeof scan.found = [];
    // Wave 9b: plugin descriptions, read now (plugins load after createMcp).
    const descriptions = deps.descriptions?.() ?? {};
    for (const f of scan.found) {
      const c = { ...f.candidate };
      const description = pluginDescription(c.name, descriptions);
      if (description) c.description = description;
      // Fix3 (review W2 MINOR 4): a scan-time skip (user:pass@ in the URL) wins over the create check.
      const error = f.skip ?? manager.validateCreate(f.input);
      if (error) c.error = redactString(error, { secrets });
      if (existing.has(c.id)) {
        c.alreadyAdded = true;
        conflicts.push({ id: c.id, reason: `a server "${c.id}" already exists in ${SP.apps}` });
      }
      else if (seen.has(c.id)) conflicts.push({ id: c.id, reason: `two entries map to the id "${c.id}" (${c.from}); only the first is offered` });
      else if (!c.error) importable.push(f);
      seen.add(c.id);
      found.push(c);
    }
    const result: McpImportResult = { source, dryRun, files: scan.files, found, conflicts };
    if (dryRun) return result;
    const want = ids ? new Set(ids) : undefined;
    // Each create stores every env / header value in the secrets store and
    // creates the server DISABLED, exactly like a hand-made server.
    result.created = importable.filter((f) => !want || want.has(f.candidate.id)).map((f) => manager.create(f.input, { source }));
    (deps.log ?? console.warn)(`[mcp] imported ${result.created.length} server(s) from ${source} (disabled)`);
    return result;
  }

  const EnableBody = z.object({ enabled: z.boolean({ required_error: "enabled must be a boolean", invalid_type_error: "enabled must be a boolean" }), defaultAgent: z.boolean().optional() });
  const DefaultAgentBody = z.object({ add: z.boolean() }).strict();
  const ConnectBody = z.object({ defaultAgent: z.boolean().optional() }).strict();

  /**
   * "Connect an app": run the test first and switch the server on ONLY when
   * it passes. A failed test leaves the server switched off (and switches it
   * off if it was on), so a broken server never reaches an agent. A server
   * that still needs a value is refused before anything is launched.
   */
  async function connectServer(serverId: string, defaultAgent: boolean | undefined): Promise<McpConnectResult> {
    const before = manager.get(serverId);
    if (!before) throw new McpError(`MCP server "${serverId}" not found`, 404);
    if (before.missing.length > 0) throw new McpError(`fill in ${before.missing.join(", ")} before connecting ${before.name}`);
    const test = await manager.test(serverId);
    if (!test.ok) {
      const server = before.enabled ? await manager.setEnabled(serverId, false) : before;
      return { server: withUse(server), test, enabled: false };
    }
    const server = await manager.setEnabled(serverId, true);
    // Same as the enable route: switched on is not usable until an agent lists the server.
    if (defaultAgent) setOnDefaultAgent(server.id, true);
    return { server: withUse(server), test, enabled: true };
  }

  function registerApiRoutes(api: Router): void {
    api.get("/mcp/servers", h((_req, res) => {
      const agents = agentList();
      res.json({ servers: manager.list().map((s) => withUse(s, agents)) });
    }));
    api.post("/mcp/servers", h((req, res) => res.status(201).json({ server: withUse(manager.create(body(req) as never)) })));
    api.put("/mcp/servers/:id", h((req, res) => res.json({ server: withUse(manager.update(id(req), body(req) as never)) })));
    api.delete(
      "/mcp/servers/:id",
      h((req, res) => {
        if (!manager.remove(id(req))) throw new McpError("MCP server not found", 404);
        res.json({ ok: true });
      }),
    );
    api.post("/mcp/servers/:id/test", h(async (req, res) => res.json(await manager.test(id(req)))));
    api.post(
      "/mcp/servers/:id/enable",
      h(async (req, res) => {
        const { enabled, defaultAgent } = parse(EnableBody, body(req));
        const server = await manager.setEnabled(id(req), enabled);
        // S6: enabled is not usable until an agent lists the server.
        if (enabled && defaultAgent) setOnDefaultAgent(server.id, true);
        res.json({ server: withUse(server) });
      }),
    );
    api.post(
      "/mcp/servers/:id/connect",
      h(async (req, res) => {
        const { defaultAgent } = parse(ConnectBody, body(req));
        res.json(await connectServer(id(req), defaultAgent));
      }),
    );
    api.post(
      "/mcp/servers/:id/default-agent",
      h((req, res) => {
        const { add } = parse(DefaultAgentBody, body(req));
        const server = manager.get(id(req));
        if (!server) throw new McpError(`MCP server "${id(req)}" not found`, 404);
        setOnDefaultAgent(server.id, add);
        res.json({ server: withUse(server) });
      }),
    );
    api.get("/mcp/presets", h((_req, res) => res.json({ presets: manager.presets() })));
    api.post("/mcp/presets/:id", h((req, res) => res.status(201).json({ server: withUse(manager.createFromPreset(id(req), body(req) as never)) })));
    api.post("/mcp/import", h((req, res) => res.json(runImport(req))));
  }

  return {
    manager,
    registerApiRoutes,
    connectEnabled: () => manager.connectEnabled(),
    closeAll: () => manager.closeAll(),
  };
}
