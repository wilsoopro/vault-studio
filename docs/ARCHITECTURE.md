# Architecture

Vault Studio is a small Express 5 API plus a React 19 + Vite single-page app.
`shared/types.ts` is the one source of truth for every shape that crosses the
boundary (zod schemas with inferred TS types), imported by both sides.

This page is for people who read or change the code, so it uses the code's
names. On screen the `mock` provider is the Demo AI, the approval modes `ask`,
`trust-reads`, `trust` and `yolo` are the safety levels Ask me, Ask before
changes, Don't ask and No limits (timed), `jarvis` is Voice commands, `slacker`
is Site Decoder and builds live on the Projects page. "(wave N)" marks only
record the order the features were added.

## Layout

```
shared/      types.ts — zod schemas + inferred types (SSE events, agent spec, config, …)
server/      index.ts (Express wiring; never auto-listens on import)
             auth.ts config.ts sse.ts
             providers/ { base, bedrock, anthropic, openai, mock, registry }
             tools/ { registry, sandbox, diff, builtins/* }
             mcp/stdioClient.ts
             approval/ { engine, denylist, audit }
             session/store.ts
             optimizer/ { handler, rubric }
             plugins/ { api, examplePanel }
             capture/ { sanitize, secrets, store, miner, api }   (wave 3: sensor ingest + CI Engine miner)
             insights/ { scan, analyze, api }                    (wave 3: assistant-history Insights)
             userscripts.ts                                      (wave 3: userscripts hub)
             command-centre.ts commands.ts                       (wave 4: operating picture, saved commands)
             sync-guard.ts commands-argv.ts                      (wave 4 review: guarded git status, saved-command argv rule)
             deck.ts pipeline.ts                                 (wave 4: presets/runs/artifacts/export, Pipeline + pick agent)
userscripts/ vault-capture.user.js (the bundled, generic capture sensor)
web/         src/ main.tsx App.tsx store.ts
             api/client.ts  lib/* (markdown, linediff)
             components/*  pages/Settings.tsx
e2e/         boot.ts fixtures.ts *.spec.ts playwright.config.ts
scripts/     leak-scan.mjs gen-token.mjs
dist/        built SPA (served by the server; git-ignored)
```

## Server

`createApp({ config, paths, webDistDir? })` builds the Express app and all
singletons but **does not listen** — importing it (e.g. in tests) never starts a
server. It only binds a port when `server/index.ts` is run directly
(`npm run start:api`). When `webDistDir` points at a built `dist/`, the SPA is
served statically with an SPA fallback; the API under `/api` stays token-gated.

Auth is a token (generated to `$VAULT_STUDIO_HOME/token`, mode 600) presented as
a cookie (set by `GET /login?token=`), an `x-vault-token` header, or a `token`
query param (for SSE). An Origin allowlist pins requests to the server's origin.
The browser-facing sign-in routes live in `server/login.ts`: `/login` redirects a
browser and shows a paste-your-token page (`POST /login`, same-origin only), and
`POST /api/pair` + `GET /pair` implement "Log in my phone" with one-time,
in-memory pairing codes (`server/pairing.ts`). See docs/CONFIG.md → Signing in.

### Security (S5)

- **Credentials.** The master token (`token`, 0600) or a paired device's own
  token. `extractToken`/`presentedTokens` (`server/auth.ts`) collect this
  port's cookie `vault_token_<port>`, the legacy `vault_token` cookie, the
  `x-vault-token` header and the `token` query; `requireAuth` accepts the
  request when any of them is the master token or a live device token, and
  records who it was in `res.locals.auth`.
- **Devices** (`server/devices.ts`). `GET /pair` issues a random 256-bit
  device token; `devices.json` (0600, atomic) keeps only
  HMAC-SHA256(master, device token) plus name, user agent, createdAt and
  lastSeen. Matching is constant-time over every record. Revoke (Settings,
  `DELETE /api/auth/devices/:id`, or that phone's `/logout`) takes effect on
  the next request. A changed master token discards the file's devices.
- **Cookie.** HttpOnly, SameSite=Strict, `Max-Age` from `auth.cookieDays`,
  `Secure` behind HTTPS. `/logout` (POST, same-origin; GET for links) expires
  it and the legacy cookie.
- **Agent read path** (`server/fs-deny.ts`). One deny list — credential
  folders, data-home guarded files, home dot entries — is shared by the Files
  view (strict) and `Sandbox.confine` (`server/tools/sandbox.ts`), which every
  file tool and the shell's cwd go through; walks (`list_dir`/`glob`/`grep`)
  skip denied entries via `Sandbox.isDenied`. Inside the sandbox an area that
  contains the configured root itself is not applied, so a root deliberately
  set inside a dot folder keeps working.
- **Shell env.** `server/tools/builtins/shell.ts` spawns `/bin/sh` with
  `shellEnv()`: the builds/CLI allowlist (`server/builds/env.ts` `scrubEnv`)
  minus every `AWS_*` and `GITHUB_*` name, with `HOME` moved to a per-run
  scratch folder under `TMPDIR`. When bwrap is present it runs through the
  builds' `bwrapArgv` (`server/builds/sandbox.ts`, `remask`, `unsharePid` and
  `maskedFiles`) with the credential folders, the data home and the
  `SHELL_EXTRA_MASK_DIRS` / `_FILES` dotfiles behind tmpfs or `/dev/null`, in
  its own PID namespace (its `/proc` cannot reach the server's). **Without
  bwrap, a shell command runs as your user: it can read any file you can, the
  server's environment through `/proc`, and the instance metadata service;
  install bubblewrap to contain it** (`SHELL_UNCONFINED_NOTE`, shown by the
  Health "Shell isolation" row, the Settings approval help and the card's
  `unconfined` badge). The token is readable. A shell command needs
  approval in `ask`, `trust-reads` and `trust`; only `yolo`, or approving the
  shell tool "for session", runs it without asking. The network is on in both modes. The deny list confines the
  shell's cwd only, never the files a command opens.
- **Not covered.** One person per install: the master token (and each device
  token) is full control, including MCP "test", saved commands and the
  Services editor — **token = can start any non-shell binary inside a root**
  (`services.json` is API-writable; `argvRefusal`, a cwd inside a root and
  outside the data home, and a fail-closed audit log are the only limits).
  Only the master token can pair a device or revoke another one
  (`server/login.ts`). There are no roles or per-user data.

## Chat orchestration + SSE

`POST /api/chat/send` acknowledges immediately and runs the agent loop; its
events are broadcast on the session's SSE channel (`GET /api/chat/stream?session=`).
`runChat()` is provider- and transport-agnostic: it drives `provider.stream()`,
runs approved tool calls through the approval engine, and yields the full event
stream. Events (`SseEvent`, a discriminated union on `type`):

| type | payload | meaning |
|---|---|---|
| `text` | `delta` | streamed assistant text |
| `tool_call` | `id, name, args` | model requested a tool |
| `approval_request` | `id, toolCall` | a tool needs human approval |
| `approval_resolved` | `id, decision` | auto- or human-resolved |
| `tool_result` | `id, result, isError` | tool output |
| `diff` | `path, unified` | file-edit unified diff |
| `token_usage` | `in, out, costUsd?` | per-turn usage |
| `yolo` | `remainingSec` | YOLO countdown tick |
| `error` | `message` | run error |
| `done` | — | turn complete |

The client POSTs user messages to `/api/chat/send` and approvals to
`/api/approvals/:id`.

## Learning system: what is protected

The learning system injects two kinds of stored text into prompts: lessons
(`lessons.json`) and accepted skills (`skills/*.md`, listed with a sha256 in
`skills-manifest.json`). Only a skill whose current file matches its manifest
entry is injected, so the manifest is what has to be protected.

Blocked:
- The agent's file tools (`write_file`, `edit_file`) refuse any path that
  resolves (realpath, symlinks followed) under the data home's guarded files —
  `config.json`, `secrets.json`, `token`, `mcp-servers.json`, `mcp.json`,
  `agents/`, `lessons.json`, `skills/`, `skills-manifest.json` — in every
  approval mode, yolo included, even when a workspace root contains the data home.
- A shell command that names the data home path is denied in every mode (the
  same substring check the token file gets).
- A self-build that changes any guarded file fails. If the change is to
  `skills/`, the manifest or `lessons.json`, those files are moved to
  `<home>/quarantine/<build-id>/` and the previous versions restored. The
  server's own writes during a build (a turn applying a lesson, Accept,
  Remove) are recognised and do not fail it. Timing: without bwrap the guard
  only checks at the setup / engine / verify step boundaries, so a chat turn
  during a long unsandboxed engine step can still read a planted skill before
  it is quarantined. With bwrap, setup and verify run with the data home
  hidden (a tmpfs over it), so they cannot plant anything there.
- A skill file added or edited by hand is listed as unreviewed/modified and
  not injected until it is accepted from an Evolve proposal.

Not blocked:
- A shell command that runs (one you approve, or any under `yolo`) and
  reaches the data home without spelling its path (a relative path, a
  variable, a script) can still write the skills and the manifest, just as it
  can write `config.json` today. The denylist is a last resort, not a
  sandbox: keep the data home outside every workspace root, read a shell
  command before you approve it, and where this matters do not use `yolo` or
  approve the shell tool "for session".
- The shell data-home check is a substring match on the command text, so a
  different spelling of the same directory (a symlink to it, `..` segments,
  a differently-cased path on macOS/Windows) gets through.
- A hard link into the data home made from a workspace root (only possible
  through shell) is not caught by the file tools' realpath check.
- Other software running as the same OS user.

## Learning from you (wave 3)

```
browser sensor ──(capture secret)──► /api/capture/events ─► sanitize ─► capture/events.jsonl (pruned)
                                                                              │
CI Engine view ◄── /api/capture/candidates ◄── miner (sequence/hotspot/dwell/loop)
      │ "Add to backlog"                                                   ▲ before/after check
      ▼                                                                    │
backlog (queued) ──(self-build job a human enables, or a manual run)──► build ──(human Accept)──► userscripts hub
assistant histories ──(bounded, read-only)──► Insights ──"Save as skill"──► evolve staging ──(human Accept)──► skill
```

Every arrow that changes what runs (a build starting, a build merging, a
skill going live) is a human action. The ingest is the only route that does
not take the UI token; it takes a per-install capture secret instead, mounted
with its own body parser before the app-wide one (like the webhook route).

## Operating picture and the Pipeline (wave 4)

```
stores (builds, backlog, MCP, scheduler, briefs, notes) + git status(sync.repos) + plugin cards
        └──► command-centre.ts ──► GET /api/command-centre/snapshot ──► Command Centre (top)
commands.json ──► commands.ts ──► denylist (every mode) ──► argv guard ──► audit ──► spawn(shell:false)

capture ─► mine ─► backlog (queued) ─► pick agent ─► pickedAt (top of the queue) ─► self-build job ─► build
                                          │ tools: list_candidates, record_decision only      │
                                          ▼                                                    ▼ human Accept / Reject
                                pipeline-trace.jsonl ◄──────────────── outcome line ◄──────────┘
```

The snapshot and the Pipeline only read; each number comes from the store
that owns it, so it equals that feature's own API. The pick agent runs on
the app's provider boundary with no tool registry, sandbox or approval
engine: the server executes only its two tools, and its only effect is
`pickedAt` on a still-queued backlog item. A chat send writes one row to the
runs ledger (`runs.jsonl`), and the files its tools wrote (taken from the
orchestrator's `diff` events, emitted only after a successful write) are
that session's artifacts. Session export writes markdown only inside
`vault.root`. `commands.json` and `presets.json` are user-edited and guarded
like plugins; `runs.jsonl` and `pipeline-trace.jsonl` are server-written and
closed to agent file tools.

S4 adds the Artifacts view (`server/artifacts/api.ts`, `web/src/pages/Artifacts.tsx`):
one newest-first list merged from the runs ledger (chat tool writes), each
build's committed diff (`git diff --name-only base..head`, cached) and
`artifacts.jsonl` (CLI panel saves, appended through `cli-run.ts`'s
`onSaved`). Paths leave the server only as a workspace root id plus a
relative path (`Files.locate`); bytes stream through `/files/raw` (or
`/artifacts/raw` for a worktree outside the roots) with an extension type
allowlist, nosniff and a sandbox CSP. The preview pane is shared with Files
(`web/src/components/FilePreview.tsx`). See CONFIG.md, Artifacts.

## Web

A single zustand store owns bootstrap/auth, config/agents/providers/models, the
session list, the per-pane composer selections + draft, the split-pane layout,
theme, the YOLO grant lifecycle, and the per-session chat runtime. Each open
session has one `EventSource`; incoming events fold into render-ready items.

## Tests

- `npm test` — Vitest unit + API tests over the deterministic `mock` provider,
  plus `scripts/leak-scan.mjs`. No test needs real credentials or network.
- `npm run e2e` — Playwright drives the SPA against a real server started on a
  random port with a temp data home (see `e2e/boot.ts` + `e2e/fixtures.ts`),
  covering send/stream, tool + approval cards, YOLO (countdown, expiry, denylist
  block), the optimiser diff, split panes, agent switch, and session persistence
  across a server restart. It also writes the screenshots in `docs/screenshots/`.
