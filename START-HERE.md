# Vault Studio: local developer preview

**Evaluation only. Release HOLD. Not a production-ready agent runtime.**

Source: https://github.com/wilsoopro/vault-studio

## 1. Start the read-only preview

On Windows the short way is to double-click **INSTALL.cmd**: it checks for Node.js,
installs the pinned dependencies, builds the interface and makes a shortcut. It asks
before installing anything. The same steps by hand:

1. Clone the repository, or download it from GitHub and extract it into an ordinary
   local folder. Do not run from inside a compressed folder.
2. Install Node.js 22 or newer from https://nodejs.org/ if it is not already installed.
3. Open a terminal in that folder and run `npm ci` once. This downloads the
   pinned dependencies and runs their installation scripts. Review them and use your
   approved package registry. Node, dependencies and a browser are not bundled.
   If `npm ci` stops with `E401`, your npm points at a company mirror: the lockfile
   uses the public registry, so run `npm ci --registry https://registry.npmjs.org/`.
4. Run `npm run build` once. The built interface (`dist/`) is not stored in the
   repository, and the launchers stop with "Built UI is missing" without it.
5. On Windows, double-click **START-PREVIEW.cmd**. On any supported Node host, run:

   ```sh
   node scripts/start-local.mjs
   ```

6. Open the private `http://127.0.0.1:...` link printed in that terminal.
   Leave the terminal open. Stop with Ctrl+C when finished.

The port is chosen automatically. There is no account or cloud setup for this mode.
It uses the real application against newly empty temporary storage, not seeded demo
activity. Home and Connections are the main preview surfaces. Close the first-run
wizard with **Finish later** to browse. Other screens may show a disabled-action error.

**Read-only means:** uploads, saves, chat, CLI checks, model discovery, pairing,
webhooks, account setup and tool execution are blocked at the preview server.
It does not load your Studio configuration, assistant histories or configured plugins.
Only a temporary empty workspace is connected, no provider is configured, and schedulers/MCP
connections are not started. Built-in agent definitions and labelled templates remain
source features, not evidence of a connection or activity.

The browser may retain theme/navigation preferences and a local sign-in cookie.
The server creates a private, empty temporary data folder and a local token. Normal
shutdown removes that folder; force-closing the terminal, a crash or power loss can
leave it behind. Its exact path is printed at startup. Do not share the sign-in URL.
The loopback/read-only gate is scoped to this launcher, not a security certification
of the complete app. External documentation links leave the preview when clicked.

## 2. Daily desktop app

1. After `npm ci`, double-click **START-DESKTOP.cmd** (or run `node scripts/start-desktop.mjs`).
   It opens Studio in its own Edge or Chrome window and signs you in with a one-time link.
2. Studio keeps its settings, sign-in token and workspace in `.desktop-data` inside this
   folder. Never zip, email or share that folder. `docs/DESKTOP.md` explains where else it
   may live and what it refuses.
3. It starts with no providers, no imports and the kill switch on. Nothing calls a model
   until you add one.
4. To connect AWS Bedrock, first create a named AWS profile in your AWS config with your
   organisation's approved credential tool. In **Settings**, add a provider of type Bedrock
   and enter that **AWS profile** and the **AWS region**. Click **Load models**, choose a
   model, click **Test connection** and save. A model list alone does not prove access, and
   a real chat may cost money.
5. Set a monthly budget on the **Usage** page before real use.
6. For Claude Code, Kiro CLI, Antigravity CLI or Codex CLI, complete the tool's own
   sign-in. **Sign in** in the wizard or **Settings → Agent CLIs** opens its window on
   Windows, from loopback only. Studio never sees your password and checks again when
   you return. Never paste passwords, tokens or codes into a chat.

The first-run wizard has four steps: **Choose your AI**, **Cost**, **Folders**, **Done**.
Step 1 shows cards for Claude Code, Kiro CLI, Antigravity CLI and Codex CLI in that order,
each with a state chip and, when installed, **Sign in**. **Or use an API provider** below
them offers AWS Bedrock, Anthropic and Local Ollama. With a CLI picked, **Save and continue**
turns on **Use for chat**, runs its install and sign-in check, and only if it passes creates
the unrestricted `cli` agent if missing, then makes the tool the default provider on model
`default`. A check can report that sign-in could not be confirmed; it is not proof that a
model request will work. There is no separate Agent CLIs step.

## 3. Full app, including your own uploads (explicit opt-in)

Read `docs/AUDIT-2026-10-12.md` and `docs/CONNECTIONS.md` first. Prefer an isolated,
separately reviewed Linux/WSL environment for execution. Native Windows UI works in
local checks, but shell execution, permissions and isolation remain unresolved.

On Windows, **START-FULL-APP.cmd** displays a warning and asks before starting.
The equivalent cross-platform command is:

```sh
node scripts/start-local.mjs --full --acknowledge-risk
```

This starts the existing full server, not the read-only preview. It can load saved
configuration, plugins, local assistant definitions and enabled MCP servers. It may
use credentials from your environment and execute tools as your user. Existing
configuration controls the bind address; the default is loopback. Do not expose it
to a network. Use a clean OS account or reviewed isolated environment for evaluation.

- In an interactive terminal, follow the printed sign-in instructions. The token
  lives under your Studio data home (`~/.vault-studio` by default, or
  `VAULT_STUDIO_HOME` if set). Never share or commit that directory.
- In **Settings > Folders**, add a dedicated folder containing only files you want
  the app to access. Do not allow your entire home, drive or credentials folder.
- Open **Files** and select that workspace folder. Use **Upload** or drag and drop
  to copy your own files into it. This is an existing full-app feature, not available
  in preview mode. This packaging pass did not revalidate full-app uploads.
- Knowledge import supports text/Markdown; arbitrary PDF or Office document
  understanding is not guaranteed. A file upload alone does not make it model context.
- Add an approved provider or sign in through an official CLI only when ready.
  Cloud providers receive selected content and may charge for usage. Local hosting
  does not make cloud inference offline. CLI-internal tools use CLI permissions,
  not Studio's individual approval cards.

## 4. Build and inspect the source

The repository holds `server/`, `shared/`, `web/`, tests, scripts and the lockfile.
After `npm ci`, build with:

```sh
npm run build
```

Run focused preview checks with:

```sh
npx vitest run server/local-preview.test.ts server/preview-isolation.test.ts
node scripts/smoke-local-preview.mjs
```

The browser check uses installed Microsoft Edge on Windows, or the installed
Playwright Chromium elsewhere. It does not download a browser. `npm test` runs the
full unit suite and then the leak scan. The leak scan refuses a folder that contains
`.desktop-data`, so run it on a clean copy.

## 5. What has and has not been verified

Latest complete unit suite, 4 December 2026, on Linux (WSL Ubuntu, Node 24):
**2,698 passed, 0 failed, 26 skipped** of 2,724. The skipped tests are Windows-only.
Latest complete suite on native Windows (3 December, before that day's fixes):
**2,538 passed, 120 failed, 17 skipped**. Almost all of those failures need file-link or
permission rights that a normal Windows account does not have. The app was not clicked
through by hand in that pass, and no real mail, calendar or model account was used.

`docs/TEST-RESULTS-2026-10-12.md` and `docs/LOCAL-PREVIEW-VERIFICATION.md` describe the
earlier 12 October preview. Passing tests and a working app do not establish your own
provider login, safe agent execution, Crew gateway compatibility or complete ECC support.

## 6. Sharing and licensing

This is a local preview package, not an approved public release. `LICENSE` and
`NOTICE` are retained as supplied. Review code ownership, employer policy, dependency
licences and attribution before external/open-source publication. Their presence is
not publication permission. Third-party licence files are retained under
`third-party-licenses/`; the inventory is not a legal review.

The package excludes installed dependencies, local configuration/credentials,
assistant history, private notes, raw audit logs and internal setup instructions.
Tests include isolated fixtures; they are not loaded into the preview.
