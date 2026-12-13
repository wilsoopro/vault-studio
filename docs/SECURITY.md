# Vault Studio security model

What Vault Studio enforces, and where its limits are. For a summary see the [README](../README.md). To report a security problem, see [SECURITY.md](../SECURITY.md) in the top folder.

This page uses the config names of the safety levels: `ask` is **Ask me**, `trust-reads` is **Ask before changes**, `trust` is **Don't ask**, and `yolo` (also written YOLO) is **No limits (timed)**. `bwrap` is the bubblewrap program, which is used on Linux only.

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
  read any file your account can, the login token included**. A shell command
  needs your approval in `ask`, `trust-reads` and `trust`; only `yolo` runs
  it without asking, and so does approving the shell tool "for session" in
  any mode. With `bwrap` a command can
  still read files outside the roots that are not hidden; it can write only
  inside them and its own throwaway folder. An **agent-CLI provider** (Claude
  Code, Codex CLI, Antigravity CLI) opens files under its own rules, not
  these: Vault Studio starts it in a root and, for chat, in that CLI's
  read-only, default or review mode, which limits what it changes, not what
  it reads. Kiro CLI is the exception: its file
  tools are held to the roots by a per-run profile.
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
- An agent CLI cannot be the chat AI for an agent that has a tool list or an
  MCP server list. Vault Studio refuses the chat, because the CLI controls its
  own tools and the list could not be enforced. A sub-agent never inherits the
  timed "No limits" mode.
- **Stop** ends a run; it is not an undo. Changes a tool made before you
  pressed it stay as they are.
- The catalogue is read-only (GET routes only, no install). An entry is
  served only when its file is a regular file inside `catalog/` whose sha256
  matches the manifest; its text is cleaned, redacted and shown as plain text.
