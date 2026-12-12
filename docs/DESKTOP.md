# The desktop app: what the start command runs

`npm start`, `START.cmd` and `start.sh` all end in the desktop launcher, `scripts/start-desktop.mjs`. This page says what that launcher does and where it keeps your data. How to install and start is in [INSTALL.md](INSTALL.md).

The launcher starts Vault Studio on a free `127.0.0.1` port. On Windows with Microsoft Edge or Chrome installed it opens an app window. On macOS and Linux it asks your default browser to open the link, and prints the link too. Nothing is registered for startup or as a service. Starting it a second time while it is already running stops with "Vault Studio is already running (port N)" instead of opening a second copy on another port.

The start command installs dependencies and builds the app when needed. Running `node scripts/start-desktop.mjs` yourself skips that: it needs Node 22+, `npm ci` and `npm run build` done first.

## What it is, and is not
- **Not a sandbox.** It is the full runtime. Once you add a provider, CLI or MCP server and turn off the kill switch, the app can run tools and read the workspace as you. Windows gives no OS isolation here.
- Loopback only. Non-loopback bind options are refused. Every request must carry the exact `127.0.0.1:<port>` Host, and any Origin must be the same origin; the existing token/cookie auth still applies on top. One exception: `POST /api/capture/events` (the workflow recorder's browser sensor) is accepted with a foreign Origin, because a userscript manager posts from the extension's own origin. The exact-Host rule still applies to it, and the route checks its own capture secret; without that exception the recorder could never receive a browser event in the desktop app.
- Safe defaults apply on the FIRST launch only. After that `config.json` holds your own choices (providers, CLI tools, kill switch off, MCP entries) and they persist, so the app may be able to run tools. The launcher does not start schedulers. It reconnects MCP servers you already switched on (it never enables one by itself) and never calls a model; anything that does so is a choice you make in the app. First-run defaults: no providers, kill switch ON, no ambient import of Kiro/Claude agents, MCP config or assistant history, no schedulers, no new MCP servers (ones you already enabled are reconnected), no model calls. Connect each thing explicitly in Settings. Agent CLIs are found on your `PATH` unless you start with `--no-cli-path`.
- Optional flag `--no-open` prints a single-use link instead of opening a browser.

## Persistent data
Default: `<project>/.desktop-data/` (config.json, token, sessions, memory, `workspace/`, `browser-profile/`). It persists between launches. It must stay gitignored and out of any package or ZIP (it holds your token and, later, secrets).

The caller can choose another location with `VAULT_DESKTOP_DATA_HOME` (absolute path). It must be inside the project, the Vault, `~/.vault-studio/tmp` or `~/.vault-studio/desktop` (nowhere else under `~/.vault-studio`, which holds the full app's token, settings and secrets). The folder two levels above the project only counts as the Vault when it contains a real `.obsidian` folder, so a copy unzipped somewhere else cannot widen its own data home to that folder. It cannot be a drive root, your home folder, or a folder that contains the Vault. The check runs on the real path after resolving symlinks and junctions, so a link that leads outside the allowed folders is refused before anything is created. A `workspace/` or `no-ambient-import/` link that leaves the data home also stops startup.

The built-in workspace is `<data>/workspace`. It is the only folder the app starts with; nothing else is ever added by the app itself. On each launch `config.json` is re-normalised: loopback bind, `allowRemote=false`, and every saved workspace root is checked again. A root inside `<data>/workspace` is kept when it is inside it both by path and after resolving links (a junction pointing out is dropped). A root outside it is kept only when it is a folder you could add in Settings > Workspace today: it exists, and neither its written path nor its real path is the whole disk, your home folder, a folder holding your home, a credential or settings folder (`.ssh`, `.aws`, ...), a hidden folder under your home, or the data folder (or inside it, or holding it). Anything else is dropped for that launch, so a hand-edited `config.json` cannot reach further than the Settings page allows. The folder picker and the folder rules use your real home; imports (agents, MCP, history, skills shortcuts) see an empty stand-in home, so nothing is imported on its own. The Vault is a workspace root only if you add it yourself. Your home folder never is. Your kill-switch choice persists.
Build projects live outside the data folder: add a folder for them in Settings > Workspace, then New project creates the starter there.
Known limit: when the data folder itself sits in a hidden folder under your home (the `~/.vault-studio/...` options above), the folder picker will not open the built-in workspace; folders you add elsewhere work as normal.
The token file is created with mode 0600, which Windows does not enforce; the folder's inherited ACL applies.

## Sign-in handling
The parent starts the app as a child process and gets readiness over IPC. The browser is opened with a single-use, 2-minute nonce (`/__desktop/open?n=…`) that the existing `/login` route turns into a cookie. The real token is never in the command line, stdout or logs. With `--no-open` the nonce link is printed to the console only.
The app window uses its own browser profile, so your normal Edge profile is not touched.

## Stopping
Ctrl+C or close the console. The child stops the listener, cancels active builds, then (when present) calls `AppContext.close()`. If the parent dies, the IPC disconnect stops the child.

## Verification
`npx vitest run server/desktop.test.ts` covers host/origin, bind options, data-home validation, nonce, restart persistence, and browser argv.

## What has not been checked
The single-use sign-in link, its refusal on a second use and the Settings pages were checked in a headless browser. The visible Edge app window on Windows, the browser opening on macOS and Linux, and pairing a real phone have not been checked by eye.

## What an agent CLI can see
The launcher passes each agent CLI a cleaned environment (`server/builds/env.ts`): a small allowlist (`PATH`, `HOME`/`USERPROFILE`, `TEMP`, `SystemRoot`, `ComSpec`, `PATHEXT`, `APPDATA`/`LOCALAPPDATA`, the CLIs' own config-folder variables). Every secret-looking, AWS-identity and `VAULT_STUDIO_*` name is dropped. `--no-cli-path` blanks `PATH`, and a CLI is then found only through a full path you set in Settings.
