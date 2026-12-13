# Setting up Vault Studio

Setup in detail: requirements, the two ways to run it, AI tools, settings, the first run, and reaching it from another machine.

Most people need only the one start command in [INSTALL.md](INSTALL.md) and the first-day guide in [START-HERE.md](../START-HERE.md). Read this page when you want to set things up by hand or run the server yourself.

## Two ways to run it

| | The start command | The server, by hand |
|---|---|---|
| Command | `npm start` (or `START.cmd`, `sh start.sh`) | `npm run build`, then `npm run start:api` |
| Data home | `.desktop-data` inside the Vault Studio folder | `~/.vault-studio`, or the folder in `VAULT_STUDIO_HOME` |
| Port | A free port, chosen at start | `127.0.0.1:5480` unless you change it |
| First start | Scheduled jobs and builds paused, nothing imported | Your saved `config.json` is used as it is |

Both keep the same files in their data home, so the rest of this page applies to
both. Where it says `~/.vault-studio`, read `.desktop-data` if you use the start
command. [DESKTOP.md](DESKTOP.md) describes what the start command's launcher does.

## Requirements

- **Node.js 22 or newer** (`engines.node` in `package.json`). Long-term
  memory (the Memory view and the `memory` tool) uses the built-in
  `node:sqlite`, which needs **Node 22.5+**; `npm run doctor` warns on 22.0–22.4.
- A modern browser.
- Optional: the `aws` CLI (only so `npm run doctor` can check a Bedrock
  identity; the server itself uses the AWS SDK) and any agent CLI you want
  to use (Claude Code, Kiro CLI, Antigravity CLI, Codex CLI).

## Install by hand

The start command does the install and build for you. These are the same steps
by hand, for running the server yourself:

```bash
git clone https://github.com/wilsoopro/vault-studio.git vault-studio
cd vault-studio
npm ci
npm run build
mkdir -p ~/.vault-studio
cp config.example.json ~/.vault-studio/config.json
npm run doctor
npm run start:api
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
- `npm run start:api` serves on `127.0.0.1:5480`. It prints the full login URL
  on a terminal (masked when its output goes to a log file, e.g. under systemd
  or pm2; then run `npm run token`); open it once to sign in.
- If `npm ci` stops with `E401`, your npm points at another registry. The
  lockfile uses the public one: run
  `npm ci --registry https://registry.npmjs.org/`.

### Agent CLIs

Each CLI runs with your own sign-in. In **Settings → Tools & connections →
Advanced → AI tools on this computer**, each row
shows **Not installed**, **Installed, sign-in not checked**, **Sign-in needed** or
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
  supports. Install it from
  [antigravity.google/docs/cli](https://antigravity.google/docs/cli), run `agy`
  once and sign in with the Google account that holds your Gemini
  subscription. Studio runs it headless (`agy -p … --output-format stream-json`)
  and probes the sign-in with the zero-turn `agy -p /quota`. A build runs under a
  private HOME where agy cannot see `~/.gemini`, so builds need **Use my own
  agents & plugins** on. See the
  [official headless documentation](https://antigravity.google/docs/cli/headless).
- **Codex CLI**: `codex login --device-auth`. Phone use needs the Codex
  desktop app.
- **Two accounts for Claude Code or Codex CLI**: on the CLI's row under Agent
  CLIs, open Advanced → **Add a second account**: give it a
  label (`personal`), press **Open sign-in window** (Studio makes `~/.<cli>-<label>` and opens the
  CLI's own sign-in with `CLAUDE_CONFIG_DIR` / `CODEX_HOME`
  pointing at it), sign in, then **Check and add** (Studio probes that folder
  and adds the provider `<cli>-<label>` for the chat picker). The same works by
  hand through a `cli` provider entry's **Config folder** / **Program path**;
  **Check it works** on such an entry probes that folder's sign-in. See
  [docs/CONNECTIONS.md](CONNECTIONS.md#two-claude-accounts-side-by-side).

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
**Import prices** (Settings → Tools & connections → Advanced). **Data &
privacy** (Settings → Workspace → Advanced) lists each one.

**Sharing safely:** one token = one person. The token is full control of
your Vault Studio (and of whatever its agents can run), so never send it to
anyone. To use Vault Studio on your own phone, **pair the phone** (Settings →
Log in my phone) instead of copying the token: the phone gets its own
sign-in, which you can see and end (**Sign this phone out**) under *Phones signed in*. **Log out**
on a phone revokes that phone; on a computer it removes the sign-in cookie.
Only the master token (the computer's login link) can pair a new phone or
revoke a different one; a phone can only revoke itself.

**If you lose a phone,** revoke it **and** rotate the master token: a phone
with chat access can read the master token through the agent's shell tool.
To rotate: stop Vault Studio, delete `<data home>/token`, start it again (a
new token is made and every paired phone is signed out; the login link is
printed in full on a terminal, masked in a log — `npm run token` prints it), then pair your phones again.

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
  memory.db        # long-term memory (SQLite + fts5, chmod 600)
  meeting-briefs.json # Calendar meeting prep briefs (chmod 600)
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

See [docs/CONFIG.md](CONFIG.md) for every field. The key choices:

- `defaultProvider` — which provider a new session uses.
- `defaultModel` — **optional**. If omitted, the UI lists the models your
  provider reports and asks you to pick one. No model id is ever hardcoded.
- `approvalDefault` — the safety level: `ask` (Ask me) | `trust-reads` (Ask
  before changes) | `trust` (Don't ask) | `yolo` (No limits, timed).
- `workspaceRoots` — directories the file tools are confined to, and where a
  shell command starts (a command can open files outside them; see
  [SECURITY.md](SECURITY.md)).
  Edit them in Settings → Workspace → Folders (applied without a restart).
- `bindHost` / `port` — default `127.0.0.1:5480`.
- `displayName`, `timezone`, `vault.root` (+ `vault.dailyDir`) — optional, all
  unset by default; set them in Settings → Workspace → Home and notes. `vault.root` must be inside a
  workspace root.
- `brief.mail` / `brief.slack` / `brief.file` and `brain.roots` — optional,
  set in Settings → Workspace → Home and notes; see [docs/CONFIG.md](CONFIG.md).
- `capture` (off by default; turn it on in the CI Engine view) and
  `insights.sources`; see [docs/CONFIG.md](CONFIG.md).
- `sync.repos` (empty by default; each inside a workspace root) and the two
  hand-edited data-home files `commands.json` and `presets.json`; see
  [docs/CONFIG.md](CONFIG.md).
- `schedule` (work days and hours, Mon–Fri 09:00–17:00 by default) and
  `calendar` (unset by default) in Settings → Workspace → Home and notes, and `budget` (off by
  default) in Usage → Monthly budget; see [docs/CONFIG.md](CONFIG.md).
- `calendarHub` (sources, hidden layers, rules, notification channels, sync
  interval, window and drafts folder; empty by default) — edited only on the
  Calendar Hub page; see [docs/CALENDAR-HUB.md](CALENDAR-HUB.md) and
  [docs/CONFIG.md](CONFIG.md#calendar-hub).
- `health.probes` (provider, MCP, CLI, vault and disk by default; edit in
  Health → Edit probes), `cliPanel` (shell strings off by default) in Settings
  → Home and notes, and the hand-edited data-home file `services.json`; see
  [docs/CONFIG.md](CONFIG.md).
- `digests` (folder `Digests` inside the vault, optional Slack read tool, task
  look-back) in Settings → Workspace → Home and notes; see [docs/CONFIG.md](CONFIG.md).
- `retention.sessionsDays` (0 = keep chat sessions forever, the default) in
  Settings → Workspace → Advanced; see [docs/CONFIG.md](CONFIG.md#retention-and-data).

### Providers

Every provider setting is editable in **Settings → Tools & connections**, under
**Your AI** and its **Advanced** part (and in `config.json`). You can change the
default provider and model, and per provider:

- **Bedrock.** The **AWS Bedrock sign-in** card offers three ways: **Sign in
  with AWS** (needs the AWS CLI), **Paste access keys**, or **Paste a Bedrock
  API key**. Pasted keys are kept in a private file and never shown again. Set
  the **region**; an optional named **profile**, cross-account **assume-role
  ARN** and custom **endpoint** are in the provider's full editor. **Test
  connection** lists the models your account offers.
- **Anthropic.** Set an API key (stored at mode 0600 in the data home, never
  shown again; or use `ANTHROPIC_API_KEY`).
- **OpenAI-compatible.** Set `baseURL` (e.g. a local Ollama/LM Studio/vLLM
  server) and, if required, a key.
- **Demo AI.** A built-in AI that only repeats your message. The tests use it.
  It is not set up on a fresh install and does not count as a working AI in
  setup. In `config.json` its type is `mock`.

Each provider has a **Check it works** button that reports OK (with the model
count) or the exact error. No model id is ever hardcoded: the default model is
whatever you pick from the live list or type as an override; if unset, the
composer prompts you to choose one.

### Bring your own accounts

Vault Studio ships with **no** AWS account, region, profile, or model baked in —
it is meant to be shared and self-hosted. Every provider and CLI uses the login
of the user running the server:

- **Bedrock** — in this order: a Bedrock API key you pasted, else access keys
  you pasted, else a named `profile`, else the AWS SDK's default credential
  chain (env vars, shared credentials/config file, SSO, container/instance
  role). `profile` and `roleArn` are optional and unset by default. Region
  comes from the provider's `region` field, else `AWS_REGION`, else your
  profile's configured region; with none of these, set one in Settings.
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

To run Bedrock against your own account, open the **AWS Bedrock sign-in** card
(setup step 2, or **Settings → Tools & connections → Your AI**), pick a way to sign in, set your
region, press **Check it works** and tick a model. See
[docs/CONFIG.md](CONFIG.md#bring-your-own-aws-account-bedrock) for the full
walkthrough, the IAM actions required, and the environment-variable overrides
(`VAULT_STUDIO_HOME`, `AWS_REGION`, `AWS_PROFILE`, …).

### First run

On the first sign-in a **setup wizard** opens over the app and walks you
through five steps, one question each, with no config.json edit:

1. **Which AI do you use?** Claude, ChatGPT (Codex), Gemini, Kiro or AWS
   Bedrock, as one list. The answer becomes the chat default once it passes
   its check: at once for a tool that is already signed in, otherwise on
   step 2. Until then chat keeps the AI it had.
2. **Sign in**: one **Sign in** button opens the tool's own sign-in window,
   from loopback only. Studio never sees your password. It asks the tool
   every 3 seconds (3 minutes at most) and shows a green tick once the tool
   reports a sign-in; **Check again** asks at once. A tool that is not
   installed shows grey **Not installed** with an **Install** link. For AWS
   Bedrock this step shows the AWS Bedrock sign-in card.
3. **Add your folders**: **Add a folder**, drag one in, or paste a path. The
   folders become Vault Brain. Adding a folder lets Studio read and write in
   it; the step says so before the add, and then shows "Found N projects".
4. **Connect apps**: Gmail, Google Drive and Calendar cards (Google starts
   read-only), more under **More apps**. Tools already set up in Kiro or
   Claude Code are offered on one line at the top.
5. **Safety level**: **Ask me**, **Ask before changes** or **Don't ask**.
   The level in force is the one selected when the step opens.

The end screen shows one summary line and **Start a chat**. A step counts as
done only when it changed something: picking a tool that is not installed, or
pressing **Next** with no folder or app added, counts as skipped.

For an agent tool, **Next** turns on **Use for chat**, runs the provider's
install and sign-in check, and only if that check passes saves the tool as
the default provider with model `default`. It creates the unrestricted agent
named `cli` if missing. A tool that is not signed in yet on step 1 is only
remembered there; step 2 makes it the default once it is signed in. AWS
Bedrock follows the same rule: it becomes the default on step 2, after
**Check it works** passes. A check
that cannot confirm sign-in reports that limitation; it does not prove a model
request will work. Prices, the monthly budget, API-key providers and the notes
vault are no longer wizard steps: set them in **Settings**.

Every step has **Skip for now**, and **Finish later** closes the wizard for
this browser tab. Reopening it (the Home **Setup X of 5** bar, or **Settings →
Run setup again**) resumes on the step you left. Finishing writes
`~/.vault-studio/setup.json`, so it does not open again by itself. Until it is finished, `npm run doctor` prints
`Setup: incomplete (run the wizard at <url>)`. The steps below are the same
setup done by hand.

A fresh install has **no AI set up**. No made-up conversations, sample activity
or example panels are loaded. The Demo AI is there only when a config names it.

1. Open **Connections**, finish the provider's own sign-in on this computer,
   and set up a real AI tool or API provider. See [the sign-in guide](CONNECTIONS.md).
2. Run `npm run doctor` to check the settings. A passing identity or key check
   is not a successful model request.
3. **Check it works** lists models; it does not send a prompt. Pick a real
   model and send one small prompt to prove it works. That may cost a little.
   A subscription to an AI tool is separate from an API account.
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

1. Open **Settings → Workspace → Folders** and press **Add a folder**.
2. Walk to the folder in the picker (it starts in your home folder) and press
   **Use this folder**. It is saved and active at once, no restart.
3. In **Settings → Workspace → Home and notes**, press **Choose a folder** next to the notes folder (and
   **Choose a folder to add** for the Vault Brain folders) to choose folders inside it, then **Save changes**.

Your home folder itself, the whole disk and credential folders (`.ssh`,
`.aws`, ...) cannot be added; pick a folder inside your home. See
[docs/CONFIG.md](CONFIG.md#folders).

## Run

```bash
npm start            # the start command: installs, builds, starts and opens the app
# or run the server yourself, after `npm run build`:
npm run start:api    # serves the API and the app on 127.0.0.1:5480
```

`npm start` opens the app with a single-use link, so there is nothing to copy.
When you run the server yourself, it prints a URL that includes your token:

```
http://127.0.0.1:5480/login?token=<token>
```

Open it once in your browser to sign in (the token is stored as a cookie). The
token lives in `$VAULT_STUDIO_HOME/token` (mode 600). Opening `/login` without a
token shows a sign-in page where you can paste it instead.

To sign in a **phone**, open Settings → **Look & devices → Phone** on a signed-in
computer and scan the QR code (a one-time, two-minute code — never the token).
Set `VAULT_STUDIO_PUBLIC_URL` to the address your phone uses (e.g. an HTTPS
tunnel); see [docs/CONFIG.md](CONFIG.md#signing-in).

### Reaching it from a laptop

The server binds to loopback and refuses a non-loopback bind unless you set
`allowRemote: true`. The recommended way to use it from another machine is an
SSH tunnel — no remote exposure required:

```bash
ssh -L 5480:localhost:5480 <your-dev-host>
```

Then browse to `http://127.0.0.1:5480/login?token=<token>` on your laptop.
