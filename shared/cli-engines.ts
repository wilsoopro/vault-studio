/**
 * shared/cli-engines.ts — the user-facing facts about the five agent CLIs
 * (claude / gemini / agy / codex / kiro-cli) that Settings > Agent CLIs shows, in
 * ONE place so the server, the web app, the tests and the leak scan all pin
 * the same wording.
 *
 *  - CLI_PROGRAM: the program name each CLI is run as.
 *  - CLI_CAPABILITY_LABEL: what does NOT work, said plainly, so the app never
 *    promises a feature the CLI cannot deliver from here.
 *  - CLI_LOGIN_STEPS: the CLI's OWN commands, run by the user in their own
 *    terminal. Vault Studio never offers, collects or relays a login.
 *  - CLI_AGENT_NAME_RE / CLI_TOGGLE_MANAGED: the opt-in "use my own agents &
 *    plugins" agent name and the marker on a provider entry that the
 *    "Use for chat" toggle created (and may therefore remove).
 */
import type { CliId } from "./types.js";

export const CLI_PROGRAM: Readonly<Record<CliId, string>> = Object.freeze({
  claude: "claude",
  gemini: "gemini",
  antigravity: "agy",
  codex: "codex",
  kiro: "kiro-cli",
});

/** Honest limits per CLI (null = nothing to flag). Shown on its Settings row. */
export const CLI_CAPABILITY_LABEL: Readonly<Record<CliId, string | null>> = Object.freeze({
  gemini: "Google sign-in, API key or Vertex AI. Since 18 June 2026 Google sign-in is refused for personal accounts (free, AI Pro, AI Ultra) and works only with a Code Assist Standard/Enterprise licence: use the Antigravity CLI for a subscription. This adapter does not probe login status; installed does not mean authenticated.",
  antigravity: "Google's successor to the Gemini CLI, signed in with your Google account. Chat works with the default sign-in; a build (private HOME) finds the sign-in only with \"Use my own agents & plugins\" on. Written from the official headless documentation; the first real run confirms it.",
  claude: "Phone Remote Control is not available on Bedrock (the CLI and headless runs work).",
  codex: "Phone use needs the Codex desktop app.",
  kiro: null,
});

export interface CliLoginStep {
  /** The exact command (or in-CLI slash command) the user runs. */
  cmd: string;
  /** What it does / when to use it. */
  note: string;
}

/**
 * The CLI's own sign-in commands. Vault Studio scrubs credential-looking env
 * vars (API keys, AWS profile) from every CLI run, so a key or profile must
 * live in the CLI's OWN config, which the notes say.
 */
export const CLI_LOGIN_STEPS: Readonly<Record<CliId, readonly CliLoginStep[]>> = Object.freeze({
  kiro: [
    { cmd: "kiro-cli login", note: "Install the Kiro CLI from kiro.dev first. Choose your personal account or your assigned organisation login; IAM Identity Center needs your administrator-provided start URL and region." },
  ],
  claude: [
    { cmd: "claude", note: "On first launch, follow browser sign-in for your subscription or Console account. Inside the CLI, use /login to sign in again." },
    { cmd: "/status", note: "Inside Claude Code, check the active account and authentication method before sending work." },
    {
      cmd: "/setup-bedrock",
      note: "Inside claude, to use Bedrock instead. Your AWS profile is not passed through by Vault Studio, so keep it in Claude's own settings.",
    },
  ],
  gemini: [
    {
      cmd: "gemini",
      note: "Choose Sign in with Google, Use Gemini API key, or Vertex AI according to your account. Google sign-in is refused for personal accounts since 18 June 2026 (use the Antigravity CLI for those). For keys, GEMINI_API_KEY can live in the CLI-owned .gemini/.env; Studio scrubs API-key environment variables. Vertex AI needs an enabled project, location and approved credentials. Verify these on the same host and user as Studio.",
    },
  ],
  antigravity: [
    { cmd: "agy", note: "On first launch, choose Sign in with Google and use the Google account that holds your Gemini subscription. The sign-in is cached under the CLI's own .gemini folder." },
    { cmd: "agy -p /quota", note: "Check the sign-in took: it prints your plan and remaining quota without starting an agent turn. Studio runs this same check as its login probe." },
  ],
  codex: [
    { cmd: "codex login --device-auth", note: "Device sign-in; works over SSH." },
    { cmd: "codex login status", note: "Check that the sign-in took." },
  ],
});

/**
 * How each CLI is installed (Settings > Tools & connections "Install").
 * Vault Studio only SHOWS these: the user copies the command into their own
 * terminal. `cmd` is absent when the vendor's own page is the install route.
 * Commands match each adapter's installHint; docs are the vendor's pages
 * already cited in docs/CONNECTIONS.md.
 */
export interface CliInstallInfo {
  cmd?: string;
  docs: string;
  note: string;
}

export const CLI_INSTALL: Readonly<Record<CliId, CliInstallInfo>> = Object.freeze({
  claude: { cmd: "npm install -g @anthropic-ai/claude-code", docs: "https://code.claude.com/docs/en/setup", note: "Or use the native installer on the official page." },
  gemini: { cmd: "npm install -g @google/gemini-cli", docs: "https://geminicli.com/docs/get-started/installation/", note: "Needs Node.js 20 or newer. Personal Google accounts can no longer sign in; see the Antigravity CLI." },
  antigravity: { docs: "https://antigravity.google/docs/cli", note: "Use the install steps on the official page (a single `agy` program, no Node needed). Then run `agy` once to sign in." },
  codex: { cmd: "npm install -g @openai/codex", docs: "https://developers.openai.com/codex/auth/", note: "Then sign in with its own login command." },
  kiro: { docs: "https://kiro.dev/docs/cli/", note: "Use the install steps on kiro.dev, or the route your organisation approves." },
});

/** Shown under every npm install command: a company npm mirror can refuse public packages. */
export const NPM_REGISTRY_NOTE =
  "If npm says E401 or cannot find the package, your npm may point at a company mirror. Add --registry=https://registry.npmjs.org/ only if your team allows the public registry.";

/** The AWS CLI (for Bedrock profiles). Shown only; never run by Studio. */
export const AWS_CLI_INSTALL: CliInstallInfo = {
  docs: "https://docs.aws.amazon.com/cli/latest/userguide/getting-started-install.html",
  note: "Install AWS CLI v2 from the official page, then set up a named profile (SSO or your organisation's credential tool).",
};

/** A kiro agent name for "use my own agents & plugins" (the agent's `name` in ~/.kiro/agents). */
export const CLI_AGENT_NAME_RE = /^[a-z0-9_-]{1,64}$/;

/**
 * Two accounts for one CLI (2026-11-01). The env variable each CLI reads for
 * its config / sign-in folder (null = none; a second account is not possible
 * for that CLI from here). The server's adapters are the source of truth
 * (`configDirEnv`); a test pins this table to them so the web app's words match.
 */
export const CLI_CONFIG_DIR_VAR: Readonly<Record<CliId, string | null>> = Object.freeze({
  claude: "CLAUDE_CONFIG_DIR",
  gemini: "GEMINI_CLI_HOME",
  antigravity: null,
  codex: "CODEX_HOME",
  kiro: null,
});

/**
 * The label of a second account ("personal", "client-x"): it names the config
 * folder `~/.<cli>-<label>` and the provider entry `<cli>-<label>`.
 */
export const CLI_ACCOUNT_LABEL_RE = /^[a-z0-9][a-z0-9-]{0,31}$/;

/** The folder a second account's sign-in lives in, and its provider name. */
export function cliAccountFolder(home: string, id: CliId, label: string): string {
  return `${home.replace(/[\\/]+$/, "")}${home.includes("\\") ? "\\" : "/"}.${id}-${label}`;
}
export function cliAccountProviderName(id: CliId, label: string): string {
  return `${id}-${label}`;
}

/** Marker on a provider entry created by the "Use for chat" toggle. */
export const CLI_TOGGLE_MANAGED = "cli-toggle" as const;

/**
 * How the provider picker names a `type: "cli"` provider. Unchanged (the
 * provider name) unless the engine runs with the user's own config, which the
 * label then says: `kiro-cli (agent: <name>)`, or `(own agents & plugins)`.
 */
export function cliProviderLabel(
  name: string,
  provider: { type?: string; cli?: string } | undefined,
  cliTools: Partial<Record<string, { useOwnConfig?: boolean; agentName?: string }>> | undefined,
): string {
  if (!provider || provider.type !== "cli" || !provider.cli) return name;
  const id = provider.cli as CliId;
  const t = cliTools?.[id];
  if (!t?.useOwnConfig) return name;
  const base = name === id ? (CLI_PROGRAM[id] ?? name) : name;
  return id === "kiro" && t.agentName ? `${base} (agent: ${t.agentName})` : `${base} (own agents & plugins)`;
}
