/**
 * server/mcp/presets.ts — built-in MCP server presets for Settings > MCP
 * (phase 3, item 8). Each is a launch line plus the env fields the user fills
 * in with THEIR OWN details; a preset server is always created DISABLED and
 * cannot be enabled while a required field is empty. Nothing here is ever
 * launched by the app until the user enables it (and tests never launch one).
 *
 * Sources (checked 2026-10-07, see the research notes): the Softeria
 * Microsoft 365 server (MIT), taylorwilsdon's Google Workspace server (MIT),
 * and the AWS Labs AWS API server (Apache-2.0). The archived
 * `@modelcontextprotocol/server-gdrive` package is deliberately NOT offered —
 * it is deprecated, unmaintained and carries no security guarantees — and the
 * manager refuses any server that launches it.
 *
 * Fix round F1 (n2): every launch line is PINNED to the version recorded in
 * the research notes (section 3, checked 2026-10-07); the version is shown
 * next to the preset. Bump it deliberately, after reading the changelog.
 *
 * S6 (presets refresh, librarian research 2026-10-10, account-setup notes §7):
 *  - GitHub: the `@modelcontextprotocol/server-github` npx package is
 *    ARCHIVED (modelcontextprotocol/servers README). The official server is
 *    github/github-mcp-server, which publishes no npx package; its hosted
 *    endpoint `https://api.githubcopilot.com/mcp/` takes a personal access
 *    token as a bearer header (github-mcp-server README), so the preset is an
 *    http one and launches nothing locally.
 *  - Slack: `@modelcontextprotocol/server-slack` is ARCHIVED; the maintained
 *    fork is `@zencoderai/slack-mcp-server` (zencoderai/slack-mcp-server,
 *    MIT). `npm view @zencoderai/slack-mcp-server version` resolved 0.0.1 on
 *    2026-10-10, so that is the pin.
 *  - Google Drive: the archived `@modelcontextprotocol/server-gdrive` stays
 *    refused (REFUSED_PACKAGES); Google Drive, Docs, Sheets below replaces it.
 *  - The archived GitHub / Slack packages are not refused (they still run, and
 *    a user may import a working config that uses them), but a server that
 *    launches one is flagged `deprecated` (DEPRECATED_PACKAGES).
 * A preset that is itself superseded carries `deprecated` (shown on its card)
 * rather than silently disappearing.
 */
import fs from "node:fs";
import path from "node:path";
import { McpEnvKeySchema, McpHeaderKeySchema, McpServerIdSchema, type McpPreset, type McpPresetField } from "../../shared/types.js";
import { programOf } from "../../shared/mcp-known.js";

export const MCP_PRESETS: readonly McpPreset[] = [
  {
    id: "ms365-outlook",
    name: "Microsoft 365 / Outlook",
    description: "Read your Outlook mail and calendar (read-only) through Microsoft Graph.",
    transport: "stdio",
    command: "npx",
    // Fix round F1 (n2): pinned. An unpinned `npx -y` runs whatever the
    // registry serves today, with the user's mail/calendar token.
    args: ["-y", "@softeria/ms-365-mcp-server@0.159.1", "--preset", "outlook", "--read-only"],
    version: "0.159.1",
    env: [
      { key: "MS365_MCP_CLIENT_ID", label: "Your own Entra app client id (optional)", required: false, plain: true },
      { key: "MS365_MCP_CLIENT_SECRET", label: "Client secret (optional)", required: false },
      { key: "MS365_MCP_TENANT_ID", label: "Tenant id (optional, e.g. common)", required: false, plain: true },
    ],
    licence: "MIT",
    docsUrl: "https://github.com/Softeria/ms-365-mcp-server",
    docsText: "Softeria ms-365-mcp-server README",
    setupNote:
      "Sign in once in your own terminal: run `npx -y @softeria/ms-365-mcp-server@0.159.1 --login` and follow the device-code prompt. Vault Studio never sees that login.",
    notes: ["Without your own Entra app it uses the project's default app registration."],
  },
  {
    // 2026-11-27: the same pinned server without --read-only. Its "outlook"
    // preset is mail, calendar and contacts only: no files, no shared mailboxes.
    // The sign-in takes the same --preset so it asks for the Outlook
    // permissions only (the server derives its login scopes from the tools).
    id: "ms365-outlook-full",
    name: "Microsoft 365 / Outlook (full access)",
    description: "Read, send, reply to and file your Outlook mail, and create or change calendar events and contacts, through Microsoft Graph.",
    transport: "stdio",
    command: "npx",
    args: ["-y", "@softeria/ms-365-mcp-server@0.159.1", "--preset", "outlook"],
    version: "0.159.1",
    env: [
      { key: "MS365_MCP_CLIENT_ID", label: "Your own Entra app client id (optional)", required: false, plain: true },
      { key: "MS365_MCP_CLIENT_SECRET", label: "Client secret (optional)", required: false },
      { key: "MS365_MCP_TENANT_ID", label: "Tenant id (optional, e.g. common)", required: false, plain: true },
    ],
    licence: "MIT",
    docsUrl: "https://github.com/Softeria/ms-365-mcp-server",
    docsText: "Softeria ms-365-mcp-server README",
    setupNote:
      "Sign in once in your own terminal: run `npx -y @softeria/ms-365-mcp-server@0.159.1 --preset outlook --login` and follow the device-code prompt. Do this even if you signed in for the read-only card: this one asks for permission to send and change. Vault Studio never sees that login.",
    notes: [
      "Without your own Entra app it uses the project's default app registration.",
      "Its write tools (send, reply, forward, delete, calendar and contact changes, mail rules) follow the agent's approval mode: keep the agent that uses it on Ask.",
      "For read-only access, use the Microsoft 365 / Outlook card instead.",
    ],
  },
  {
    id: "google-workspace",
    name: "Google Drive, Docs, Sheets",
    description: "Search and read your Drive files, Docs and Sheets (read-only).",
    transport: "stdio",
    command: "uvx",
    // n2: pinned via uv's `--from <requirement>` form.
    args: ["--from", "workspace-mcp==2.0.1", "workspace-mcp", "--tools", "drive", "docs", "sheets", "--read-only"],
    version: "2.0.1",
    env: [
      { key: "GOOGLE_OAUTH_CLIENT_ID", label: "Your Google Cloud OAuth client id", required: true, plain: true },
      { key: "GOOGLE_OAUTH_CLIENT_SECRET", label: "Your Google Cloud OAuth client secret", required: true },
    ],
    licence: "MIT",
    docsUrl: "https://github.com/taylorwilsdon/google_workspace_mcp",
    docsText: "google_workspace_mcp README (workspace-mcp on PyPI)",
    notes: ["Needs uv installed. You create the OAuth client in your own Google Cloud project."],
  },
  {
    // 2026-11-27: the same pinned server with Gmail and Calendar added. The
    // services, tool tier and read-only switch come from the env fields (the
    // server reads WORKSPACE_MCP_TOOLS / _TOOL_TIER / _READ_ONLY when no flag
    // is given, and refuses to start on a value it does not know). Read-only
    // defaults to true. `--transport stdio` is explicit so no inherited
    // variable can turn it into an HTTP server; in stdio mode its only
    // listener is the sign-in callback, bound to localhost (checked in the
    // 2.0.1 source: auth/oauth_callback_server.py binds WORKSPACE_MCP_BASE_URI's
    // host, default http://localhost).
    id: "google",
    name: "Google: Gmail, Calendar, Drive, Docs, Sheets",
    description: "Search and read your Gmail, Google Calendar, Drive files, Docs and Sheets. Starts read-only; set Read-only to false to send mail, change events and edit files.",
    transport: "stdio",
    command: "uvx",
    args: ["--from", "workspace-mcp==2.0.1", "workspace-mcp", "--transport", "stdio"],
    version: "2.0.1",
    env: [
      { key: "GOOGLE_OAUTH_CLIENT_ID", label: "Your Google Cloud OAuth client id", required: true, plain: true },
      { key: "GOOGLE_OAUTH_CLIENT_SECRET", label: "Your Google Cloud OAuth client secret", required: true },
      { key: "USER_GOOGLE_EMAIL", label: "Your Google address (optional)", required: false, help: "Lets every tool use this account without asking which one.", plain: true },
      {
        key: "WORKSPACE_MCP_TOOLS",
        label: "Google services",
        required: false,
        default: "gmail,calendar,drive,docs,sheets",
        help: "Comma-separated. Also available: slides, forms, tasks, contacts, chat.",
        plain: true,
      },
      {
        key: "WORKSPACE_MCP_TOOL_TIER",
        label: "Tool set",
        required: false,
        default: "extended",
        help: "core (shortest list), extended (adds threads, drafts, labels and folders) or complete (everything).",
        plain: true,
      },
      {
        key: "WORKSPACE_MCP_READ_ONLY",
        label: "Read-only",
        required: false,
        default: "true",
        help: "Leave as true to only read and search. Set to false to let the agent send mail, change events and edit files; those tools still follow the agent's approval mode.",
        plain: true,
      },
    ],
    licence: "MIT",
    docsUrl: "https://github.com/taylorwilsdon/google_workspace_mcp",
    docsText: "google_workspace_mcp README (workspace-mcp on PyPI)",
    setupNote:
      "In your own Google Cloud project, turn on the Gmail, Calendar, Drive, Docs and Sheets APIs and create an OAuth client of type Desktop app. The first time a tool needs Google it gives you a sign-in link; the sign-in returns to this machine only (localhost).",
    notes: [
      "Needs uv installed.",
      "Use this card or the Google Drive, Docs, Sheets card, not both: they keep one shared Google sign-in, so their permissions can clash.",
      "Turning Read-only off or adding a service asks you to sign in to Google again, to grant the new permissions.",
    ],
  },
  {
    id: "aws-account",
    name: "Your AWS account",
    description: "Run AWS CLI commands against your own account (read operations only by default).",
    transport: "stdio",
    command: "uvx",
    // n2: pinned (was @latest).
    args: ["awslabs.aws-api-mcp-server@1.5.6"],
    version: "1.5.6",
    env: [
      // None of these is a secret (the credentials stay in the user's AWS config), so the form shows them as typed.
      { key: "AWS_REGION", label: "Region (e.g. us-east-1)", required: true, plain: true },
      { key: "AWS_API_MCP_PROFILE_NAME", label: "Named profile from your AWS config", required: true, plain: true },
      { key: "READ_OPERATIONS_ONLY", label: "Read operations only", required: false, default: "true", help: "Leave as true unless you need writes.", plain: true },
      { key: "REQUIRE_MUTATION_CONSENT", label: "Ask before any change", required: false, default: "true", plain: true },
    ],
    licence: "Apache-2.0",
    docsUrl: "https://github.com/awslabs/mcp/tree/main/src/aws-api-mcp-server",
    docsText: "AWS Labs aws-api-mcp-server README",
    notes: [
      "The read-only flag is advisory: your IAM permissions are the real control. Use a read-only role.",
      "Needs uv installed and the profile set up in your own AWS config.",
    ],
  },
  {
    id: "github",
    name: "GitHub",
    description: "Your repositories, issues and pull requests through GitHub's hosted MCP server.",
    // S6: the official remote endpoint (github/github-mcp-server README); the
    // archived @modelcontextprotocol/server-github npx package is not offered.
    transport: "http",
    url: "https://api.githubcopilot.com/mcp/",
    args: [],
    env: [],
    headers: [
      {
        key: "Authorization",
        label: "Your GitHub personal access token",
        required: true,
        valuePrefix: "Bearer ",
        help: "Sent as `Authorization: Bearer <token>`. Give it only the scopes you want the agent to have.",
      },
    ],
    licence: "MIT",
    docsUrl: "https://github.com/github/github-mcp-server",
    docsText: "github/github-mcp-server README (remote server)",
    notes: [
      "Hosted by GitHub: requests go to api.githubcopilot.com with your token. A fine-grained, read-only token is the safest choice.",
      "Some tools write (create issues, comment, merge). They follow the agent's approval mode, so keep that agent on Ask.",
    ],
  },
  {
    id: "slack",
    name: "Slack",
    description: "Read channels and threads in your own Slack workspace through your own Slack app.",
    transport: "stdio",
    command: "npx",
    // S6: the maintained fork of the archived @modelcontextprotocol/server-slack, pinned.
    args: ["-y", "@zencoderai/slack-mcp-server@0.0.1"],
    version: "0.0.1",
    env: [
      { key: "SLACK_BOT_TOKEN", label: "Bot token of your own Slack app (xoxb-…)", required: true },
      { key: "SLACK_TEAM_ID", label: "Your workspace (team) id", required: true, plain: true },
      { key: "SLACK_CHANNEL_IDS", label: "Channel ids it may use, comma-separated (optional)", required: false, plain: true },
    ],
    licence: "MIT",
    docsUrl: "https://github.com/zencoderai/slack-mcp-server",
    docsText: "zencoderai/slack-mcp-server README",
    notes: [
      "You create the Slack app and install it in your workspace; its bot scopes decide what the server can do.",
      "It can post messages: posting tools always need your approval.",
    ],
  },
];

export function getPreset(id: string): McpPreset | undefined {
  return MCP_PRESETS.find((p) => p.id === id);
}

/** The program name a stdio preset or server launches; one implementation shared with the web (shared/mcp-known.ts). */
export const presetProgram = programOf;

/** Packages the manager refuses to launch (archived / unmaintained). */
export const REFUSED_PACKAGES: readonly { match: RegExp; reason: string }[] = [
  {
    match: /@modelcontextprotocol\/server-gdrive/,
    reason: "@modelcontextprotocol/server-gdrive is archived and unmaintained; use the Google Drive, Docs, Sheets preset instead",
  },
];

/**
 * S6: archived packages that still run. A server launching one is allowed but
 * flagged `deprecated` in its view and in an import preview.
 */
export const DEPRECATED_PACKAGES: readonly { match: RegExp; note: string }[] = [
  {
    match: /@modelcontextprotocol\/server-github\b/,
    note: "@modelcontextprotocol/server-github is archived; use the GitHub preset (GitHub's hosted server) instead",
  },
  {
    match: /@modelcontextprotocol\/server-slack\b/,
    note: "@modelcontextprotocol/server-slack is archived; use the Slack preset (@zencoderai/slack-mcp-server) instead",
  },
];

/** S6: the deprecation note for a launch line, if it runs an archived package. */
export function deprecationOf(command: string | undefined, args: readonly string[]): string | undefined {
  const line = [command ?? "", ...args].join(" ");
  return DEPRECATED_PACKAGES.find((d) => d.match.test(line))?.note;
}

/* ----------------------- Feature C: local preset pack ---------------------- */

/**
 * The user's own preset pack, read from
 * $VAULT_STUDIO_HOME/mcp-presets.local.json ({ "presets": [ McpPreset, ... ] }).
 * It lets someone add presets for servers whose names cannot live in this repo
 * (the leak scan blocks internal names) without touching the built-in list.
 *
 * Reading is READ-ONLY and never throws at startup: a missing or unreadable
 * file, bad JSON, the wrong shape, or an invalid entry is skipped with a logged
 * warning naming the reason, and the built-in presets always win an id clash.
 * Each loaded preset is marked `source: "local"` so the UI can badge it.
 * Nothing here is ever launched; values the user fills in still go through the
 * normal secret:// flow when a server is created from the preset.
 */
function isRecord(v: unknown): v is Record<string, unknown> {
  return typeof v === "object" && v !== null && !Array.isArray(v);
}

/** Validate one preset field with the same key rules the app uses for servers. */
function parseLocalField(raw: unknown, kind: "env" | "header"): McpPresetField | { error: string } {
  if (!isRecord(raw)) return { error: "a field must be an object" };
  const key = raw.key;
  if (typeof key !== "string") return { error: "field key must be a string" };
  const keyOk = (kind === "header" ? McpHeaderKeySchema : McpEnvKeySchema).safeParse(key).success;
  if (!keyOk) return { error: `field key "${key}" is not a valid ${kind === "header" ? "header" : "variable"} name` };
  const field: McpPresetField = { key, label: typeof raw.label === "string" ? raw.label : key, required: raw.required === true };
  if (typeof raw.default === "string") field.default = raw.default;
  if (typeof raw.help === "string") field.help = raw.help;
  if (typeof raw.valuePrefix === "string") field.valuePrefix = raw.valuePrefix;
  return field;
}

/** Validate ONE pack entry with the same rules the app uses for user-added servers. */
function parseLocalPreset(raw: unknown): { preset: McpPreset } | { error: string } {
  if (!isRecord(raw)) return { error: "not an object" };
  const id = raw.id;
  if (typeof id !== "string" || !McpServerIdSchema.safeParse(id).success) {
    return { error: `id "${String(id)}" must be lowercase letters, digits and hyphens (max 40)` };
  }
  if (typeof raw.name !== "string" || raw.name.trim() === "") return { error: `"${id}": name is required` };
  const transport = raw.transport;
  if (transport !== "stdio" && transport !== "http") return { error: `"${id}": transport must be "stdio" or "http"` };

  // Optional metadata: missing docs/licence are fine for a private pack.
  const notes = Array.isArray(raw.notes) ? raw.notes.filter((n): n is string => typeof n === "string") : undefined;
  const common = {
    id,
    name: raw.name,
    description: typeof raw.description === "string" ? raw.description : "",
    source: "local" as const,
    licence: typeof raw.licence === "string" ? raw.licence : "",
    docsUrl: typeof raw.docsUrl === "string" ? raw.docsUrl : "",
    docsText: typeof raw.docsText === "string" ? raw.docsText : "",
    ...(typeof raw.version === "string" ? { version: raw.version } : {}),
    ...(typeof raw.setupNote === "string" ? { setupNote: raw.setupNote } : {}),
    ...(notes ? { notes } : {}),
  };

  if (transport === "stdio") {
    if (typeof raw.command !== "string" || raw.command.trim() === "") return { error: `"${id}": a stdio preset needs a command` };
    const args = raw.args ?? [];
    if (!Array.isArray(args) || !args.every((a) => typeof a === "string")) return { error: `"${id}": args must be an array of strings` };
    const env: McpPresetField[] = [];
    for (const f of Array.isArray(raw.env) ? raw.env : []) {
      const r = parseLocalField(f, "env");
      if ("error" in r) return { error: `"${id}": ${r.error}` };
      env.push(r);
    }
    return { preset: { ...common, transport, command: raw.command, args: args as string[], env } };
  }

  // http
  if (typeof raw.url !== "string") return { error: `"${id}": an http preset needs a url` };
  let u: URL;
  try {
    u = new URL(raw.url);
  } catch {
    return { error: `"${id}": url is not a valid URL` };
  }
  if (u.protocol !== "http:" && u.protocol !== "https:") return { error: `"${id}": url must be http:// or https://` };
  const headers: McpPresetField[] = [];
  for (const f of Array.isArray(raw.headers) ? raw.headers : []) {
    const r = parseLocalField(f, "header");
    if ("error" in r) return { error: `"${id}": ${r.error}` };
    headers.push(r);
  }
  return { preset: { ...common, transport, url: raw.url, args: [], env: [], headers } };
}

/**
 * Load the user's local preset pack from <home>/mcp-presets.local.json.
 * Returns [] when the file is absent or anything is wrong; every skip is
 * logged with the id (or 1-based index) and reason. Built-in ids win.
 */
export function loadLocalPresets(home: string | undefined, log: (msg: string) => void = () => {}): McpPreset[] {
  if (!home) return [];
  const file = path.join(home, "mcp-presets.local.json");
  let raw: string;
  try {
    raw = fs.readFileSync(file, "utf8");
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === "ENOENT") return [];
    log(`[mcp] could not read ${file}: ${(err as Error).message}`);
    return [];
  }
  let doc: unknown;
  try {
    doc = JSON.parse(raw);
  } catch (err) {
    log(`[mcp] ${file} is not valid JSON (${(err as Error).message}); ignored`);
    return [];
  }
  const entries = isRecord(doc) ? doc.presets : undefined;
  if (!Array.isArray(entries)) {
    log(`[mcp] ${file}: expected { "presets": [ ... ] }; ignored`);
    return [];
  }
  const builtin = new Set(MCP_PRESETS.map((p) => p.id));
  const seen = new Set<string>();
  const out: McpPreset[] = [];
  entries.forEach((entry, i) => {
    const res = parseLocalPreset(entry);
    if ("error" in res) {
      log(`[mcp] skipped local preset #${i + 1}: ${res.error}`);
      return;
    }
    const { preset } = res;
    if (builtin.has(preset.id)) {
      log(`[mcp] skipped local preset "${preset.id}": a built-in preset already uses that id`);
      return;
    }
    if (seen.has(preset.id)) {
      log(`[mcp] skipped local preset "${preset.id}": duplicate id in the pack`);
      return;
    }
    seen.add(preset.id);
    out.push(preset);
  });
  return out;
}
