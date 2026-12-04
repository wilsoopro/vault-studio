/**
 * server/mcp/manager.ts — the MCP servers the user manages in Settings > MCP
 * (phase 3, item 8): stdio and streamable-HTTP servers, the built-in presets,
 * connection tests, and enable / disable.
 *
 * Records live in <home>/mcp-servers.json and hold NO secret: every env /
 * header value is written to the 0600 secrets store and the record keeps only
 * its `secret://mcp/<id>/<env|header>/<KEY>` ref. Values are resolved only
 * when a server is actually launched (connect / test) or handed to a CLI
 * engine (`resolved()`, which writes a 0600 temp file), and every public view
 * reports value NAMES only. A value is stored as typed — a string that looks
 * like a ref is a literal, never followed.
 *
 * Enabling a server connects it and registers its tools into the shared
 * ToolRegistry as `mcp__<id>__<tool>`; which agent may USE them is the
 * per-agent allow list, enforced in runChat (server/sse.ts). Disabling or
 * removing a server closes it and unregisters exactly the tools it added.
 * Nothing is launched until the user enables or tests a server; presets are
 * always created disabled and cannot be enabled while a required field is
 * empty.
 */
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { z } from "zod/v3";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import {
  McpEnvKeySchema,
  McpHeaderKeySchema,
  McpServerIdSchema,
  McpServerSpecSchema,
  type McpPreset,
  type McpPresetField,
  type McpServerPublic,
  type McpServerSpec,
  type McpTestResult,
} from "../../shared/types.js";
import { redactString } from "../redact.js";
import { SECRET_MASK, deleteSecretRefsWithPrefix, readSecretRefs, setSecretRefs } from "../secrets.js";
import type { ToolRegistry } from "../tools/registry.js";
import { binaryPathProblem } from "../providers/cli/api.js";
import type { ResolvedMcpServer } from "../providers/cli/mcp.js";
import { deprecationOf, getPreset, loadLocalPresets, MCP_PRESETS, presetProgram, REFUSED_PACKAGES } from "./presets.js";
import { whichBinary } from "../providers/cli/spawn.js";
import { registerMcpTools, type McpConnection } from "./stdioClient.js";

/** A refused request; `status` maps to the HTTP response. */
export class McpError extends Error {
  constructor(
    message: string,
    readonly status = 400,
  ) {
    super(message);
  }
}

export interface McpManagerOptions {
  /** <home>/mcp-servers.json */
  file: string;
  /** The 0600 secrets store (secrets.json). */
  secretsFile: string;
  registry: ToolRegistry;
  /** Extra literal secrets scrubbed from error text (the login token). */
  secrets?: string[];
  log?: (msg: string) => void;
  /** Test (connect + list tools) budget. Default 15 s. */
  testTimeoutMs?: number;
  /** Enable / boot connect budget. Default 20 s. */
  connectTimeoutMs?: number;
  now?: () => number;
}

const DocSchema = z.object({ servers: z.array(McpServerSpecSchema).default([]) });

/** A value map from the API: string = set, null = remove, mask / omitted = keep. */
const ValueMapSchema = (key: z.ZodString) => z.record(key, z.union([z.string().max(16_384), z.null()]));

const CreateSchema = z.object({
  id: McpServerIdSchema,
  name: z.string().trim().min(1).max(120),
  transport: z.enum(["stdio", "http"]),
  command: z.string().trim().min(1).max(1024).optional(),
  args: z.array(z.string().max(4096)).max(64).optional(),
  url: z.string().trim().max(2048).optional(),
  env: ValueMapSchema(McpEnvKeySchema).optional(),
  headers: ValueMapSchema(McpHeaderKeySchema).optional(),
  builds: z.boolean().optional(),
});
export type McpCreateInput = z.input<typeof CreateSchema>;

/** Record-only fields a create may carry that the public POST cannot set. */
export interface McpCreateExtra {
  preset?: string;
  /** Wave 9: value names to fill in before the server can be switched on. */
  needs?: string[];
  source?: "kiro" | "claude";
}

const UpdateSchema = z
  .object({
    name: z.string().trim().min(1).max(120).optional(),
    command: z.string().trim().min(1).max(1024).optional(),
    args: z.array(z.string().max(4096)).max(64).optional(),
    url: z.string().trim().max(2048).optional(),
    env: ValueMapSchema(McpEnvKeySchema).optional(),
    headers: ValueMapSchema(McpHeaderKeySchema).optional(),
    builds: z.boolean().optional(),
  })
  .strict();
export type McpUpdateInput = z.input<typeof UpdateSchema>;

const PresetCreateSchema = z.object({
  id: McpServerIdSchema.optional(),
  name: z.string().trim().min(1).max(120).optional(),
  env: z.record(McpEnvKeySchema, z.string().max(16_384)).optional(),
  /** S6: values for an http preset's header fields. */
  headers: z.record(McpHeaderKeySchema, z.string().max(16_384)).optional(),
});

const zodMsg = (err: z.ZodError) => err.issues.map((i) => `${i.path.join(".") || "body"}: ${i.message}`).join("; ");

export function secretRef(id: string, kind: "env" | "header", key: string): string {
  return `secret://mcp/${id}/${kind}/${key}`;
}

export class McpManager {
  private readonly opts: McpManagerOptions;
  private readonly log: (msg: string) => void;
  /** Live connections of ENABLED servers, with the tool names each registered. */
  private readonly live = new Map<string, { conn: McpConnection; tools: string[] }>();
  /** The last connect error per server (shown in its status). */
  private readonly errors = new Map<string, string>();
  /** Serialises connect / disconnect per server (a fast toggle must not race). */
  private readonly locks = new Map<string, Promise<unknown>>();

  constructor(opts: McpManagerOptions) {
    this.opts = opts;
    this.log = opts.log ?? ((m) => console.warn(m));
  }

  private now(): number {
    return this.opts.now?.() ?? Date.now();
  }

  /* ------------------------------ persistence ----------------------------- */

  private read(): McpServerSpec[] {
    let raw: string;
    try {
      raw = fs.readFileSync(this.opts.file, "utf8");
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code === "ENOENT") return [];
      throw err;
    }
    try {
      return DocSchema.parse(JSON.parse(raw)).servers;
    } catch (err) {
      // Never silently overwrite a file we could not read: move it aside.
      const aside = `${this.opts.file}.corrupt-${Date.now()}`;
      try {
        fs.renameSync(this.opts.file, aside);
      } catch {
        /* leave it */
      }
      this.log(`[mcp] ${path.basename(this.opts.file)} was unreadable (${(err as Error).message}); moved aside`);
      return [];
    }
  }

  private write(servers: McpServerSpec[]): void {
    fs.mkdirSync(path.dirname(this.opts.file), { recursive: true });
    const tmp = `${this.opts.file}.${crypto.randomBytes(6).toString("hex")}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify({ servers }, null, 2) + "\n", { encoding: "utf8", mode: 0o600 });
    fs.renameSync(tmp, this.opts.file);
  }

  private find(id: string): McpServerSpec | undefined {
    return this.read().find((s) => s.id === id);
  }

  private require(id: string): McpServerSpec {
    const s = this.find(id);
    if (!s) throw new McpError(`MCP server "${id}" not found`, 404);
    return s;
  }

  /* -------------------------------- views -------------------------------- */

  /** The data home ($VAULT_STUDIO_HOME): the folder the records live in. */
  private home(): string {
    return path.dirname(this.opts.file);
  }

  /**
   * Built-in presets plus any valid entries from the user's local pack (built-in
   * ids win). A stdio preset that launches a bare program name (for example one
   * from the local pack) reports whether that program is on this machine's PATH
   * right now (`installed`); nothing is launched to find out.
   */
  presets(): McpPreset[] {
    const all = [...MCP_PRESETS, ...loadLocalPresets(this.home(), this.log)];
    return all.map((p) => {
      if (p.transport !== "stdio" || !p.command) return p;
      const program = presetProgram(p.command);
      if (!program || program !== p.command) return p; // a path or an npx/uvx launcher: nothing to look up
      return { ...p, installed: whichBinary(p.command) !== undefined };
    });
  }

  /** Resolve a preset id against the built-ins first, then the local pack. */
  private preset(id: string): McpPreset | undefined {
    return getPreset(id) ?? loadLocalPresets(this.home(), this.log).find((p) => p.id === id);
  }

  private missing(s: McpServerSpec): string[] {
    const preset = s.preset ? this.preset(s.preset) : undefined;
    const out = preset
      ? [
          ...preset.env.filter((f) => f.required && !(f.key in s.env)).map((f) => f.key),
          // S6: an http preset's required headers (GitHub's token).
          ...(preset.headers ?? []).filter((f) => f.required && !(f.key in s.headers)).map((f) => f.key),
        ]
      : [];
    // Wave 9: value names recorded without their values. Header names are
    // case-insensitive, so "authorization" fills an "Authorization" need.
    const http = s.transport === "http";
    const have = new Set(Object.keys(http ? s.headers : s.env).map((k) => (http ? k.toLowerCase() : k)));
    for (const key of s.needs) if (!have.has(http ? key.toLowerCase() : key) && !out.includes(key)) out.push(key);
    return out;
  }

  private view(s: McpServerSpec): McpServerPublic {
    const live = this.live.get(s.id);
    const err = this.errors.get(s.id);
    const deprecated = deprecationOf(s.command, s.args);
    return {
      id: s.id,
      name: s.name,
      transport: s.transport,
      ...(s.command ? { command: s.command } : {}),
      args: s.args,
      ...(s.url ? { url: s.url } : {}),
      envKeys: Object.keys(s.env).sort(),
      headerKeys: Object.keys(s.headers).sort(),
      enabled: s.enabled,
      builds: s.builds,
      ...(s.preset ? { preset: s.preset } : {}),
      ...(s.source ? { source: s.source } : {}),
      missing: this.missing(s),
      status: {
        connected: Boolean(live),
        tools: (live?.tools ?? []).map((t) => t.slice(`mcp__${s.id}__`.length)),
        ...(err ? { error: err } : {}),
      },
      ...(deprecated ? { deprecated } : {}),
    };
  }

  list(): McpServerPublic[] {
    return this.read().map((s) => this.view(s));
  }

  get(id: string): McpServerPublic | undefined {
    const s = this.find(id);
    return s ? this.view(s) : undefined;
  }

  /* ------------------------------ validation ------------------------------ */

  /** Shape checks a schema cannot express: program, URL, refused packages. */
  private check(s: McpServerSpec): void {
    if (s.transport === "stdio") {
      if (!s.command) throw new McpError("a stdio server needs a command");
      const problem = binaryPathProblem(s.command);
      if (problem) throw new McpError(`command: ${problem.replace("an agent CLI binary", "an MCP server command")}`);
      if (s.url) throw new McpError("a stdio server takes a command, not a url");
      if (Object.keys(s.headers).length > 0) throw new McpError("headers apply to http servers only");
    } else {
      if (!s.url) throw new McpError("an http server needs a url");
      let u: URL;
      try {
        u = new URL(s.url);
      } catch {
        throw new McpError("url is not a valid URL");
      }
      if (u.protocol !== "http:" && u.protocol !== "https:") throw new McpError("url must be http:// or https://");
      if (u.username || u.password) throw new McpError("put credentials in a header, not in the url");
      if (s.command || s.args.length > 0 || Object.keys(s.env).length > 0) throw new McpError("an http server takes a url (and headers), not a command / args / env");
    }
    const line = [s.command ?? "", ...s.args].join(" ");
    for (const r of REFUSED_PACKAGES) if (r.match.test(line)) throw new McpError(`refused: ${r.reason}`);
  }

  /**
   * Apply a value map for one kind (env / header) to a record, collecting the
   * secret-store changes. string = set (new ref value), null = remove, the
   * mask = keep, "" = remove (an empty secret is "not set").
   */
  private applyValues(
    id: string,
    kind: "env" | "header",
    current: Record<string, string>,
    incoming: Record<string, string | null> | undefined,
    changes: Record<string, string | undefined>,
  ): Record<string, string> {
    const next = { ...current };
    for (const [key, val] of Object.entries(incoming ?? {})) {
      if (val === SECRET_MASK) continue;
      const ref = secretRef(id, kind, key);
      if (val === null || val === "") {
        delete next[key];
        changes[ref] = undefined;
      } else {
        next[key] = ref;
        changes[ref] = val;
      }
    }
    return next;
  }

  /* --------------------------------- CRUD -------------------------------- */

  /** Create a server (always DISABLED). Values go to the secrets store. */
  create(input: McpCreateInput, extra: McpCreateExtra = {}): McpServerPublic {
    const p = CreateSchema.safeParse(input);
    if (!p.success) throw new McpError(zodMsg(p.error));
    const d = p.data;
    const servers = this.read();
    if (servers.some((s) => s.id === d.id)) throw new McpError(`an MCP server "${d.id}" already exists`, 409);
    const { rec, changes } = this.build(d, extra);
    // A leftover ref from an earlier server with the same id must not leak in.
    deleteSecretRefsWithPrefix(this.opts.secretsFile, `secret://mcp/${d.id}/`);
    setSecretRefs(this.opts.secretsFile, changes);
    this.write([...servers, rec]);
    return this.view(rec);
  }

  /** The validated record a create would write, plus its secret-store changes. */
  private build(d: z.output<typeof CreateSchema>, extra: McpCreateExtra): { rec: McpServerSpec; changes: Record<string, string | undefined> } {
    const keySchema = d.transport === "http" ? McpHeaderKeySchema : McpEnvKeySchema;
    const needs = [...new Set(extra.needs ?? [])];
    for (const k of needs) if (!keySchema.safeParse(k).success) throw new McpError(`"${k}" is not a valid ${d.transport === "http" ? "header" : "variable"} name`);
    const changes: Record<string, string | undefined> = {};
    const now = this.now();
    const rec = McpServerSpecSchema.parse({
      id: d.id,
      name: d.name,
      transport: d.transport,
      ...(d.command ? { command: d.command } : {}),
      args: d.args ?? [],
      ...(d.url ? { url: d.url } : {}),
      env: this.applyValues(d.id, "env", {}, d.env, changes),
      headers: this.applyValues(d.id, "header", {}, d.headers, changes),
      enabled: false,
      builds: d.builds ?? false,
      ...(extra.preset ? { preset: extra.preset } : {}),
      needs,
      ...(extra.source ? { source: extra.source } : {}),
      createdAt: now,
      updatedAt: now,
    });
    this.check(rec);
    return { rec, changes };
  }

  /** Create a server from a preset: defaults applied, user values stored, DISABLED. */
  createFromPreset(presetId: string, input: z.input<typeof PresetCreateSchema>): McpServerPublic {
    const preset = this.preset(presetId);
    if (!preset) throw new McpError(`unknown preset "${presetId}"`, 404);
    const p = PresetCreateSchema.safeParse(input ?? {});
    if (!p.success) throw new McpError(zodMsg(p.error));
    const fill = (fields: readonly McpPresetField[], given: Record<string, string> | undefined, kind: string): Record<string, string> => {
      const allowed = new Map(fields.map((f) => [f.key, f]));
      const out: Record<string, string> = {};
      for (const f of fields) if (f.default !== undefined) out[f.key] = f.default;
      for (const [k, v] of Object.entries(given ?? {})) {
        const f = allowed.get(k);
        if (!f) throw new McpError(`"${k}" is not ${kind === "env" ? "a field" : "a header"} of the ${preset.name} preset`);
        // An all-blank value is "not set"; anything else is stored as typed.
        if (v.trim() === "") continue;
        // S6: e.g. GitHub's "Bearer " — added only when the user did not type it.
        const typed = v.trimStart().toLowerCase();
        out[k] = f.valuePrefix && !typed.startsWith(f.valuePrefix.toLowerCase()) ? `${f.valuePrefix}${v.trim()}` : v;
      }
      return out;
    };
    const env = fill(preset.env, p.data.env, "env");
    const headers = fill(preset.headers ?? [], p.data.headers, "header");
    const id = p.data.id ?? preset.id;
    const name = p.data.name ?? preset.name;
    if (preset.transport === "http") {
      if (Object.keys(env).length > 0) throw new McpError(`the ${preset.name} preset takes headers, not env`);
      return this.create({ id, name, transport: "http", url: preset.url, headers }, { preset: preset.id });
    }
    if (Object.keys(headers).length > 0) throw new McpError(`the ${preset.name} preset takes env, not headers`);
    return this.create({ id, name, transport: "stdio", command: preset.command, args: [...preset.args], env }, { preset: preset.id });
  }

  /**
   * S6: why `input` could not be created (schema or launch-line check), or
   * undefined when it could. Writes nothing; the import dry run uses it.
   */
  validateCreate(input: McpCreateInput): string | undefined {
    const p = CreateSchema.safeParse(input);
    if (!p.success) return zodMsg(p.error);
    const d = p.data;
    const placeholder = (m: Record<string, string | null> | undefined) =>
      Object.fromEntries(Object.keys(m ?? {}).map((k) => [k, "secret://placeholder"]));
    const rec = McpServerSpecSchema.safeParse({
      id: d.id,
      name: d.name,
      transport: d.transport,
      ...(d.command ? { command: d.command } : {}),
      args: d.args ?? [],
      ...(d.url ? { url: d.url } : {}),
      env: placeholder(d.env),
      headers: placeholder(d.headers),
      enabled: false,
      builds: false,
      createdAt: 0,
      updatedAt: 0,
    });
    if (!rec.success) return zodMsg(rec.error);
    try {
      this.check(rec.data);
    } catch (err) {
      return (err as Error).message;
    }
    return undefined;
  }

  update(id: string, input: McpUpdateInput): McpServerPublic {
    const p = UpdateSchema.safeParse(input ?? {});
    if (!p.success) throw new McpError(zodMsg(p.error));
    const servers = this.read();
    const i = servers.findIndex((s) => s.id === id);
    if (i < 0) throw new McpError(`MCP server "${id}" not found`, 404);
    const cur = servers[i]!;
    const d = p.data;
    const changes: Record<string, string | undefined> = {};
    // Wave 9: a value name the user removes outright is no longer needed.
    const removedKeys = new Set(
      Object.entries((cur.transport === "http" ? d.headers : d.env) ?? {})
        .filter(([, v]) => v === null)
        .map(([k]) => (cur.transport === "http" ? k.toLowerCase() : k)),
    );
    const next = McpServerSpecSchema.parse({
      ...cur,
      needs: cur.needs.filter((k) => !removedKeys.has(cur.transport === "http" ? k.toLowerCase() : k)),
      ...(d.name !== undefined ? { name: d.name } : {}),
      ...(d.command !== undefined ? { command: d.command } : {}),
      ...(d.args !== undefined ? { args: d.args } : {}),
      ...(d.url !== undefined ? { url: d.url } : {}),
      ...(d.builds !== undefined ? { builds: d.builds } : {}),
      env: this.applyValues(id, "env", cur.env, d.env, changes),
      headers: this.applyValues(id, "header", cur.headers, d.headers, changes),
      updatedAt: this.now(),
    });
    this.check(next);
    setSecretRefs(this.opts.secretsFile, changes);
    servers[i] = next;
    this.write(servers);
    // A live server picks up the new launch line / values on a reconnect.
    if (next.enabled && this.live.has(id)) void this.serial(id, async () => {
      await this.disconnect(id);
      await this.connect(next);
    });
    return this.view(next);
  }

  /** Remove a server: its tools go at once, its process / session closes, its refs are deleted. */
  remove(id: string): boolean {
    const servers = this.read();
    if (!servers.some((s) => s.id === id)) return false;
    this.write(servers.filter((s) => s.id !== id));
    this.unregister(id);
    void this.serial(id, () => this.disconnect(id));
    this.errors.delete(id);
    deleteSecretRefsWithPrefix(this.opts.secretsFile, `secret://mcp/${id}/`);
    return true;
  }

  /* ------------------------------ connections ----------------------------- */

  /** Run `fn` after any in-flight connect / disconnect of the same server. */
  private serial<T>(id: string, fn: () => Promise<T>): Promise<T> {
    const prev = this.locks.get(id) ?? Promise.resolve();
    const run = prev.catch(() => undefined).then(fn);
    this.locks.set(id, run.catch(() => undefined));
    return run;
  }

  /** The record with its refs resolved to values (in memory only). */
  private resolve(s: McpServerSpec): ResolvedMcpServer {
    const refs = readSecretRefs(this.opts.secretsFile);
    const pick = (m: Record<string, string>) =>
      Object.fromEntries(Object.entries(m).flatMap(([k, ref]) => (refs[ref] !== undefined ? [[k, refs[ref]!]] : [])));
    return {
      id: s.id,
      transport: s.transport,
      ...(s.command ? { command: s.command } : {}),
      args: [...s.args],
      ...(s.url ? { url: s.url } : {}),
      env: pick(s.env),
      headers: pick(s.headers),
    };
  }

  private scrub(text: string, r?: ResolvedMcpServer): string {
    const values = r ? [...Object.values(r.env), ...Object.values(r.headers)].filter((v) => v.length >= 4) : [];
    return redactString(text, { secrets: [...(this.opts.secrets ?? []), ...values] });
  }

  /**
   * Launch / dial a server and complete the MCP handshake within `timeoutMs`.
   * On timeout or failure the transport is closed (a stdio child is killed)
   * and the error — with every secret value scrubbed — is thrown.
   */
  private async open(s: McpServerSpec, timeoutMs: number): Promise<{ conn: McpConnection; r: ResolvedMcpServer }> {
    const r = this.resolve(s);
    let stderrTail = "";
    const transport =
      r.transport === "stdio"
        ? new StdioClientTransport({
            command: r.command!,
            args: r.args,
            // The SDK adds only a small safe base (PATH, HOME, USER, …); the
            // app's own env — tokens, cloud credentials — is NOT inherited.
            env: r.env,
            // Piped (not inherited) so a chatty server cannot write into our
            // log; the tail explains a failed connect.
            stderr: "pipe",
          })
        : new StreamableHTTPClientTransport(new URL(r.url!), { requestInit: { headers: r.headers } });
    if (transport instanceof StdioClientTransport) {
      transport.stderr?.on("data", (d: Buffer) => {
        stderrTail = (stderrTail + d.toString("utf8")).slice(-1500);
      });
    }
    const client = new Client({ name: "vault-studio", version: "0.1.0" }, { capabilities: {} });
    let timer: ReturnType<typeof setTimeout> | undefined;
    const timeout = new Promise<never>((_, reject) => {
      timer = setTimeout(() => reject(new Error(`timed out after ${Math.round(timeoutMs / 100) / 10} s`)), timeoutMs);
    });
    try {
      await Promise.race([client.connect(transport, { timeout: timeoutMs }), timeout]);
    } catch (err) {
      await client.close().catch(() => undefined);
      await transport.close().catch(() => undefined);
      const tail = stderrTail.trim().split("\n").slice(-3).join(" ").slice(0, 400);
      throw new Error(this.scrub(`${(err as Error).message}${tail ? ` (stderr: ${tail})` : ""}`, r));
    } finally {
      if (timer) clearTimeout(timer);
    }
    const conn: McpConnection = { name: s.id, client, close: () => client.close() };
    return { conn, r };
  }

  private unregister(id: string): void {
    const live = this.live.get(id);
    for (const name of live?.tools ?? []) this.opts.registry.unregister(name);
  }

  private async connect(s: McpServerSpec): Promise<void> {
    if (this.live.has(s.id)) return;
    this.errors.delete(s.id);
    try {
      const { conn, r } = await this.open(s, this.opts.connectTimeoutMs ?? 20_000);
      let tools: string[];
      try {
        tools = await registerMcpTools(conn, this.opts.registry);
      } catch (err) {
        await conn.close().catch(() => undefined);
        throw new Error(this.scrub((err as Error).message, r));
      }
      this.live.set(s.id, { conn, tools });
      // A server that exits on its own: drop its tools and say so.
      conn.client.onclose = () => {
        const cur = this.live.get(s.id);
        if (cur?.conn !== conn) return;
        this.unregister(s.id);
        this.live.delete(s.id);
        this.errors.set(s.id, "the server disconnected");
        this.log(`[mcp] server "${s.id}" disconnected`);
      };
    } catch (err) {
      this.errors.set(s.id, (err as Error).message);
      this.log(`[mcp] server "${s.id}" failed to connect: ${(err as Error).message}`);
    }
  }

  private async disconnect(id: string): Promise<void> {
    const live = this.live.get(id);
    if (!live) return;
    this.unregister(id);
    // Delete BEFORE closing so the onclose handler sees an intentional close.
    this.live.delete(id);
    await live.conn.close().catch(() => undefined);
  }

  /** Enable (connect + register tools) or disable (close + unregister). */
  async setEnabled(id: string, enabled: boolean): Promise<McpServerPublic> {
    const servers = this.read();
    const i = servers.findIndex((s) => s.id === id);
    if (i < 0) throw new McpError(`MCP server "${id}" not found`, 404);
    const cur = servers[i]!;
    if (enabled) {
      const missing = this.missing(cur);
      if (missing.length > 0) throw new McpError(`fill in ${missing.join(", ")} before enabling ${cur.name}`);
    }
    const next = { ...cur, enabled, updatedAt: this.now() };
    servers[i] = next;
    this.write(servers);
    await this.serial(id, async () => {
      if (enabled) await this.connect(next);
      else {
        await this.disconnect(id);
        this.errors.delete(id);
      }
    });
    return this.view(next);
  }

  /** Connect + list tools + close, within the test budget. Never registers anything. */
  async test(id: string): Promise<McpTestResult> {
    const s = this.require(id);
    const started = Date.now();
    const budget = this.opts.testTimeoutMs ?? 15_000;
    let opened: { conn: McpConnection; r: ResolvedMcpServer } | undefined;
    try {
      opened = await this.open(s, budget);
      const left = Math.max(1000, budget - (Date.now() - started));
      let timer: ReturnType<typeof setTimeout> | undefined;
      const listed = await Promise.race([
        opened.conn.client.listTools(undefined, { timeout: left }),
        new Promise<never>((_, reject) => {
          timer = setTimeout(() => reject(new Error(`timed out listing tools after ${Math.round(left / 100) / 10} s`)), left);
        }),
      ]).finally(() => timer && clearTimeout(timer));
      return {
        ok: true,
        tools: listed.tools.map((t) => ({ name: t.name, ...(t.description ? { description: this.scrub(t.description, opened!.r) } : {}) })),
        durationMs: Date.now() - started,
      };
    } catch (err) {
      return { ok: false, error: this.scrub((err as Error).message, opened?.r), durationMs: Date.now() - started };
    } finally {
      await opened?.conn.close().catch(() => undefined);
    }
  }

  /** Boot: connect every enabled server (failures are recorded, never thrown). */
  async connectEnabled(): Promise<void> {
    await Promise.all(this.read().filter((s) => s.enabled).map((s) => this.serial(s.id, () => this.connect(s))));
  }

  async closeAll(): Promise<void> {
    await Promise.all([...this.live.keys()].map((id) => this.serial(id, () => this.disconnect(id))));
  }

  /**
   * Servers with values RESOLVED, for an agent-CLI engine's temp config. The
   * caller writes them only to a 0600 temp file it deletes after the run.
   */
  resolved(filter: { ids?: string[]; enabledOnly?: boolean; buildsOnly?: boolean } = {}): ResolvedMcpServer[] {
    return this.read()
      .filter((s) => (!filter.ids || filter.ids.includes(s.id)) && (!filter.enabledOnly || s.enabled) && (!filter.buildsOnly || s.builds))
      .map((s) => this.resolve(s));
  }
}
