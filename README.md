# Vault Studio

![Vault Studio](docs/brand/vault-studio-logo.png)

An open-source, self-hosted **agent workbench**: a Bedrock-first, provider-pluggable
chat with agents, built-in tools, multiple windows (tabs + split panes), a prompt
optimiser, and a timed **YOLO** auto-approve mode. It runs entirely on your own
machine and binds to loopback by default.

![Connections workbench](docs/screenshots/connections-desktop.png)

New here? Follow the [30-day guide](docs/30-DAY-GUIDE.md), one small job a day. What is planned next is in the [30-day roadmap](docs/ROADMAP-30-DAYS.md).

## Local preview

Start with [START-HERE.md](START-HERE.md). The separate read-only launcher lets you
inspect Home and Connections without loading your accounts or personal files.
Full-app startup and uploads are explicit opt-ins, with the audit limits retained.

## Start here: connect, work, review

Open **Connections** in the left navigation for Claude Code, Kiro CLI,
Antigravity CLI, Codex CLI, AWS/Bedrock and reviewed context imports. Sign in
with the official CLI on the same host and user as Studio, then enable it. No
provider is configured on a fresh install; installation and saved settings never
count as verified model access.

- [Account and connection setup](docs/CONNECTIONS.md)
- [Integration and security audit](docs/AUDIT-2026-10-12.md)

**Current release limit:** this is not a drop-in KiroCrew gateway or an ECC
runtime. Crew sessions/approvals are not connected. Importing a skill does not
install ECC hooks, rules or plugins. CLI-internal tools use their own permissions,
not Studio approval cards. Read the audit before enabling tools or own-config mode.

**Native Windows is not release-ready:** UI/browser checks work, but built-in
shell execution still expects `/bin/sh`; filesystem modes, symlinks and process
isolation are not portable. Prefer a separately reviewed Linux environment
(including WSL for local evaluation). OS-level shell/build isolation requires
Linux with bubblewrap; a folder allowlist alone is not process isolation. No live
provider login or inference was verified in this audit.

- **Providers:** Amazon Bedrock (default), Anthropic, and any OpenAI-compatible
  endpoint (OpenAI, Ollama, LM Studio, vLLM). A deterministic `mock` provider
  powers the tests.
- **Agents:** JSON specs with a system prompt, tool allowlist, and default
  approval mode. Three example agents ship built in; create your own in the
  Settings → Agent editor.
- **Tools:** read/write/edit files, list/glob/grep, a cwd-scoped shell, web
  fetch, a todo list, a note store, and `spawn_subagent`, plus any MCP stdio
  servers you configure. File tools are confined to your configured workspace
  roots.
- **Approvals:** `ask`, `trust-reads`, `trust`, and timed `yolo` — with a
  denylist that always blocks catastrophic commands even in YOLO.

- **Home:** a landing view with a greeting (your `displayName`, in your
  `timezone`), live ring stats (sessions today, builds to review, the next
  automation, active lessons) and today's note from your notes vault. Every
  view carries a one-line intro you can dismiss.
- **Plugins:** private panels live in your data home
  (`$VAULT_STUDIO_HOME/plugins/<id>/plugin.mjs`), never in the repo, and render
  in a sandboxed frame in the **Panels** view.
- **Morning brief:** an automation template that reads your unread mail through
  your own mail MCP server (read-only), sorts it into Needs action and FYI and
  drafts replies. A draft is sent to Slack only after you approve its own card —
  in every mode, YOLO included.
- **Inbox:** a Home card with today's follow-ups (email, Slack, tasks) from your
  daily note and the Morning brief, with filter chips, dismiss and undo.
- **Email drafts and sending:** Inbox → Messages reads your mail through your own
  mail server (Settings → MCP), lets you write a draft, and can send it through
  that server's send tool. Sending is off until you set the tool, and each
  message goes only after you approve its own card. Nothing is sent
  automatically.
- **Inbox set up:** Inbox → Set up makes a small notes vault and schedules the
  Daily brief, one click per step. Mail, calendar and Slack are added in
  Settings → MCP and chosen in Settings → Home. See
  [docs/INBOX-SETUP.md](docs/INBOX-SETUP.md).
- **Vault Brain:** a map of your projects (built from each project's STATE.md,
  FEATURES.md, BACKLOG.md and journal/) with tag connections and full-text
  search.
- **CI Engine (learning from you):** an opt-in browser sensor (the bundled
  *Vault Capture* userscript) records which pages and known buttons you use —
  route patterns only, never page content — and the CI Engine mines them into
  candidates (repeated steps, hotspots, slow pages, tool switching) ranked by
  minutes a day. A candidate can be sent to a build backlog; it never builds
  anything on its own. Each candidate has a **What does this mean?** button
  that explains it and what could be built, and an optional Windows desktop
  sensor adds which kind of app is in front, or program names if you choose
  (never window titles). A **What gets recorded** card lets you choose which
  sites and desktop apps are recorded (all but the ones you block, or only the
  ones you list), block whole categories with a click, and delete what was
  already recorded; banking, payment, sign-in, password-manager, government
  and health sites are always skipped. The recorder has its own card on the Command Centre. After a fix goes live, a
  before/after check writes a plain-English time-saved note. The build list/diff viewer is the **Builds**
  view.
- **Userscripts:** one place to install the capture sensor, your own scripts,
  and any userscript an accepted build made (only when it has real `@match`
  lines and no placeholder markers). Export your scripts as a pack file and
  import someone else's (dry run first; the capture sensor and its secret
  never leave): see [Sharing userscripts](docs/CONFIG.md#sharing-userscripts-packs).
- **Insights:** what you keep asking your AI assistants (Kiro CLI, Claude Code,
  Codex, Gemini), read from their local histories (bounded, read-only), with
  themes and skill candidates you can stage as an evolve proposal for review.
- **Command Centre:** one operating picture at the top — Needs action /
  Attention / Healthy / Domains tiles and domain cards for Today (note +
  brief), the Build Loop, Data Connectors (MCP), Automations and Sync (`git
  status` of the repos you list), plus cards your plugins add — then your
  **saved commands** (`commands.json`, argv only) and the build controls with
  the kill switch below.
- **Command Deck:** preset prompt chips above the composer (`presets.json`), and
  a per-pane **Deck** panel with the files the session's tools wrote, its runs
  (a ledger you can prune) and **Save to vault** (the transcript as a markdown
  note in your notes vault).
- **Pipeline:** the learning loop on one screen (Capture → Mine → Candidates →
  Decide → Build → Learn) with blockers first. **Suggest next build** runs a
  read-only agent that can only list the backlog and record a choice, which
  moves that item to the top; it never starts a build. Your accept or reject of
  the resulting build is recorded as its outcome.
- **Sessions:** how much time you spend with your AI assistants, from the same
  local histories Insights reads: minutes a day inside and outside your work
  hours, a weekday × hour heat map, minutes per assistant and the newest
  sessions.
- **Calendar:** your week and an hour-rail day timeline with free gaps, read
  through a calendar MCP server (read tool only), and a **prep brief** for any
  meeting drafted by a model that gets the meeting as data and no tools.
- **Calendar Hub:** one agenda in layers (Work, Personal, People, Tasks,
  Site) from read-only sources: a calendar MCP server, a Google or other
  secret ICS address (kept in the secret store), a team roster CSV in your
  vault (birthdays and work anniversaries, consent only, day and month only),
  the Daily brief's tasks and your site's shift rhythm. Rules set importance,
  reminders (desktop, browser or your own Slack DM, never in quiet hours) and
  drafts written to your vault; a draft is sent only after you approve a card.
  See [docs/CALENDAR-HUB.md](docs/CALENDAR-HUB.md).
- **Money (optional):** a PIN-locked bank and budget dashboard for Australian
  banks, in Apps → Money with a card on Home. **Excluded by default**: set
  `"apps": { "money": true }` in config.json and restart to install it. Import
  OFX, QIF or CSV exports from any bank or sync Up Bank with a read-only token,
  add manual accounts for net worth, and set budgets; all analysis is worked
  out on this computer. Data is kept in an AES-256-GCM vault opened by your PIN
  plus Windows DPAPI, with a recovery key, and only this computer can use it
  (paired phones get 403). See [docs/MONEY.md](docs/MONEY.md).
- **Memory:** browse, search (full text), pin, edit and delete the long-term
  memory in `<home>/memory.db` — the same store the `memory` tool writes, so
  what the assistant saved is visible and correctable.
- **Usage budget:** a monthly dollar budget on top of the Usage report: *warn*
  shows the share spent, *block* refuses chat, automations, builds and every
  other model call once it is spent.
- **Health:** live, read-only checks of what Vault Studio depends on — your
  provider, MCP servers, agent CLIs, the notes vault and disk space — one card
  each with a fix you can copy (nothing is run for you). The probe list is
  config.
- **Services:** your local companion apps from `services.json`: an online dot
  (a port check on `127.0.0.1`), an Open link, and Start / Stop / Restart / log
  for entries with an argv launcher. Tiles are grouped Running / Available /
  Not available here; an entry limited by `platforms` to another OS says so
  (for example "Windows only") instead of failing. Example files with the
  exact shape: `catalog/services/services.example.json` and
  `catalog/services/commands.example.json` (`quickLaunch: true` puts a saved
  command on the quick-launch dock on Home and the Command Centre).
- **Meeting notes from transcripts** (optional local script): turns transcripts
  you already have from Teams, Zoom or Meet (`.vtt`, `.srt`, `.txt`) into a
  notes file each: who spoke, how long, and the lines that look like actions,
  decisions and questions. It runs on your machine with no model and no
  network, and it does not transcribe recordings; a recording with no
  transcript is listed so you can download one. The script is
  `catalog/services/scripts/meeting-notes.mjs`; the saved command that runs it
  is the `meeting-notes` entry in `commands.example.json`.
- **Desktop apps** (Windows): open Claude desktop, the Antigravity IDE or Google
  Chrome from Work → Desktop apps, in their own window, inside the view, or
  docked over it. Open inside makes the real app window part of the Studio
  window, so it moves and resizes with it; Dock keeps it a separate window over
  the view's pane; Pop out puts it back. Only the computer that runs Studio can
  use it: a paired phone or another device is refused. See
  [docs/DESKTOP-APPS.md](docs/DESKTOP-APPS.md).
- **CLI:** a small terminal for one command at a time. It runs an argv list
  with no shell, streams the output (capped and cleaned of secrets) and can
  save a run into your notes vault. Shell strings are off unless you turn them
  on, and even then each one runs only after you approve that exact text.
- **JARVIS:** the J.A.R.V.I.S command HUD from the desktop agent, in Studio:
  type or say a command (open a view, the time, build status, open a link).
  Open it from the floating orb, **Ctrl+Alt+J** or the JARVIS view. Commands
  come from `<home>/jarvis/actions.json` (same schema as the desktop agent's;
  import yours in Settings → JARVIS) or the generic example set. Voice uses the
  browser's speech service (Chrome, Edge or Safari; typing works everywhere).
  When your words match no phrase and a model is configured, JARVIS asks it
  which of your commands you meant, shows how it read you, and waits for
  Confirm before anything that opens a link or runs on the laptop.
  Honest limits: launching desktop apps and PowerShell commands are Windows
  only. They run only when the JARVIS desktop agent is online on
  `127.0.0.1:8765` of the Studio host; otherwise JARVIS says so and runs
  nothing. Studio never spawns them itself.
- **Settings → Home:** your name and timezone (with a greeting preview), work
  hours, the whole Morning brief block and the CLI panel limits, checked with
  the same validators the server uses before they are saved.
- **Navigation:** a left rail grouped like the old Vault sidebar — Overview
  (Home, Connections, Brief, Calendar, Brain), Workspace (Chat, Command Centre, JARVIS, Pipeline, CI
  Engine, Builds, Userscripts, Panels) and System (Sessions, Insights, Memory,
  Health, Services, CLI, then Automations, Lessons, Usage and Settings). It
  collapses to icons on a narrow desktop and is a drawer behind **Menu** on a
  phone. Every view is a `?view=` link, and Alt+1…0 still switch views.
- **Digest templates:** five more automation templates — Daily overview,
  Session index, Email drafts, Slack digest and Task grooming. Each creates a
  **disabled** job; a run writes one markdown file into your vault
  (`Digests/` by default) and never sends or posts anything.
- **Quick capture:** a Home card that appends one line under `## Quick Capture`
  in today's daily note, and **Split today's note** to mirror each `##` section
  into its own file under `<date>/`.
- **Catalogue:** a small read-only set of generic steering guides and skills
  (Lessons → Catalogue) to read and copy into your own agent setup.
- **Matrix theme:** a dim digital rain behind black panels, with neutral grey
  text and green kept for buttons and links. It is still under
  `prefers-reduced-motion`.

> **Status:** your personal dashboards/panels are not bundled; a documented
> panel-plugin API and data-home plugin loading ship instead. The example panel
> remains a development fixture and is not registered on a fresh install.

## Requirements

- **Node.js 22 or newer** (`engines.node` in `package.json`). Long-term
  memory (the Memory view and the `memory` tool) uses the built-in
  `node:sqlite`, which needs **Node 22.5+**; `npm run doctor` warns on 22.0–22.4.
- A modern browser.
- Optional: the `aws` CLI (only so `npm run doctor` can check a Bedrock
  identity; the server itself uses the AWS SDK) and any agent CLI you want
  to use (Claude Code, Kiro CLI, Antigravity CLI, Codex CLI).

## Install

On Windows, double-clicking `INSTALL.cmd` does the steps below for you.

```bash
git clone https://github.com/wilsoopro/vault-studio.git vault-studio
cd vault-studio
npm ci
npm run build
mkdir -p ~/.vault-studio
cp config.example.json ~/.vault-studio/config.json
npm run doctor
npm start
```

- `npm ci` installs the exact versions in `package-lock.json`.
- `npm run build` typechecks the server and the web client and writes the SPA
  bundle to `dist/`.
- `npm run doctor` checks the install and prints one `PASS` / `WARN` / `FAIL`
  line each for: Node version, `config.json` against the schema, the data
  home is writable, the token (the login URL with the token **masked** to its
  last 4 characters), `dist/`, each provider (Bedrock: an AWS identity via
  `aws sts get-caller-identity`, only if the `aws` CLI is installed;
  Anthropic / OpenAI-compatible: a key is present, never printed), each agent
  CLI listed in `cliTools` (installed, version, signed in), the budget and the
  port. It exits 1 on any `FAIL`. A provider that is not the default only
  warns.
- `npm start` builds again and serves on `127.0.0.1:5480`. It prints the full
  login URL on a terminal (masked when its output goes to a log file, e.g.
  under systemd or pm2; then run `node scripts/gen-token.mjs`); open it once
  to sign in.

### Agent CLIs

Each CLI runs with your own sign-in. In **Settings → Agent CLIs**, each row
shows **Not found**, **Installed, sign-in not checked**, **Sign-in needed** or
**Signed in**, plus a one-line next step. **Sign in** opens the tool's own
sign-in window on Windows, from loopback only. Studio never sees your password
and checks again when its window gets focus. On other hosts, use the CLI's own
commands in your terminal.

The default tool has a **Chat default** chip. On another installed tool that
does not report **Sign-in needed**, **Make default** turns on **Use for chat**,
runs the provider check, then saves it as the default on model `default` only
if that check passes. It also creates the unrestricted `cli` agent if missing.
**Use for builds** and **Use my own agents & plugins** remain separate options:

- **Claude Code**: sign in with `claude` then `/login`. Phone Remote Control
  is not available on Bedrock.
- **Kiro CLI**: `kiro-cli login`; "use my own agents" picks an agent from
  `~/.kiro/agents`.
- **Antigravity CLI** (`agy`) replaced the Gemini CLI, which Studio no longer
  supports as of 2026-12-05. Install it from
  [antigravity.google/docs/cli](https://antigravity.google/docs/cli), run `agy`
  once and sign in with the Google account that holds your Gemini
  subscription. Studio runs it headless (`agy -p … --output-format stream-json`)
  and probes the sign-in with the zero-turn `agy -p /quota`. A build runs under a
  private HOME where agy cannot see `~/.gemini`, so builds need **Use my own
  agents & plugins** on. Written from the
  [official headless documentation](https://antigravity.google/docs/cli/headless);
  not yet verified against a live sign-in.
- **Codex CLI**: `codex login --device-auth`. Phone use needs the Codex
  desktop app.
- **Two accounts for Claude Code or Codex CLI** (2026-11-01): Settings →
  Agent CLIs → the CLI's row → Advanced → **Add a second account**: give it a
  label (`personal`), press **Open sign-in window** (Studio makes `~/.<cli>-<label>` and opens the
  CLI's own sign-in with `CLAUDE_CONFIG_DIR` / `CODEX_HOME`
  pointing at it), sign in, then **Check and add** (Studio probes that folder
  and adds the provider `<cli>-<label>` for the chat picker). The same works by
  hand through a `cli` provider entry's **Config folder** / **Program path**;
  **Test connection** on such an entry probes that folder's sign-in. See
  [docs/CONNECTIONS.md](docs/CONNECTIONS.md#a-work-claude-and-a-personal-claude-side-by-side-2026-11-01).

### Local-only files

Nothing personal ships in the repo. These live in the data home only:

- `~/.vault-studio/config.json` — every setting, including model prices
  (`modelPrices`) and the budget.
- `~/.vault-studio/plugins/<id>/plugin.mjs` — data-home plugins (trusted
  server code).
- `~/.vault-studio/packs/` — a place to keep userscript pack files to import
  or share; the app does not read this folder by itself.

### Sharing

To share with someone, export and send files rather than your data home:
**Userscripts → Export pack** (they use **Import pack**), **Lessons →
Export** (**Import** on their side) and a prices JSON file they load with
**Settings → Providers → Import prices**. **Settings → Data & privacy** lists
each one.

**Sharing safely:** one token = one person. The token is full control of
your Vault Studio (and of whatever its agents can run), so never send it to
anyone. To use Vault Studio on your own phone, **pair the phone** (Settings →
Log in my phone) instead of copying the token: the phone gets its own
sign-in, which you can see and **Revoke** under *Paired devices*. **Log out**
on a phone revokes that phone; on a computer it removes the sign-in cookie.
Only the master token (the computer's login link) can pair a new phone or
revoke a different one; a phone can only revoke itself.

**If you lose a phone,** revoke it **and** rotate the master token: a phone
with chat access can read the master token through the agent's shell tool.
To rotate: stop Vault Studio, delete `<data home>/token`, start it again (a
new token is made and every paired phone is signed out; the login link is
printed in full on a terminal, masked in a log — `node
scripts/gen-token.mjs` prints it), then pair your phones again.

## Configure

All of your settings and data live in a **data home** directory, never in the
repo. It defaults to `~/.vault-studio` and can be moved with the
`VAULT_STUDIO_HOME` environment variable.

```
$VAULT_STUDIO_HOME/
  config.json      # providers, defaults, bind host/port, workspace roots
  token            # auto-generated auth token (chmod 600) on first run
  agents/          # your agent JSON specs
  mcp.json         # MCP stdio servers ("mcpServers" format)
  sessions/        # one JSONL file per chat session
  memory/          # old `memory` tool notes (imported once into memory.db)
  memory.db        # long-term memory (SQLite + fts5, chmod 600), wave 5
  meeting-briefs.json # Calendar meeting prep briefs (chmod 600), wave 5
  calendar-hub/    # Calendar Hub: sources/<id>.json events, reminders.json, drafts.json (chmod 600)
  usage-ledger.jsonl  # one line per metered model call; the budget sums it (chmod 600)
  usage-checkpoint.json # the ledger's signed running total (chmod 600)
  audit.log        # every auto-approved tool call (JSONL)
  automations.json # scheduled jobs, webhooks, and run history
  plugins/<id>/    # optional data-home plugins (plugin.mjs), see docs/CONFIG.md
  intro/           # optional: your own opening video (vault-open.webm / .mp4 + poster .jpg) replaces the built-in one
  services.json    # optional: your local companion apps (port + argv launcher)
  setup.json       # when the setup wizard was finished (chmod 600)
```

Copy the example config to your data home and edit it:

```bash
mkdir -p ~/.vault-studio
cp config.example.json ~/.vault-studio/config.json
```

See [docs/CONFIG.md](docs/CONFIG.md) for every field. The key choices:

- `defaultProvider` — which provider a new session uses.
- `defaultModel` — **optional**. If omitted, the UI lists the models your
  provider reports and asks you to pick one. No model id is ever hardcoded.
- `approvalDefault` — `ask` | `trust-reads` | `trust` | `yolo`.
- `workspaceRoots` — directories the file tools and shell are confined to.
  Edit them in Settings → Folders (applied without a restart).
- `bindHost` / `port` — default `127.0.0.1:5480`.
- `displayName`, `timezone`, `vault.root` (+ `vault.dailyDir`) — optional, all
  unset by default; set them in Settings → Home. `vault.root` must be inside a
  workspace root.
- `brief.mail` / `brief.slack` / `brief.file` and `brain.roots` — optional
  (wave 2), set in Settings → Home; see [docs/CONFIG.md](docs/CONFIG.md).
- `capture` (off by default; turn it on in the CI Engine view) and
  `insights.sources` — wave 3; see [docs/CONFIG.md](docs/CONFIG.md).
- `sync.repos` (empty by default; each inside a workspace root) and the two
  hand-edited data-home files `commands.json` and `presets.json` — wave 4; see
  [docs/CONFIG.md](docs/CONFIG.md).
- `schedule` (work days and hours, Mon–Fri 09:00–17:00 by default) and
  `calendar` (unset by default) in Settings → Home, and `budget` (off by
  default) in Usage → Monthly budget — wave 5; see [docs/CONFIG.md](docs/CONFIG.md).
- `calendarHub` (sources, hidden layers, rules, notification channels, sync
  interval, window and drafts folder; empty by default) — edited only on the
  Calendar Hub page; see [docs/CALENDAR-HUB.md](docs/CALENDAR-HUB.md) and
  [docs/CONFIG.md](docs/CONFIG.md#calendar-hub).
- `health.probes` (provider, MCP, CLI, vault and disk by default; edit in
  Health → Edit probes), `cliPanel` (shell strings off by default) in Settings
  → Home, and the hand-edited data-home file `services.json` — wave 6; see
  [docs/CONFIG.md](docs/CONFIG.md).
- `digests` (folder `Digests` inside the vault, optional Slack read tool, task
  look-back) in Settings → Home — wave 7; see [docs/CONFIG.md](docs/CONFIG.md).
- `retention.sessionsDays` (0 = keep chat sessions forever, the default) in
  Settings → Retention; see [docs/CONFIG.md](docs/CONFIG.md#retention-and-data).

### Providers

Every provider setting is editable in **Settings → Providers** (and in
`config.json`). You can change the default provider and model, and per provider:

- **Bedrock.** Set the **region**, an optional named **profile**, an
  optional cross-account **assume-role ARN**, and an optional custom
  **endpoint**. Credentials come from the AWS SDK's standard chain, so set up AWS
  credentials the usual way (environment variables, a shared credentials/config
  file, or an SSO profile). This pinned SDK build uses signed AWS credentials;
  Bedrock bearer API keys are not supported. Click **Load models** to populate the default-model
  picker from your account's inference profiles and foundation models.
- **Anthropic.** Set an API key (stored at mode 0600 in the data home, never
  shown again; or use `ANTHROPIC_API_KEY`).
- **OpenAI-compatible.** Set `baseURL` (e.g. a local Ollama/LM Studio/vLLM
  server) and, if required, a key.
- **Mock (development only).** A synthetic echo provider remains for isolated tests.
  It is not configured on a fresh install and does not satisfy setup readiness.

Each provider has a **Test connection** button that reports OK (with the model
count) or the exact error. No model id is ever hardcoded: the default model is
whatever you pick from the live list or type as an override; if unset, the
composer prompts you to choose one.

### Bring your own accounts

Vault Studio ships with **no** AWS account, region, profile, or model baked in —
it is meant to be shared and self-hosted. Every provider and CLI uses the login
of the user running the server:

- **Bedrock** — the AWS SDK's default credential chain (env vars, shared
  credentials/config file, SSO, container/instance role); `profile` and
  `roleArn` are optional and unset by default. Region comes from the provider's
  `region` field, else `AWS_REGION`, else your profile's configured region; with
  none of these, set one in Settings. Bearer API keys are not supported by this pinned build.
- **Anthropic** — the key saved in Settings (0600 `secrets.json`), else
  `ANTHROPIC_API_KEY`.
- **OpenAI-compatible** — your `baseURL` plus the key saved in Settings (a
  placeholder key is sent if blank). `OPENAI_API_KEY` is not read.
- **Agent CLIs** (Claude Code, Kiro CLI, Antigravity CLI, Codex CLI): found on
  your `PATH` (or the binary path you set in Settings) and run with their own
  sign-in. Studio can open the tool's own sign-in window on Windows, from
  loopback only; it never sees your password. Status is probed with
  `claude auth status`, `kiro-cli whoami`, `agy -p /quota` and
  `codex login status`. For a private HOME, the login pointers are
  `CLAUDE_CONFIG_DIR` (default `~/.claude`), `CODEX_HOME` (`~/.codex`) and
  `XDG_DATA_HOME` (`~/.local/share`) for Kiro. Antigravity has no config-folder
  pointer; builds need **Use my own agents & plugins** to find its cached
  sign-in under `~/.gemini`.

To run Bedrock against your own account, set up AWS credentials, then open
**Settings → Providers → bedrock**, fill in your region (and optionally a
profile, assume-role ARN, or endpoint), **Load models**, pick a default,
**Save**, and **Test connection**. See
[docs/CONFIG.md](docs/CONFIG.md#bring-your-own-aws-account-bedrock) for the full
walkthrough, the IAM actions required, and the environment-variable overrides
(`VAULT_STUDIO_HOME`, `AWS_REGION`, `AWS_PROFILE`, …).

### First run

On the first sign-in a **setup wizard** opens over the app and walks you
through four steps, with no config.json edit:

1. **Choose your AI**: cards for Claude Code, Kiro CLI, Antigravity CLI and
   Codex CLI, in that order. Each shows a state chip and, when installed, a
   **Sign in** button that opens the tool's own sign-in window on Windows,
   from loopback only. Studio never sees your password and checks again when
   you return. Under the cards, **Or use an API provider** offers AWS Bedrock,
   Anthropic and Local Ollama, with **Test connection**.
2. **Cost**: **Load bundled prices** and set a monthly budget (warn or block).
3. **Folders**: pick the folders Studio may read and write, plus an optional
   notes vault.
4. **Done**: review the summary and press **Open chat**.

For a picked CLI, **Save and continue** turns on **Use for chat**, runs the
provider's install and sign-in check, and only if that check passes saves the
CLI as the default provider with model `default`. It creates the unrestricted
agent named `cli` if missing. There is no separate Agent CLIs step. A check
that cannot confirm sign-in reports that limitation; it does not prove a model
request will work.

Every step can be skipped, and **Finish later** closes the wizard for this
browser tab. Finishing writes
`~/.vault-studio/setup.json`, so it does not open again; run it again from
**Settings → Run setup again**. Until it is finished, `npm run doctor` prints
`Setup: incomplete (run the wizard at <url>)`. The steps below are the same
setup done by hand.

A fresh install has **no configured provider**. No synthetic conversations, sample
activity or example panels are loaded. The mock adapter remains only for explicit
development configurations and test fixtures.

1. Open **Connections**, complete the provider's official login on the Studio
   host, and configure a real CLI or API provider. See [the setup guide](docs/CONNECTIONS.md).
2. Run `npm run doctor` for configuration diagnostics. An identity or key-presence
   check is not a successful model request. Native Windows execution remains on hold.
3. In Providers, **Test connection** lists models; it does not perform inference.
   Select a real model and send a non-sensitive prompt only after reviewing billing
   and permissions. A CLI subscription is separate from a direct API account.
4. Set the usage budget and load prices. The bundled price file is
   `docs/prices/bedrock-public.json`, the public AWS Bedrock list prices as of
   the `asOf` date in the file. Prices change; check them against the AWS
   pricing page, and add your own for other providers. Without prices, Usage
   shows tokens only.
5. **Set a monthly budget**: the link in the composer and in Usage opens the
   budget form (Off by default). *Warn* only shows the meter; *Block* refuses
   metered calls once the month is spent. Dismissing the link hides it in this
   browser.

With no provider configured at all, the app still starts: Settings shows a
setup prompt, a banner offers to open it, and the chat explains that no
provider is configured instead of crashing.

### Give Studio a folder

Studio only reads and writes inside its workspace roots. To give it one:

1. Open **Settings → Folders** and press **Add folder**.
2. Walk to the folder in the picker (it starts in your home folder) and press
   **Use this folder**. It is saved and active at once, no restart.
3. In **Settings → Home**, press **Pick** next to the vault folder (and the
   Vault Brain folders) to choose folders inside it, then **Save**.

Your home folder itself, the whole disk and credential folders (`.ssh`,
`.aws`, ...) cannot be added; pick a folder inside your home. See
[docs/CONFIG.md](docs/CONFIG.md#folders).

## Run

```bash
npm run start        # builds, then serves the API + SPA on 127.0.0.1:5480
# or, after a build:
npm run start:api
```

On start the server prints a URL that includes your token:

```
http://127.0.0.1:5480/login?token=<token>
```

Open it once in your browser to sign in (the token is stored as a cookie). The
token lives in `$VAULT_STUDIO_HOME/token` (mode 600). Opening `/login` without a
token shows a sign-in page where you can paste it instead.

To sign in a **phone**, open Settings → **Log in my phone** on a signed-in
computer and scan the QR code (a one-time, two-minute code — never the token).
Set `VAULT_STUDIO_PUBLIC_URL` to the address your phone uses (e.g. an HTTPS
tunnel); see [docs/CONFIG.md](docs/CONFIG.md#signing-in).

### Reaching it from a laptop

The server binds to loopback and refuses a non-loopback bind unless you set
`allowRemote: true`. The recommended way to use it from another machine is an
SSH tunnel — no remote exposure required:

```bash
ssh -L 5480:localhost:5480 <your-dev-host>
```

Then browse to `http://127.0.0.1:5480/login?token=<token>` on your laptop.

## Security

- Binds to `127.0.0.1` by default; a non-loopback bind is refused unless
  `allowRemote: true` (and logs a warning).
- Every API and SSE request requires the token (cookie, `x-vault-token` header,
  or a `token` query param for SSE). An Origin allowlist pins requests to the
  server's own origin; there is no wildcard CORS.
- File tools and the shell are confined to `workspaceRoots` (symlink-escape
  safe). Inside a root they still refuse credential folders (`~/.ssh`,
  `~/.aws`, `~/.gnupg`, `~/.kiro`, `~/.config/gh`), the data home's guarded
  files and dot entries directly under your home, and the shell runs with a
  cleaned environment (no `AWS_*`, `GITHUB_*` or secret-looking variables)
  and a throwaway `HOME`. Those rules cover the shell's working folder, not
  the files a command opens: with `bwrap` installed the credential folders and
  the data home are hidden from it; **without `bwrap`, a shell command can
  read any file your account can, the login token included**, and the `trust`
  / `yolo` approval modes run it without asking.
  File tools never write inside a `.git` folder (or gitfile) under a
  workspace root, so git's own config, hooks and attributes stay out of an
  agent's reach. In **every** approval mode a denylist blocks catastrophic commands
  (`rm -rf /` or `~`, `mkfs`, `dd` to a device, shutdown/reboot, `curl | sh`,
  force pushes, writes to the token file). Every auto-approved call is audited.
- **The token can start programs.** Saved commands, the CLI panel and the
  Services editor (`services.json` is API-writable since S3) let anyone holding
  the token (or a paired device) start any non-shell program from inside a
  workspace root, within the checks below. Treat the token as arbitrary
  command execution as your user.
- Data-home plugins load only from real (non-symlinked) files inside
  `$VAULT_STUDIO_HOME/plugins/`; they run as trusted server code, so install
  only plugins you trust. Their panels run in a sandboxed iframe with no
  same-origin access and no network. The notes reader and intro assets refuse
  anything that resolves outside `vault.root` / `intro/`.
- A tool whose name looks like it sends (after lower-casing and removing
  separators, the tool part contains `send`, `post`, `reply`, `forward`,
  `notify`, `publish`, `createmessage`, `addmessage` and similar, or it is the
  configured Slack target) always needs a human approval card **in Vault
  Studio's own approval engine**: in every mode, under YOLO, and even after
  "Approve for session". Automations auto-deny it. This is a name match: a
  sending tool with an unrecognised name is not caught, and tools an
  **agent-CLI provider** (Claude Code, Kiro CLI, Antigravity CLI, Codex CLI)
  runs itself never reach this engine. They follow that CLI's own permission mode.
- The Morning brief's own *Send* is different: it never auto-runs in any mode,
  because only a human approving its card triggers the call. An approval must
  be exactly `approve`, `approve-session` or `deny` (anything else is a 400).
- The Morning brief treats mail as untrusted data: it is fenced in the prompt,
  the model is offered no tools, a tool call it makes is never run, and only
  plain API providers (never an agent CLI) are given mail. It reads mail only
  with an allow-listed read tool (judged from the server's own
  `readOnlyHint` and tool name, which are not verified, so connect only mail
  servers you trust). Its run session holds no mail text and
  cannot be continued. Rendered markdown never loads images, and the app's
  HTML carries `img-src 'self' data: blob:`. Vault Brain reads only inside
  `workspaceRoots` (realpath-checked, size- and count-capped, async) and
  writes nothing.
- Capture is **off** until you turn it on, and the sensor asks for its own
  consent in the browser. The ingest (`POST /api/capture/events`) does not take
  the UI token: each sensor download carries its own capture secret, stored
  only as a salted hash, checked in constant time, rate-limited and limited to
  256 KB a request. It can only add events and read the recording rules (read-only). No CORS grant is sent. The server
  strips ids, emails, numbers and query strings from every route again on
  arrival, and names too: the path after a profile prefix or `@handle`, a code
  host's owner/repo, any segment outside a generic word list (`{slug}`), and
  tenant subdomains (`acme-corp.slack.com` → `slack.com`). It drops sensitive
  hosts and deletes events after `retentionDays`. Consent is given only by a
  real click.
- A mined candidate only ever becomes a queued backlog item, with its steps
  fenced as untrusted data; "Save as skill" in
  Insights only stages an evolve proposal you must Accept. Insights reads
  assistant histories read-only, within file, byte and time limits, and never
  logs prompt text. Userscripts are served only to the signed-in user; the
  bundled sensor is the only every-site script. A build's userscripts are
  listed with their `@match`/`@connect`/`@grant` before Accept, registered
  only with narrow `@match` hosts and no remote code or foreign update URL,
  re-checked on every serve, and `<home>/userscripts/` is guarded against
  builds. No script the hub serves may run on or `@connect` to Vault Studio
  itself, `localhost`, a private network or any IP address — your own
  `registry.json` scripts included, which are otherwise your responsibility.
- Saved commands are argv lists run without a shell. Every run first passes
  the same always-blocked list as the shell tool (so a command that names the
  data home, force-pushes or wipes `/` is refused in every mode, YOLO
  included), then the argv guard builds use (no `sh -c`, `sudo`, `git push`),
  then a saved-command rule that unwraps launchers (`env`, `nice`, `timeout`,
  `xargs`, …) and refuses a shell, `find -exec` or inline interpreter code
  (`python -c`, `node -e`, …) behind them, plus every interpreter-capable
  tool's command options (`sed` without `--sandbox` or with `e`, an `awk`
  source with `system()`, a pipe or `getline`, `make SHELL=`, `tar
  --to-command`, editors, pagers, …), and is audited once before it
  starts. Windows-only entries are disabled on other
  systems. `commands.json` and `presets.json` can be edited only by you: agent
  file tools may not write them, and a build that changes them is stopped.
- Session export writes only `.md` files inside `vault.root` (realpath-checked,
  never the data home) and never replaces a note unless you choose *Replace*.
  The artifacts panel opens only files this session's own tools wrote.
- The Pipeline's pick agent is offered two tools (list the queue, record a
  choice); the server refuses and logs any other call, refuses ids it did not
  list, treats backlog text as untrusted data, and never builds, accepts or
  edits anything. It runs only on an allow-listed plain API provider (never an
  agent CLI, which would run its own tools), with a 60 s deadline.
- The sync card reads `git status` only of the repos you configured, and
  refuses (shows as an error) any repo whose git dir is outside your workspace
  roots or whose config or attributes name a program git could run (filters,
  fsmonitor, hooks, `sshCommand`, `textconv`, `ext::`); status never enters
  submodules and reads no global config. Agent file tools may not write inside
  any `.git` folder under a workspace root.
- Sessions reads the assistants' histories read-only with the Insights limits
  plus a head-and-tail read per file (never the whole transcript), skips
  symlinks and files older than the window, and never logs prompt text.
- The Calendar reads only through the configured calendar tool, which must be
  an allow-listed read tool (the same check as the Morning brief's mail tool,
  on save and before every read); the server sends the range itself and no
  model chooses what is called. Meeting text is shown as plain text. A
  meeting brief follows the Morning brief rules: plain API providers only, the
  meeting fenced as untrusted data, no tools offered, a tool call it makes is
  never run, every image removed from the result, and no chat session is
  created.
- Long-term memory (`memory.db`) is written only through parameterized SQL;
  search text becomes quoted word tokens, so quotes, FTS operators and SQL in
  a query are inert. Secrets are redacted on every write and edit (and
  deleted text is overwritten). Queries, rows, text and the file size are
  capped; a search error is a plain 400 and the query is never logged. A note
  name that looks like a secret is refused. Agent file tools may not write
  `memory.db` (or a journal, WAL or `-shm` file next to it), a build that
  changes it is stopped, and a memory you pin cannot be changed by the
  `memory` tool. Memory the model saved is treated as untrusted: it is handed
  back to a model only inside an `untrusted_memory` fence marked as data, and
  the Memory view tags it `model`. A model's `memory set` needs your approval
  in every mode except YOLO (approving it "for session" does not cover the
  next one), and unattended runs (automations, subagents, briefs, builds)
  cannot write memory at all. It needs Node 22.5+ (`node:sqlite`); on older
  Node the Memory view and tool say it is unavailable and nothing else
  changes.
- Every model call the server makes (chat, automations, the Morning brief,
  meeting briefs, the optimiser, the Pipeline pick, subagents, the Strands
  build engine) is metered into `usage-ledger.jsonl`, and the budget sums that
  ledger. A **blocking** usage budget fails closed: once the month's spend —
  plus an estimate held by each call still running — reaches it, and also
  when the spend cannot be worked out, a model has no price, or a build engine
  reports no usage and has no per-run price (unless you allow unpriced
  models), every one of those is refused with `402 budget_blocked`, checked
  again before each model round of a long run. Agent-CLI build engines report
  no token usage: under a blocking budget they need `budget.engineRunUsd` set
  for them. A ledger that is deleted, truncated or rewritten never lowers the
  spend: the server holds the most it has seen and a signed checkpoint
  (`usage-checkpoint.json`, keyed by a per-install secret), shows an
  integrity warning in Usage, and a build that touches either file has the
  change quarantined and the server's copy restored. A provider save never
  changes the budget.
- Health probes only read: a model list, the MCP manager's connection state,
  a CLI's install/login check, the vault folder and free disk space. No probe
  kind runs a command, fetches a URL or dials a host, and unknown fields are
  refused. Each probe is time-boxed and its detail is one redacted line. A
  fix is fixed text from the server's own templates (never a probe's output)
  that the browser only copies; there is no server clipboard route.
- Services are probed on `127.0.0.1` only (an entry cannot name a host), with
  a short timeout, and the Open link is always `http(s)://127.0.0.1:<port>/…`.
  A launcher is an argv list judged exactly like a CLI panel argv (always-
  blocked list in every mode, argv guard, launcher-unwrapping rule and the
  CLI panel's extra checks, cwd inside a workspace root), audited before it
  starts, with a scrubbed env. Stop only
  signals a process this server started. `services.json` is guarded like
  `commands.json`.
- The CLI panel runs argv lists with no shell, through the same three checks
  as saved commands plus five more over every program a launcher runs: an
  optional program allowlist, plain-settings-only `env` assignments, git
  limited to safe subcommands in a repo whose own config and attributes name
  no program (an allowlist of plain keys), no options that take a command
  string (`npm exec`, `make --eval`, `tar --to-command`, …), and no shell
  handed inline code as an argument (`docker run img sh -c …`). Hooks,
  fsmonitor and `ext::` are off for any git it starts. One run at a time,
  with a time limit, an output cap, line-buffered redaction, a scrubbed env
  and a cwd inside a workspace root. A shell string is refused unless you turn
  `cliPanel.allowShell` on; then the first request only returns a one-time
  approval for that exact string (single use, two minutes), which no approval
  mode, YOLO grant or "approve for session" can grant. Every run is audited
  before it starts (no audit line, no run). Save writes the server's own copy
  of a run as a new `.md` file inside `vault.root` and never replaces one.
  A CLI panel run or service launch that starts an agent CLI is gated and
  charged by the usage budget like a CLI build engine run.
- Digest automations never send or post anything: the two that call a model
  (Email drafts, Slack digest) offer it no tools and never run a tool call it
  makes. They read mail and Slack only through a configured tool that passes
  the same read-only allowlist as the Morning brief (on save and again at run
  time against the connected server), decided by the yolo-free automations
  engine, so an `ask` job cannot read unattended. The budget is asked before
  every model call, only plain API providers are given the text, and mail,
  Slack and session-title text is escaped in the output (no image, link or
  heading survives). A digest file is written only inside `vault.root` (never
  into the data home or through a symlink), and a file Vault Studio did not
  write is never overwritten.
- The quick note writes one line: control and bidi characters are removed,
  newlines are collapsed (so it cannot start a heading or a task), it is
  capped at 2000 characters and redacted. The note's folder must resolve
  inside `vault.root` (it is never created through a link that leads out) and
  the note itself is never followed if it is a symlink. The daily split
  writes only `<date>/<slug>.md` files and replaces only files it wrote
  itself.
- The catalogue is read-only (GET routes only, no install). An entry is
  served only when its file is a regular file inside `catalog/` whose sha256
  matches the manifest; its text is cleaned, redacted and shown as plain text.

## Automations

Vault Studio can run agents **unattended** — on a schedule, or when an external
service calls a webhook. Open **Automations** in the navigation rail's System
group (or press <kbd>⌘/Ctrl</kbd>+<kbd>K</kbd> → "Open automations"). Its
**Templates** card lists the built-in jobs (the Morning brief and the five
digests); each creates a disabled job you review and enable.

Every automation run creates a normal chat session titled `<name> - <time>`, so
its full transcript opens in the usual chat UI; each run is recorded (start, end,
status, trigger, and the session link). The last 100 runs per job/webhook are
kept.

### Unattended approvals

Because no human is present, automations may use only these approval modes:

- **ask** — any tool that would need approval is **auto-denied** and logged.
- **trust-reads** (default) — read-only tools auto-approve; anything else is
  auto-denied.
- **trust** — everything auto-approves except the shell.

`yolo` is **not** allowed for automations (the API rejects it). In every mode the
same denylist that protects interactive chat still blocks catastrophic commands.
A tool that sends (see Security) is always auto-denied in an automation.

**Templates.** `GET /api/automations/templates` lists built-in templates;
`POST /api/automations/templates/<id>` creates a disabled job from one. The
first is the **Morning brief** (`trust-reads`, weekdays 07:30).

### Scheduled jobs

A job has a name, a prompt, an agent, an optional provider/model (defaults to
your configured default), an approval mode, and a schedule — either a **5-field
cron** expression (`minute hour day-of-month month day-of-week`) or an
**every-N-minutes** interval. The create/edit form previews the next three fire
times.

The scheduler runs in-process and survives a restart. It runs **one instance per
job at a time** (an overlapping fire is skipped and logged), caps the number of
concurrent runs across all jobs, and **skips** (does not replay) any runs that
were due while the server was down — there is no catch-up storm. **New jobs are
created disabled**; enable them from the list when you are ready. Use **Run now**
to trigger a job on demand; it obeys the same limits (409 while that job is
already running, 429 when the concurrency cap is full).

### Webhooks

Create a webhook to get a one-time **secret** (shown once — copy it then) and a
trigger URL. Fire it with an HTTP POST carrying the secret as a bearer token:

```bash
curl -X POST http://127.0.0.1:5480/api/hooks/<id> \
  -H "Authorization: Bearer <secret>" \
  -H "Content-Type: application/json" \
  -d '{"title":"hello"}'
```

The secret is stored only as a salted hash and compared in constant time. The
JSON body is available to the prompt template via `{{body}}` (the whole payload)
or `{{body.field.path}}` (one field); a request body over 64 KB is refused with
413, and inserted values are truncated to 64 KB. Each webhook is rate-limited
(default 10 requests/minute). A trigger that arrives while that webhook's
previous run is still going gets 409, and one over the shared concurrency cap
gets 429; both are recorded as `skipped` runs in the webhook's history. The
webhook endpoint
authenticates with its own secret rather than the UI token, and the server still
binds to loopback only — reach it from another machine over the same SSH tunnel
described above.

## Development

```bash
npm run dev          # API (tsx watch, --dev-origins) + Vite dev server on :5173, proxied to the API
npm test             # unit + API tests (mock provider) + leak-scan
npm run e2e          # Playwright end-to-end against the mock provider
```

See [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md) for the layout and the SSE
event protocol. `--dev-origins` (on in `npm run dev`) trusts anything served on
`localhost:5173`: it gets full API access, so run only the Vite dev server there.

## License

Apache-2.0. See [LICENSE](LICENSE) and [NOTICE](NOTICE). Vault Studio's prompt
optimiser rubric and timed-approval design are modelled on patterns from the
open-source Kiro Crew project (credited in NOTICE).
