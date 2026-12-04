/**
 * server/mcp/import.ts — S6: find the MCP servers a user already set up for
 * Kiro or Claude Code, so Settings > MCP can import them instead of the user
 * re-typing every launch line.
 *
 * Only these fixed places are ever read:
 *   kiro:   ~/.kiro/settings/mcp.json, <root>/.kiro/settings/mcp.json for
 *           each configured workspace root, and the *.json files directly in
 *           ~/.kiro/agents (wave 9 merge; at most MAX_AGENT_FILES);
 *   claude: ~/.claude.json (its top-level `mcpServers` only — the rest of that
 *           file, project history included, is never looked at).
 * Each file must be a regular file under a size cap. Both use the common
 * `mcpServers: { <name>: { command, args, env } | { type?, url, headers } }`
 * shape. A stdio entry maps to {command, args, env}; an http or sse entry to
 * {url, headers} on the streamable-HTTP transport (an sse-only server may not
 * connect; the preview says so).
 *
 * The scan returns value NAMES only. On apply each value goes through the
 * manager's normal create path, so EVERY env / header value (secret-looking
 * or not) lands in the 0600 secrets store as a `secret://` ref and the record
 * keeps only the ref. Every imported server is created DISABLED.
 *
 * Fix2 (review W1 MINOR 3-4): a per-root file can be written by an agent tool
 * or shipped in a cloned repo, so it is never followed through a symlink
 * (lstat, and its real path must be <real root>/.kiro/settings/mcp.json) and
 * every candidate from it carries IN_WORKSPACE_WARNING. An http URL whose
 * query string looks like it holds a secret has the query stripped (a URL is
 * stored in plain text, never in the secrets store) with a warning.
 *
 * Fix3 (review W2 MINOR 4): an http URL with a user name or password
 * (`https://user:pass@host/…`) is SKIPPED (the candidate carries the reason
 * as its error, and the userinfo is cut from what the scan keeps), and a URL
 * whose path has a key-looking segment (20+ characters of [A-Za-z0-9_-], or
 * a secret redactString recognises) gets KEY_PATH_WARNING.
 *
 * Wave 9 merge (vault-overhaul + main): main built its own "Import from
 * Kiro"; this module stays the one implementation and takes over main's
 * behaviours: the Kiro source also reads <home>/.kiro/agents/*.json (a name
 * already in a settings file only gains a "used by N agents" count; a name
 * only agents list is offered once, with the most-used definition), `~/`
 * programs are expanded, the home is shown as `~` in the preview, and
 * review B2: a command, argument or URL (after the query is stripped) that
 * carries a recognisable secret is SKIPPED (SECRET_LAUNCH_SKIP), never stored
 * in plain config.
 */
import fs from "node:fs";
import path from "node:path";
import type { McpImportCandidate, McpImportSource } from "../../shared/types.js";
import { redactString } from "../redact.js";
import type { McpCreateInput } from "./manager.js";
import { deprecationOf } from "./presets.js";

/** ~/.claude.json can be large (it also holds project history); refuse anything bigger. */
const MAX_FILE_BYTES = 32 * 1024 * 1024;
/** At most this many servers are taken from one scan. */
const MAX_SERVERS = 200;

export interface McpImportScan {
  files: string[];
  /** `skip`: why this entry is not importable (shown as the candidate's error); unset = importable. */
  found: { candidate: McpImportCandidate; input: McpCreateInput; skip?: string }[];
}

/** The config files a source reads, in order (later files do not override earlier ones). */
export function importFiles(source: McpImportSource, home: string, workspaceRoots: readonly string[]): string[] {
  if (source === "claude") return [path.join(home, ".claude.json")];
  const files = [path.join(home, ".kiro", "settings", "mcp.json")];
  for (const root of workspaceRoots) {
    const f = path.join(path.resolve(root), ".kiro", "settings", "mcp.json");
    if (!files.includes(f)) files.push(f);
  }
  return files;
}

/** A source name made into a Settings > MCP id (lowercase, digits, single hyphens, max 40). */
export function toServerId(name: string): string {
  const id = name
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 40)
    .replace(/-+$/, "");
  return id || "server";
}

const tilde = (file: string, home: string): string => (file === home || file.startsWith(home + path.sep) ? `~${file.slice(home.length)}` : file);

/** Read one config's `mcpServers`, or undefined when the file is absent / unusable. */
function readServers(file: string, warn: (msg: string) => void, root?: string): Record<string, unknown> | undefined {
  let st: fs.Stats;
  try {
    // Fix2 (review W1 MINOR 3): a per-root file can be planted (an agent tool,
    // a cloned repo), so it is lstat'd: a symlink there is never followed.
    st = root !== undefined ? fs.lstatSync(file) : fs.statSync(file);
  } catch {
    return undefined; // absent: nothing to import from it
  }
  if (root !== undefined) {
    if (st.isSymbolicLink()) {
      warn(`${path.basename(file)} in a workspace folder is a symbolic link; skipped`);
      return undefined;
    }
    // A linked .kiro or settings folder must not lead the read out of the root either.
    let real: string | undefined;
    let realRoot: string | undefined;
    try {
      real = fs.realpathSync(file);
      realRoot = fs.realpathSync(root);
    } catch {
      return undefined;
    }
    if (real !== path.join(realRoot, ".kiro", "settings", "mcp.json")) {
      warn(`${path.basename(file)} in a workspace folder is reached through a symbolic link; skipped`);
      return undefined;
    }
  }
  if (!st.isFile()) return undefined;
  if (st.size > MAX_FILE_BYTES) {
    warn(`${path.basename(file)} is larger than ${MAX_FILE_BYTES / 1024 / 1024} MB; skipped`);
    return undefined;
  }
  let doc: unknown;
  try {
    doc = JSON.parse(fs.readFileSync(file, "utf8"));
  } catch {
    warn(`${path.basename(file)} is not valid JSON; skipped`);
    return undefined;
  }
  const servers = doc && typeof doc === "object" ? (doc as Record<string, unknown>)["mcpServers"] : undefined;
  return servers && typeof servers === "object" && !Array.isArray(servers) ? (servers as Record<string, unknown>) : undefined;
}

const strings = (v: unknown): string[] => (Array.isArray(v) ? v.filter((x): x is string => typeof x === "string") : []);
const stringMap = (v: unknown): Record<string, string> => {
  if (!v || typeof v !== "object" || Array.isArray(v)) return {};
  return Object.fromEntries(Object.entries(v as Record<string, unknown>).filter((e): e is [string, string] => typeof e[1] === "string"));
};
/** `${VAR}` / `${env:VAR}` references (Kiro and Claude Code expand them; Vault Studio does not). */
const VAR_REF = /\$\{[^}]+\}/;

/** Fix2 (review W1 MINOR 3): the warning every candidate from a <root>/.kiro/settings/mcp.json carries. */
export const IN_WORKSPACE_WARNING = "from a file inside a workspace folder: check the command";

/** Fix3 (review W2 MINOR 4): why an entry whose URL carries user:pass@ is skipped. */
export const USERINFO_SKIP =
  "the URL carries a user name or password (user:pass@host); not imported, because URLs are stored in plain text: add the server by hand and send the credential as a header, which goes to the secrets store";
/** Fix3 (review W2 MINOR 4): the warning for a URL path segment that looks like a key. */
export const KEY_PATH_WARNING =
  "a part of the URL path looks like a key; URLs are stored in plain text, so if it is one, send it as a header instead (headers go to the secrets store)";
/** A path segment of 20+ key characters reads as a key (an API token embedded in the path). */
const KEY_SEGMENT = /^[A-Za-z0-9_-]{20,}$/;
/** Review B2 (wave 9, merged): why an entry whose command, arguments or URL carry a secret is skipped. */
export const SECRET_LAUNCH_SKIP = "an argument looks like a secret; add this server by hand and put the value in a variable";

/** The URL without its user name / password, or undefined when it has none (or does not parse). */
export function stripUserinfo(url: string): { url: string } | undefined {
  let u: URL;
  try {
    u = new URL(url);
  } catch {
    return undefined;
  }
  if (!u.username && !u.password) return undefined;
  u.username = "";
  u.password = "";
  return { url: u.toString() };
}

/** True when a segment of the URL's path looks like a key (KEY_SEGMENT, or a secret redactString knows). */
export function keyLikePathSegment(url: string): boolean {
  let pathname: string;
  try {
    pathname = new URL(url).pathname;
  } catch {
    return false;
  }
  return pathname.split("/").some((raw) => {
    let seg = raw;
    try {
      seg = decodeURIComponent(raw);
    } catch {
      /* a bad escape: test the raw text */
    }
    return seg !== "" && (KEY_SEGMENT.test(seg) || redactString(seg) !== seg);
  });
}

/** Map one source entry to a create input plus what the preview shows. */
function mapEntry(name: string, raw: unknown, from: string, inWorkspace = false, inSettings = false): McpImportScan["found"][number] {
  const o = raw && typeof raw === "object" && !Array.isArray(raw) ? (raw as Record<string, unknown>) : {};
  const id = toServerId(name);
  const display = name.slice(0, 120) || id;
  const warnings: string[] = inWorkspace ? [IN_WORKSPACE_WARNING] : [];
  let skip: string | undefined;
  const type = typeof o["type"] === "string" ? (o["type"] as string).toLowerCase() : undefined;
  let url = typeof o["url"] === "string" ? (o["url"] as string) : undefined;
  const isHttp = type === "http" || type === "sse" || type === "streamable-http" || (type === undefined && url !== undefined && o["command"] === undefined);
  let input: McpCreateInput;
  if (isHttp) {
    if (type === "sse") warnings.push("an SSE server: imported on the streamable-HTTP transport, which an SSE-only server may not answer");
    // Fix2 (review W1 MINOR 4): the URL is stored in plain text, so a secret in
    // its query string (?api_key=…) is stripped, never kept outside the secrets store.
    const q = url === undefined ? -1 : url.search(/[?#]/);
    if (url !== undefined && q >= 0 && redactString(url.slice(q)) !== url.slice(q)) {
      url = url.slice(0, q);
      warnings.push("the URL's query string looks like it holds a secret; it was removed (URLs are stored in plain text): send the value as a header, which goes to the secrets store");
    }
    const headers = stringMap(o["headers"]);
    if (Object.values(headers).some((v) => VAR_REF.test(v))) warnings.push("a header value uses ${…}: it is stored as typed, not expanded; edit it to the real value");
    // Fix3 (review W2 MINOR 4): a user name / password in the URL is never kept
    // (it would be stored in plain text): it is cut from the URL and the entry is skipped.
    const userinfo = url === undefined ? undefined : stripUserinfo(url);
    if (userinfo) {
      url = userinfo.url;
      skip = USERINFO_SKIP;
    }
    if (url !== undefined && keyLikePathSegment(url)) warnings.push(KEY_PATH_WARNING);
    // Review B2 (wave 9, merged): a URL is stored and shown in plain text, so
    // one that still carries a recognisable secret once the query is gone is
    // never imported.
    if (!skip && url !== undefined && redactString(url) !== url) skip = SECRET_LAUNCH_SKIP;
    input = { id, name: display, transport: "http", ...(url !== undefined ? { url } : {}), headers };
  } else {
    const command = typeof o["command"] === "string" ? (o["command"] as string) : undefined;
    const args = strings(o["args"]);
    const env = stringMap(o["env"]);
    if (Object.values(env).some((v) => VAR_REF.test(v))) warnings.push("an env value uses ${…}: it is stored as typed, not expanded; edit it to the real value");
    // Review B2 (wave 9, merged): the command and arguments are stored in plain
    // config and shown unmasked on GET /api/mcp/servers, so a launch line that
    // carries a token (`--header "Authorization: Bearer …"`) is never imported.
    if ([command ?? "", ...args].some((a) => redactString(a) !== a)) skip = SECRET_LAUNCH_SKIP;
    const deprecated = deprecationOf(command, args);
    if (deprecated) warnings.push(deprecated);
    input = { id, name: display, transport: "stdio", ...(command !== undefined ? { command } : {}), args, env };
  }
  // The preview never echoes a secret-looking argument or URL part.
  const candidate: McpImportCandidate = {
    id,
    name: display,
    transport: input.transport,
    ...(input.command !== undefined ? { command: input.command } : {}),
    args: (input.args ?? []).map((a) => redactString(a)),
    ...(input.url !== undefined ? { url: redactString(input.url) } : {}),
    envKeys: Object.keys(input.env ?? {}).sort(),
    headerKeys: Object.keys(input.headers ?? {}).sort(),
    from,
    disabledInSource: o["disabled"] === true,
    warnings,
    // Wave 9 (merged): agent-file usage is filled in by scanImport; alreadyAdded by the route.
    referencedBy: 0,
    inSettings,
    variants: 1,
    alreadyAdded: false,
  };
  return { candidate, input, ...(skip ? { skip } : {}) };
}

/**
 * Scan a source's fixed files. Pure read: nothing is written and nothing is
 * launched. Two entries with the same id keep the first; the caller reports
 * the second as a conflict.
 */
export function scanImport(source: McpImportSource, home: string, workspaceRoots: readonly string[], warn: (msg: string) => void = () => undefined): McpImportScan {
  const files: string[] = [];
  const found: McpImportScan["found"] = [];
  // Fix2 (review W1 MINOR 3): the per-root files (kiro only), each with its root.
  const homeFiles = importFiles(source, home, []);
  const rootOf = new Map<string, string>();
  if (source === "kiro") {
    for (const r of workspaceRoots) {
      const f = path.join(path.resolve(r), ".kiro", "settings", "mcp.json");
      if (!homeFiles.includes(f) && !rootOf.has(f)) rootOf.set(f, path.resolve(r));
    }
  }
  for (const file of importFiles(source, home, workspaceRoots)) {
    const root = rootOf.get(file);
    const servers = readServers(file, warn, root);
    if (!servers) continue;
    const from = tilde(file, home);
    files.push(from);
    for (const [name, raw] of Object.entries(servers)) {
      if (found.length >= MAX_SERVERS) break;
      found.push(withHome(mapEntry(name, raw, from, root !== undefined, source === "kiro"), home));
    }
  }
  if (source === "kiro") addAgentFiles(home, files, found, warn);
  return { files, found };
}

/** Wave 9 (merged): at most this many ~/.kiro/agents/*.json files are read. */
const MAX_AGENT_FILES = 5000;

/**
 * Wave 9 (merged): Kiro accepts `~/…` for a program; the manager needs an
 * absolute path, so the create input gets the real one. The preview shows
 * the home directory as `~` in the command and arguments (main's display rule).
 */
function withHome(entry: McpImportScan["found"][number], home: string): McpImportScan["found"][number] {
  const c = entry.input.command;
  if (c?.startsWith("~/")) entry.input = { ...entry.input, command: path.join(home, c.slice(2)) };
  const homes = new Set<string>();
  for (const h of [home, safeRealpath(home)]) if (h && h !== path.parse(h).root) homes.add(h.replace(/[\\/]+$/, ""));
  // Longest first; only a whole path is replaced (never one inside a longer path).
  const res = [...homes].sort((a, b) => b.length - a.length).map((h) => new RegExp(`(?<![\\w.-])${escapeRegex(h)}(?![\\w.-])`, "g"));
  const show = (t: string): string => res.reduce((out, re) => out.replace(re, "~"), t);
  if (entry.candidate.command !== undefined) entry.candidate.command = show(entry.candidate.command);
  entry.candidate.args = entry.candidate.args.map(show);
  return entry;
}

function safeRealpath(p: string): string | undefined {
  try {
    return fs.realpathSync(p);
  } catch {
    return undefined;
  }
}

function escapeRegex(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

/** "The same definition", by value NAMES only (never values). */
const signature = (i: McpCreateInput): string =>
  JSON.stringify([i.transport, i.command ?? "", i.args ?? [], i.url ?? "", Object.keys(i.env ?? {}).sort(), Object.keys(i.headers ?? {}).sort()]);

/**
 * Wave 9b (ported from main): a plugin-supplied description for a server
 * NAME (see PluginRegistry.mcpDescriptions), exact name first, then its
 * lower-case form. Undefined = none; the web falls back to the built-in list.
 */
export function pluginDescription(name: string, descriptions: Readonly<Record<string, string>>): string | undefined {
  const own = (k: string) => (Object.prototype.hasOwnProperty.call(descriptions, k) ? descriptions[k] : undefined);
  return own(name) || own(name.toLowerCase()) || undefined;
}

/**
 * Wave 9 (merged from main's "Import from Kiro"): each Kiro agent file
 * (<home>/.kiro/agents/*.json) may carry its own `mcpServers`. A name already
 * found in a settings file only gains a "used by N agents" count (the
 * settings definition wins); a name only agents list is offered once, with
 * the definition most agent files use (the first one on a tie).
 */
function addAgentFiles(home: string, files: string[], found: McpImportScan["found"], warn: (msg: string) => void): void {
  const dir = path.join(home, ".kiro", "agents");
  let names: string[] = [];
  try {
    names = fs.readdirSync(dir).filter((f) => f.endsWith(".json")).sort();
  } catch {
    return; // no agents folder
  }
  if (names.length > MAX_AGENT_FILES) warn(`more than ${MAX_AGENT_FILES} agent files; only the first ${MAX_AGENT_FILES} were read`);
  type Seen = { files: number; defs: Map<string, { raw: unknown; from: string; count: number }> };
  const agentOnly = new Map<string, Seen>();
  const settingsSigs = new Map<string, Set<string>>();
  for (const f of names.slice(0, MAX_AGENT_FILES)) {
    const file = path.join(dir, f);
    const servers = readServers(file, warn);
    if (!servers) continue;
    const from = tilde(file, home);
    files.push(from);
    for (const [name, raw] of Object.entries(servers)) {
      if (!name.trim() || name.length > 200) continue;
      const sig = signature(mapEntry(name, raw, from).input);
      const inSettings = found.find((x) => x.candidate.name === name.slice(0, 120) && x.candidate.inSettings);
      if (inSettings) {
        inSettings.candidate.referencedBy += 1;
        const sigs = settingsSigs.get(name) ?? new Set([signature(inSettings.input)]);
        sigs.add(sig);
        settingsSigs.set(name, sigs);
        inSettings.candidate.variants = sigs.size;
        continue;
      }
      const s = agentOnly.get(name) ?? { files: 0, defs: new Map() };
      s.files += 1;
      const d = s.defs.get(sig) ?? { raw, from, count: 0 };
      d.count += 1;
      s.defs.set(sig, d);
      agentOnly.set(name, s);
    }
  }
  for (const name of [...agentOnly.keys()].sort((a, b) => a.localeCompare(b))) {
    if (found.length >= MAX_SERVERS) break;
    const s = agentOnly.get(name)!;
    // Map iteration keeps first-seen order, so a stable sort keeps the first on a tie.
    const chosen = [...s.defs.values()].sort((a, b) => b.count - a.count)[0]!;
    const entry = withHome(mapEntry(name, chosen.raw, chosen.from), home);
    entry.candidate.referencedBy = s.files;
    entry.candidate.variants = s.defs.size;
    found.push(entry);
  }
}
