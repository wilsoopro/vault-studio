# Vault Studio features

Every view and feature, one paragraph each. For a short overview see the [README](../README.md).

## Start here: connect, work, review

Open **Connections** in the left navigation for Claude Code, Kiro CLI,
Antigravity CLI, Codex CLI, AWS/Bedrock and reviewed context imports. Sign in
with the official CLI on the same host and user as Studio, then enable it. No
provider is configured on a fresh install; installation and saved settings never
count as verified model access.

- [Account and connection setup](CONNECTIONS.md)
- [Integration and security audit](AUDIT-2026-10-12.md)

**Current release limit:** this is not a drop-in agent gateway or an ECC
runtime. Gateway sessions/approvals are not connected. Importing a skill does not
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
  denylist that always blocks catastrophic commands even in YOLO. The
  composer's approval menu says what each mode does; on an agent CLI it says
  the CLI only reads and uses its own permissions.
- **Model picker:** one chip for provider and model under the message box:
  search across providers, favourites and recent picks, models grouped by
  family with Kiro's credit rates, and each provider's list state (ready,
  signed out with the sign-in command, failed with Retry). A pick the provider
  no longer offers is kept and shown, never swapped.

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
  [docs/INBOX-SETUP.md](INBOX-SETUP.md).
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
  before/after check writes a plain-English time-saved note. The build list/diff viewer is on the **Projects**
  page.
- **Userscripts:** one place to install the capture sensor, your own scripts,
  and any userscript an accepted build made (only when it has real `@match`
  lines and no placeholder markers). Export your scripts as a pack file and
  import someone else's (dry run first; the capture sensor and its secret
  never leave): see [Sharing userscripts](CONFIG.md#sharing-userscripts-packs).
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
  See [docs/CALENDAR-HUB.md](CALENDAR-HUB.md).
- **Money (optional):** a PIN-locked bank and budget dashboard for Australian
  banks, in Apps → Money with a card on Home. **Excluded by default**: set
  `"apps": { "money": true }` in config.json and restart to install it. Import
  OFX, QIF or CSV exports from any bank or sync Up Bank with a read-only token,
  add manual accounts for net worth, and set budgets; all analysis is worked
  out on this computer. Data is kept in an AES-256-GCM vault opened by your PIN
  plus Windows DPAPI, with a recovery key, and only this computer can use it
  (paired phones get 403). See [docs/MONEY.md](MONEY.md).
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
  [docs/DESKTOP-APPS.md](DESKTOP-APPS.md).
- **CLI:** a small terminal for one command at a time. It runs an argv list
  with no shell, streams the output (capped and cleaned of secrets) and can
  save a run into your notes vault. Shell strings are off unless you turn them
  on, and even then each one runs only after you approve that exact text.
- **Voice commands:** a command HUD in Studio:
  type or say a command (open a view, the time, build status, open a link).
  Open it from the floating orb, **Ctrl+Alt+J** or the Voice commands view. Commands
  come from `<home>/jarvis/actions.json` (same schema as the desktop agent's;
  import yours in Settings → Voice commands) or the generic example set. Voice uses the
  browser's speech service (Chrome, Edge or Safari; typing works everywhere).
  When your words match no phrase and a model is configured, Voice commands asks it
  which of your commands you meant, shows how it read you, and waits for
  Confirm before anything that opens a link or runs on the laptop.
  Honest limits: launching desktop apps and PowerShell commands are Windows
  only. They run only when the desktop agent is online on
  `127.0.0.1:8765` of the Studio host; otherwise Voice commands says so and runs
  nothing. Studio never spawns them itself.
- **Settings → Home:** your name and timezone (with a greeting preview), work
  hours, the whole Morning brief block and the CLI panel limits, checked with
  the same validators the server uses before they are saved.
- **Navigation:** a left rail grouped like the old Vault sidebar — Overview
  (Home, Connections, Brief, Calendar, Brain), Workspace (Chat, Command Centre, Voice commands, Pipeline, CI
  Engine, Projects, Userscripts, Panels) and System (Sessions, Insights, Memory,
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
