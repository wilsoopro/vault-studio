# Configuration

Vault Studio reads a single `config.json` from the data home
(`$VAULT_STUDIO_HOME`, default `~/.vault-studio`). Missing fields fall back to
the repo's `config.example.json` defaults. The file is validated on load; an
invalid value fails fast with a message.

Three things to know when reading this page:

- If you start the app with the one start command (`npm start`, `START.cmd`,
  `start.sh`), the data home is the `.desktop-data` folder inside the Vault
  Studio folder, not `~/.vault-studio`. See [DESKTOP.md](DESKTOP.md).
- Most settings here can be changed in **Settings**, so few people need to
  edit the file. Settings has four groups: Tools & connections, Workspace,
  Assistant, and Look & devices. Each group lists its sections on the left
  and has an **Advanced** part that starts closed. A path on this page such
  as "Settings → Workspace → Advanced → Retention" names the group, then
  Advanced when the setting is under it, then the heading.
- Config keys keep their older names. On screen, `jarvis` is Voice commands,
  `slacker` is Site Decoder, a `mock` provider is the Demo AI, builds live on
  the Projects page, and the approval modes are the safety levels. Section
  titles that end in "(wave N)" only record the order the features were added.

## Fields

| Field | Type | Default | Meaning |
|---|---|---|---|
| `providers` | object | `{}` | Map of provider name → provider config (see below). |
| `defaultProvider` | string | `"bedrock"` | Provider a new session uses. |
| `defaultModel` | string | *(unset)* | Optional. If unset, the UI lists the provider's models and asks you to pick. Never hardcoded. |
| `approvalDefault` | enum | `"ask"` | The safety level: `ask` (on screen: Ask me) \| `trust-reads` (Ask before changes) \| `trust` (Don't ask) \| `yolo` (No limits, timed). |
| `bindHost` | string | `"127.0.0.1"` | Interface to bind. |
| `port` | number | `5480` | Port to bind. `VAULT_STUDIO_PORT` overrides it. |
| `allowRemote` | boolean | `false` | Required to bind a non-loopback host. |
| `workspaceRoots` | string[] | `["."]` | Directories the file tools are confined to, and where a shell command starts (a command can open files outside them, see [SECURITY.md](SECURITY.md)). Edit them in Settings → Workspace → Folders; they apply without a restart (see [Folders](#folders)). Even inside a root, agent tools never open credential folders, the data home's guarded files or dot entries directly under your home (see [Signing in](#signing-in) → *What agent tools can read*). |
| `apps.money` | boolean | `false` | Install the optional built-in Money app (bank and budget dashboard, see [MONEY.md](MONEY.md)). `false` excludes it: no rail entry, Home card, panel or `/api/plugins/money` routes, and `<home>/money` is never touched. Read at start-up; restart after changing it. Turning it off later keeps your Money vault on disk. |
| `auth.cookieDays` | number | `30` | How long the browser keeps the sign-in cookie, in days (0–400; **0 = a session cookie**, gone when the browser closes). Applies to sign-ins after the change (see [Signing in](#signing-in)). |
| `yolo.durations` | number[] | `[15, 30, 60]` | YOLO duration options, in minutes. |
| `yolo.defaultDuration` | number | `30` | Default YOLO duration, in minutes. |
| `displayName` | string | *(unset)* | The name in the Home greeting ("Good morning, *name*."). Unset: "Good morning." |
| `timezone` | string | *(unset)* | IANA zone (e.g. `Europe/London`) for the greeting, the Home date and "today" in the notes reader. Unset: the browser's zone (the server's for the notes default date). An unknown zone is refused. |
| `vault.root` | string | *(unset)* | Your notes folder. Must be inside one of `workspaceRoots` (see [Notes vault](#notes-vault)). |
| `vault.dailyDir` | string | `""` | Folder of daily notes inside `vault.root`, relative, no `..`. Empty = the root itself. |
| `intro.runAutomations` | string[] | `[]` | Automation job ids to *Run now* once per browser session when the opening intro runs. |
| `brief.mail` | object | *(unset)* | `{ server, tool, args?, maxMessages? }`: the **enabled** MCP server + its read tool the Morning brief reads mail through (see [Morning brief](#morning-brief-wave-2)). |
| `brief.slack` | object | *(unset)* | `{ server, tool, channel, channelArg?, textArg? }`: where an **approved** draft is posted. Unset = no Send button. |
| `brief.file` | string | *(unset)* | Optional brief note to show when no run exists for the day: a path template with `{date}`, absolute or relative to `vault.root`, inside `workspaceRoots`. |
| `brain.roots` | string[] | `[]` | Folders whose sub-folders are Vault Brain projects; each must be inside `workspaceRoots` (see [Vault Brain](#vault-brain-wave-2)). |
| `capture.enabled` | boolean | `false` | Accept events from the Vault Capture sensor (see [CI Engine](#ci-engine-userscripts-and-insights-wave-3)). Off = the ingest answers `403`. |
| `capture.retentionDays` | number | `30` | Stored capture events older than this (1–365) are deleted. |
| `capture.denyHosts` | string[] | `[]` | Extra host substrings whose events are dropped on arrival, on top of the built-in list. |
| `capture.siteMode` | `"all"` \| `"only"` | `"all"` | `all` records every site except the blocked ones; `only` records just the sites matching `capture.allowHosts`. |
| `capture.allowHosts` | string[] | `[]` | Host substrings to record when `siteMode` is `only` (same format as `denyHosts`). Ignored in `all` mode. |
| `capture.denyCategories` | string[] | `[]` | Quick-block presets to skip: `social`, `shopping`, `personal-mail`, `streaming`, `messaging`, `dating-adult`, `jobs`. Unknown ids are refused. |
| `capture.desktopApps` | boolean | `true` | `false` drops every desktop-app event (`app:*`) as denied. |
| `capture.appDetail` | `"kind"` \| `"program"` | `"kind"` | `kind` stores `app:other` for a program outside the known buckets; `program` stores `app:<program name>` (letters, digits, `.`, `_`, `-`, up to 40 characters). Never a window title or file name. |
| `capture.skipAppKinds` | string[] | `[]` | App kinds to drop as denied (for example `chat`, `mail`); limited to the known bucket names. |
| `capture.denyApps` | string[] | `[]` | Program names or substrings (1-40 characters of `a-z 0-9 . _ -`) whose events are dropped. A single character matches only the exact name. |
| `capture.hourlyRate` | number | *(unset)* | Optional; when set, the before/after note puts a money figure on the time saved. |
| `jarvis.desktopAgentPort` | number | `8765` | Loopback port of the optional desktop agent on the Studio host (launch and PowerShell intents). |
| `jarvis.aiAssist` | boolean | `true` | Let Voice commands ask your default model what you meant when no phrase matches (see [Voice commands understanding](#voice-commands-understanding)). `false` = phrase matching only. |
| `retention.sessionsDays` | number | `0` | Delete a chat session idle for more than this many days (0–3650; **0 = keep forever**). Pinned sessions are kept. Swept at start-up and once a day; set it in Settings → Workspace → Advanced → Retention (see [Retention and data](#retention-and-data)). |
| `insights.sources` | string[] | all four | Which histories Insights reads: `kiro`, `claude`, `codex`, `gemini`. |
| `sync.repos` | string[] | `[]` | Git checkouts the Command Centre's **Sync** card reads `git status` of (read-only). Each must be inside `workspaceRoots` (see [Command Centre](#command-centre-command-deck-and-pipeline-wave-4)). |
| `schedule.workDays` | number[] | `[1,2,3,4,5]` | ISO weekdays you work (1 = Monday … 7 = Sunday). Sessions splits AI time by it; the Calendar marks free gaps on these days (see [wave 5](#sessions-calendar-memory-and-usage-budget-wave-5)). |
| `schedule.start` / `schedule.end` | `"HH:MM"` | `"09:00"` / `"17:00"` | Work hours, in `timezone`. `start` must be before `end`. |
| `calendar` | object | *(unset)* | `{ server, tool, args?, startArg?, endArg?, maxEvents? }`: the **enabled** MCP server + its **read** tool the Calendar reads (see [Calendar](#calendar)). |
| `budget.mode` | enum | `"off"` | `off` \| `warn` \| `block` (see [Usage budget](#usage-budget)). |
| `budget.monthlyUsd` | number | `0` | The monthly budget in USD; must be above 0 for `warn` or `block`. |
| `budget.warnAtPct` | number | `80` | Usage turns amber at this share (1–100). |
| `budget.allowUnpriced` | boolean | `false` | Let a **blocking** budget pass calls to a model with no price (their cost is not counted). Useful when only some of a provider's models are priced: Usage then lists the unpriced models in use (see [Model prices and import](#model-prices-and-import)). |
| `budget.reserveUsd` | number | `0.05` | The estimate each running model call holds against a blocking budget, and what a priced call that reports no usage is charged. |
| `budget.engineRunUsd` | object | `{}` | Per-run cost for build engines that report no token usage, keyed by engine id (`claude-code`, `kiro-cli`, `antigravity-cli`, `codex-cli`). Under a blocking budget an engine not listed here is refused. The same prices apply when the CLI panel or a service launcher starts that agent CLI (wave 6). |
| `health.probes` | object[] | provider, mcp, cli, vault, disk | The Health view's read-only probes, at most 32 (see [Health](#health)). |
| `cliPanel.allowShell` | boolean | `false` | Let the CLI panel take a shell string. Each one still runs only after its own one-time approval (see [CLI panel](#cli-panel)). |
| `cliPanel.timeoutSec` | number | `60` | Time limit per CLI run (1–600 s). A request may only shorten it. |
| `cliPanel.maxOutputKb` | number | `256` | Output kept and streamed per run (16–1024 KB); the rest is dropped. |
| `cliPanel.programs` | string[] | `[]` | Optional program allowlist (bare names). Empty = any program the argv rule allows. Set = no shell strings. |
| `digests.folder` | string | `"Digests"` | Where digest automations write, relative to `vault.root` (no `..`, not absolute). See [Digests](#digest-templates). |
| `digests.slack` | object | unset | The Slack digest's source: `{server, tool, args?, maxMessages?}` (1–200, default 50). `tool` must be a READ tool (refused on save otherwise). |
| `digests.taskDays` | number | `7` | How many daily notes back Task grooming looks (1–60). |

## Provider config

Each entry in `providers` has a `type` and type-specific fields. **Everything is
editable in the UI** (Settings → Tools & connections → Advanced → AI services and prices) as well as in this file; the UI
writes the same config.json (and routes API keys to a separate 0600 secret
file — see below).

```jsonc
{
  "bedrock":   { "type": "bedrock", "region": "us-east-1", "profile": "default",
                 "roleArn": "arn:aws:iam::<account>:role/<name>", "endpoint": "https://..." },
  "anthropic": { "type": "anthropic" },
  "local":     { "type": "openai-compatible", "baseURL": "http://localhost:11434/v1" },
  "mock":      { "type": "mock" }
}
```

- `region` — **Bedrock.** AWS region. Falls back to the `AWS_REGION` env var or
  your profile's configured region; if none is set, pick one in the UI.
- `profile` — **Bedrock.** A named AWS profile for the SDK credential chain.
  Blank uses the default chain (env vars, default profile, SSO, container/instance role).
  Access keys or a Bedrock API key pasted in the AWS Bedrock sign-in card are
  kept in the private secrets file, never in config.json, and are used ahead
  of a profile.
- `roleArn` — **Bedrock (optional).** A cross-account IAM role ARN to assume
  before calling Bedrock. The base credentials (profile / default chain) are
  used to `sts:AssumeRole` into this ARN.
- `endpoint` — **Bedrock (optional).** A custom service endpoint (e.g. a VPC
  endpoint). Blank uses the SDK default.
- `baseURL` — **openai-compatible.** The server base URL (OpenAI, Ollama, LM
  Studio, vLLM).
- `apiKey` — **Anthropic / openai-compatible.** An API key. It is **never**
  stored in config.json and is **never** returned to the browser: the UI writes
  it to `$VAULT_STUDIO_HOME/secrets.json` (mode 0600) and afterwards shows only a
  masked "set" indicator. Prefer the provider's own API-key environment variable
  in real deployments.
- `cli`: **cli.** Which agent CLI serves this entry (`claude`, `kiro`,
  `antigravity`, `codex`).
- `binaryPath`, `configDir` — **cli (optional, 2026-11-01).** Two accounts for
  one CLI: a second `cli` entry with its own program and/or its own config
  folder holds a second sign-in, e.g. a personal Claude Code next to a work one.

  ```jsonc
  "claude":          { "type": "cli", "cli": "claude", "managed": "cli-toggle" },
  "claude-personal": { "type": "cli", "cli": "claude",
                       "configDir": "C:\\Users\\me\\.claude-personal",
                       "binaryPath": "C:\\Users\\me\\.local\\bin\\claude.exe" }
  ```

  `configDir` is handed to the CLI as its own config variable (claude
  `CLAUDE_CONFIG_DIR`, codex `CODEX_HOME`; Kiro and Antigravity have none,
  so it is refused for them). It must be an absolute
  folder outside the data home, and it must exist: you sign in once with the
  CLI itself with that variable set to the folder, and Studio only points runs
  and the **Check it works** probe at it. `binaryPath` follows the
  `cliTools.<id>.binaryPath` rules (absolute path or bare program name; no
  shells, no command lines) and is only needed when the second account uses a
  different install of the CLI. Both fields win over the shared `cliTools`
  settings for this entry only; blank removes them. Studio never performs the
  sign-in. Each sign-in sees only what you send it.

  The self-serve route writes the same entry: Settings → Tools & connections → Advanced → AI tools on this computer → the row's
  **Add a second account** (`POST /api/cli/<id>/accounts/sign-in` makes
  `~/.<id>-<label>` and opens the CLI's sign-in with its variable set;
  `POST /api/cli/<id>/accounts` probes that folder and adds
  `providers.<id>-<label> = { "type": "cli", "cli": "<id>", "configDir": … }`).
  The label is 1-32 of `a-z 0-9 -`. The entry carries no `managed` marker, so the
  "Use for chat" toggle never removes it.

### Agent CLIs: chat, builds and "use my own agents & plugins" (W1-B)

Settings → Tools & connections → Advanced → AI tools on this computer has four rows, in this order: Claude Code, Kiro CLI,
Antigravity CLI, Codex CLI. Each shows its status (Not installed / Installed,
sign-in not checked / Sign-in needed / Signed in, the same words as the Tools
board), a one-line next step and a **Chat default** chip on the default tool.
**Sign in** on an installed tool opens its own sign-in window on Windows,
from loopback only. Studio never sees your password and re-checks when its
window gets focus after opening sign-in. On other hosts, use the CLI's own
commands in your terminal.

**Make default** appears for an installed, non-default tool that does not
report Sign-in needed. Like **Next** on the wizard's Sign in
step, it turns on **Use for chat**, runs the provider check (installed and
signed in), and only if that check passes creates the unrestricted agent
named `cli` if missing, then saves the default provider with model `default`.
A check that cannot confirm sign-in reports that limitation; it does not prove
a model request will work.

Each row also has **Use for chat** and **Use for builds** toggles. **Advanced**
contains **Use my own agents & plugins**; **How to sign in by hand** lists the CLI's own
commands. Toggles save to `cliTools.<id>` in config.json and apply **without a
restart**.

On load, `dropRetiredClis` removes retired CLI provider entries (`type: "cli"`
with `cli: "gemini"`) and `cliTools.gemini` before validation. If a removed
provider was the default, it selects an Antigravity provider if one remains,
otherwise the first remaining provider, and clears the default model. Loading
does not write the file; the next ordinary save persists the cleaned config.

```jsonc
"cliTools": {
  "kiro":   { "chatEnabled": true, "useOwnConfig": true, "agentName": "my-agent", "engineEnabled": false },
  "claude": { "engineEnabled": true, "binaryPath": "/opt/claude/bin/claude" }
}
```

- `chatEnabled` (default off) — **Use for chat.** Turning it on adds
  `providers.<id> = { "type": "cli", "cli": "<id>", "managed": "cli-toggle" }`,
  so the CLI shows in the chat's model picker with its `default` row (the
  CLI's own configured model), plus the models it can list: Kiro
  (`kiro-cli chat --list-models`) and Antigravity (`agy models`) list their
  plan's models, and Claude Code offers its own aliases (`opus`, `sonnet`,
  `haiku`, `fable`). A CLI that is signed out says so in the picker, with its
  sign-in command to copy. Turning it off removes that entry only when the
  toggle created it (`managed`); a `cli` provider you added by hand is left
  alone. It is refused while the entry is the default provider, or when a
  provider of that name already exists with another type.
- `engineEnabled` (default off) — **Use for builds** (a CI build engine).
- `useOwnConfig` (default off) — **Use my own agents & plugins.** See below.
- `agentName` — **Kiro only.** The `name` of an agent in `~/.kiro/agents`
  (1-64 of `a-z 0-9 _ -`) to chat as when `useOwnConfig` is on. Blank = Kiro's
  own default agent. Settings lists the agents it finds there.

#### The confinement trade-off

With `useOwnConfig` **off** (the default), every run is confined by Vault
Studio: a Kiro chat runs under a private temporary HOME with a generated,
read-only agent profile scoped to the workspace roots; Claude Code gets
`--strict-mcp-config`, so only the MCP servers the chat's agent may use are
loaded; builds run under the build's private HOME. Your own agents, plugins,
extensions and MCP servers are therefore **not** loaded.

Kiro on Windows (checked on kiro-cli 3.8.2, 5 December 2026): kiro-cli looks
for its sign-in under the profile folder, so the private HOME gets a link to
kiro's own sign-in store for the length of the run. The generated profile
denies the model both that link and the store, and the link (never the store)
is removed when the run ends. kiro-cli 3.x reads the profile as permission
rules and no tool is trusted by name; 2.x keeps the older profile. When a
workspace root is the desktop app's own `workspace` folder inside the data
home, that folder stays usable and everything else in the data home is denied
by name; any other root inside the data home keeps the whole data home denied.
Not checked: a Kiro build through the app on Windows, and kiro-cli 3.x on
Linux or macOS.

With it **on**, that CLI runs with your real home folder and its own config:

| CLI | What changes when on |
|---|---|
| Kiro | Chat: no generated profile, `--agent <agentName>` from your `~/.kiro/agents` (its own tools, paths and MCP servers apply), real HOME. **Builds are not affected**: a Kiro build always uses the confined profile, because an unattended `fs_write` with no path scope could write anywhere you can. |
| Claude Code | No `--strict-mcp-config` and no app MCP file, so `~/.claude` plugins and MCP servers load. Builds keep `acceptEdits` and the `git push` / `git remote` deny list; the build runs under your real HOME. |
| Antigravity CLI | Real HOME lets it find its cached sign-in under `~/.gemini`. Builds keep `--mode accept-edits`; this option is needed because Antigravity has no config-folder pointer for a private HOME. |
| Codex CLI | Real HOME, so `~/.codex` plugins load. Builds keep `--sandbox workspace-write`. |

What you give up: the CLI can reach whatever your own config allows (every
MCP server and plugin you installed, a Kiro agent's own path rules), not only
the workspace roots, and Vault Studio's per-agent MCP allow list no longer
applies to that CLI. In particular a Kiro chat no longer has Vault Studio's
data home (its `token`, `secrets.json` and `config.json`) or your credential
folders denied by a generated profile; only your agent's own `deniedPaths`
apply. What stays: the env scrubber (no API keys, AWS identity
or `VAULT_STUDIO_*` variables reach the CLI), the git push guard, redaction of
everything the CLI prints, the build runner's own checks (branch, remotes,
allowed paths, verify), and the usage budget. Turn it on only for a CLI whose
config you trust.

Because API-key env vars are scrubbed, use the CLI's own documented
credential storage, not the environment of the Vault Studio server.

A CLI keeps no memory between chat messages: each message starts it afresh
with the conversation so far as one prompt (the agent's instructions, then the
turns oldest first), at most 100,000 characters, oldest turns dropped first.
On Windows the whole command line is capped at 32,767 characters, so there the
prompt is cut to fit that line. Tool results the CLI produced (files it read,
search hits) are part of the conversation, so after a long one a follow-up may
carry only the latest turns.

### Default model

`defaultModel` is **optional and never hardcoded**. In the UI, click **Load
models** next to the default-model field to fetch the live list the selected
default provider reports (for Bedrock: `ListInferenceProfiles` +
`ListFoundationModels`), pick one, or type any id as a free-text override. If
left unset, the composer asks you to pick a model before the first send. The
chat's model picker can also set it: **Use <model> for new chats** at the foot
of the picker saves the default provider and model the same way.

### The chat's model picker

One chip under the message box names the provider, the model and, for Kiro,
its credit rate against Auto. Pressing it (or **Ctrl+/** in the box) opens a
search over every provider's models, a rail with Favourites, Recent and each
provider with the state of its list, and the models grouped by family. Only
models chat can use are listed: Bedrock drops embedding, image, non-streaming
and legacy models and lists a model behind an inference profile once, as that
profile; an OpenAI-compatible server's embedding, audio, image and moderation
ids are left out. A list that cannot load says why in place, with **Retry**,
and the last good list stays; a model id no list carries can still be typed
and used. Favourites, recent picks and the model last used on each provider
are kept in this browser only.

### Check it works

Each provider card in Settings has a **Check it works** button. It calls the
server, which runs the provider's `listModels()` with the (possibly unsaved)
settings and reports **OK — N models available** or the **exact error** (e.g.
`ExpiredTokenException`, a bad region, or an unreachable baseURL).

### Saving

Saving validates the whole config with zod and writes config.json atomically (a
uniquely-named temp file is renamed into place). Provider and default
provider/model changes take effect **without a restart**. `bindHost`, `port`
and `allowRemote` are read at startup, so changes to those take effect on the
next restart. `workspaceRoots` apply live (see [Folders](#folders)); a save
that leaves `workspaceRoots` out keeps the current roots, and one that sends
them is checked by the same rules as Settings → Workspace → Folders.

Starting the server through a symlinked path (for example `/home/<user>/…`
where `/home/<user>` links to another directory) is supported: the "run
directly?" check compares real paths.

## Folders

Settings → **Workspace → Folders** lists the workspace roots: the only
folders the chat tools, the shell, Files, builds and the Command Centre may
use. **Add a folder** opens a folder picker; **Remove this folder** asks once, then drops a root. Every
change is saved to config.json and applies **without a restart**.

| Route (token-gated `/api`) | What it does |
| --- | --- |
| `GET /config/roots` | each root as written (`path`) with its Files status (`id`, `name`, `ok`, `needsRestart`, `reason`), and `problems` |
| `PUT /config/roots {workspaceRoots}` | replace the roots (1–20), persist, swap the tools' sandbox live; answers `{roots, problems, restart, config}` |
| `PUT /config/sync {repos}` | replace `sync.repos` (0–20); answers the same shape |
| `GET /fs/dirs?path=&scope=home\|roots` | the picker: one level of **sub-folders only** (name + whether it holds `.git`), never files; 120 calls a minute |
| `GET /fs/dirs?...&files=1` | the same level plus the **names** of its files, for the Site Decoder setup's **Choose the file**. It opens no folder the folder picker refuses, hides dot names, and sends no size or content. File names are sent only for a folder inside an allowed folder, or inside the home folder when the picker starts there; a folder above an allowed folder shows only the way down to it; same 120 calls a minute |
| `POST /slacker/check` | Site Decoder setup's **Check it works**: asks the saved program for its version once (no shell, a 10 second cap, none of your extra settings) and passes only when the answer is that program's own version line. It answers `{ok, version}` or `{ok:false, cause}`. Nothing else the program printed is sent back |

Rules for a **new** root (a root already in config.json is kept as written):

- an absolute path to an existing folder;
- not the whole disk (`/`, `C:\`), not your home folder itself and not a
  folder that holds it (the home holds `.ssh`, `.aws` and other credential
  folders: add `~/Projects`, not `~`);
- not a credential or settings folder (`~/.ssh`, `~/.aws`, `~/.gnupg`,
  `~/.kiro`, kiro-cli's login store, `~/.config/gh`, the data home's guarded
  files) and not a hidden folder under the home (`~/.config/...`);
- the same real path twice is kept once; at least one root stays.

**Removing a root never drops what pointed into it.** `vault.root`, each
`brain.roots` entry, each `sync.repos` entry and the Health disk probes that
now fall outside every root come back as `problems` (shown in red under the
list) and stay in config.json. They stop working until you move them inside
a root or add the root back. Files answers 404 for the removed root's id.

**What is live, what is not.** The tools' sandbox is one object every
consumer holds; `PUT /config/roots` replaces its root list in one step, and
every other reader (Files, builds, saved commands, the Command Centre, the
Brain, notes, the CLI panel) already reads `config.workspaceRoots` on each
request. An agent CLI turn or a build that is already running keeps the
folders it started with. Nothing here needs a restart.

**The picker.** It starts in your home folder (Add a folder) or the first
root (the Home and notes **Choose a folder** buttons and Add a code project, which stay inside the roots).
It hides every name that starts with `.`, never lists or opens a credential
folder, and walks only the home folder and the workspace roots, plus the
folders above a root so a root outside the home can be reached. A symlinked
folder is judged by where it leads. **Use this folder** is offered only
when the folder fits the field: inside a root for the vault and Brain
folders; inside a root and the top folder of a git checkout for a sync repo
(the server checks again with `git rev-parse --show-toplevel`).

## Skills

A skill is a procedure Studio adds to every chat (and automation run) as
**reference text**, after a human accepted it. There are three sources:
**built** (Lessons → Evolve → Accept, one `<home>/skills/<name>.md` file),
**imported** (Settings → **Tools & connections → Advanced → Skills** → Import, a `<home>/skills/<name>/`
folder) and **catalog** (an import from the bundled `catalog/skills`).
Only skills recorded in `<home>/skills-manifest.json` with a matching hash
are used; a file or folder dropped into `skills/` by hand is listed as
"not reviewed" and never injected.

Settings → **Tools & connections → Advanced → Skills** lists every skill with its source, size and status,
an **Enabled** tick (unticked = kept on disk and in the manifest, not added
to chats) and **Delete** (removes Studio's copy and its manifest entry; the
folder you imported from is never touched).

**Format (Kiro / Kiro Crew).** One folder per skill holding `SKILL.md`, and
optionally `references/`, `templates/` and `scripts/`. The name comes from
the `SKILL.md` frontmatter (`name:`; `description:` is shown in the list),
else from the first `# Heading`, else the folder name. A name must match
`[a-z0-9][a-z0-9-]{0,63}`.

**What is imported.** Only `SKILL.md` and the `.md` files under
`references/` and `templates/` (up to 3 folders deep), byte for byte.
**Not imported**, and listed as such in the preview: `scripts/` (scripts
are not run by Studio), any other file or folder, dot files.

**Refused** (the folder is listed under "skipped" with the reason): no
`SKILL.md`; `SKILL.md` over **32 KiB**; more than **128 KiB** of imported
text or more than 64 imported files in one skill; a **symlink** anywhere in
what would be imported (nothing is followed; files are opened `O_NOFOLLOW`);
a binary file (a NUL byte or invalid UTF-8); text holding a learned-data
frame marker (`<<...LEARNED...>>`) or a line that reads like a system-prompt
override (`ignore previous instructions`, `system:`, `<system>`, ...: the
same guard the Morning brief uses for mail); an invalid name; a second
folder with the same skill name. One import takes at most **100** skills.
Child folders with no `SKILL.md`, and symlinked children, are only
**counted** ("3 folders without SKILL.md"), never named, so a preview of a
folder outside the roots does not list what else is in it.

**Import flow.** Type the folder path (or **Choose folder**, or one of the
"Found on this machine" shortcuts for `~/.kiro/skills` and
`~/.kiro/crew/skills`), **Preview**, review the table (name, files,
warnings, conflict, and **View SKILL.md**: its first 40 lines), untick
anything you do not want, **Import**. The result lists every skill that was
skipped and why. A name
already used needs **Replace skills with the same name**. Import re-reads
the folder (the preview is not trusted), copies the checked bytes into a
temp folder in the data home and renames it into `skills/<name>/`, then
records the name, source and a sha256 over exactly the imported files in
the manifest. A replaced copy is moved aside first and deleted only once
the manifest records the new one; if the new copy or the manifest cannot be
written, the old copy is put back. Editing or adding a file in Studio's copy later stops it
being used ("changed since accepted") until it is imported again.

**The one read outside the workspace roots.** Skills usually live under
`~/.kiro`, which the folder picker and the workspace roots refuse. The
import routes alone may read a folder outside every root, **read-only**:
only the files above are opened, links are never followed, and the typed
path and its real path must both pass the workspace-root refusals (not the
whole disk, not your home folder or a folder holding it, not the data home,
not `~/.ssh`, `~/.aws`, `~/.gnupg`, kiro-cli's login store, `~/.config/gh`,
not another hidden folder under the home). `~/.kiro` is the only hidden
folder allowed, and only here.

**In the prompt.** Built skills keep their one-line block (at most
4 skills, 1,600 characters). Imported skills get their own multi-line block,
`<<LEARNED_SKILLFILES>>`, framed as reference data, capped at **64 KiB** in
total and filled **newest accepted first**: each skill's `SKILL.md` while
it fits (one that does not is left out, and logged), then its references
and templates in the same order while they fit. Text is redacted, control
and bidi characters are removed and frame markers are replaced. The kill
switch stops both blocks.

| Route (token-gated `/api`) | What it does |
| --- | --- |
| `GET /skills` | every skill: `name`, `status`, `source`, `enabled`, `bytes`, `acceptedAt`, `description` |
| `POST /skills/import?dryRun=1 {dir}` | scan one skill folder or a folder of skill folders: `{found:[{name, dir, bytes, files, warnings, conflict, skillMdHead}], skipped:[{dir, reason}]}` (`skillMdHead`: the first 40 lines of SKILL.md); writes nothing |
| `POST /skills/import {dir, names?, replace?}` | import (all found, or `names`): the same body plus `imported` |
| `POST /skills/:name/enable {enabled}` | enable or disable an accepted skill (404 if it has no manifest entry) |
| `DELETE /skills/:name` | remove Studio's copy (`skills/<name>.md` and/or the folder `skills/<name>/`) and its manifest entry; `DELETE /skills/foo.md` never removes skill `foo`'s file |
| `GET /skills/import/locations` | the usual skill folders that exist (`~/.kiro/skills`, `~/.kiro/crew/skills`, the bundled catalogue) |

Scans and imports are limited to 30 a minute. Logs carry counts only, never
paths or skill text.

## Home, notes vault and intro (wave 1)

All of these are **unset by default**; nothing personal ships in the repo.
They are editable in **Settings → Workspace → Home and notes** (saved through `POST
/api/config/home`, which changes only these keys) as well as in config.json.
A Settings → Tools & connections → Advanced → AI services and prices save that does not mention them leaves them as they
are; sending a key as `null` clears it.

```jsonc
{
  "displayName": "Sam",
  "timezone": "Europe/London",
  "vault": { "root": "/home/me/notes", "dailyDir": "Daily" },
  "intro": { "runAutomations": ["<job id>"] }
}
```

### Notes vault

`GET /api/notes/daily?date=YYYY-MM-DD` returns `{ date, file, markdown,
sections }` for `<vault.root>/<vault.dailyDir>/<date>.md` (the date defaults
to today in `timezone`). The Home view shows its agenda (timed list items
such as `- 09:00 — Stand-up` under an *Agenda*, *Meetings* or *Schedule*
heading), its task count and the full note.

- `vault.root` must be inside one of `workspaceRoots`. A save that breaks this
  is refused with `400`, and every read re-checks it (`403`), so a hand-edited
  config.json cannot widen access. A relative `vault.root` resolves against
  the server's working directory, like `workspaceRoots`.
- The date must be a real calendar date; the note's real path (after
  symlinks) must stay inside `vault.root`, else `403`. A symlink that stays
  inside the vault is fine. Notes over 1 MiB are refused (`413`).
- A missing vault or note is `404` with `reason: "no-vault"` or `"no-note"`.

### Opening intro

On the first open of a browser session a full-screen "vault opening" intro
plays, then fades into Home. Put your own video at
`$VAULT_STUDIO_HOME/intro/vault-open.webm` and/or `vault-open.mp4` (optional
poster: `vault-open-poster.jpg`) to replace the built-in video in
`assets/intro/` (regenerate it with `node scripts/make-intro-video.mjs`, needs
ffmpeg); if no video can be served, a short CSS animation plays instead.
`GET /api/assets/intro` reports which files exist and `GET
/api/assets/intro/<name>` serves them: only those three names, only regular
files (no symlinks) inside `intro/`.

- `?intro=force` replays it, `?intro=skip` never shows it, and
  *prefers-reduced-motion* skips the visual. Click, **Skip intro**, Esc,
  Enter or Space dismisses it; it never lasts more than 12 seconds. "Once"
  is per browser **tab** (sessionStorage): a reload keeps it, a new tab plays
  it again.
- When the intro runs, the page asks the server (`POST
  /api/intro/run-automations`) to start each job in `intro.runAutomations`
  (the same gate as *Run now*: the kill switch and overlap rules apply). The
  server starts them **at most once per 10 minutes** across every tab, and
  takes the job ids from config, never from the request.

## Morning brief, Inbox and Vault Brain (wave 2)

All three are **off until you configure them**; nothing personal (no server,
channel, inventory or name) ships in the repo. They are edited in **Settings
→ Home** (`POST /api/config/home`) or in config.json, under the same rule as
the wave 1 keys: a save that omits `brief` / `brain` leaves them alone, and
`brief: null` clears it.

```jsonc
{
  "brief": {
    "mail":  { "server": "ms365-outlook", "tool": "list-mail-messages", "args": { "top": 25 }, "maxMessages": 25 },
    "slack": { "server": "my-slack", "tool": "send_message", "channel": "D0123456", "channelArg": "channel", "textArg": "text" },
    "file":  "Daily/{date}/morning-briefing.md"
  },
  "brain": { "roots": ["/home/me/notes/Projects"] }
}
```

### Morning brief (wave 2)

The **Morning brief** automation template (Automations → templates, or *Create
and run* in the Brief view) creates an ordinary job — kind `morning-brief`,
approval mode `trust-reads`, weekday 07:30 cron, **created disabled** like
every job. One run:

1. calls `brief.mail.tool` on `brief.mail.server` once, with `brief.mail.args`.
   The server must be **enabled** in Settings → Tools & connections → Apps (an `mcp.json` server
   counts if it is connected). The call is decided by the automations'
   YOLO-free approval engine under the job's mode: `trust-reads` lets the read
   through (and audits it); `ask` cannot, so the run ends `denied-tools`. The
   mail tool must pass an **allowlist**, on save and again at run time: the
   connected server marks it `readOnlyHint: true`, or its name starts with
   `list` / `get` / `search` / `read` / `fetch` / `find` / `query` — and in
   both cases no write verb appears anywhere in it (`delete`, `move`, `mark`,
   `create`, `draft`, `send`, …). So `delete_messages`, `move_message`,
   `mark_read` and `create_draft` are refused. **Residual risk:** both
   signals come from the MCP server itself and are not verified. A server
   that sets `readOnlyHint: true` on a write tool, or names one
   `list_messages`, is trusted and runs unattended under `trust-reads`. Only
   connect mail servers you trust; a connected server already controls what
   its own tools do;
2. reads up to `maxMessages` (default 25, max 100) from the reply. Mail tools
   answer in different shapes; an array, or `messages` / `value` / `items`
   with Graph-style or flat `from` / `subject` / `body` fields, is accepted;
3. asks the model (the job's provider/model, else the defaults) to sort each
   message into **Needs action** (with a draft reply) or **FYI** (with a
   one-line summary). With no model, or an unreadable answer, mail is sorted
   by sender (automated senders → FYI) with no drafts, and a banner says so.
   Only plain API provider types (`bedrock`, `anthropic`, `openai-compatible`,
   `mock`) are given mail; an agent-CLI provider runs its own tools, so with
   one the brief sorts by sender instead;
4. stores the brief in `$VAULT_STUDIO_HOME/briefs/<date>.json` (mode 0600; the
   newest 30 days are kept). The run opens **no chat session**: its run record
   gets only a mail-free summary (what was read, the counts, the brief's date),
   shown in Automations → Latest results with a "Review drafts" link to the
   Brief view. It feeds no observations or lessons.

`GET /api/brief[?date=]` returns `{ ok, source: "run", date, markdown, record,
send }` (newest brief by default). With no run for the day it falls back to
`brief.file` (`source: "file"`, read under the same rules as a daily note:
inside `workspaceRoots`, realpath-checked, 1 MiB cap), else `404` with
`reason: "no-brief"`. `GET /api/brief/dates` lists stored days.

**Email is untrusted input.** The mail goes to the model in the user turn
inside an `<untrusted_mail_<random>>` fence (any copy of the fence word in a
message is removed), the system prompt says it is data and that no tools
exist, the model is offered **no tools**, and a tool call it makes anyway is
**never run** (a banner names it). Header fields are single-lined and
stripped of control/bidi characters so a subject cannot forge a brief or
inbox line. A message that reads like instructions to an AI ("ignore previous
instructions…") is flagged and never keeps a draft. In the brief's markdown
every mail- or model-derived piece (sender, subject, note, banner, each draft
line) is backslash-escaped, so none of it can become an image, link, heading
or task line. App-wide, rendered markdown shows an image as a link
(`[image: alt]`) and never loads it, and the app's HTML is served with
`Content-Security-Policy: img-src 'self' data: blob:`. Tool names the model
asks for are logged single-lined, capped (64 characters, at most 3) and
redacted.

**Sending always needs you.** `POST /api/brief/send {date, itemId, text?}` does
not send: it answers `202 { pending, approvalId, toolCall }` and shows an
approval card in the Brief view. The draft is posted to `brief.slack` only
when that card is approved (`POST /api/approvals/<approvalId>`, the same
route as chat, with `decision` exactly `approve` or `approve-session`; any
value other than those and `deny` is a `400` and leaves the card waiting).
This holds in every mode, with a YOLO grant active (`yolo`, shown in the app
as **No limits (timed)**), and after
"Approve for session". The channel comes from config; an approver's edit may
change the text only. One send per draft (a second request is `409`); a card
left unanswered for 15 minutes is denied. Email itself has no send path.

Separately, Vault Studio's approval engine asks a human for every tool whose
name looks like it sends: the tool part (after `mcp__<server>__`), lower-cased
with separators removed, contains `send`, `post`, `reply`, `respond`,
`forward`, `notify`, `publish`, `broadcast`, `createmessage`, `addmessage`,
`writemessage`, `createcomment`, `addcomment`, `invite` or `tweet`, or it is
the configured `brief.slack` tool. That holds in every mode, under YOLO and
after "approved for session"; an automation auto-denies it. It errs towards
asking (`get_posts` asks too). It is a name match, so a sending tool with an
unrecognised name is not caught, and it does **not** cover tools an agent-CLI
provider runs itself under that CLI's own permission mode.

### Inbox

The Home **Today's inbox** card (`GET /api/inbox?date=`) lists unchecked
bullets from the day's note in these shapes, anywhere in the note:

```markdown
- [ ] Reply to Sam Example re: Quarterly numbers
- [ ] Check #team-updates (4 unread, 1 mentions) — "Is the demo still on?"
- [ ] Prepare the demo deck (due: 2026-10-10, project: Website refresh)
```

plus any other unchecked bullet under an *Inbox* / *Follow-ups* heading, and
each unsent Needs-action mail from that day's Morning brief. Filter chips:
All, Email, Slack, Mentions, Tasks, Other. `POST /api/inbox/dismiss` and
`/api/inbox/undo` (`{date, id}`) store per-day ids — never text — in
`$VAULT_STUDIO_HOME/dismissals.json`. The file is bounded: a date more than
2 days ahead is refused (`400`), a day holds at most 500 ids (newest kept),
days older than 60 are pruned (except one you just wrote to) and at most 90
days are kept. `briefs/` and `dismissals.json` are guarded data-home paths:
agent file tools may not write them, and a build that changes them fails.

### Vault Brain (wave 2)

`brain.roots` lists folders whose sub-folders are projects. A project is a
sub-folder holding any of `STATE.md`, `FEATURES.md`, `BACKLOG.md` or a
`journal/` of `YYYY-MM-DD.md` entries. The view shows, per project, the first
bold line of STATE.md (and its `**Last updated:**`), the feature count, the
top numbered BACKLOG item, the journal count and newest entry, and an
*active* flag (activity in the last 7 days). A folder in `brain.roots` that
holds those files itself is a project too, so one notes folder can be added
as it is.

- **Add a folder** on the Vault Brain page does both saves in one step: it
  adds the folder to `workspaceRoots` (unless it is already inside one) and to
  `brain.roots`, rescans, and says how many projects it found. A folder on
  another drive (a Google Drive letter such as `G:\My Drive`) is pasted as a
  path. A folder with no notes gets **Make a starter**:
  `POST /api/brain/starter` `{ folder }` writes a short `STATE.md` there. It
  refuses a folder outside `workspaceRoots` (403), a hidden folder (403) and a
  folder that already has a `STATE.md` (409).
- The map rebuilds by itself about 2 seconds after a `*.md` file or anything
  under a `journal/` folder changes in a Brain folder (one watcher per
  folder; dot folders and `node_modules` are ignored). **Refresh** still
  rescans on demand.
- `GET /api/brain` returns the map (built on first use, cached in memory);
  `POST /api/brain/rebuild` rescans and returns `{ ok, projects, generatedAt,
  truncated }`; `GET /api/brain/search?q=` (2–200 characters, matched
  literally, case-insensitive) returns `{ hits: [{ project, path, file, line,
  snippet, count }], total }`, ranked by match count.
- Names, tracks, tags and stacks come from your own optional
  `$VAULT_STUDIO_HOME/brain/inventory.json`; a tag shared by two or more
  projects becomes a **connection**:

  ```json
  {
    "projects": { "alpha-site": { "name": "Alpha Site", "track": "work", "stack": "Static site", "tags": ["ci"] } },
    "labels": { "ci": { "label": "Built on push", "kind": "pattern" } }
  }
  ```

  Without it every project is `untracked` with no tags.
- **Limits and checks.** Every root must be inside `workspaceRoots` by
  realpath (save: `400`; a scan skips a root that fails). Inside a root, a
  project folder, memory file or `journal/` that is a symlink is followed only
  if it stays inside that root; otherwise it is skipped and listed in
  `skipped`. The scan is shallow, async and capped: 300 projects, 3000 files
  read, 256 KiB per file (read through one file descriptor), 24 MiB in total
  (newest journal entries first). Reading stops as soon as a budget is spent,
  and concurrent rebuilds share one scan. Hitting a cap sets `truncated`.
  Nothing is written; the index lives in memory.
- **Paths shown** on cards and search hits are never absolute: a relative
  root is shown as written, an absolute root inside `vault.root` relative to
  it (e.g. `Projects/alpha-site/STATE.md`), any other by its own folder name.

## CI Engine, Userscripts and Insights (wave 3)

### Capture (the Vault Capture sensor)

1. Turn capture on in the **CI Engine** view (it sets `capture.enabled`).
2. Press **Install in your browser** (CI Engine setup step 2, the capture
   card, or the *Vault Capture* row in **Userscripts**). It makes a one-hour
   link that works in **any browser on this computer** (Chrome, Edge,
   Firefox, Safari, Brave, Opera), signed in to Studio or not. In the desktop
   app the link also opens in the default browser, because the app's own
   window is a private browser profile where a sensor can never record. The
   page the link opens names that browser, tells it which userscript manager
   to add (Tampermonkey or Violentmonkey; Greasemonkey 4 in Firefox; the
   Userscripts app in Safari; for Chromium browsers, **Allow User Scripts** on
   the manager's details page), installs the sensor and shows when it starts
   delivering. Copy the link into each other browser you work in.
   In a browser that is signed in to Studio, **Install** in Userscripts
   (outside the desktop app) and **Copy script** still work. Copy gives this
   browser's install a new secret, because only a hash of the old one is
   kept; it asks first, and a copy already installed in this browser stops
   sending until replaced.
3. On the first page it runs on, the sensor asks for consent. *Turn on* starts
   it; *No thanks* keeps it silent everywhere. **Turn Vault Capture on** in the
   userscript manager's own menu asks again.

**Install links** (`POST /api/capture/install-links`, UI token, body `{ open?:
true }` → `{ url, expiresAt, opened }`). A link is
`http://127.0.0.1:<port>/api/capture/install/<code>`: the code is 24 random
bytes, held in memory only, never logged, and works for an hour. It is a
credential for one thing, fetching the sensor (`…/vault-capture.user.js`,
served as `text/plain` with `nosniff`, so a web page cannot run it with a
`<script>` tag). The install is minted on the first fetch and every later
fetch of that link returns the same one (a userscript manager fetches more
than once); at most 10 fetches per link and 20 live links. `…/status`
answers `{ state }`: `waiting`, `downloaded`, `connected` (the sensor read the
rules), `receiving` (it delivered events), `revoked` or `expired`. The page
carries a nonce CSP, `no-store` and `frame-ancestors 'none'`. A link does not
sign a browser in to Studio. The desktop app opens only such a link, on its
own port, with the operating system's default-browser handler.

**Every userscript manager.** The sensor (1.4.0) uses the synchronous
`GM_getValue` / `GM_setValue` / `GM_xmlhttpRequest` in Tampermonkey and
Violentmonkey, and the asynchronous `GM.getValue` / `GM.setValue` /
`GM.xmlHttpRequest` in Greasemonkey 4 and Safari's Userscripts (it reads its
stored values once at start-up there). A manager with neither leaves it off.

What is recorded per event: the site, a route pattern, the action
(`pageview`, `page_hide`, `click`, `form_submit`), a known-control id (from a
fixed vocabulary: `submit`, `download`, `export-csv`, `open`, `filter`, …; a
`data-vs-control` value outside it is dropped), time on page, and a random
session id. Never page text, form values, keystrokes, query strings, ids or
names. The server rebuilds every event from those fields and re-strips it:

- **Route:** the query and fragment are dropped; a segment with an `@`
  becomes `{email}`; one with any digit, a UUID or over 40 characters becomes
  `{id}`. After a profile prefix (`in`, `u`, `user`, `users`, `profile`,
  `people`, `member`, `author`, …) or an `@handle` segment, the rest of the
  path is one `{slug}` (`/in/jane-doe/details` → `/in/{slug}`). On a code host
  (github.com, gitlab.com, bitbucket.org, codeberg.org) the owner and
  repository segments are `{slug}`. Any other segment is kept only if it is a
  word from a short generic allowlist (`orders`, `settings`, `reports`,
  `issues`, …); anything else (hyphenated words, mixed slugs, names) becomes
  `{slug}`. At most 4 segments are kept.
- **Site:** reduced to the registrable domain when the subdomain could name a
  tenant or person (`acme-corp.slack.com` → `slack.com`, `jane.github.io` →
  `github.io`); a generic subdomain (`app.`, `docs.`, `wiki.`, …) is kept.
- **Keep page names (`capture.detailHosts`, none by default).** For a site
  on this list the full host is kept, and any path word of letters with `-`
  or `_` (at most 40 characters) is kept as well
  (`reports.example.com /team/{id}/weekly-summary` instead of
  `example.com /team/{id}/{slug}`). Without it, every tool on one company
  domain is the same site and no candidate can say which tool it is about.
  `example.com` covers the host and its subdomains; `.example.com` covers only
  the subdomains (use it when the bare domain is a shop or a personal site).
  The id, email, number, profile-prefix and code-host rules above still apply,
  and a denied host is still dropped. The sensor reads the list from its
  policy and applies the same rule before anything leaves the page.

Banking, payment, password-manager, sign-in, government and health hosts are
denied by the sensor and again by the server (plus the rules in [What gets recorded](#what-gets-recorded)), on
the full host before it is reduced. The sign-in words `login`, `signin`,
`auth`, `sso`, `gov` and `keeper` match where a part of the host name starts
or ends (after a `.`, `-` or `_`), so `sso.example.com`, `idp-sso.example.com`,
`corp-auth.example.com`, `oauth.example.org`, `my.gov.au` and `keeper.io`
are denied while `associate-portal.example.com`, `professor.example.com`,
`author-tools.example.com`, `governance.example.com` and
`timekeeper.example.com` are not. The other built-in words (`bank`,
`paypal`, `health`, …) match anywhere in the name. The sensor applies the route and control
rules itself before anything leaves the page; the site reduction and the
allowlist are server-side. Consent in the sensor is given only by a real
click (a page calling `.click()` on the button is ignored).

**The capture secret.** Each browser that downloads the sensor is one
*install* with its own random secret, baked into that copy. Downloading again
in the same browser (it carries an HttpOnly `vs_capture_install` cookie with
the install id, never the secret) gives that install a new secret instead of
adding one, so re-installs never push another browser out. The server keeps
only a salted HMAC (`<home>/capture/installs.json`, 0600), at most 20
installs. A secret can only `POST /api/capture/events` and read `GET
/api/capture/policy` (`Authorization: Bearer <secret>`); the UI token is
refused there. The header is checked
before the body is read, failed attempts are limited globally (120 a minute),
requests to 60 a minute per install and 256 KB each; no CORS header is ever
sent (the sensor uses `GM_xmlhttpRequest`, which needs none). An event the
server already holds (same time, site, route, action, control and session)
is dropped as a `duplicate`, so a sensor that re-sends a batch whose reply it
never saw (a closed tab, a sleeping computer) does not count it twice. Each
install records `lastUsedAt` (its last authenticated call) and `lastEventAt`
(its last delivery of events) and a `label` naming the browser (from its
User-Agent, display only); `GET /api/capture/status` adds `lastReceivedAt`,
the newest delivery across installs (imports never count), and `desktopApp`.
The sensor declares `@updateURL none` and `@downloadURL none` (Tampermonkey's
"no update checks"; reinstall to update), and
`/api/userscripts/vault-capture.meta.js` returns the header without minting
anything. In the CI Engine view, each
install can be revoked on its own, or all at once; **Delete stored events**
clears `<home>/capture/events.jsonl`. The event cap (200 000) is enforced on
every append, and the retention prune streams the file line by line. The
sensor's URL always points at a loopback address, because it may only
connect to `127.0.0.1` / `localhost`.

Routes (UI token): `GET /api/capture/status`, `POST /api/capture/installs`
(→ `{ id, secret }`, shown once), `DELETE /api/capture/installs/:id`,
`POST /api/capture/installs/revoke`, `DELETE /api/capture/events`, plus the
rules routes under [What gets recorded](#what-gets-recorded).

### What gets recorded

The **What gets recorded** card in the CI Engine view edits the `capture.*`
rules above and saves them with the rest of the config. The server is the
authority: it applies the rules to every event on ingest and on import, and
the sensors only read them as a courtesy so they can stay quiet earlier.

**The built-in list is always on.** Banking, payment, password-manager,
sign-in, government and health hosts, lock screens and password-manager
programs are never recorded. No setting turns this off, and `denyHosts` and
the other rules only add to it.

Sites are checked in this order, on the full host before it is reduced:

1. the built-in list;
2. `capture.denyHosts` (substring match);
3. the hosts of each `capture.denyCategories` preset;
4. when `siteMode` is `only`, a host matching none of `allowHosts` is denied.

A denied event is dropped and never stored. `localhost` and `127.0.0.1`
follow the same rules as any other host.

Desktop apps are dropped when `desktopApps` is `false`, when the program name
matches a `denyApps` entry, or when its kind is in `skipAppKinds`. Entries of
two or more characters match substrings; a single character matches only the
exact program name. Otherwise `appDetail` decides whether the event is
`app:<kind>` or, for a program outside
the known buckets, `app:<program name>` (for example `app:sap` or
`app:custom-tool`; the character set above applies). Window titles, file names,
screen contents and keystrokes are never read or stored.

Changing a rule affects new events only. To also remove what is already
stored, use **Also delete what was already recorded** in the card after
saving (it shows the exact count, `refusedEvents`), or `POST
/api/capture/rules/apply` below: it re-checks each stored event against the
current rules and deletes the ones they would refuse. Limits: events stored
as `app:<kind>` cannot be turned back into a program name, so blocking a
program after kind-only capture will not remove them (block the kind
instead); and a stored site may already be reduced to its registrable domain,
so a rule naming a specific tenant subdomain may not match it. In `only`
mode this works the other way: an `allowHosts` entry naming a subdomain can
match the full host on arrival but not the reduced stored domain, so applying
the rules can delete earlier events from a site you allowed. Allow the
registrable domain (for example `example.com`) to avoid this.

Example (record only two work sites, skip chat and mail apps):

```json
{
  "capture": {
    "enabled": true,
    "siteMode": "only",
    "allowHosts": ["intranet.example.com", "crm.example.com"],
    "desktopApps": true,
    "appDetail": "program",
    "skipAppKinds": ["chat", "mail"],
    "denyApps": ["sap"]
  }
}
```

**Policy for the sensors.** `GET /api/capture/policy` returns `{ enabled,
siteMode, allowHosts, deny, desktopApps, denyApps, skipAppKinds,
detailHosts }`, where `deny` is `denyHosts` plus the hosts of the chosen
categories and `detailHosts` is the **Keep page names** list. It is
authenticated only by the capture secret (`Authorization: Bearer <secret>`),
takes no body, and sends no CORS header (in desktop mode the same Origin
exception as the ingest applies). The UI token is refused. The browser sensor
(1.3.0 and later) and the desktop sensor fetch it at most every 5 minutes. If
it cannot be fetched they keep the last rules fetched successfully, or the
built-in list if there are none, and the server still enforces everything. The sensor menu's **Never record this site** adds the
host to a local list in the sensor for immediate effect; make it permanent by
adding it to **Never record** in Studio. The capture secret cannot change
rules: it can add events and read this policy, nothing more.

Routes (UI token): `GET /api/capture/rules` returns the current rules,
`builtInDenyHosts`, `categories` (`id`, `label`, `hosts`), `appKinds` and
`refusedEvents` (how many stored events the rules refuse now) and `seen`
(stored sites and apps with event counts, top 200). `POST
/api/capture/rules/apply` deletes stored events the current rules refuse and
returns `{ removed }`.

### Candidates

`GET /api/capture/candidates` mines the stored events into candidates, ranked
by `minutesPerDay`: `sequence` (the same 3–8 steps repeated, longest first),
`hotspot` (a page or control used 20+ times a day), `dwell` (long, uniform
time on a page) and `loop` (ping-pong between two sites). Rates are per
observed day. A sequence's runs are counted without overlap, and one routine
is one candidate: the same steps read from another starting step (`A,B,A,B`
and `B,A,B,A`, or `A,B,A` and `B,A,B`) are folded together under one id, with
the ids they had before in `aliases` (a decision stored under one of them
still applies), and the loop between two sites is not reported again when a
sequence already shows that ping-pong. `POST
/api/capture/candidates/:id/dismiss|restore`.

- `POST /api/backlog/from-capture/:id { projectId }` adds a **queued** backlog
  item (`source: "capture"`) and nothing else; no build is queued or started
  (`409` if it is already in the backlog).
- `POST /api/capture/candidates/:id/explain` answers `{ summary, idea, build, ai }`:
  what the pattern is, what could be built for it and which kind of build
  (`userscript`, `desktop-script`, `shortcut` or `none`). With a plain API
  model configured it asks that model (no tools, metered as
  `capture-explain`, only the sanitised pattern is sent); otherwise, or when
  the reply is unusable, built-in rules answer and `ai` is `false`.
- The same response carries `early`: up to 8 patterns that are starting to
  show but are below the candidate thresholds. They are read-only hints and
  cannot be sent to a backlog.
- `POST /api/capture/candidates/:id/live { at? }`, then `…/verify`, compares
  the pattern's rate in the 14 days before go-live with the 28 days after
  (go-live day excluded) and stores a plain-English note. It refuses to score
  with no data on either side.

### Desktop sensor (optional, Windows)

The browser sensor cannot see time spent outside the browser. `POST
/api/capture/desktop-sensor` (UI token; the **Download desktop sensor** button
in the CI Engine view) returns `vault-desktop-sensor.py` with its own capture
secret and the loopback ingest address filled in. It needs Python 3 and
nothing else. Run it with `python vault-desktop-sensor.py`; `--once` sends one
reading and exits; `--autostart on|off` adds or removes a logon task.

What it sends: the name of the program in front, and for how long. By default
the server keeps a coarse bucket (`app:spreadsheet`, `app:mail`, `app:chat`,
`app:editor`, …); when you choose program names it can instead store unknown
program names. It never stores a window title, file name or keystroke; lock screens,
sign-in windows and password managers are dropped, as is anything matching
`capture.denyHosts`. Switching between desktop apps alone is never reported as
a candidate; app time only counts where it joins up with a site you use.

### Recorder on the Command Centre

The Command Centre shows a **Workflow recorder** card (off, waiting for a
sensor, collecting, or how many candidates are waiting) with a button that
opens the CI Engine view. When no sensor has delivered for a day (or ever),
the card says **Nothing received since …** (or **No sensor has sent anything
yet**) before anything else, even with candidates waiting: those then come
from older or imported events. The Pipeline view adds the same as a blocker.
A fresh install sees a four-step checklist in the CI Engine view: turn
capture on, install the sensor in the browser you work in (done once a
sensor has called Studio, not when a copy was downloaded), see the first
events arrive (done when a sensor has delivered; imported events do not
count), add a build project.

**Import** in the CI Engine (and Files) sends a file larger than the 8 MB
request limit in pieces of the same envelope and adds up the results.

### Userscripts

`GET /api/userscripts` lists, and `GET /api/userscripts/<id>.user.js` serves
(UI token; `Cache-Control: no-store`):

- **vault-capture**, bundled (`userscripts/vault-capture.user.js`), served with
  this browser's capture secret (new install, or the same install rotated);
- your own `$VAULT_STUDIO_HOME/userscripts/registry.json`:

  ```json
  [{ "id": "my-helper", "name": "My helper", "description": "…", "file": "my-helper.user.js" }]
  ```

  `file` is relative to `<home>/userscripts/`, or absolute inside a workspace
  root, and must end in `.user.js`; its real path is re-checked on every read;
- scripts **accepted builds** added. Before Accept, the Builds view lists each
  `*.user.js` the build adds with its `@match`, `@connect`, `@grant` and
  `@require`, and whether it will be registered (`GET
  /api/builds/:id/userscripts`). After a human Accept, every `*.user.js` the
  build added or changed is read from the accepted commit and registered
  only if EVERY metadata line passes (indented lines and any number of them
  included):
  - `@match` / `@include` name real hosts: no wildcard or empty host
    (`*://*/*`, `https://*/*`), no `*.` on a bare TLD, a public suffix or a
    shared platform (`*.atlassian.net`, `*.github.io`, `*.vercel.app`,
    `*.netlify.app`, `*.pages.dev`, `*.herokuapp.com`, `*.cloudfront.net`,
    anything under `amazonaws.com`, …; one list, `server/public-suffixes.ts`,
    shared with the capture sanitiser), no bare TLD, no `file:`, no
    regular-expression `@include`;
  - **never Vault Studio itself or the local network**, in `@match`,
    `@include` and `@connect`: no IP literal at all (IPv4 in any form, IPv6),
    which covers `127.0.0.0/8`, `::1`, `0.0.0.0`, `10/8`, `172.16/12`,
    `192.168/16` and `169.254/16`; no `localhost` or `*.localhost`; no
    wildcard-DNS loopback name (`127.0.0.1.nip.io`, `localtest.me`, …); and
    none of this server's own host names (bind host, allowed origins,
    `VAULT_STUDIO_PUBLIC_URL`, `VAULT_STUDIO_EXTRA_ORIGINS`). A script running
    on the Vault Studio page could otherwise use the whole API with your
    sign-in;
  - `@require` / `@resource` only over https from a host it `@match`es;
  - `@updateURL` / `@downloadURL` only `none` or this Vault Studio;
  - no `@connect *`, no `@grant unsafeWindow` or `GM_cookie`;
  - no claim on the sensor's identity: EVERY `@namespace` and `@name` line
    (localised `@name:xx` too), compared after Unicode normalisation with
    invisible characters, all whitespace (NBSP included), case and
    punctuation ignored, may not be `vault-studio.capture` / `Vault Capture`;
  - no placeholder marker (`REPLACE_ME`, `CHANGE_ME`, `PLACEHOLDER`, `TODO:`,
    `FIXME`, "replace with the actual…", "to be calibrated").

  A copy is kept in `<home>/userscripts/auto/` with its sha256. A skipped
  file is logged with the reason.

The bundled sensor is the one every-site script Vault Studio serves. Every
other script is re-checked by the same rules on every list and serve, and a
build script must still match the sha256 taken at Accept; one that fails is
listed with the reason and not served.

**Your own `registry.json` scripts are your responsibility**: you wrote them
or chose them, and Vault Studio cannot judge what they do. The hub still
applies the same checks to them before it serves them, and in particular it
never serves one that targets Vault Studio itself or the local network.
Install anything wider directly in your extension.

`<home>/userscripts/` is guarded: agent file tools and the kiro engine may not
write it, and a build that changes it fails. The server's own writes (only an
Accept that registers scripts) replace the folder from a staging copy whose
fingerprint is recorded first, so they never trip a build and a build's
write is never mistaken for the server's. "Last fetched" times are kept
outside it, in `<home>/userscripts-served.json`. Agent file tools cannot
write `<home>/capture/` either.

#### Sharing userscripts (packs)

To give your scripts to someone else, open **Userscripts** and click
**Export pack**. You get one JSON file
(`vault-studio-userscripts-<date>.pack.json`, also
`GET /api/userscripts/pack`) holding each registry and build script's id,
name, description and full source:

```json
{ "schema": "vault-studio/userscripts", "version": 1, "exportedAt": "…",
  "scripts": [{ "id": "my-helper", "name": "My helper", "description": "…", "source": "// ==UserScript==…" }] }
```

Send the file however you like. The other person clicks **Import pack** and
picks it. They first see a dry run (`POST /api/userscripts/pack/import?dryRun=1`)
listing what would be imported, skipped and warned about; nothing is written
until they click **Import**. Then each script is in their **Your scripts**
list and they click **Install** on it, as usual. Each row's **How to install**
spells out the steps and the sites the script runs on.

What never leaves, and what is checked:

- The bundled **Vault Capture** sensor is never exported or imported. Its
  served copy carries a capture secret, which stays on the machine that
  minted it. A script claiming its id, `@name` or `@namespace` is left out of
  an export and skipped on import.
- A pack holds the script text only: no registry paths, no build ids, no
  config, tokens or keys. Read a script before sending it; anything you
  wrote into the source itself goes with it.
- Limits: at most 50 scripts per pack, 512 KB per script, the whole file
  under 8 MB (an export leaves out, and logs, whatever would push it past
  that), ids of 1–64 lower-case letters, digits and hyphens.
- Each script must have a `==UserScript==` header, an `@name` and an
  `@match` or `@include`, or it is skipped with the reason. One that passes
  but fails the hub's checks above (for example an `@require` from a host it
  does not `@match`) is imported with a warning and listed with the problem;
  it is not served until fixed, the same as one you add by hand. One that
  uses `eval` or `new Function` is imported with a warning to read it first.
- An id already in your scripts is skipped unless you tick **Replace scripts
  with the same id** (`?replace=1`). A script an accepted build added is
  never replaced. Imported scripts are written to `<home>/userscripts/<id>.user.js`
  and `registry.json` in one guarded swap, like an Accept; any other
  `registry.json` entries are kept as written, and a `registry.json` that is
  not a JSON array is never overwritten (`409`).

### Insights

`GET /api/insights?days=30` (1–3650) reads the first user message of each
session under your home: `~/.kiro/sessions/cli/*.jsonl`,
`~/.claude/projects/*/*.jsonl`, `~/.codex/sessions/**/*.jsonl` and
`~/.gemini/tmp/**/*.jsonl` (as limited by `insights.sources`). It returns
counts per source, repeated asks, themes, skill candidates (an ask seen 3+
times, with a SKILL.md draft) and a per-day timeline. Limits: 500 newest files
per source in the window, 64 KB read from the start of each file, 2000
folders, 5 seconds in total; symlinks are not followed, unreadable files are
skipped, nothing is written, and prompt text is never logged. A report is
cached for a minute.

`POST /api/insights/save-skill { name, days? }` stages the candidate as an
evolve **skill proposal** (`201`; `200` if already staged). It becomes a live
skill only when you Accept it under Lessons → Evolve.

## Command Centre, Command Deck and Pipeline (wave 4)

### Projects (build projects)

A build project is one of your git repositories that builds may run on. Add
one under **Command Centre → Projects** or **Builds → Projects** (Add
project), and change or remove it with Edit / Remove on its row. They are
stored in `$VAULT_STUDIO_HOME/builds/projects.json`.

Add asks for a **name** and the repository's **absolute path**; the rest is
optional:

| Field | When left blank |
|---|---|
| id | A slug of the name (`My App` → `my-app`; `-2`, `-3`… when taken). It never changes afterwards. |
| Default branch | Read from git: the branch `origin/HEAD` names (when it exists locally), else the checked-out branch, else the first local branch. |
| Verify command | Detected from the repository's top folder: a real `test` script in `package.json` → `npm test`; a `test:` target in a Makefile → `make test`; `Cargo.toml` → `cargo test`; `go.mod` → `go test ./...`. With none of these you are asked for one. |
| Engine | The default engine. |

Commands are typed one argument per line and sent as an argv array; a shell
command line is refused. The path is checked exactly as for every other
project write (the "Vault Studio itself" template included), with a plain
error for each rule: it must be **absolute**, exist, be the **top level of a
git repository** (`git rev-parse --show-toplevel` is the folder itself, not
a subfolder), lie **inside one of `workspaceRoots`**, and be neither **inside
the Vault Studio data home** nor a folder that holds it. A repository already
registered is refused (409) with the name of its project.

| Route | What it does |
|---|---|
| `GET /api/builds/projects` | The projects. |
| `POST /api/builds/projects {name, repoPath, defaultBranch?, verifyCommand?, engine?}` | Register one (201). A body with an `id` or a `verify` is the full project shape and is saved as given (also validated). |
| `PATCH /api/builds/projects/:id` | Edit `name`, `repoPath`, `baseBranch`, `verify`, `setup` (`null` clears), `verifyTimeoutSec`, `allowedPaths`, `envPassthrough`, `engine` (`null` clears). 409 while a build of it runs, and for `repoPath` / `baseBranch` while one is queued or waiting for review. |
| `DELETE /api/builds/projects/:id` | Remove it and its backlog items. 409 while a build of it is queued, running or waiting for review. The repository, its branches and finished build records stay. |
| `POST /api/backlog/templates/vault-studio/register {repoPath, baseBranch?, engine?}` | The "Vault Studio itself" template (unchanged). |

There is no folder picker yet: the path is typed, and the form flags a
relative path before it is sent.

### Operating picture

`GET /api/command-centre/snapshot` returns `summary` (`errors` = Needs action,
`attention`, `healthy`, `idle`, `domains`) and `domains[]`, each
`{ id, label, tone, status, detail, source, metrics[], actions[] }` with `tone`
one of `ok`, `warn`, `error`, `idle`:

| Card | Reads | Attention / needs action when |
|---|---|---|
| `today` | today's daily note (`vault.root`) and the Morning brief | no note yet, or the brief has not run today / the vault is unreadable |
| `build-loop` | builds and backlog | builds wait for review or failed today / the kill switch is on, or the review queue is full |
| `connectors` | Settings › Tools & connections › Apps | an enabled server is not connected / none connects |
| `automations` | scheduled jobs | a job's last run failed, or the kill switch pauses them |
| `sync` | `git status` of `sync.repos` | changes not committed, commits not pushed or not pulled / a repo cannot be read |

A data-home plugin's `commandCentreDomains()` cards are added after them
(`{ id, title, tone: ok|warn|error|info, summary }`; `info` shows as idle). A
plugin card may not reuse a built-in id; it is dropped and logged. See
`e2e/fixtures/plugins/cc-extra/plugin.mjs`. Card actions only open a view or
run a saved command.

`git status` must never run code the repo supplies, so each repo is checked
first and **refused** (an error line on the Sync card; status is not run) when:

- its git dir, or a linked worktree's common dir, does not resolve (realpath,
  through a `.git` file) inside `workspaceRoots`;
- its local config, include files followed, sets any `filter.*`,
  `core.fsmonitor`, `core.hooksPath`, `core.sshCommand`, `core.gitProxy`,
  `core.askPass`, `core.attributesFile`, `core.worktree`,
  `diff.<x>.textconv` / `.command`, `diff.external`, `merge.<x>.driver`, a
  `protocol.ext.allow` other than `never`, or an `ext::` URL;
- it includes a config file from outside its git dir;
- `.git/info/attributes` or any `.gitattributes` in a folder holding tracked
  files names a filter driver (`filter=…`). Git LFS repos are therefore not
  read.

Status then runs with no hooks, no fsmonitor, no untracked cache,
`--no-optional-locks` (it does not even refresh the index),
`--ignore-submodules=all` (it never enters a submodule), no system or global
git config or global attributes file, a scrubbed environment and a 5 second
limit per git call. Repos are read in parallel; the card waits at most 10
seconds in total and shows any slower repo as timed out.

Agent file tools may not write anything inside a folder (or gitfile) named
`.git` under any workspace root, so a chat cannot plant a filter or hook
there. A bare repository under a different folder name is not covered.

### Saved commands

`<data home>/commands.json` is a list you edit by hand:

```json
[
  { "id": "status", "label": "Repo status", "argv": ["git", "status", "--short"], "cwd": "/path/inside/a/workspace/root" },
  { "id": "tests", "label": "Run tests", "argv": ["npm", "test"], "confirm": true, "timeoutSec": 300 },
  { "id": "sync-task", "argv": ["powershell", "-File", "sync.ps1"], "platforms": ["win32"] }
]
```

| Field | Meaning |
|---|---|
| `id` | Lower case, digits and dashes. A command with id `sync` also appears as **Run sync** on the Sync card. |
| `argv` | The program and its arguments as a list. A shell string (`"command": "..."`) is refused. |
| `label`, `description` | Shown in the list. |
| `cwd` | Working folder (absolute, or relative to the first workspace root). Must resolve inside `workspaceRoots` and outside the data home. Default: the first workspace root. |
| `platforms` | Limit to some OSes (`linux`, `darwin`, `win32`). |
| `confirm` | Ask before every run. |
| `timeoutSec` | 1–600, default 60. |

`GET /api/commands` lists them with `platformBlocked` and `problem`.
`POST /api/commands/:id/run { confirm? }` runs one and returns
`{ ok, exitCode, timedOut, durationMs, output, truncated }` (output is redacted
and capped at 64 KB). The responses: `404` unknown id, `422` an invalid entry,
`409` `platformBlocked` (powershell, cmd, schtasks, `.ps1`/`.cmd`/`.bat`
off Windows, or `platforms` excludes this OS) or already running, `403`
refused by the always-blocked list (in every approval mode, YOLO included),
by the argv guard (`sh -c`, `sudo`, `git push`, recursive deletes outside the
folder) or by the saved-command argv rule (below), `428` needs `confirm`, `400` a working folder outside the workspace
roots. Each run is written to `audit.log` before it starts, as one row with
mode `human` (the click is the approval), and a run whose audit line cannot be
written does not start. The environment is scrubbed (no
tokens, keys or `VAULT_STUDIO_*`).

**The saved-command argv rule.** A saved command may never reach a shell or
inline code, however it is wrapped:

- launchers are unwrapped, recursively, and the shell rule applied to what
  they run: `env` (and its `VAR=val` args), `nice`, `ionice`, `timeout`,
  `nohup`, `xargs`, `stdbuf`, `time`, `command`, `exec`, `chrt`, `taskset`,
  `setsid`, `flock` and a few more. `env -S`, `flock -c`, `watch`, `script`,
  `parallel` and `ssh` take a command string and are refused, as are `sudo`,
  `doas`, `su` and `pkexec`;
- a shell (`sh`, `bash`, `zsh`, …) must be given a script file, never `-c` or
  stdin;
- `find` / `fd` with `-exec`, `-execdir`, `-ok`, `-okdir`, `-x` or `-X` are
  refused;
- interpreters (`python*`, `node`, `deno`, `bun`, `perl`, `ruby`, `php`,
  `lua`, `Rscript`, `osascript`) must be given a script file (or `python -m`
  module), never inline code (`-c`, `-e`, `--eval`, `-p`, `-r`, `-E`, …) or
  stdin; `pwsh` / `powershell` need `-File`; `awk` may not call `system()`,
  pipe to or `getline` from a command; `git -c` / `--config-env` and
  `--upload-pack` / `--exec` are refused.

What a script file or a build tool (`npm test`, `make`) then does is your own
code, as when you run it in a terminal.

`commands.json` and `presets.json` are guarded like plugins: agent file tools
may never write them, and a build that changes either is stopped.

### Preset chips

`<data home>/presets.json`:

```json
[
  { "id": "summarise", "label": "Summarise", "prompt": "Summarise this thread in three bullets." },
  { "id": "review", "label": "Review the diff", "prompt": "Review the last change for bugs.", "agent": "reviewer" }
]
```

A preset without `agent` shows in every pane; one with `agent` only when the
pane's agent matches. A chip only fills the message box. `GET /api/presets?agent=`
returns `{ presets, problems }`.

### Deck: artifacts, runs and Save to vault

The **Deck** button in a pane header opens:

- **Artifacts**: files this session's tools wrote (`GET /api/sessions/:id/artifacts`).
  Only those paths can be opened (`.../artifacts/file?path=`, text, 1 MiB).
- **Runs**: the ledger `<data home>/runs.jsonl`, one row per message sent
  (`GET /api/runs?session=`), with a 200-character redacted preview, provider,
  model, status and artifacts. `POST /api/runs/prune { keep?, olderThanDays? }`
  removes finished runs; the file also compacts itself past 4000 lines.
- **Save to vault**: `POST /api/sessions/:id/export { path?, overwrite? }`
  writes the transcript as markdown inside `vault.root` (default
  `Sessions/<date>-<title>-<id>.md`; a `path` may be relative to `vault.root`
  or absolute inside it, and must end in `.md`). A path outside `vault.root`
  or `workspaceRoots`, a symlinked folder that leads out, or the data home is
  a `400`; an existing file is a `409` unless `overwrite: true`.

### Pipeline

`GET /api/pipeline` returns `capture {enabled, events}`, `mine {candidates, new}`
(the same list as `GET /api/capture/candidates`), `candidates {queued, picked}`
(the backlog's queued items), `decide {picks, last?}`, `build {queued, running,
ready, failed}`, `learn {accepted, rejected, outcomes}`, `stages[]`, `blockers[]`
and `next[]` (the queue in pick order).

`POST /api/pipeline/pick` runs the **pick agent** once with the default
provider and model. It is offered two tools, `list_candidates` and
`record_decision {id, reason}`; any other call is refused (and listed in the
trace as `refused`), as is an id it was not shown. The chosen backlog item gets
`pickedAt` and moves to the top of its project (the next self-build pass takes
it; changing its priority yourself clears the pick). Nothing is built,
accepted or edited. The default provider must be a plain API provider:
`bedrock`, `anthropic`, `openai-compatible` or `mock` (an allowlist; an
agent-CLI provider runs its own tools, so it is refused with a `400`). A pick
has a 60 second deadline across all its turns; the provider is sent an abort
signal and the pick fails with `502`, so a hung provider never blocks the
next pick.
Responses: `200 {decision, item}`, `409` nothing queued /
already picking, `423` kill switch, `502` the model failed or never decided.
Every pick, failed pick and every human Accept/Reject of a build (with whether
the agent had picked it) is a line in `<data home>/pipeline-trace.jsonl`
(`GET /api/pipeline/trace`).

## Sessions, Calendar, Memory and Usage budget (wave 5)

### Sessions

`GET /api/sessions-history/calendar?days=7[&end=YYYY-MM-DD]` (days 1–90,
`end` = the last local day, default today in `timezone`) returns one bucket
per local day with `insideMin` / `outsideMin` (inside or outside `schedule`),
`totals`, minutes per assistant (`bySource`), `hourHeat` (7 weekdays × 24
local hours) and `scan` counts. `GET /api/sessions-history/recent?days=30&limit=50`
(limit ≤ 200) lists the newest sessions with their first prompt as `title`.

The histories are the same ones Insights reads (`insights.sources`). A
session's span runs from the earliest to the latest timestamp in its file; it
is split at every local hour and at the schedule's edges, so a session that
crosses 17:00 or midnight counts on both sides. One session counts at most
10 hours. Reads are bounded: newest 1000 files per assistant, only the first
and last 64 KiB of each (one `O_NOFOLLOW` descriptor), files last written
before the window are not opened, symlinks are skipped, a 5 s budget per scan
(`truncated` / `timedOut` say when a limit stopped it), one scan shared by
concurrent requests for 30 s. Nothing is written and no prompt is logged.

### Calendar

```json
"calendar": { "server": "ms365-outlook", "tool": "list-calendar-events", "startArg": "startDateTime", "endArg": "endDateTime" }
```

`GET /api/calendar/week?start=YYYY-MM-DD` reads the Monday–Sunday week holding
that date: the server calls `calendar.tool` once with `args` plus
`{[startArg]: <ISO start>, [endArg]: <ISO end>}` and returns the days, their
events and the free gaps (15 minutes or longer, inside `schedule`). `404
not-configured` when `calendar` is unset; `503` when the server is not
enabled/connected; `400` when the tool is not a read tool.

- **Read-only.** The tool must pass the same allowlist as the Morning brief's
  mail tool: the server marks it `readOnlyHint: true`, or its name starts with
  list/get/search/read/fetch/find/query and contains no write verb. A create,
  update, delete or respond tool is refused on save (`400`) and again before
  every read, against the connected tool. The denylist still applies.
- **Untrusted text.** Titles, locations, organisers and bodies are
  single-lined (the body keeps line breaks, loses HTML tags) and stripped of
  control and bidi characters, then capped (title 300, body 2000); attendee
  names are not kept, only the count; replies over 2 MiB are refused; event
  ids are our own hashes. Accepted reply shapes: a bare array, or
  `value` / `events` / `items` / `data`; times as ISO strings, Graph
  `{dateTime, timeZone}` or `{date}` (all-day).
- **Meeting brief.** `POST /api/calendar/brief {id}` (an id from a week read)
  drafts a prep brief with the default provider + model; `GET
  /api/calendar/brief?id=` returns a stored one. Only `bedrock`, `anthropic`,
  `openai-compatible` and `mock` providers may read a meeting (an agent CLI
  runs its own tools: `400`). The meeting goes into the prompt inside a
  per-request `<untrusted_meeting_…>` fence; the model is offered **no
  tools**; a tool call it makes is never run and is named in a banner; every
  image is removed from its markdown; **no chat session** is created, so
  nothing can be continued or learned from it. A blocking budget refuses it
  (`402`). Briefs live in `<data home>/meeting-briefs.json` (0600, newest 200,
  guarded against builds and agent tools).

### Calendar Hub

The user guide with every setup step is [CALENDAR-HUB.md](CALENDAR-HUB.md).
`calendarHub` is edited only on the Calendar Hub page (the
`/api/calendar-hub` routes, saved with the config patch writer). `POST
/api/config` always keeps the value in force, and it is not part of the
public config or the Settings → Workspace → Home and notes save, so a stale Settings tab cannot
overwrite it. Defaults:

```json
"calendarHub": {
  "sources": [],
  "hiddenLayers": [],
  "rules": [],
  "notify": { "desktop": true, "browser": true, "slack": false },
  "syncMinutes": 30,
  "window": { "pastDays": 7, "futureDays": 60 },
  "drafts": { "folder": "Drafts", "aheadDays": 2 }
}
```

| Key | Meaning |
| --- | --- |
| `sources` | Up to 20 read-only sources, ids unique. Each has `id` (lower-case letters, digits, dashes, up to 32), `label` (up to 60), `layer` (`work` \| `personal` \| `people` \| `tasks` \| `site`), `enabled` (default `true`) and a `kind`, below. |
| `sources[].kind: "ics"` | `urlRef`: always `secret://calendar-hub/ics/<id>`. The feed address itself lives only in `<data home>/secrets.json`; a hand-edited `url` field is dropped when the config loads. `https:` only (`webcal:` is read as `https:`); no credentials in the address, no IP or `localhost` / `.local` / `.internal` host, at most 2048 characters. |
| `sources[].kind: "mcp"` | `calendar` (optional): `{ server, tool, args?, startArg?, endArg?, dateFormat?, maxEvents? }`, the same shape and read-only check as the top-level `calendar`. Unset: the top-level `calendar` is used. Read 7 days per call, at most 14 days back and 28 ahead. |
| `sources[].kind: "roster"` | `file`: a CSV path inside `vault.root` (default `People/roster.csv`), header `name,birthday,anniversary,consent` (`team` allowed, ignored). Only rows with `consent` yes/y/true/1; only day and month are stored. |
| `sources[].kind: "tasks"` | No extra keys. Reads the Daily brief's tracked list. |
| `sources[].kind: "rhythm"` | `patterns`: up to 20 `{ id, title (≤ 80), kind: shift\|meeting\|review\|peak\|other, start "HH:MM", end "HH:MM" (end ≤ start runs overnight), repeat }`; `repeat` is `{ "type": "weekly", "days": [1-7], "everyWeeks": 1-8, "anchor"?: "YYYY-MM-DD" }` (an anchor is needed for every 2 weeks or more) or `{ "type": "cycle", "on": 1-14, "off": 1-14, "anchor": "YYYY-MM-DD" }`. Days are 1 = Monday … 7 = Sunday, in `timezone`. |
| `hiddenLayers` | Layers hidden on the agenda (the Layers chips). |
| `rules` | Up to 50, ids unique: `{ id, name (≤ 80), enabled (default true), when: { keywords?, organizer?, layers?, kinds?, minAttendees?, maxAttendees? }, importance: high\|normal\|low (default normal), reminders: up to 5 leads, draft? }`. At least one `when` condition. `kinds` are `event`, `birthday`, `anniversary`, `task`, `site`. `draft` is one of `birthday-note`, `anniversary-note`, `meeting-prep`, `weekly-review`, `shift-handover`, `ooo-cover`. |
| `rules[].reminders` | Leads `^\d{1,4}(m\|h\|d\|w)( HH:MM)?$`: `30m`, `2h`, `1d`, `1w`, `1d 09:00`. Limits 1440m, 168h, 60d, 8w; the clock part only with `d` or `w` (N days or weeks before the event's local date, at HH:MM in `timezone`). `0m` is at the start. |
| `notify.desktop` | A desktop notification while Studio runs: Windows PowerShell 5.1 running `scripts/windows/notify-toast.ps1` (text in environment variables), macOS `osascript`, Linux `notify-send`. |
| `notify.browser` | A browser notification from an open Studio tab, once the browser allows it. |
| `notify.slack` | A message to your own Slack DM (`brief.digest.channel`) with the Daily brief's send tool. Turning it on is refused until the Daily brief's self-DM is set up. |
| `syncMinutes` | 5–1440. How often the unattended tick syncs every enabled source. |
| `window.pastDays` / `window.futureDays` | 0–60 / 7–400. The span of stored events. |
| `drafts.folder` | A folder inside `vault.root` (never the data home) for draft files. |
| `drafts.aheadDays` | 0–14. Prepare a rule's draft this many days before the event; `0` turns preparing ahead off (the first reminder still prepares it). |

Behaviour that is not a key:

- **Quiet hours** are every local time outside `schedule.start`–`schedule.end`
  on every day (`schedule.workDays` is ignored for reminders). A reminder due
  in quiet hours fires at the next `schedule.start` if its event has not ended
  (with the default 09:00 start, a `1d 07:00` reminder arrives at 09:00).
- **Kill switch** (`killSwitch: true`): no scheduled sync, no reminders, no
  drafts prepared ahead, no test notification and no new send card. A manual
  sync still reads the sources and reports `remindersPaused: true`.
- **Draft send:** `POST /api/calendar-hub/drafts/:id/send` needs `brief.slack`
  (`400` without it), checks the denylist, and returns `202` with an approval
  id. The send tool runs once, only on a person's Approve on that card; an
  automatic approval never sends.

Files in `<data home>/calendar-hub/` (folder 0700, files 0600, atomic writes;
listed in the build guard and the agent's sensitive paths, so builds and
agent tools cannot read them; an unreadable file is moved aside to
`<name>.unreadable-<time>`):

| File | Holds |
| --- | --- |
| `sources/<sourceId>.json` | One source's last sync (time, mode, `+added ~changed −removed`, error, warnings, the ICS `ETag` / `Last-Modified`), its stored events and, for an ICS feed, the cleaned unexpanded events. Deleted with the source. |
| `reminders.json` | The fired-reminder ledger (kept until the event ends, then newest 1000 for 60 days). |
| `drafts.json` | The draft list: event, template, file (relative to `vault.root`) and the sha256 of what Studio wrote (newest 500). |

### Memory

`<data home>/memory.db` holds notes, facts, preferences and corrections,
searched with SQLite fts5 (bm25; a substring fallback when fts5 is missing).
It uses Node's built-in `node:sqlite` (Node 22.5+); there is no npm SQLite
dependency. On an older Node the Memory routes answer `503` and the `memory`
tool reports that memory is unavailable.

- `GET /api/memory?q=&kind=&pinned=1&limit=&offset=`: search or list, pinned
  first. `q` is at most 200 characters (`400` past it) and becomes up to 16
  quoted word tokens, so quotes, `OR`/`NEAR`, column filters and SQL are just
  words. `limit` ≤ 200.
- `POST /api/memory {text, kind?, tags?, pinned?}` → `201`; `PATCH
  /api/memory/:id {text?, kind?, tags?, pinned?}`; `DELETE /api/memory/:id`.
  Text ≤ 4000 characters, ≤ 12 tags of `[A-Za-z0-9._-]`, at most 5000
  memories (`409` when full).
- The **`memory` tool** (`set` / `get` / `list` / `search`) reads and writes the
  same rows; its notes carry a `name` and `source: "model"`. It cannot change
  a memory you pinned. The old `<data home>/memory/` note files are imported
  once on first open (`source: "import"`).
- **Model-written memory is untrusted.** `get` and `search` return every row
  you did not write inside a per-call `<untrusted_memory_<nonce>>` fence with
  a note that it is data, not instructions (a copy of the fence word inside a
  row is removed). The Memory view tags those rows `model` / `imported`.
- **Writes need you.** A model's `memory set` needs an approval card in every
  approval mode except YOLO, and "approve for session" does not cover it. An
  unattended run cannot write memory at all: automations auto-deny the card,
  and subagents, the Morning brief, the Calendar and builds run with a tool
  context that refuses the write.
- Search tokens with no letter or digit are dropped; a search the database
  cannot run is a `400` ("try plain words") with no SQLite message, and no
  query text is ever logged. A note name that the redactor would change is
  refused.
- Every text, tag and name is **redacted on write and on edit** with the shared
  redactor and the live secret list; deleted text is overwritten
  (`secure_delete`). All SQL is parameterized.
- `memory.db`, `memory.db-journal`, `memory.db-wal`, `memory.db-shm` and `memory/` are guarded:
  agent file tools may not write them, the kiro engine is denied them, and a
  build that changes them fails its tamper check (the server's own writes are
  credited to it). The store refuses to open the database while a journal,
  WAL or `-shm` file it did not leave sits next to it, and will not open a
  file over 64 MiB.

### Usage budget

```json
"budget": { "mode": "block", "monthlyUsd": 25, "warnAtPct": 80, "allowUnpriced": false, "reserveUsd": 0.05, "engineRunUsd": { "claude-code": 1.5 } }
```

Set it in Usage → Monthly budget, or `POST /api/usage/budget` (the same
shape; a field left out keeps its saved value; persisted to `config.json`). `GET /api/usage/budget` returns the
status: `state` is `off`, `ok`, `warn` (at `warnAtPct`), `over` (at 100%) or
`unknown`, with `spentUsd`, `pct`, `unpricedTurns` (model calls with no
price), `inFlight` and `reservedUsd`.

**The usage ledger.** Every model call the server makes goes through one
metering wrapper on the provider: chat, automation runs, the Morning brief
triage, meeting briefs, the optimiser, the Pipeline pick, subagents and the
Strands build engine. Each round appends `{ts, what, model, in, out,
costUsd?}` to `<data home>/usage-ledger.jsonl` (0600; guarded like
`config.json`: agent file tools may not write it and a build that changes it
fails; pruned to the current and previous month past 8 MiB). `costUsd` comes
from `modelPrices` (or a cost the provider reports); absent means unpriced. A
priced call that answers without reporting usage is charged `reserveUsd`
(`estimated: true`). Agent-CLI build engines report no token usage, so each
run on one is charged `engineRunUsd[engine]` when it starts (unpriced when
not set). The spend is the sum of the ledger's `costUsd` for the current
calendar month in `timezone`; session turns are not counted again. A ledger
that cannot be read, has a corrupt line (other than a torn last line) or is
over 32 MiB makes the spend `unknown`.

**The ledger never lowers the spend (wave 5 re-review).** The server keeps,
per zone and month, a monotonic floor: the most it has seen on disk or
appended since it started. After every write it also saves
`<data home>/usage-checkpoint.json` `{v, zone, month, total, unpriced, count,
mac}`, an HMAC-SHA256 signed with a per-install key kept as a secret ref in
`secrets.json`. The month's spend is the largest of the ledger's sum, the
floor and a checkpoint whose signature verifies, so deleting, truncating or
rewriting the ledger (even across a restart, while the checkpoint is there)
cannot lift a blocking budget. When the ledger vanishes, shrinks or changes
inode without the server, holds less than the checkpoint, or the checkpoint's
signature fails, `GET /api/usage/budget` lists an `integrity` warning and
Usage shows it. Both files are guarded like `lessons.json`: a build that
changes them fails, and the change is quarantined and the server's copy
restored.

**Torn and corrupt lines.** A crash mid-append leaves a line with no newline;
the next append writes the newline first, so the fragment never fuses with a
new line. A torn line (a `{…` that never closed) is skipped and counted
(`tornLines`). Any other unreadable line is corrupt and makes the spend
`unknown` (block mode refuses); Usage then offers **Repair the usage ledger**
(`POST /api/usage/ledger/repair`), which drops the corrupt lines only when a
valid checkpoint for the current month is there to hold the spend (`409`
otherwise).

**Size.** Raw rows are capped at 4000 per month; past that, all but the newest
1000 collapse into one summary row per model and local day (`summary: true,
count, unpriced`, sums kept exactly). Months before the previous one are
dropped, and the file is compacted past 2 MiB. A ledger over 32 MiB is
compacted with a chunked read rather than left to grow.

In **block** mode, before any model is called, these are refused with `402
{"error":"budget_blocked","message":…}` (an automation run ends `error` with a
`budget_blocked: …` message): interactive chat, every automation run (prompt
jobs, webhooks, Morning brief, self-build), build queue and start, the prompt
optimiser, the Pipeline pick, subagents and meeting briefs — and the
wrapper asks again **before every model round**, so a long agent loop or a
Strands build stops at the round that would exceed it. It **fails closed**:
the month's spend reaching the budget; the spend plus `reserveUsd` held by
each metered call still in flight reaching it (so parallel calls cannot each
pass); a spend that cannot be worked out; a model with no price; or a build
on an engine with no `engineRunUsd` (the build gate gets the Strands
engine's default model, or the engine id) — each refuses unless
`allowUnpriced` covers it. An agent-CLI engine is charged once per run, so
the budget cannot stop it mid-run. **warn** never refuses. A provider save
(`POST /api/config` without `budget`) never changes it.

### Model prices and import

`modelPrices` is `{ "<model id>": { "inputPerMTok": n, "outputPerMTok": n } }`,
USD per 1,000,000 tokens per side, keyed by the exact model id a session or
ledger line records (cross-region prefixes such as `us.` are part of the id).
Nothing is pre-filled. Edit prices in Settings → Tools & connections →
Advanced → Model prices, or load a file with **Import prices from a file (JSON)** there, which posts
it to `POST /api/usage/prices/import` (token-gated). **Use the built-in price list**
next to it fetches `docs/prices/bedrock-public.json` (public AWS Bedrock list
prices with `asOf` / `source`) from `GET /api/usage/prices/bundled` and posts
it to the same import route. The route accepts:

- the Vault Studio shape `{ "modelPrices": { … } }` (a whole `config.json` works);
- the older dashboard shape `{ "usage": { "prices": { "<id>": { "inputPer1M": n,
  "outputPer1M": n, "currency"?: "USD", "asOf"?, "source"? } } } }` (`asOf` and
  `source` are dropped; a currency other than USD is refused);
- a bare map of either entry form.

The file is all-or-nothing: a negative, non-number or non-finite rate, a bad
id or more than 2000 entries refuses it with `400 {error}` and nothing
changes. Otherwise the entries are merged over the saved prices (an imported
id replaces the saved one), persisted to `config.json` and applied without a
restart; the answer is `{imported, total, shape, prices}`. Prices take effect
for calls from then on: costs already in the ledger are not re-priced.

`GET /api/usage` adds `report.unpricedModels` `{count, ids}`: the models seen
in sessions or the usage ledger that have no price (the first 20 ids, sorted;
`engine:<id>` build engines are priced by `budget.engineRunUsd` and left out).
Usage shows the count with a hint to add prices, and each chat composer shows
**This month $X / $Y** from `GET /api/usage/budget` (read at most once a
minute, and again after a turn finishes; hidden when the budget is off). With
`allowUnpriced`, a blocking budget lets those models run, so the month's
spend shown leaves their cost out.

## Health, Services, CLI panel and Settings (wave 6)

### Health

`GET /api/health/probes` returns `{ generatedAt, elapsedMs, summary: {ok,
warning, error}, probes: [{ id, kind, label, status, detail, fix?, durationMs
}] }`, one row per configured probe in order (an `mcp` or `cli` probe with no
target becomes one row per enabled server / CLI in use). The probe list:

```json
"health": { "probes": [
  { "kind": "provider" },
  { "kind": "provider", "id": "backup", "label": "Backup model", "provider": "local-llm" },
  { "kind": "mcp", "server": "my-mail" },
  { "kind": "cli", "cli": "codex" },
  { "kind": "vault" },
  { "kind": "disk", "path": "/data/projects", "warnBelowPct": 15, "errorBelowPct": 5 }
] }
```

| Kind | What it reads | Optional fields |
|---|---|---|
| `provider` | The provider's model list (the same call as *Check it works*). | `provider` (unset = the default provider) |
| `mcp` | The MCP manager's connection state; it never connects. | `server` (unset = every enabled server) |
| `cli` | The CLI's install and sign-in check. | `cli` (unset = every CLI a provider or build engine uses) |
| `vault` | `vault.root` is set, inside `workspaceRoots` and readable; counts the dated notes; looks for today's. | — |
| `disk` | Free space (statfs) on the disk holding `path`. | `path` (unset = the data home; else inside `workspaceRoots`), `warnBelowPct` (10), `errorBelowPct` (5) |

Every probe also takes `id` (lower case, digits, dashes) and `label`. Any other
field, and any other kind, is refused (400): no probe can run a command, fetch
a URL or dial a host. Each probe has a 5 s limit; concurrent requests share one
run and a run under 2 s old (same config) is served again. A detail is one
redacted line of at most 300 characters. `fix.command`, when present, comes
from fixed templates (e.g. `aws sts get-caller-identity --profile <profile>`,
`du -sh <folder>`, or a CLI's own login command), with config values quoted
for a POSIX shell. The view copies it to your clipboard; nothing runs it.
Edit the list in **Health → Edit probes** (checked with the same schema before
it is sent) or in `config.json`.

After the configured probes every report ends with one built-in row,
**Shell isolation** (`kind: "shell"`, not configurable): `ok` when bubblewrap
(`bwrap`) is installed, a `warning` "Commands are not boxed in. On Windows this is normal. Keep Ask before changes on."
when it is not (see *What the shell tool can still read*). It reads the cached
detection only.

### Services

`$VAULT_STUDIO_HOME/services.json` lists your local apps. Add, edit and
remove them in **Services** (Add service, and Edit / Remove on each tile), or
edit the file by hand. Agent file tools may not write it, and a build that
changes it is stopped; the server writes it only from the Services editor.
**Security:** the editor is an API, so the token (or a paired device) can
start any non-shell program from inside a workspace root through it — treat
the token as command execution, like saved commands.

```json
[
  { "id": "notes-app", "label": "Notes app", "port": 3000, "path": "/",
    "argv": ["npm", "run", "dev"], "cwd": "notes-app", "confirm": false, "startTimeoutSec": 30 },
  { "id": "docs", "label": "Docs preview", "port": 8000, "scheme": "http" }
]
```

| Field | Meaning |
|---|---|
| `id` | Lower case, digits and dashes (it appears in a URL). |
| `port` | 1–65535, probed on **127.0.0.1** only. There is no `host` field; an entry with one is invalid. |
| `scheme`, `path` | The Open link, always built as `<scheme>://127.0.0.1:<port><path>`. `path` starts with one `/`. |
| `argv` | Optional launcher: an argv list, never a shell string (`"command": "…"` makes the entry invalid). |
| `cwd` | Folder for the launcher, inside a workspace root and outside the data home (default: the first root). |
| `platforms`, `confirm`, `startTimeoutSec` | As for saved commands; `startTimeoutSec` is how long the view waits for the port (default 20). |

`GET /api/services` lists the tiles (at most 50; the file at most 256 KB, a
regular file, not a symlink). `POST /api/services/:id/start {confirm?}`
passes, in order, the always-blocked list (every mode, YOLO included), the
argv guard, the saved-command argv rule and the CLI panel's extra argv checks
(env, git, command options; see [CLI panel](#cli-panel)) (403), the
Windows-only check
(409), the cwd rule (400) and the confirm (428); it is refused (409) while the
port is already in use. The Start click is written to `audit.log` (mode
`human`) before the launch; if that write fails nothing starts. The process
gets the scrubbed env and its own process group, which stays tracked (stopped
at shutdown, reachable by Stop) after the launcher exits for as long as
anything in it runs. `POST /api/services/:id/stop`
signals only a launch this server started (409 otherwise). `GET
/api/services/:id/log` returns that launch's last 64 KB of output, redacted;
when the tail was trimmed its first (possibly cut) line is dropped, and while
the launch runs an unfinished last line is held back. It is kept in memory only.

#### Editing services (S3)

| Route | What it does |
|---|---|
| `GET /api/services/:id/entry` | The entry as saved, with its `argv` redacted (422 for an invalid entry). |
| `POST /api/services` | Add an entry (201; 409 when the id exists or the file holds 50). |
| `PUT /api/services/:id` | Replace an entry. The id cannot change (remove and add again). |
| `DELETE /api/services/:id` | Remove it (every entry with that id; 409 while it runs from here). |

Before anything is written an entry passes the same checks as Start: the
strict schema above, the launcher as an **argv array** (a string, a `command`
field, or one array item holding a whole command line such as
`["npm run dev"]` is refused, 400), the cwd rule (inside a workspace root,
outside the data home, 400) and the argv refusal layers (400). In the form a
command is typed **one argument per line**; the browser never splits it on
spaces. An argument sent back exactly as it was shown (redacted) keeps its
stored value, so editing a label never wipes a token in an argv.

The write is atomic (a private `0600` temp file renamed into place) and is
made through the server-write log, so a build running at the same time is
not stopped for it; any other change still trips the build tamper guard.
Each Save / Remove is written to `audit.log` (`service-edit`, mode `human`)
first; if that fails, nothing changes. A file that cannot be read or parsed
is never overwritten (409: fix it by hand), its shape (a bare array or
`{ "services": [...] }` with other keys) is kept, and entries the editor did
not touch, invalid ones included, stay as they were. Stopping is by process
group (Stop); there is no separate stop command.

### CLI panel

`POST /api/cli/run {argv, cwd?, timeoutSec?}` answers with an NDJSON stream:
`{type:"start", runId, argv, cwd, shell}`, then `{type:"out", stream, text}`
and `{type:"notice", text}` lines, then `{type:"end", runId, code, signal,
timedOut, truncated, durationMs}`. Refusals are JSON: 400 (a bad body), 403
(`{denied, reason}`), 409 (another run is in progress), 500 (the audit line
could not be written; nothing ran).

```json
"cliPanel": { "allowShell": false, "timeoutSec": 60, "maxOutputKb": 256, "programs": [] }
```

- An argv passes the same three checks as a saved command, and then (for
  the CLI panel and the service launcher) five more, each applied to every
  program a launcher chain runs (`timeout 5 env PORT=1 git status` is judged
  as `timeout`, `env` and `git`):
  - `programs`, when set, must list every program in the chain;
  - `env` may set only plain settings (`PORT`, `HOST`, `NODE_ENV`, `CI`,
    `TZ`, `LANG`, `LC_*`, `NO_COLOR`, `DEBUG`, …); `GIT_CONFIG_*`, `LD_*`,
    `NODE_OPTIONS`, `PATH`, `PAGER` and the like are refused;
  - git: no `-C` / `--git-dir` / `--work-tree` / `--exec-path` (use the folder
    field), an allowlist of subcommands without their command options
    (`rebase --exec`, `bisect run`, `submodule foreach`, `grep -O`, …), and
    the repo found from the folder must pass the Sync card's repo rules (git
    dir inside the workspace roots; no filter, fsmonitor, hooksPath,
    `sshCommand`, `textconv`, `ext::` or outside include; no `filter=` in its
    attributes) **and** keep to an allowlist of plain repo config keys
    (`core.*` basics, `user.*` incl. `signingkey`, `commit.gpgsign`,
    `gpg.format`, `remote.<n>.url/fetch/gh-resolved`, `branch.<n>.*` incl.
    `vscode-merge-base`, `http.*` except any `proxy*` key and `extraheader`,
    …; an `alias`, `core.pager`, `core.editor`, `credential.helper` or
    `submodule.<n>.update` is refused). This allowlist applies only to git
    you run here; the Command Centre's Sync card keeps the four repo rules.
    Your global git config is read as usual;
  - options that take a command string are refused for **every** argv run
    (saved commands too; wave 6 review): `npm exec`/`npx`/`--script-shell`,
    `pnpm`/`yarn dlx`, `make --eval`, a `$(…)` argument or `SHELL=` /
    `.SHELLFLAGS=` / `MAKEFLAGS=`, `tar --to-command`/`--checkpoint-action`/`-I`,
    `rsync -e`, `scp`/`sftp -o`/`-S`/`-F`, `sqlite3 -cmd` or a dot-command,
    `zip -TT`, `tcpdump -z`, `git --exec-path`; editors (`vim`, `ex`, `view`,
    `ed`, `emacs`), pagers (`less`, `more`, `man`), debuggers and `expect` are
    refused outright;
  - **sed** must be given `--sandbox` (GNU sed then refuses `e`, `w` and `r`
    itself), and no script may use the `e` command or an `s///e` flag;
  - **awk** (`awk`, `gawk`, `mawk`, `nawk`, busybox): every program source is
    judged, the positional one and each `-e`/`--source`, and the files of
    `-f`/`--file`, `-E`/`--exec` and `-i`/`--include`, which must be inside a
    workspace root. A source may not call `system()`, use a `|` pipe or
    `getline`, redirect `print` to a file, or `@load`/`@include`; `-l`/`--load`
    and `-W` are refused. A script file is judged when the run is checked;
  - every shell (`sh`, `bash`, `zsh`, `fish`, `ksh`, `csh`, `tcsh`, `dash`,
    busybox applets): `-c` in any cluster, `--command` in any form and
    `--init-command` / `-C` are refused;
  - a shell or interpreter handed inline code as a plain argument of any
    program (`docker run img sh -c …`) is refused.
  Every run gets the scrubbed env plus `GIT_CONFIG_COUNT` settings that turn
  hooks, fsmonitor and `ext::` off for any git it starts.
  There is no shell: `|`, `;`, `&&`, `>` and `$( )` are passed to the program
  as plain arguments (the view says so). A script file or build tool (`npm
  test`, `make`) runs your own code, as it would in a terminal; these checks
  do not judge what such a file does.
- **Shell strings** (`{shell: "…"}`) are refused (403) unless `allowShell` is
  on and `programs` is empty. Then the always-blocked list judges the string,
  and the answer is `428 {approval: {id, command, cwd, expiresAt}}`; nothing
  runs. Only `POST /api/cli/run {approval: id}` runs it, with the string the
  server stored. The approval is single use, lasts two minutes, is spent if
  sent with anything else, and is re-checked against `allowShell` when used.
  It is created only by this route: no approval mode, YOLO grant or "approve
  for session" grants it. Audited with mode `human-shell`. A shell string is
  judged only by the always-blocked list (a shell can do anything the argv
  checks refuse), which is why each one needs your own approval of its exact
  text; the folder is re-checked when it runs.
- Usage budget: a run whose launcher chain starts an agent CLI (`claude`,
  `kiro-cli`, `agy`, `codex`, or a configured `binaryPath`), and a shell
  string that names one, makes model calls the server cannot meter. It is
  gated and charged like a CLI build engine run: `budget.engineRunUsd[<engine
  id>]` per run, and under a **blocking** budget it is refused (`402
  budget_blocked`) when the month is spent or no price is set (unless
  `allowUnpriced`). Service launchers follow the same rule. No other program
  is gated, because nothing else here calls a model.
- Bounds: one run at a time; `timeoutSec` (a request may only shorten it)
  kills the whole process group; `maxOutputKb` caps what is streamed; closing
  the page or pressing Stop kills the run. Output is redacted line by line,
  so a secret split across two writes is still caught; a line with no
  newline is sent on a sliding window that always holds back its last 4 KB
  and cuts only where no secret straddles the cut. The env is scrubbed; `cwd` must be inside a
  workspace root and outside the data home.
- `GET /api/cli/runs` lists the last 10 runs (memory only). `POST
  /api/cli/save {runId, path?}` writes the server's own transcript of a run as
  markdown into `vault.root` (default `CLI/<date>-<hhmmss>-<program>.md`),
  under the same rules as a session export (`.md`, realpath inside the vault
  and the workspace roots, never the data home). It never replaces a file
  (409). The request cannot supply the text.

### Settings → Workspace → Home and notes

Settings → Workspace → Home and notes now covers every wave 1–6 Home field: your name and timezone
(with a live greeting preview), work days and hours, the vault, the Morning
brief block in full (mail server, tool, its JSON `args` and `maxMessages`;
Slack server, tool, channel and the `channelArg` / `textArg` names; the brief
file), the calendar and the CLI panel. The draft is checked in the browser
with the same shared validators (`isValidTimeZone`, `ScheduleConfigSchema`,
`BriefConfigSchema`) before `POST /api/config/home`, which checks it again
along with the folder and read-tool rules. `health` and `cliPanel` are kept by
a provider save that does not mention them.

### Voice commands understanding

Voice commands matches what you type or say against the phrases in your command list
first; that path is instant and uses no model. When nothing matches and a
plain API model is configured (`bedrock`, `anthropic`, `openai-compatible`),
it sends the request and the list of command names to that model and asks
which one you meant. The model gets no tools and can only answer with a
command from your list, a short plan of them, a one-line answer, or "none".

- The reply is shown as **AI read that as: …** above the result.
- A command that opens a link, runs on your computer, or has more than one step
  always waits for **Confirm**; nothing runs on a guess.
- With no usable model, or when it times out (20 s), Voice commands falls back to
  the closest commands by shared words and offers them as buttons.
- Each call is metered as `jarvis-assist` and obeys the usage budget.
- Agent CLI providers are never used for this. `jarvis.aiAssist: false`
  turns it off.
- The kill switch does not stop it. Like a chat message, it only runs when
  you ask, and the model gets no tools; the kill switch is for unattended
  work (automations, builds). The same goes for **What does this mean?** on a
  recorder candidate.

`what should I automate` (the `recorder` built-in) reads the recorder's top
candidates aloud; `open recorder` opens the CI Engine view.

### Voice commands backdrop (optional)

Put your own moving or still background in `<data home>/jarvis/` and the HUD
plays it behind the orb: `backdrop.webm`, `backdrop.mp4` or `backdrop.jpg`
(only those three names; anything else in the folder is ignored). The clip
speeds up and brightens while Voice commands is listening, thinking or speaking, and
slows when idle. With "reduce motion" set in the operating system, the still
image is shown instead (or the first frame). `GET /api/assets/jarvis` lists
what is there; nothing ships with the repo, so a fresh install has the plain
HUD.

## Digests, quick capture, catalogue, Matrix theme and navigation (wave 7)

### Digest templates

Automations → **Templates** lists six built-in jobs: the Morning brief (wave 2)
and five digests. `GET /api/automations/templates` returns them and
`POST /api/automations/templates/<id>` creates the job, always **disabled**
(`enabled: false`); review it in the list, change the schedule, then enable
it. A digest job has `kind: "digest"` and a `digest` id that is fixed at
creation (an edit cannot change it).

| Template | `digest` | Default schedule | Mode | Reads | Model |
|---|---|---|---|---|---|
| Daily overview | `daily-overview` | weekdays 08:00 | ask | today's daily note, your chat sessions | none |
| Session index | `session-index` | Fridays 18:00 | ask | your chat sessions | none |
| Email drafts | `email-draft` | weekdays 09:00, 14:00 | trust-reads | mail via `brief.mail` | drafts replies, no tools |
| Slack digest | `slack-digest` | weekdays 16:00 | trust-reads | Slack via `digests.slack` | summary, no tools |
| Task grooming | `task-grooming` | Mondays 09:00 | ask | the last `taskDays` daily notes | none |

A run writes ONE file: `<vault.root>/<digests.folder>/<date>-<digest>.md`
(`session-index.md` for the index). Its first line is
`<!-- vault-studio:digest <id> -->`; a later run replaces only a file that
starts with that line, and errors (leaving the file alone) otherwise. The
run opens no chat session. Its run record holds the counts and the file path
(never mail or Slack text), and Automations shows the file read-only, as plain
text, through `GET /api/automations/runs/:id/output` (only the recorded path,
and only if it resolves inside vault.root).

Rules, the same as every automation:
- **Nothing is sent or posted.** The model gets no tools; a tool call it emits
  is named in a banner and never run. Email drafts are written into the file
  (in a code block, images stripped) for you to copy; the Morning brief's
  Send is the only send path, and it is always a human approval card.
- **Reads are read-only.** The mail tool (`brief.mail.tool`) and the Slack
  tool (`digests.slack.tool`) must pass the read allowlist (the server's
  `readOnlyHint`, or a `list_/get_/search_/read_/fetch_…` name with no write
  verb) when saved AND at run time against the connected server; the server
  must be enabled. The read is decided by the yolo-free automations engine
  under the job's mode, so an `ask` digest cannot read (`denied-tools`).
- **Budget first.** A digest that calls a model asks the usage budget before
  reading anything; a refusal ends the run as an error with no model call.
  Its calls are metered as `digest`.
- Only plain API providers (`bedrock`, `anthropic`, `openai-compatible`,
  `mock`) are given mail or Slack text; with an agent-CLI provider the digest
  is written without the model part and says why.
- Untrusted text (mail, Slack, model output, session titles) is single-lined
  and markdown-escaped in the file; a Slack message's images and `<img>` tags
  are removed. Text from your own daily notes (agenda, tasks) is copied as
  written, redacted.
- The folder must stay inside `vault.root` after every symlink; it is created
  only under a real folder inside the vault, never in the data home.

Task grooming lists, from the last `taskDays` notes: tasks still open today
that were already open on an earlier day ("carried over", with the age), tasks
open on an earlier day that are not in today's note and were not ticked
later, and tasks new today. It writes plain bullets (never `- [ ]`), so a task
view does not count them twice.

### Quick capture and the daily split

`POST /api/notes/quick {text, date?}` appends `- HH:MM — <text>` (the time in
`timezone`) as the last line of the `## Quick Capture` section of the daily
note for `date` (default today). A `## 📝 Quick Capture` heading counts; a
heading inside a code fence does not. With no section the section is added
at the end; with no note the note is created as `# <date>` plus the section.
Home → **Quick capture** uses it.

- `text`: 1–2000 characters after trimming; control and bidi characters are
  removed and newlines collapsed to spaces (one line: it cannot add a heading,
  task or section); secrets are redacted. Unknown body fields are a 400.
- The daily-notes folder must resolve inside `vault.root` (it is created if
  missing, but never through a link that leads out: 403, nothing created),
  and never inside the Vault Studio data home (403).
  The note itself is never written through a symlink (403), even one that
  stays in the vault. A note may not grow past 1 MiB (413). The write is a
  temp file plus a rename.

`POST /api/notes/split {date?}` writes each `##` section of the day's note to
`<dailyDir>/<date>/<slug>.md` (lower-case `[a-z0-9-]`, unique; at most 50) and a
`README.md` index linking them. Each file starts with
`<!-- vault-studio:split <date> -->`; an existing file without that line, a
symlink or a folder of the same name is **skipped** and listed in `skipped`,
never touched. Running it again rewrites its own files byte for byte.
The sha256 of every file it writes is recorded in
`<date>/.vault-studio-split.json`; a marker file whose bytes no longer match
that record (you edited it), or that has no record, is skipped as
`edited, kept`, so your edits are never overwritten. File names are
Windows-safe: a reserved stem (`con`, `prn`, `aux`, `nul`, `com1`–`com9`,
`lpt1`–`lpt9`, any case) gets a `-section` suffix, and trailing dots and
spaces are dropped. A daily-notes or digests folder inside the data home is
refused before anything is created, including through a symlink.

### Catalogue

`GET /api/catalog` lists the bundled `catalog/` entries (`id`, `kind`
`skill`|`steering`, `title`, `description`, `bytes`, `sha256`, `verified`,
`problem?`) and `GET /api/catalog/<id>` returns one entry's text. There is no
write or install route. An entry is served only when its file is a regular
file (not a symlink) inside `catalog/`, at most 64 KiB, whose sha256 matches
`catalog/manifest.json`; otherwise it is listed unverified with the reason and
its text is a 409. Text is stripped of control/bidi characters and redacted,
and Lessons → **Catalogue** shows it as plain text (never markdown) with a
Copy button.

### Matrix theme

`matrix` is a dark theme: black and near-black panels, neutral grey text,
green only on buttons, links and highlights. A dim digital-rain canvas sits
behind the whole app (`z-index: -1`, no pointer events, at most 32% opacity);
text over its brightest pixel keeps 7:1 (unit-tested). Under
`prefers-reduced-motion` (read live) or in a hidden tab it draws one still
frame. Settings → Look & devices → Appearance → **Background animation** switches the rain off
altogether in this browser (localStorage key `vault-studio.matrix-rain`, on
by default); the theme's colours stay.

### Navigation

The menu starts in **Simple view** with six pages: Home, Chat, Projects, Vault
Brain, Connections and Settings. **Show all tools** switches to eight
destinations (Home, Chat, Work, Inbox, Knowledge, Activity, Connections,
Settings) that hold every page; [FEATURES.md](FEATURES.md#the-menu) lists
them. The choice is remembered per browser in `vault-studio.show-all-tools`.
Each page is a link to `?view=<id>` and the address bar follows the page, so
any URL deep-links. The collapse button at the bottom shrinks the
rail to icons (remembered per browser in `vault-studio.nav-collapsed`). At
768 px and below the rail is a drawer behind **Menu**: a modal dialog that
keeps focus inside and returns it to Menu on close. The More menu is gone.

## Files and imports

The **Files** view (Workspace group) browses, previews and uploads files
inside `workspaceRoots`, and imports knowledge. Routes (token-gated `/api`):

| Route | What it does | Cap |
| --- | --- | --- |
| `GET /files/roots` | workspaceRoots by stable id (`id`, `name`, `ok`, `needsRestart`; never the absolute path), the Brain roots, the caps. A root inside a protected folder (below) is `ok:false` with `reason: "inside a protected folder"` | |
| `GET /files/tree?root=&path=` | one folder level, dirs first; `.git`, `node_modules` and links leading out are hidden | 2000 entries |
| `GET /files/read?root=&path=` | text preview; a file with a NUL byte is `{binary:true}` | first 512 KB |
| `GET /files/raw?root=&path=[&download=1]` | the file's bytes, typed by extension only (png, jpg/jpeg, gif, webp as images; **svg as `text/plain`**, so its script can never run; pdf, txt, md, json, csv; anything else `application/octet-stream` as an attachment), with `X-Content-Type-Options: nosniff` and a sandboxing `Content-Security-Policy`; `download=1` makes any type an attachment. Same guard as `read` | 25 MB |
| `POST /files/upload?root=&path=&name=[&overwrite=1]` | raw body (any type but JSON), atomic write; 409 when the name exists; `overwrite=1` keeps the replaced file's mode | 25 MB |
| `POST /files/mkdir {root, path, name}` | one folder in an existing folder | |
| `DELETE /files?root=&path=` | one regular file; folders and links are never deleted | |
| `POST /files/import-knowledge?target=brain\|memory&name=[&replace=1]` | a .md/.txt body: `brain` writes `<brain root>/Imported/imports/<name>` (`?root=` picks another Brain root, `?project=` another folder) and rescans; `memory` splits at headings and paragraphs into `fact` notes tagged `import`, the file name and `import-<first 8 hex of the file's sha256>` (source `import`). The same file again answers `{notes:0, skipped:true}`; `replace=1` deletes the earlier import's notes first — only an earlier import of the byte-identical file (matched on the `import-<sha8>` tag), so an edited file imports alongside the old notes rather than replacing them | 256 KB, 500 notes |
| `POST /capture/import` | a Vault Studio capture export or the older `ci_events` envelope (below) | 8 MB JSON, 100,000 events |
| `GET /capture/export` | the stored capture events, newest first under 7 MB so the file always imports back, `{schema:"vault-studio/capture", version:1, exportedAt, truncated?, events}`; `truncated:true` means older events were left out of this export | 7 MB of events |

A memory import is not atomic: if it stops at note k (the memory store is
full or cannot be written), the k notes already added stay and the error
answer carries `notes: k`. Import the same file again with `replace=1` to
redo it from the start. `replace=1` finds the earlier import by the file's
bytes, not its name: after you edit a file, its import is new, and the
notes of the old version stay until you delete them in Memory.

Confinement: `root` is a stable id (the first 12 hex of the sha256 of the
root's real path), never a path or an index, so adding or removing a root
never points an open Files tab at another root. A root added in Settings →
Folders is active at once (the tools' sandbox is swapped live, see
[Folders](#folders)). A root written into config.json by hand while the
server runs is listed with `needsRestart` and refused (409) until it is
saved once in Settings → Workspace → Folders or the server restarts. `path`
must be relative with no `..` (400). Every path then goes through the
shared fs-guard (`resolveInside` / `ensureDirInside`, realpath on both
sides), so a symlink that leads out of the root is refused (403), and
through the tools' `Sandbox.confineWrite`, so the data home's guarded files,
the capture store and anything inside `.git` are refused (403) even when a
root contains them. Everything hidden under your home folder — any entry
whose first name below the home starts with `.`, such as `~/.bashrc`,
`~/.profile`, `~/.zshrc`, `~/.gitconfig`, `~/.config/**` and `~/.local/**`
— is refused (403) on every route (tree, read, upload, new folder, delete,
Brain import) and never listed, matched on the path as given and on the
real path it leads to, so a root that contains your home folder cannot be
used to change a shell start-up file or a systemd user unit. The credential
and settings folders kiro is denied (`~/.ssh`, `~/.aws`, `~/.gnupg`,
`~/.kiro`, kiro-cli's login store, `~/.config/gh`, and the data home's
guarded files, which may sit outside your home) are refused the same way. A
workspace root that itself lies inside one of these folders is listed as
not usable ("inside a protected folder"). A name is one segment
(no `/ \ ..` or control characters, at most 200 UTF-8 bytes). The raw body parsers are mounted on the two upload routes only,
after sign-in; the app-wide 8 MB JSON limit is unchanged. Each project's
`imports/` folder is indexed by the Brain (same per-file and total budgets).

Capture import: the old envelope `{schema_version:1, kind:"ci_events",
events:[{ts, tool_id, page_type, action_type, control_id, dwell_ms,
session_id, user_hash}]}` is mapped to `tool, route, action, control,
dwellMs, session` (action_type other than pageview, click, form_submit or
page_hide is dropped; `user_hash` is never kept; a session id that is not
`s_<base36>` becomes a short hash of itself). In the old envelope `ts` may be
epoch milliseconds (a number) or an ISO-8601 string (`2026-09-01`,
`2026-09-01T08:15:00Z`, optional seconds and fraction, a `Z` or `±hh:mm` /
`±hhmm` offset, uppercase `T` and `Z` only; no offset is read as UTC), converted to epoch ms; any other `ts` is
dropped as invalid. A Studio export's `ts` is always epoch ms. Every event then passes the
same sanitiser as the live ingest, events seen before (same ts, tool,
route, action and session) are dropped, `capture.retentionDays` applies, and
an import is trimmed to the room left under the 200,000 stored-event cap.
The answer is `{shape, accepted, dropped:{invalid, denied, duplicate, stale,
overCap}}`. The CI Engine view has Import and Export buttons for the same
routes. Importing does not need capture to be on.

Preview: an image is fetched from `/files/raw` with the sign-in cookie and
shown through an object URL (the app's CSP allows `img-src blob:`); a `.md`
file is rendered through the same markdown sanitiser as chat (raw HTML
escaped, unsafe links dropped, images never loaded); other text is shown as
text; any other binary file shows "No preview" and a Download button.

## Artifacts

The **Artifacts** view (Workspace group, after Files; no Alt shortcut, all
ten are taken) lists every file a run made, newest first, with filter chips
for the three kinds. Images show as a thumbnail grid, everything else as a
list; a click opens the same preview as Files, and **Open in Files** jumps to
the file when it lies in a workspace root.

| Kind | Where it is read from |
| --- | --- |
| `chat` | the runs ledger (`runs.jsonl`): the paths a chat run's file tools reported writing (successful writes only), one row per session and path |
| `build` | `git diff --name-only <baseSha>..<headSha>` in the project repo, cached per build; the file is read from the build's worktree while it exists, else from the repo once the build was merged. A rejected build's files live only on its branch `vs-build/<id>` and are listed as missing |
| `cli` | `<data home>/artifacts.jsonl`, one row per CLI panel **Save** (path, run id, program; no output), 0600, redacted, compacted to the newest 2000 rows, closed to agent file tools |

`GET /api/artifacts?since=&kind=&limit=` answers `{artifacts, truncated}`
(`since` is epoch ms or an ISO date, `kind` is `chat`, `build` and/or `cli`
comma-separated, at most 1000 rows). Each row carries `id, kind,
sessionId|buildId, runId?, title?, path, root, rootName, size, mtime, at,
mime, previewable, missing, raw?`. `path` is relative to `root` (a workspace
root id, as in Files) — never absolute; a file outside every usable root is
named by its file name only and cannot be opened. A file that is gone is
`missing:true` with no `raw` link. A build file whose worktree is outside
the workspace roots streams through `GET /api/artifacts/raw?id=`, which
serves only an id the list produced, through the worktree's real path (a
link out is 403, `.git` is never served), with the `/files/raw` headers.

Not listed: files an agent CLI or a shell command changed without a Vault
Studio file tool, chat writes from before the runs ledger existed or pruned
from it, a build's uncommitted changes, CLI runs that were never saved, and
session exports (they are in the vault; open them in Files).

## Retention and data

**Settings → Workspace → Advanced → Retention** sets two numbers, saved through
`POST /api/config/home`:

- `retention.sessionsDays` — chat sessions whose last activity (the later of
  the session file's last write and its metadata update) is older than this
  are deleted. `0` (the default) keeps every session, as before. Pinned
  sessions are never deleted, and an unreadable session file is left alone.
  The sweep runs when the server starts and then once a day, reading the
  live setting each time; it logs a count, never a title. Deletion is
  permanent (no undo), and the Usage view's history shrinks with it,
  because `GET /api/usage` counts from the kept sessions; the budget ledger
  is not affected. Settings asks for confirmation when this goes from `0`
  to a number of days.
- `capture.retentionDays` — the CI Engine's own event retention (1–365).

Long-term memory, lessons and the usage ledger do not expire; delete memory
and lessons in their own views.

**Settings → Workspace → Advanced → Data & privacy** shows the data home (`GET /api/server-info`
returns it with your home directory written as `~`) and where each export and
import lives: Files (upload, Import knowledge), Userscripts (Export / Import
pack), Lessons (Export / Import), CI Engine (Export / Import events) and
Settings → Tools & connections → Advanced → AI services and prices (Import prices).

**Automation time zone.** Cron schedules fire in the **server's** local time
zone. The job form's "next 3 runs" preview is drawn in your browser's zone,
so under it the form names the server's zone (from `GET /api/server-info`)
and warns when the two differ. There is no per-job zone.

**Chat memory commands.** In the composer, `/remember <text>` saves a note,
`/correct <text>` a correction and `/pin <text>` a pinned note to Memory
(`POST /api/memory`, redacted and limited like any memory). The text is not
sent to the model. Search and delete stay in the Memory view.

## Plugins (data home)

Panel plugins can be installed without touching the repo:
`$VAULT_STUDIO_HOME/plugins/<id>/plugin.mjs`, loaded at startup. A working
example is `e2e/fixtures/plugins/hello/plugin.mjs`.

```js
export default {
  id: "hello",                 // optional; must equal the folder name
  title: "Hello Panel",
  mount(router) {              // routes under /api/plugins/hello/*
    router.get("/data", (_req, res) => res.json({ greeting: "Hello" }));
  },
  panel() { return "<!doctype html>…"; },   // shown in the Panels view
  commandCentreDomains() {                  // GET /api/command-centre/domains
    return [{ id: "hello", title: "Hello", tone: "ok", summary: "Loaded." }];
  },
  // Wave 9 (both optional): list it under Apps in the navigation rail and
  // on Home, with a one-line status for its Home card.
  nav: { section: "Apps", icon: "Gauge", order: 10 },
  summary() {                               // GET /api/plugins/hello/summary
    return { state: "ok", headline: "All good", detail: "Optional tooltip." };
  },
};
```

- Apps (wave 9): `nav.section` must be `"Apps"`; `icon` is a Phosphor icon
  name (a plain identifier; names outside the bundled set, and a missing
  one, show a generic app icon); `order` sorts the group (lower first, then
  by title). Only a plugin with a `panel()` shows as an App: clicking it in
  the rail or on its Home card opens the panel full-page at
  `?view=panels&app=<id>`. `summary()` returns `{ state, headline, detail? }`
  with `state` one of `ok`, `warn`, `off`, `error`; it is called when Home
  loads, capped at 3 s, and a throw, a timeout or a malformed value shows as
  `error` ("Status unavailable"). A bad `nav` or a `summary` that is not a
  function is a `plugin rejected` line.
- The loader only loads `plugins/<id>/plugin.mjs` where `<id>` is lower-case
  letters, digits and dashes, the folder and file are **real** (not symlinks)
  and the file's real path is inside `plugins/`. A symlinked `plugins/` folder
  loads nothing. Each refusal is logged as `plugin rejected: <id>: <reason>`
  and does not stop the others. An id that is already taken (the built-in
  `example`) is refused.
- A loaded plugin is **trusted code**: it runs inside the server with your
  permissions. Only install plugins you wrote or have read. The agent's file
  tools can never write `plugins/`, the kiro engine is denied it up front,
  and a CI build that plants or changes anything there fails: the changed
  plugin folder is moved to `quarantine/<build-id>/` and its pre-build copy
  restored, even when the build deleted the whole `plugins/` folder. The
  pre-build copy is kept on disk in `.guard-snapshot/<build-id>/` for the
  length of the build (re-hashed before it is put back, so a tampered copy is
  never installed) and removed when the build ends; if a restore fails, the
  build error says which plugin was NOT restored. Each plugin folder is
  checked in full; one over 20,000 files or
  64 MiB cannot be verified, so builds are refused until it is smaller
  (bundle it into `plugin.mjs`, or move `node_modules` out).
- An entry the server cannot read is skipped with a `plugin rejected` line;
  the others still load.
- A panel is shown in `<iframe sandbox="allow-scripts">` (no
  `allow-same-origin`) and served with a CSP that sandboxes it even when
  opened directly, forbids network access (`connect-src 'none'`) and lets
  only Vault Studio itself frame it (`frame-ancestors 'self'`). It
  cannot read the app, its cookie or storage. To get data it posts
  `{ vsPlugin: 1, type: "fetch", reqId, path, method? }` to its parent; the
  page answers `{ vsPlugin: 1, type: "response", reqId, status, body }` after
  a `GET` (the default) or `POST` to `/api/plugins/<its id><path>` (no `..`,
  never `/panel`). A `POST` sends the message's `body` when it has one (a
  plain JSON object, at most 6 MiB serialised; another value, or a body on a
  `GET`, means the message is not relayed), otherwise `{}`. The body and the
  path's query string (`?a=b`) are both chosen by the panel, so a plugin's
  routes must treat them as untrusted input. The request
  only ever goes to Vault Studio's own origin, so the panel can trigger an
  action its own plugin exposes but never reach any other route or host. The
  page also sends `{ type: "theme", vars }` with the
  current theme colours.
- Private integrations of your own (an installer for your own agent pack, a
  private dashboard) belong in
  `<home>/plugins/<id>/`, never in this repo.

## Environment variable overrides

| Variable | Effect |
|---|---|
| `VAULT_STUDIO_HOME` | Data home directory (default `~/.vault-studio`). |
| `VAULT_STUDIO_PORT` | Port to listen on; overrides config `port` (default `5480`). A whole number 1-65535, else the server refuses to start. The bind host is unchanged (`bindHost`, `127.0.0.1` by default). Read at startup, never written to config.json. |
| `VAULT_STUDIO_EXTRA_ORIGINS` | Comma-separated **exact** browser origins (`http://host[:port]` or `https://host[:port]`, lower case, no path or trailing slash, no wildcard) that the API's Origin check accepts in addition to the server's own address. Default: none. Use it when the browser reaches the server through a forwarded port or a proxy, e.g. `ssh -L 13033:localhost:3033` gives the origin `http://localhost:13033`. An invalid entry makes the server refuse to start, naming the entry. The token is still required on every request. |
| `VAULT_STUDIO_PUBLIC_URL` | The **one exact origin** your phone uses to reach the server (e.g. your HTTPS tunnel, `https://vault.example.com`), validated like an `EXTRA_ORIGINS` entry and required to be `https://` unless its host is `127.0.0.1`, `localhost` or `[::1]` (an invalid or non-loopback `http://` value refuses the start, because the paired phone's sign-in cookie would otherwise travel unencrypted). Phone-pairing links (Settings → **Look & devices → Phone**) are built on it, and it is added to the Origin allowlist so the paired phone's page can call the API. Default: unset — links use the origin of the page that asked for the code, which is fine when the PC already uses the public address but not over `localhost` (the panel warns). Read at startup, never written to config.json. |
| `VAULT_STUDIO_DEV_ORIGINS` | `1` adds the Vite dev server's origins, `http://localhost:5173` and `http://127.0.0.1:5173`, to the Origin allowlist (same as starting the server with `--dev-origins`). Ignored when `NODE_ENV=production`. Default: off. `npm run dev` passes `--dev-origins` for you; see [Developing](#developing). |
| `AWS_REGION` | Default Bedrock region when a provider has none (the JS SDK does not read `AWS_DEFAULT_REGION`). |
| `AWS_PROFILE` | Default AWS profile for the credential chain. |
| `AWS_BEARER_TOKEN_BEDROCK` | Vault Studio does not read this itself. To use a Bedrock API key, paste it in the AWS Bedrock sign-in card. |
| `AWS_ACCESS_KEY_ID` / `AWS_SECRET_ACCESS_KEY` / `AWS_SESSION_TOKEN` | Credentials picked up by the default chain; temporary credentials require all three. Prefer short-lived roles over long-lived keys. |
| `ANTHROPIC_API_KEY` | Anthropic key when no key is configured. |

Nothing personal is stored in the repo — all of the above belong in your shell
environment or your local `$VAULT_STUDIO_HOME`.

### Developing

`npm run dev` starts the API (`tsx watch server/index.ts --dev-origins`) and
the Vite dev server on `http://localhost:5173`. Vite proxies `/api`,
`/login`, `/pair` and `/logout` to the API on `VAULT_STUDIO_PORT` (default
`5480`), so `VAULT_STUDIO_PORT=5490 npm run dev` moves both. The proxy keeps
the browser's Origin, which is why the API is started with `--dev-origins`:
without it every save from :5173 is refused with `403 origin not allowed`.
`--dev-origins` (or `VAULT_STUDIO_DEV_ORIGINS=1`) has no effect when
`NODE_ENV=production`, and a normal `npm start` does not pass it. While it is
on, **anything served on `localhost:5173` / `127.0.0.1:5173` is trusted**: it
counts as same-site for the Strict sign-in cookie and passes the Origin check,
so another app on that port gets full API access. Run only Vite there.

## Signing in

The server's access token lives in `$VAULT_STUDIO_HOME/token` (mode 0600).

- **Login link.** `GET /login?token=<token>` sets the sign-in cookie
  (`vault_token_<port>`, HttpOnly, SameSite=Strict, `Max-Age` of
  `auth.cookieDays` days — 30 by default, none when it is 0 — plus `Secure` when the request was
  HTTPS: a TLS connection, or `X-Forwarded-Proto: https` from a loopback proxy
  such as the tunnel; plain-http loopback stays non-Secure so
  `http://localhost:<port>` keeps working). A browser is then redirected to
  `/`; scripts and other non-browser callers (anything that does not prefer
  `text/html`) still get JSON `{ "ok": true }`, or `401` for a bad token.
  - The cookie name carries the server's port, so two instances on one machine
    (say 5480 and 5481) no longer sign each other out. The pre-S5 name
    `vault_token` is still accepted for one release, so an existing sign-in
    keeps working. A request is accepted when any credential it carries (this
    port's cookie, the old cookie, the header or the query) is valid.
- **Sign-in page.** Opening `/login` with no (or a wrong) token in a browser
  shows a small page with a *paste your token* box. The form posts the token in
  the request body (`POST /login`), so it never lands in the URL, history or
  logs. The post is accepted only from one of the server's allowed origins
  (`Origin`, else `Referer`); anything else is refused with `403` (CSRF).
- **Log in my phone.** On a signed-in computer open Settings (or press
  Ctrl/⌘-K and type *phone*) and choose **Log in my phone**. A QR code appears
  with a two-minute countdown and a **Show a new code** button; scan it with the
  phone's camera and tap the link. The phone opens `/pair?code=…`, which signs
  it in and redirects to `/`.
  - **Each phone gets its own sign-in, not your token.** Spending a code gives
    that phone a fresh random device token of its own. The server keeps only a
    keyed digest of it (HMAC-SHA256 with the master token) in
    `$VAULT_STUDIO_HOME/devices.json` (0600), with a name taken from the
    phone's browser, the user agent, and when it was paired and last used.
    Settings → **Look & devices → Phone** → *Phones signed in* lists them; **Sign this phone out**
    ends one at once (its next request is a 401). `GET /api/auth/devices` and
    `DELETE /api/auth/devices/<id>` are the same thing over the API. Changing
    the master token (edit `token`, restart) revokes every paired phone.
  - The QR holds a **one-time pairing code**, never the token: 128 random bits,
    usable **once**, for **120 seconds**, at most **5** live at a time (a sixth
    replaces the oldest). Codes are kept in server memory only — never logged
    or written to disk — and a restart drops them all.
  - A used, expired or unknown code shows *"This code has expired - make a new
    one on your PC"* (deliberately without saying why). More than 10 failed
    `/pair` attempts a minute from one address are refused for the rest of
    that minute.
  - A prefetch, prerender or link preview of the pairing link (`Sec-Purpose`,
    `Purpose` or `X-Moz` naming `prefetch`/`prerender`, or a `HEAD`) gets a
    neutral "open this link normally" page: it never spends the code, sets no
    cookie and does not count as a failed attempt.
  - The link is built on `VAULT_STUDIO_PUBLIC_URL` when set, else on the
    address the computer is using. If that is a `localhost`/loopback address
    the panel warns that a phone cannot reach it — set
    `VAULT_STUDIO_PUBLIC_URL` to your tunnel's origin and restart.
  - Creating a code needs the **master token** (`POST /api/pair`, same token
    and Origin checks as every API call); a paired phone gets `403`, so it
    cannot mint itself a spare sign-in. A phone may revoke only itself
    (`DELETE /api/auth/devices/<its id>`, or Log out); revoking another
    device needs the master token.
  - **Lost a phone?** Revoke it **and** rotate the master token: a phone with
    chat access can read the token through the agent's shell tool (see *What
    the shell tool can still read* below). Stop the server, delete
    `$VAULT_STUDIO_HOME/token`, start again (a new token is made and every
    paired phone is dropped), then pair your phones again.
- **Log out.** The menu's footer has **Log out**. It calls `POST /logout`, which expires this port's sign-in
  cookie and the old `vault_token` one and, when the browser is a paired phone,
  revokes that phone. Signing a computer out never changes the master token.
  `GET /logout` does the same for a plain link (and the dev server's proxy);
  a cross-site page cannot use it to revoke anything, because the Strict
  cookie is not sent on a cross-site request. A `POST` from a foreign origin
  is refused (`403`).
- **What agent tools can read.** The file tools (`read_file`, `list_dir`,
  `glob`, `grep`, the writers) and the shell's working folder are confined to
  `workspaceRoots`, and inside a root they refuse the same paths the Files view
  does: `~/.ssh`, `~/.aws`, `~/.gnupg`, `~/.kiro`, kiro-cli's login folder,
  `~/.config/gh`, the data home's guarded files (`config.json`,
  `secrets.json`, `token`, `devices.json`, …) and every entry directly under
  your home whose name starts with `.` (`~/.bashrc`, `~/.config/…`). They are
  not listed, searched or opened, also through a symlink. One exception: a
  root you configured *inside* such a folder (say `~/.config/myproject`)
  works normally inside that root. The **shell** tool runs with a cleaned
  environment: `PATH`, `LANG`, `LC_*`, `TERM`, `TZ` and temp-dir names
  are kept; every `AWS_*`, `GITHUB_*` and secret-looking name (token, key,
  secret, password, credential, …) and every `VAULT_STUDIO_*` name are dropped,
  and `CI=1` is set. `HOME` (and `XDG_CONFIG_HOME` / `XDG_CACHE_HOME`) points
  at an empty scratch folder under your temp dir, removed when the command
  ends, so `cat ~/.aws/credentials` finds nothing.
- **What the shell tool can still read.** The deny list above covers the
  file tools and the shell's *working folder*, not what a shell command opens.
  **Without `bwrap`, a shell command runs as your user: it can read any file
  you can, the server's environment through `/proc` (`/proc/<server
  pid>/environ`, with any AWS or API keys the server was started with), and
  the instance metadata service; install bubblewrap to contain it.** That
  includes the login token (`<data home>/token`) and `~/.aws` by full path;
  the cleaned environment and scratch `HOME` above only stop the easy
  `~`-relative reads. Health shows this as the **Shell isolation** row
  (a warning), Settings shows it under the default approval mode, and each
  shell card carries an **unconfined** badge.
  When `bwrap` (bubblewrap) is installed, a shell command runs inside it: the
  filesystem is read-only except your workspace roots and the scratch folder;
  the credential folders above, the whole data home, `~/.docker`, `~/.kube`,
  `~/.config/gcloud`, `~/.azure`, `~/.npmrc`, `~/.netrc` and
  `~/.git-credentials` are hidden; and the command gets its own process
  namespace, so `/proc` shows only its own processes. Even with `bwrap`, the
  network stays on (so the instance metadata service still answers on a cloud
  machine) and any other file your account can read outside those is
  readable. Only the `yolo` approval mode runs a shell command without asking
  you first; `ask`, `trust-reads` and `trust` show an approval card for it,
  unless you approved the shell tool "for session".

## Bring your own AWS account (Bedrock)

Vault Studio ships with **no** AWS account, region, profile, or model baked in.
To use Bedrock with your own account:

1. Open the **AWS Bedrock sign-in** card (setup step 2, or **Settings → Your
   AI**) and pick one way to sign in: **Sign in with AWS** (needs the AWS
   CLI), **Paste access keys**, or **Paste a Bedrock API key**. With none of
   these, the AWS SDK's usual chain is used: a shared `~/.aws/credentials` /
   `~/.aws/config` profile, an SSO profile, environment variables, or an
   instance/container role.
2. Set your **region**. In the provider's full editor (Settings → Tools &
   connections → Advanced) you can also set a **profile** name, an
   **assume-role ARN** for cross-account access and a **custom endpoint**.
3. Press **Check it works** to list models, then tick a default model. This
   does not send a prompt. A real chat is a separate check and may cost money.

Follow [the connection guide](CONNECTIONS.md) for sign-in steps, what an AWS
account needs, and the difference between an AI tool's subscription and an API
account.

Make sure your IAM principal is allowed to call `bedrock:ListFoundationModels`,
`bedrock:ListInferenceProfiles`, and `bedrock:InvokeModelWithResponseStream` (via
Converse) for the models you intend to use. No AWS credentials are needed to run
the tests — they use the built-in Demo AI (provider type `mock`).

## Agents

Agent JSON specs live in `$VAULT_STUDIO_HOME/agents/*.json`. If present,
`~/.kiro/agents/*.json` are imported read-only (best effort). A spec:

```json
{
  "name": "coder",
  "description": "A coding agent.",
  "systemPrompt": "You are a careful software engineer.",
  "provider": "bedrock",
  "model": "",
  "tools": ["read_file", "write_file", "edit_file", "shell"],
  "mcpServers": [],
  "approvalMode": "ask"
}
```

`tools` empty/omitted means all built-ins. Edit agents in Settings → Assistant → Agents.

## MCP servers

MCP servers give agents extra tools (mail, calendars, GitHub, your cloud
account). Every tool a server offers is named `mcp__<server>__<tool>`. There
are five steps, all in **Settings → Tools & connections → Apps**; nothing runs until step 3.

### 1. Connect: a preset, a custom server, or an import

- **Preset.** Pick one and fill in your own details: Microsoft 365 / Outlook
  (read-only, or a full-access card that can send and change mail, calendar
  and contacts), Google Drive / Docs / Sheets, Google (Gmail, Calendar,
  Drive, Docs and Sheets on one card; it starts read-only and its Read-only
  field set to `false` lets it send and change), your AWS account, Slack
  (`@zencoderai/slack-mcp-server`, your own Slack app's bot token and team id)
  or GitHub (GitHub's hosted server at `https://api.githubcopilot.com/mcp/`;
  you paste a personal access token, sent as `Authorization: Bearer <token>`).
  Local presets run a pinned version, shown on the card. A preset marked
  **deprecated** still works but is archived upstream; its card says what
  replaces it.
- **Custom.** *Local program (stdio)*: a command (a program name or an
  absolute path, never a shell), arguments one per line, environment
  variables. *Remote (streamable HTTP)*: an `http(s)://` URL plus headers.
- **Import.** *Import from Kiro* reads `~/.kiro/settings/mcp.json`,
  `<root>/.kiro/settings/mcp.json` for each workspace root, and the `*.json`
  agent files directly in `~/.kiro/agents` (a name in a settings file keeps
  that definition and gains a "used by N agents" count; a name only agents
  list is offered once, with the definition most of them use); *Import from
  Claude Code* reads the top-level `mcpServers` of `~/.claude.json` (servers
  saved per project in that file are not imported). No other file is read.
  You get a checklist first (`POST /api/mcp/import?source=kiro|claude` with
  `dryRun: true`, the default): each server's launch line (your home folder
  shown as `~`), the **names** of its values, notes, an *Already added*
  badge, and why an entry cannot be imported (a shell as the command, or a
  command, argument or URL that carries a secret: add that one by hand and
  put the value in a variable or header). *Add the ticked apps* imports the ticked
  ones, switched off. A `~/` program is expanded to your home folder.
  `stdio` entries keep `command`, `args` and `env`; `http` and `sse` entries
  keep `url` and `headers` (an SSE-only server may not connect, because the
  app speaks streamable HTTP). `${VAR}` references are stored as typed, not
  expanded: edit them to the real values.

Every env and header value, typed or imported, goes to the 0600
`$VAULT_STUDIO_HOME/secrets.json` as a `secret://` reference; the API only
ever shows value names. Arguments are stored in plain text, so the import
warns when an argument looks like a secret. URLs are stored in plain text
too: a query string that looks like it holds a secret is removed, a URL with
a user name or password (`https://user:pass@host/…`) is not imported at all
(the preview gives the reason), and a URL whose path has a key-looking part
(20 or more letters, digits, `_` or `-`) is imported with a warning. Send such
values as a header instead. A new, preset or imported server
always starts **disabled**. A preset cannot be enabled while a required field
is empty.

### 2. Test

**Test** starts (or dials) the server, lists its tools and closes it, within
15 seconds. It registers nothing.

### 3. Enable

**Enabled** connects the server and registers its tools. Enabled servers
reconnect when Vault Studio starts. A server that runs an archived package
(`@modelcontextprotocol/server-github`, `@modelcontextprotocol/server-slack`)
is flagged deprecated; `@modelcontextprotocol/server-gdrive` is refused.

### 4. Make it available to an agent

Enabled is not the same as usable. An agent sees a server's tools only when
its **MCP servers** list (agent editor) names the server id, or is `["*"]`.
When you enable a server that the default agent (`general`) does not use yet,
the row offers **Make available to the default agent**, ticked by default:
it adds the id to that agent's list by saving `agents/general.json` in your
data home (a saved agent overrides the built-in of the same name, so it
survives a restart). Each row says **Used by:** and which agents, and warns
**Enabled but no agent uses it** with a one-click fix. For any other agent,
add the id in the agent editor.

### 5. Which engines see it

| Engine | Gets the app's MCP servers? |
|---|---|
| Bedrock, Anthropic and OpenAI chat (in-process) | Yes: the agent's allowed servers' tools, through the approval engine. |
| Claude Code (CLI) chat | Yes: a 0600 temp `--mcp-config` with only the agent's allowed servers. Builds get only servers marked *Offer to CI builds*. |
| Kiro, Antigravity and Codex CLIs | No. They use their own MCP configuration, or yours with *use my own agents & plugins* (own-config mode, see [Agent CLIs](#agent-clis-chat-builds-and-use-my-own-agents--plugins-w1-b)). |

Automations, the Morning brief and the Calendar call a named server's tool
directly; that server must be enabled.

### Legacy `mcp.json`

`$VAULT_STUDIO_HOME/mcp.json` in the common `mcpServers` format still loads
at start into the same tool registry:

```json
{ "mcpServers": { "echo": { "command": "node", "args": ["./echo-server.mjs"] } } }
```

Those servers are not shown in Settings → Tools & connections → Apps and are not passed to CLIs;
their values are plain text in that file. Prefer Settings → Tools & connections → Apps (or import).
