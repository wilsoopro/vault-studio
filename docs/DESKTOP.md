# Daily desktop launcher (Windows)

Double-click `START-DESKTOP.cmd` (or run `node scripts/start-desktop.mjs`). It starts Vault Studio on a free `127.0.0.1` port and opens an installed Microsoft Edge (else Chrome) app window. Nothing is downloaded, and nothing is registered for startup or as a service. There is no desktop shortcut; create one yourself if you want it. Starting it a second time while it is already running stops with "Vault Studio is already running (port N)" instead of opening a second copy on another port.

Prerequisites: Node 22+, `npm ci` and `npm run build` already done (the launcher never installs anything).

## What it is, and is not
- **Not a sandbox.** It is the full runtime. Once you add a provider, CLI or MCP server and turn off the kill switch, the app can run tools and read the workspace as you. Windows gives no OS isolation here.
- Loopback only. Non-loopback bind options are refused. Every request must carry the exact `127.0.0.1:<port>` Host, and any Origin must be the same origin; the existing token/cookie auth still applies on top. One exception: `POST /api/capture/events` (the workflow recorder's browser sensor) is accepted with a foreign Origin, because a userscript manager posts from the extension's own origin. The exact-Host rule still applies to it, and the route checks its own capture secret; without that exception the recorder could never receive a browser event in the desktop app.
- Safe defaults apply on the FIRST launch only. After that `config.json` holds your own choices (providers, CLI tools, kill switch off, MCP entries) and they persist, so the app may be able to run tools. The launcher does not start schedulers. It reconnects MCP servers you already switched on (it never enables one by itself) and never calls a model; anything that does so is a choice you make in the app. First-run defaults: no providers, kill switch ON, no ambient import of Kiro/Claude agents, MCP config, assistant history or the CLI `PATH`, no schedulers, no new MCP servers (ones you already enabled are reconnected), no model calls. Connect each thing explicitly in Settings. `--allow-cli-path` passes your `PATH` to spawned CLIs.
- Optional flag `--no-open` prints a single-use link instead of opening a browser.

## Persistent data
Default: `<project>/.desktop-data/` (config.json, token, sessions, memory, `workspace/`, `browser-profile/`). It persists between launches. It must stay gitignored and out of any package or ZIP (it holds your token and, later, secrets).

The caller can choose another location with `VAULT_DESKTOP_DATA_HOME` (absolute path). It must be inside the project, the Vault, `~/.aki/tmp` or `~/.aki/vault-studio-desktop` (nowhere else under `~/.aki`, which holds credentials and profiles). The folder two levels above the project only counts as the Vault when it contains a real `.obsidian` folder, so a copy unzipped somewhere else cannot widen its own data home to that folder. It cannot be a drive root, your home folder, or a folder that contains the Vault. The check runs on the real path after resolving symlinks and junctions, so a link that leads outside the allowed folders is refused before anything is created. A `workspace/` or `no-ambient-import/` link that leaves the data home also stops startup.

The workspace is `<data>/workspace` only. On each launch `config.json` is re-normalised: loopback bind, `allowRemote=false`, and saved workspace roots are dropped unless they are inside `<data>/workspace` both by path and after resolving links (a junction pointing out is dropped). The Vault and home folder are never workspace roots. Your kill-switch choice persists.
The token file is created with mode 0600, which Windows does not enforce; the folder's inherited ACL applies.

## Sign-in handling
The parent starts the app as a child process and gets readiness over IPC. The browser is opened with a single-use, 2-minute nonce (`/__desktop/open?n=…`) that the existing `/login` route turns into a cookie. The real token is never in the command line, stdout or logs. With `--no-open` the nonce link is printed to the console only.
The app window uses its own browser profile, so your normal Edge profile is not touched.

## Stopping
Ctrl+C or close the console. The child stops the listener, cancels active builds, then (when present) calls `AppContext.close()`. If the parent dies, the IPC disconnect stops the child.

## Verification
`npx vitest run server/desktop.test.ts` covers host/origin, bind options, data-home validation, nonce, restart persistence, and browser argv. Details: the unpublished 22 October 2026 implementation notes (`desktop.md`).

## Verification status
The Edge app-window launch and sign-in were NOT visually verified: a scripted run reported "Opened edge app window" but the window and cookie could not be confirmed. A later headless Edge run verified the real desktop nonce-to-cookie sign-in, replay refusal and nine Settings entry checks (implementation browser/followup-smoke.json). The visible app-window launch and a physical-phone flow remain unverified.

**2026-11-01, agent CLIs in the desktop app:** until this date the launcher handed every agent CLI an environment of `PATH` and `SystemRoot` only. A CLI could not find its own cached sign-in (no `USERPROFILE`/`HOME`), and a tool-manager shim panicked before the CLI started (`LOCALAPPDATA is not defined in the environment`, exit code 2: the Kiro CLI and Claude Code errors seen in chat). The launcher now hands the full environment to the existing scrubber (`server/builds/env.ts`), which keeps only its small allowlist (`PATH`, `HOME`/`USERPROFILE`, `TEMP`, `SystemRoot`, `ComSpec`, `PATHEXT`, `APPDATA`/`LOCALAPPDATA`, the CLIs' own config-folder variables) and drops every secret-looking, AWS-identity and `VAULT_STUDIO_*` name. `--no-cli-path` still blanks `PATH`. Verified: the same Claude Code binary that exited 2 answered a real prompt under the corrected environment (`server/desktop.test.ts` pins the rule).
