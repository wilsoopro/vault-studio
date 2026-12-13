# Vault Studio features

Every page and feature, one paragraph each. For a short overview see the [README](../README.md).

## The menu

The menu starts in **Simple view** with six pages: **Home**, **Chat**,
**Projects**, **Vault Brain**, **Connections** and **Settings**. **Show all
tools** at the bottom of the menu switches to eight destinations that hold every
page; **Simple view** switches back.

| Destination | Pages |
|---|---|
| Home | Home |
| Chat | Chat |
| Work | Command Centre, Desktop apps, Specs, Pipeline, Projects, CI Engine, Userscripts, Site Decoder, Voice commands, CLI, Health, Services, Panels, Automations |
| Inbox | Inbox, Daily brief, Calendar, Calendar Hub |
| Knowledge | Vault Brain, Memory, Files, Artifacts, Lessons |
| Activity | Sessions, Insights, Usage |
| Connections | Connections |
| Settings | Settings |

Four pages are left out of the menu until they can be used: **Panels** with no
plugin installed, **Site Decoder** unless its separate program is set up,
**Desktop apps** anywhere but Windows, and **Voice commands** until you turn it
on in Settings. Everything below that is
not one of the six Simple view pages is under **Show all tools**.

## Start here: connect, work, review

Open **Connections** for Claude Code, Kiro CLI, Antigravity CLI, Codex CLI, AWS
Bedrock and your apps. Sign in with the AI tool's own sign-in, on the same
computer and user as Vault Studio. No AI is set up on a fresh install, and a
saved setting is not proof that a chat will work: send one small chat to check.

- [Account and connection setup](CONNECTIONS.md)
- [What is and is not protected](SECURITY.md)

**Limits to know:** an AI tool (Claude Code, Codex CLI, Antigravity CLI, Kiro CLI)
runs its own tools under its own permission settings, not Vault Studio's approval
cards. Importing a skill imports its text only, not hooks, rules or plugins.

**Windows and macOS:** Vault Studio is tested on Linux. Windows is a preview: the
built-in shell tool is switched off there on purpose. macOS has not been tested.
Boxing in shell commands and builds needs Linux with bubblewrap; a list of allowed
folders alone does not isolate a program that is already running.

- **Your AI:** Claude Code, Codex CLI, Antigravity CLI (Gemini) and Kiro CLI with
  your own sign-in; AWS Bedrock (sign in with AWS, access keys or a Bedrock API
  key); the Anthropic API; and any OpenAI-compatible endpoint, including local
  models (Ollama, LM Studio). A built-in **Demo AI** only repeats your message;
  the tests use it.
- **Agents:** JSON specs with a system prompt, tool allowlist, and default
  safety level. Three example agents ship built in; create your own in
  Settings → Assistant → Agents.
- **Tools:** read/write/edit files, list/glob/grep, a cwd-scoped shell, web
  fetch, a todo list, a note store, and `spawn_subagent`, plus any MCP stdio
  servers you configure. File tools are confined to your configured workspace
  roots.
- **Safety level:** **Ask me**, **Ask before changes**, **Don't ask**, and
  **No limits (timed)**, which sits behind **More** in the chat's safety menu.
  A denylist blocks catastrophic commands at every level. The menu says what
  each level does; on an agent CLI it says the CLI only reads and uses its own
  permissions. In config files the four levels are `ask`, `trust-reads`,
  `trust` and `yolo`.
- **Model picker:** one chip for provider and model under the message box:
  search across providers, favourites and recent picks, models grouped by
  family with Kiro's credit rates, and each provider's list state (ready,
  signed out with the sign-in command, failed with Retry). A pick the provider
  no longer offers is kept and shown, never swapped.

- **Home:** a greeting (your `displayName`, in your `timezone`), one line that
  says what to do next, and two buttons: **Continue setup** (**Start a chat**
  once setup is done) and **Open Projects**. Until setup is done a **Setup X
  of 5** bar opens the setup again. In Simple view the rest of the page is
  **Pick up where you left off**: your five most recent chats and the active
  project. With **Show all tools**, Home instead shows four counts (sessions
  today, builds to review, the next automation, active lessons), a **Get
  started** checklist, today's note from your notes vault and today's inbox,
  and every page carries a one-line intro you can dismiss.
- **Plugins:** private panels live in your data home
  (`$VAULT_STUDIO_HOME/plugins/<id>/plugin.mjs`), never in the repo, and render
  in a sandboxed frame in the **Panels** view.
- **Morning brief:** an automation template that reads your unread mail through
  your own mail MCP server (read-only), sorts it into Needs action and FYI and
  drafts replies. A draft is sent to Slack only after you approve its own card,
  at every safety level, the timed one included.
- **Inbox:** a Home card with today's follow-ups (email, Slack, tasks) from your
  daily note and the Morning brief, with filter chips, dismiss and undo.
- **Email drafts and sending:** Inbox → Messages reads your mail through your own
  mail server (Settings → Tools & connections → Apps), lets you write a draft, and can send it through
  that server's send tool. Sending is off until you set the tool, and each
  message goes only after you approve its own card. Nothing is sent
  automatically.
- **Inbox set up:** Inbox → Set up makes a small notes vault and schedules the
  Daily brief, one click per step. Mail, calendar and Slack are added in
  Settings → Tools & connections → Apps and chosen in Settings → Workspace → Home and notes. See
  [docs/INBOX-SETUP.md](INBOX-SETUP.md).
- **Vault Brain:** a map of your projects (built from each project's STATE.md,
  FEATURES.md, BACKLOG.md and journal/) with tag connections and full-text
  search.

  ![Vault Brain with one project made from a starter note](screenshots/brain.png)
- **Projects:** one list of your projects. An open project shows its folder,
  notes, tasks and recent builds, with **Start a build**.

  ![The Projects page with one project open: folder, notes, tasks and recent builds](screenshots/projects.png)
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
  the Daily brief's tasks and your week's repeating pattern. Rules set importance,
  reminders (desktop, browser or your own Slack DM, never in quiet hours) and
  drafts written to your vault; a draft is sent only after you approve a card.
  See [docs/CALENDAR-HUB.md](CALENDAR-HUB.md).
- **Money (optional):** a PIN-locked bank and budget dashboard for Australian
  banks, under the **Apps** group the menu gains once it is on, with a card on Home. **Excluded by default**: set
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
  command on the quick-launch dock on the Command Centre and, with **Show all
  tools**, on Home).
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
  It is off until you tick **Turn on Voice commands** in Settings → Assistant →
  Advanced. That adds a Voice commands button to the top bar and makes
  **Ctrl+Alt+J** open it, and puts the Voice commands page under Work. Until
  then all of it is off, and a direct link to the page shows one line. Commands
  come from `<home>/jarvis/actions.json` (same schema as the desktop agent's;
  import yours in Settings → Assistant → Advanced) or the generic example set. Voice uses the
  browser's speech service (Chrome, Edge or Safari; typing works everywhere).
  When your words match no phrase and a model is configured, Voice commands asks it
  which of your commands you meant, shows how it read you, and waits for
  Confirm before anything that opens a link or runs on your computer.
  Honest limits: launching desktop apps and PowerShell commands are Windows
  only. They run only when the desktop agent is online on
  `127.0.0.1:8765` of the Studio host; otherwise Voice commands says so and runs
  nothing. Studio never spawns them itself.
- **Settings:** four groups, each with an **Advanced** part that starts closed.
  **Tools & connections**: Your AI and Apps; Advanced holds the board of every
  tool, AI services and prices, AI tools on this computer and Skills.
  **Workspace**: Folders, and Home and notes (your name and timezone, work
  hours, the notes vault, the Morning brief block and the command panel
  limits); Advanced holds the Command Centre's code projects, retention and
  Data & privacy. **Assistant**: Safety level and Agents; Advanced holds the
  timed "No limits" setting and Voice commands. **Look & devices**: Appearance
  and Phone; Advanced holds Updates.

  ![Settings, Tools & connections, Your AI: the AI for new chats and the AWS Bedrock sign-in card](screenshots/settings-your-ai.png)

  ![Settings, Tools & connections, Apps: one Connect button per app](screenshots/settings-apps.png)
- **Site Decoder:** not available yet. Site Decoder needs a separate program
  that is not public yet. Its page stays hidden until that program is set up;
  a direct link to it shows "This tool needs a program that is not installed."
  with a **Set its location** button. Vault Studio does not search folders
  for the program.

  Setup is three questions in Settings → Tools & connections → Advanced →
  Site Decoder, and each answer is saved as you give it:

  1. **Where is the program?** **Find it for me** looks where programs are
     normally installed. **Choose the file** lets you click the program file
     in your home folder or an allowed folder.
  2. **Which AI should it use?** You can leave this alone: **Let the program
     choose** is already picked. Or pick a model from your own AWS Bedrock
     service. Either way the program needs an AWS sign-in.
  3. **Turn it on.** **Check it works** starts the program once and makes
     sure it is the right one. You get a tick, the program's version and an
     **Open Site Decoder** button, or one red line that says what is wrong
     and what to press.

  The typed-in boxes and the less common settings (where it keeps its files,
  extra options, extra settings it reads) are under closed folds. On the
  page you type a web address and what you want, press **Start decoding**,
  and get a report, the screens, the data and the saved steps.
- **Navigation:** the menu described at the top of this page. A page opened by
  a link, a shortcut or the command palette while in Simple view shows as a
  seventh entry tagged **Not in menu**. Every page is a `?view=` link.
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
