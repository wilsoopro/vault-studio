# Your first 30 days with Vault Studio

One small job a day. Five to fifteen minutes each. No coding needed.

By Day 30 you will have a safe install, a daily routine, a recorder that
suggests what to automate, one build you reviewed yourself, and a setup you
can share.

## Read this first

- **Where it is tested.** Vault Studio is tested on Linux. Windows is a
  preview and macOS has not been tested. On Windows the built-in shell tool is
  switched off, and builds may fail, so Linux or WSL is the safer place for
  Week 4.
- **Nothing calls a model on a fresh install.** No AI is set up and the
  kill switch is on. <!-- docs/DESKTOP.md, "What it is, and is not" -->
- **You bring your own accounts.** Model, mail and calendar sign-ins are
  yours. The app ships with none.
- **How this guide was checked.** Page and button names were read from the
  app's source and docs. They were not clicked through with real mail,
  calendar or model accounts. Steps that need a real account are marked
  **(unverified with a real account)**. If your screen differs, trust the
  screen and open an issue.
- **About the source notes.** The hidden comments next to a claim name the
  file it came from. They were written against an older copy of the code, so
  the line numbers are no longer exact, and notes that cite `README.md` refer
  to text that now lives in `docs/FEATURES.md`, `docs/SETUP.md`,
  `docs/SECURITY.md` and `docs/AUTOMATIONS.md`. The file and section name are
  the stable reference.
- **This guide uses the full menu.** The menu starts with six pages. On Day 1
  you press **Show all tools**, and the rest of the guide assumes it is on.
- **You never have to finish a day.** Every day ends in a safe state. Skip
  any day you do not need.

## The 30 days on one page

| Day | Goal | Minutes | Where |
|---|---|---|---|
| 0 | Install and open the app | 15 to 30 | A terminal, then your browser |
| **Week 1** | **Get set up and safe** | | |
| 1 | Find your way around the menu | 5 | Home |
| 2 | Find the kill switch | 5 | Work → Command Centre |
| 3 | Connect a model | 15 | Settings (setup wizard) |
| 4 | Set a monthly spending limit | 5 | Activity → Usage |
| 5 | Choose the folders the app may touch | 10 | Settings → Workspace → Folders |
| 6 | Send your first chat with Ask me on | 10 | Chat |
| 7 | Know what stays on your computer | 10 | Settings → Workspace |
| **Week 2** | **Make it your daily driver** | | |
| 8 | Create a notes vault and capture a line | 10 | Inbox → Set up, then Home |
| 9 | Read the Command Centre in one minute | 5 | Work → Command Centre |
| 10 | Run your first Daily brief | 10 | Inbox → Daily brief |
| 11 | Add a calendar feed | 10 | Inbox → Calendar Hub |
| 12 | Turn on reminders with starter rules | 10 | Inbox → Calendar Hub |
| 13 | Tour the Inbox and schedule the brief | 10 | Inbox |
| 14 | Get around faster | 5 | Anywhere |
| **Week 3** | **Automate** | | |
| 15 | Decide what the recorder may see | 10 | Work → CI Engine |
| 16 | Turn capture on and install the browser sensor | 15 | Work → CI Engine |
| 17 | Check and control your recorded data | 5 | Work → CI Engine |
| 18 | Install a userscript and export a pack | 10 | Work → Userscripts |
| 19 | Create an automation from a template | 10 | Work → Automations |
| 20 | Use Voice commands | 5 | Voice commands |
| 21 | Review your first candidates | 10 | Work → CI Engine |
| **Week 4** | **Build and share** | | |
| 22 | Create a build project | 10 | Work → Command Centre |
| 23 | Run a build and review the diff | 15 | Command Centre, then Projects |
| 24 | Fill the backlog | 10 | Command Centre, then Pipeline |
| 25 | Write a spec | 15 | Work → Specs |
| 26 | Connect one app | 15 | Settings → Tools & connections → Apps |
| 27 | Read mail and calendar, read-only | 10 | Inbox → Messages, then Calendar |
| 28 | Share your setup safely | 10 | Userscripts, Lessons, Settings |
| 29 | Review your month | 10 | Activity → Usage, then CI Engine |
| 30 | Decide what stays on | 10 | Work → Command Centre |

Words used in this guide:

- **Model**: the AI that answers. You connect your own.
- **Kill switch**: one button that pauses everything that runs on its own.
- **Vault**: a folder of plain text notes on your computer.
- **MCP server**: a connector that lets the app read from another service,
  such as your mail, with your own sign-in.
- **Build**: a piece of work an agent does in a copy of your project. Nothing
  is merged until you accept it.

---

## Day 0: Install and open the app (15 to 30 minutes)

**Goal:** the app is running on your computer and open in your browser.

You need Node.js 22 or newer (22.5 or newer for the Memory page).

1. Download the code from GitHub and unzip it, or clone it:
   `git clone https://github.com/wilsoopro/vault-studio.git`
2. In the Vault Studio folder, run the one start command:
   - Windows: double-click `START.cmd`. If Node.js is not installed,
     double-click `INSTALL.cmd` once first; it offers to install it.
   - Mac or Linux: `sh start.sh`
   - Any system: `npm start`
3. Wait. The first run installs what is missing and builds the app, which
   takes a few minutes. Then the app opens in your browser.
   <!-- docs/INSTALL.md, "What it does" -->
4. A setup opens. Press **Finish later** for now; you will come back to it
   on Day 3.

**You are done when** you can see the Home page with a greeting at the top.

**If it goes wrong:** if no browser opens, copy the link printed in the
terminal into a browser within two minutes. More faults and fixes are in
[INSTALL.md](INSTALL.md). If you only want to look around first, use
`START.cmd --preview` on Windows or `npm run preview:local` anywhere, which
opens a read-only preview.

Two rules from Day 0:

- The login link and token give full control of the app. Never share them.
  <!-- README.md:309-323 -->
- The desktop launcher keeps its data in a folder called `.desktop-data`.
  Never share that folder either. The launcher is not a sandbox.
  <!-- START-HERE.md:53-57; docs/DESKTOP.md:8 -->

---

# Week 1: Get set up and safe

This week you learn where things are and put the guard rails in place. You
do not automate anything yet.

## Day 1: Find your way around the menu (5 minutes)

**Where:** Home

**Goal:** know where everything lives.

1. Look at the menu on the left. It starts with six pages: **Home**,
   **Chat**, **Projects**, **Vault Brain**, **Connections** and
   **Settings**. <!-- web/src/lib/views.ts, SIMPLE_VIEWS -->
2. At the bottom of the menu press **Show all tools**. The menu now has
   eight destinations: **Home**, **Chat**, **Work**, **Inbox**,
   **Knowledge**, **Activity**, **Connections** and **Settings**. Leave it
   on for the rest of this guide. **Simple view** switches back.
   <!-- web/src/lib/views.ts, the destinations list; web/src/components/NavRail.tsx -->
3. Click each one once. Each page shows a one-line intro at the top. Read it,
   then dismiss it if you like. <!-- web/src/lib/section-intro.ts -->
4. Go back to **Home**. Find the **Get started** checklist. It ticks items
   off as you complete them over the next weeks.
   <!-- web/src/components/GetStarted.tsx:49-93 -->

**You are done when** you can say which destination holds your mail (Inbox)
and which holds your builds (Work).

**If it goes wrong:** if a page named in this guide is missing from the menu,
check that **Show all tools** is on. Three pages stay hidden when this
computer cannot use them: Panels, Site Decoder and Desktop apps.

## Day 2: Find the kill switch (5 minutes)

**Where:** Work → Command Centre

**Goal:** know how to pause everything in one click.

1. Open **Work**, then **Command Centre**.
2. Scroll to **Build loop controls**.
3. On a fresh install it reads **Everything is paused** and the button says
   **Resume everything**. Do not press it yet.
   <!-- web/src/pages/CommandCentre.tsx:63-113 -->
4. Read what it covers. It pauses scheduled jobs, webhooks and new builds. It
   does not stop a chat you start yourself.
   <!-- docs/CONFIG.md "Voice commands understanding", line 1631 -->

**You are done when** you can find the kill switch without help.

**If it goes wrong:** if it reads **Automations and builds are running
normally**, press **Pause everything**. You can resume later.

## Day 3: Connect a model (15 minutes)

**Where:** Settings (setup wizard)

**Goal:** the app can reach one model that you chose.

1. If the setup wizard is not open, go to **Settings** and press
   **Run setup again**. <!-- web/src/pages/Settings.tsx:963 -->
2. On the first screen, **Which AI do you use?**, click the AI you already
   use (Claude, ChatGPT (Codex), Gemini, Kiro or AWS Bedrock) and press
   **Next**.
   <!-- web/src/components/SetupSteps.tsx (AiStepView) -->
3. On **Sign in**, press **Sign in** and finish in the window that opens.
   Studio checks by itself; a green **Signed in** tick appears. If the tool
   says **Not installed**, press **Install** first, then **Check again**.
   For AWS Bedrock, use the sign-in card and press **Test connection**.
   <!-- web/src/components/SetupSteps.tsx (SignInStepView) -->
4. Press **Next**.
5. Press **Finish later**. You will do folders on Day 5; the wizard resumes
   on the step you left.

**You are done when** the Sign in step shows the green **Signed in** tick
and **Next** moves on without a red line (a tool whose sign-in cannot be read
says so and still moves on).

**If it goes wrong:** a passing check only proves the app can find the tool
(or list models). It does not prove a chat will work. <!-- README.md:473 --> You will prove that on
Day 6. **(unverified with a real account)**

## Day 4: Set a monthly spending limit (5 minutes)

**Where:** Activity → Usage

**Goal:** the app warns you, or stops, before a bill surprises you.

1. Open **Activity**, then **Usage**.
2. Find **Set a monthly budget**. <!-- web/src/pages/Usage.tsx:124 -->
3. Type an amount you are comfortable with.
4. Choose **Warn** to see a meter, or **Block** to refuse paid calls once
   the limit is reached. <!-- README.md:481-484 -->
5. Save.

**You are done when** the Usage view shows your budget.

**If it goes wrong:** if spend shows as unknown, load prices first
(**Settings**, **Tools & connections**, **Advanced**, **Model prices**). A
local model costs nothing, but set a budget anyway in case you add
a paid provider later.

## Day 5: Choose the folders the app may touch (10 minutes)

**Where:** Settings → Workspace → Folders

**Goal:** the app can only read and write where you say.

1. Make one new, empty folder for this month. Call it something like
   `studio-work`.
2. Open **Settings**, then **Workspace**, then **Folders**.
3. Press **Add folder**, pick your new folder, then press
   **Use this folder**. <!-- web/src/pages/Settings.tsx:983-1031 -->

**You are done when** your folder is in the list and nothing else is.

**If it goes wrong:** the app refuses your home folder, a whole disk and
folders that hold credentials. That is on purpose. Pick a smaller folder.
<!-- README.md:500-502 -->

## Day 6: Send your first chat in ask mode (10 minutes)

**Where:** Chat

**Goal:** one real answer from your model, with you approving every action.

1. Open **Chat**.
2. Under the message box, press the approval chip (the third chip, after the
   agent and the model). <!-- web/src/components/ApprovalPicker.tsx -->
3. Choose **Ask me**. At this safety level the app asks before every
   action. <!-- web/src/lib/approval-modes.ts, SAFETY_WORDS -->
4. Type: `List the files in my workspace folder and tell me what you see.`
5. Press **Send**.
6. An approval card appears before the app reads anything. Read it, then
   approve it.

**You are done when** you get an answer that names your empty folder.

**If it goes wrong:** if nothing comes back, the model sign-in is the usual
cause. Open **Settings**, then **Tools & connections**, open **Advanced**
and press **Check all**. <!-- docs/CONNECTIONS.md:24-33 --> A real chat may cost a
little money. <!-- START-HERE.md:64 -->

## Day 7: Know what stays on your computer (10 minutes)

**Where:** Settings → Workspace

**Goal:** you can explain where your data is and who can reach the app.

1. Open **Settings**, then **Workspace**, and open **Advanced**. Find
   **Data & privacy**. Read the list of what the app stores and what can be
   shared. <!-- docs/SETUP.md, "Sharing" -->
2. Open **Look & devices**, then **Phone**. Find **Paired devices**. It
   should be empty.
3. Optional: press **Log in my phone**. Scan the code with your phone. The
   code works once and lasts two minutes. <!-- README.md:309-323 -->
4. If you paired a phone, find it under **Paired devices** so you know how to
   revoke it.

**You are done when** you know two things never to share: the login token
and the app's data folder.

**If it goes wrong:** the app listens on your own computer only. A phone must
be on a network that can reach it. <!-- README.md:541 --> The phone flow has
not been checked on a physical phone. <!-- docs/DESKTOP.md:32 -->

### Week 1 self-check

1. Where is the kill switch, and what does it not stop?
2. What does a passing **Test connection** prove?
3. Which folders can the app touch?

Answers: (1) Work → Command Centre, under Build loop controls. It does not
stop a chat you start yourself. (2) Only that the app can list models. (3)
Only the ones under Settings → Workspace → Folders.

---

# Week 2: Make it your daily driver

This week the app earns its place in your morning. You add notes, a brief
and a calendar. Everything here reads. Nothing sends.

## Day 8: Create a notes vault and capture a line (10 minutes)

**Where:** Inbox → Set up, then Home

**Goal:** you have a place for notes and one line saved in it.

1. Open **Inbox**, then the **Set up** tab.
   <!-- web/src/pages/Inbox.tsx:506-535 -->
2. In step 1 press **Create my vault**. This makes a `Vault` folder inside
   your first allowed folder, with a note for today. Nothing that already
   exists is overwritten. <!-- docs/INBOX-SETUP.md:19 -->
3. Go to **Home**. Find the **Quick capture** card.
4. Type one line, for example `call the venue about Friday`, and save it.
5. Look at the **Today's note** card. Your line is there.
   <!-- README.md:198-200 -->

**You are done when** your line shows in Today's note.

**If it goes wrong:** if Home says **No vault connected**, go back to
Inbox → Set up and press **Check again**.

## Day 9: Read the Command Centre in one minute (5 minutes)

**Where:** Work → Command Centre

**Goal:** you can tell at a glance whether anything needs you.

1. Open **Work**, then **Command Centre**.
2. Read the four tiles at the top: **Needs action**, **Attention**,
   **Healthy** and **Domains**. <!-- README.md:99-104 -->
3. Read the cards below. Each card is one area: Today, Build loop, Data
   Connectors, Automations, Sync, Services, Voice commands and Workflow recorder.
   <!-- server/command-centre.ts:70 -->
4. Find the card that reports the kill switch. It should still say paused.
   <!-- docs/CONFIG.md "Command Centre, Command Deck and Pipeline", lines 956-961 -->

**You are done when** you can say what "Needs action" shows right now.

**If it goes wrong:** a card that says something is not set up is not an
error. It is telling you what a later day in this guide will add.

## Day 10: Run your first Daily brief (10 minutes)

**Where:** Inbox → Daily brief

**Goal:** one short summary of your day, made on demand.

1. Open **Work**, then **Command Centre**. Press **Resume everything**, then
   **Resume**. Manual runs are refused while the kill switch is on.
   <!-- server/automations/api.ts:474-483 -->
2. Open **Inbox**, then **Daily brief**.
3. Press **Create and run**. Next time the button reads **Run now**.
   <!-- web/src/pages/Brief.tsx:283-331 -->
4. Read the two columns: **Needs action** and **FYI**.
5. If you want everything paused again, go back and press
   **Pause everything**.

**You are done when** the brief shows at least one line, even if it only
says there is little to report.

**If it goes wrong:** the brief needs a model reached through an API
provider. <!-- docs/INBOX-SETUP.md:20 --> If it fails, repeat Day 3. A thin
brief is normal today: you have one note and no mail yet.
**(unverified with a real account)**

## Day 11: Add a calendar feed (10 minutes)

**Where:** Inbox → Calendar Hub

**Goal:** your calendar shows inside the app, read-only.

1. In your calendar service, copy the private feed address for your
   calendar. It is often called an iCal or ICS link.
   <!-- docs/CALENDAR-HUB.md:45-47 -->
2. Open **Inbox**, then **Calendar Hub**.
3. Press **Add a source** and choose **Calendar feed (ICS link)**.
4. Paste the link and save.
5. Press **Sync now**. <!-- web/src/pages/CalendarHub.tsx:1221 -->

**You are done when** your next few events show in the agenda.

**If it goes wrong:** treat the feed link like a password. Anyone who has it
can read your calendar. The sync is one-way. The app never writes to your
calendar. <!-- docs/CALENDAR-HUB.md:11-12 -->

## Day 12: Turn on reminders with starter rules (10 minutes)

**Where:** Inbox → Calendar Hub

**Goal:** the app reminds you before the events that matter.

1. Open **Inbox**, then **Calendar Hub**.
2. Find the rules card and press **Add starter rules**.
   <!-- web/src/pages/CalendarHub.tsx:710-715 -->
3. Read each rule. Remove any you do not want.
4. Open the notifications card. Pick desktop or browser, then send yourself
   a test.
5. Check the quiet hours shown on the card.

**You are done when** the test reminder appears.

**If it goes wrong:** reminders only happen while the app is running, and a
browser reminder needs an open tab. <!-- docs/CALENDAR-HUB.md:324-325 --> The
kill switch pauses reminders too. <!-- docs/CONFIG.md "Calendar Hub", line 1220 -->

## Day 13: Tour the Inbox and schedule the brief (10 minutes)

**Where:** Inbox

**Goal:** the brief runs on its own at a time you pick.

1. Open **Inbox**. Look at the three tabs: **Today**, **Messages** and
   **Set up**. <!-- web/src/pages/Inbox.tsx:506-535 -->
2. Open **Set up**. In step 2 pick a time and the days you want.
3. Press **Turn on**. <!-- docs/INBOX-SETUP.md:20 -->
4. Press **Check again**. Read the result.
5. Open **Messages**. It will be empty until Day 26. Notice that sending is
   off. It stays off unless you turn it on yourself.
   <!-- docs/INBOX-SETUP.md:56-71 -->

**You are done when** Set up shows the brief is on with your time.

**If it goes wrong:** if Set up says the brief is on but paused, the kill
switch is on. Scheduled runs wait until you resume.
<!-- server/inbox-setup.ts:231-232 -->

## Day 14: Get around faster (5 minutes)

**Where:** Anywhere

**Goal:** reach any view in two seconds.

1. Press **Ctrl+K** (or **Cmd+K**). The command palette opens.
   <!-- web/src/App.tsx:4 -->
2. Type `calendar` and press Enter.
3. Scroll to the bottom of the menu. Press **Simple view** to see the six
   pages again, then **Show all tools** to bring the rest back. The app
   remembers your choice. <!-- web/src/lib/views.ts; web/src/components/NavRail.tsx -->

**You are done when** you can open the Command Centre without the mouse.

**If it goes wrong:** if the shortcut does nothing, click once on the page
first so the app has focus.

### Week 2 self-check

1. Does the app ever write to your calendar?
2. What must be true before **Run now** works?
3. Where does Quick capture put your line?

Answers: (1) No. Calendar Hub is one-way. (2) The kill switch must be off and
a model must be connected. (3) In today's note in your vault.

---

# Week 3: Automate

This week you let the app watch how you work, with your consent, and suggest
what to automate. You stay in control of what it sees.

## Day 15: Decide what the recorder may see (10 minutes)

**Where:** Work → CI Engine

**Goal:** you have chosen which sites and apps the recorder may see, before
it records anything.

1. Open **Work**, then **CI Engine**.
2. Find the **What gets recorded** card.
   <!-- web/src/components/CaptureRules.tsx:181-270 -->
3. Under websites choose one: **Record every site except the ones I block**
   or **Record only the sites I list**. If unsure, pick the second and list
   two sites you use for work.
4. Tick any **Quick blocks** you want.
5. Under desktop apps leave **Record which desktop apps I use** off for now.
6. Press **Save**.

**You are done when** the card shows your choice after you reload the page.

**If it goes wrong:** some sites are always skipped and cannot be turned on:
banking, payment, password manager, sign-in, government and health sites.
<!-- docs/CONFIG.md "What gets recorded", lines 647-727 --> The recorder never takes screenshots and
never reads the screen, window titles, file names or what you type.

## Day 16: Turn capture on and install the browser sensor (15 minutes)

**Where:** Work → CI Engine

**Goal:** the first events arrive.

Capture is off until you turn it on. <!-- docs/CONFIG.md "Capture (the Vault Capture sensor)", lines 581-600 -->

1. Open **Work**, then **CI Engine**. Find **Get the recorder working**. It
   has four steps. <!-- web/src/pages/CiEngine.tsx:309-455 -->
2. Step 1: press **Turn capture on**.
3. Step 2: press **Install in your browser**. In the desktop app the link
   opens in your default browser; if you work in another browser, press
   **Copy link** and open it there. The page names your browser and lists
   what to do: add a userscript manager (Tampermonkey or Violentmonkey) if
   it has none, press **Install Vault Capture**, then **Install** again on
   the manager's screen.
4. Step 3: in that browser open one of your allowed sites. A consent box
   appears. Choose **Turn on**. Click around for a minute. The install page
   changes to **Working** once events arrive.
5. Back in CI Engine press **Refresh**. Events are sent about every 10
   seconds.

**You are done when** step 3 of the checklist shows a tick and your browser
is listed under **Your data** with "last sent".

**If it goes wrong:** in Chrome, Edge, Brave or Opera, open the browser's
extensions page, choose **Details** on the userscript manager and turn on
**Allow User Scripts**. If no install screen opens, press **Copy the script
instead** on the install page and paste it into a new script in your
userscript manager. Do not install the sensor inside the desktop app window:
it is a private browser profile and records nothing. The desktop sensor is
a separate download, needs Python 3, and is Windows only for now. Skip it
this month if you are not on Windows.
<!-- web/src/pages/CiEngine.tsx:377 -->

## Day 17: Check and control your recorded data (5 minutes)

**Where:** Work → CI Engine

**Goal:** you know what was kept and how to delete it.

1. Open **Work**, then **CI Engine**.
2. Read the four numbers: **Events kept**, **Sites and apps**,
   **New candidates** and **Sensor installs**.
3. Open **Seen so far** on the **What gets recorded** card. If a site
   surprises you, press **Stop recording** next to it.
4. Find **Your data**. Note the three controls: **Revoke**, the delete
   control for stored events, and **Export**.

**You are done when** you can say how to delete everything the recorder
kept.

**If it goes wrong:** to stop at once, press **Turn capture off**. To remove
past events for a site as well, tick **Also delete what was already
recorded** when you block it.
<!-- web/src/components/CaptureRules.tsx:181-270 -->

## Day 18: Install a userscript and export a pack (10 minutes)

**Where:** Work → Userscripts

**Goal:** you know how small browser helpers are installed and shared.

1. Open **Work**, then **Userscripts**.
2. Pick any script in the list. Press **How to install** and read it.
3. Press **Install**. Your userscript manager asks you to confirm.
4. Press **Export pack**. A file is saved. <!-- README.md:91-95 -->
5. Open the file in a text editor. Check that it holds scripts only.

**You are done when** you have a pack file on disk.

**If it goes wrong:** the capture sensor and its secret are never included
in a pack, so do not expect to find them there. A pack holds at most 50
scripts of 512 KB each. <!-- docs/CONFIG.md "Sharing userscripts (packs)", lines 848-890 -->

## Day 19: Create an automation from a template (10 minutes)

**Where:** Work → Automations

**Goal:** one scheduled job that you created, tested and can switch off.

1. Open **Work**, then **Automations**.
2. On the **Templates** card find **Morning brief** and press
   **Create (disabled)**. <!-- README.md:739-807 -->
3. Under **Scheduled jobs** press **Edit** on the new job. Read its
   schedule and its approval mode.
4. Tick the box to enable it.
5. Press **Run now**. Then press **History** and read the run.

**You are done when** History shows one finished run.

**If it goes wrong:** **Run now** is refused while the kill switch is on
(see Day 10, step 1). Automations can never use a tool that sends. That is
by design, not a fault. <!-- README.md:739-807 -->

## Day 20: Use Voice commands (5 minutes)

**Where:** Voice commands

**Goal:** run three commands by typing or by voice.

1. Voice commands is off until you turn it on. Open **Settings**, then
   **Assistant**, open **Advanced** and tick **Turn on Voice commands**.
   <!-- web/src/components/JarvisSettingsSection.tsx:64; web/src/lib/jarvis.ts:25 -->
   Then press **Ctrl+Alt+J**, press the Voice commands button in the top bar,
   or open **Work**, then **Voice commands**.
   <!-- README.md:172-184 -->
2. Type `help` and press Enter.
3. Type `what time is it`.
4. Type `open recorder`. The CI Engine opens.
5. Type `what should I automate`. It reads the recorder's top candidates, if
   there are any yet. <!-- docs/CONFIG.md "Voice commands understanding", lines 1614-1637 -->

**You are done when** Voice commands has opened a view for you.

**If it goes wrong:** voice uses your browser's speech service and works in
Chrome, Edge and Safari. Typing works everywhere. Commands that open desktop
programs are Windows only and need a separate helper. Skip them.

## Day 21: Review your first candidates (10 minutes)

**Where:** Work → CI Engine

**Goal:** you have looked at what the recorder thinks is worth automating.

1. Open **Work**, then **CI Engine**. Scroll to the candidates.
2. Candidates are ranked by minutes a day. <!-- docs/CONFIG.md "Candidates", lines 728-734 -->
3. On the top one press **What does this mean?** and read the plain-words
   answer.
4. Press **Dismiss** on any that are noise.
5. Read the **Starting to show** list. These are patterns that need more
   days.

**You are done when** every candidate is either kept or dismissed.

**If it goes wrong:** five days is short. An empty list is normal. Leave
capture on and look again on Day 24. A candidate never builds anything on
its own. <!-- web/src/pages/CiEngine.tsx:11-21 -->

### Week 3 self-check

1. Name three things the recorder never records.
2. How do you stop the recorder at once?
3. Can an automation send a message for you?

Answers: (1) Any three of: page text, form values, keystrokes, search terms,
names, emails, screenshots, window titles, file names. (2) Work → CI Engine →
Turn capture off. (3) No. Sending tools are always refused in automations.

---

# Week 4: Build and share (Days 22 to 30)

This week an agent does a small piece of work for you, and you review it
like a manager reviews a draft. Then you connect one outside service and
share what you set up.

Builds need an agent command-line tool that you installed and signed in to
yourself. <!-- README.md:253-288 --> If you have none, do Days 22, 24, 25
and 28 to 30. They still work.

## Day 22: Create a build project (10 minutes)

**Where:** Work → Command Centre

**Goal:** one small project that builds can work in.

1. Open **Work**, then **Command Centre**. Scroll to **Projects**.
2. Press **New project**.
   <!-- web/src/components/ProjectEditor.tsx:162-292 -->
3. Type a name, for example `my first page`.
4. Under **Start from** choose **Simple web page**.
5. Under **Who builds it** pick an engine you have.
6. Press **Create project**. The app suggests a first build.

**You are done when** the project shows in the Projects list.

**If it goes wrong:** to use a folder you already have, press
**Add existing repo** and type the folder path. There is no folder picker in
this form yet. <!-- web/src/components/ProjectEditor.tsx:12; docs/CONFIG.md "Projects (build projects)", line 946 --> The folder must be inside an
allowed folder (Day 5).

## Day 23: Run a build and review the diff (15 minutes)

**Where:** Command Centre, then Projects

**Goal:** an agent makes one change, and you decide whether to keep it.

1. In **Command Centre** find **Build engines** and press
   **Check readiness**. At least one engine must be ready.
2. Make sure the kill switch is off (Day 10, step 1). It pauses new builds.
3. Under **New build** choose your **Project** and an **Engine**.
4. In **Task** type: `Add a heading that says Hello and a short paragraph.`
5. Press **Queue and run**.
6. Open **Projects**. Open the build. Read the timeline, the
   diff and the checks.
7. Press **Accept** to keep the change or **Reject** to throw it away.
   <!-- web/src/pages/Builds.tsx:165-170 -->

**You are done when** you have pressed Accept or Reject on one build.

**If it goes wrong:** nothing is merged until you press Accept, so a bad
build costs you nothing but time. On Windows without WSL, builds may fail
because they expect a Unix shell. <!-- README.md:31-36 -->
**(unverified with a real account)**

## Day 24: Fill the backlog (10 minutes)

**Where:** Command Centre, then Pipeline

**Goal:** a short list of what to build next, in order.

1. In **Command Centre** scroll to **Self-build backlog**.
2. Type a new item, set a **Priority** and press **Add**.
3. Open **Work**, then **CI Engine**. On a candidate you kept on Day 21,
   press **Add to backlog** and pick your project. It is queued only.
   <!-- web/src/pages/CiEngine.tsx:11-13 -->
4. Open **Work**, then **Pipeline**. Read the six stages: Capture, Mine,
   Candidates, Decide, Build and Learn.
5. Press **Suggest next build**. Read the suggestion. It never starts a
   build. <!-- README.md:109-113 -->

**You are done when** the backlog has at least two items.

**If it goes wrong:** if you have no candidates yet, skip step 3. Add two
items by hand instead.

## Day 25: Write a spec (15 minutes)

**Where:** Work → Specs

**Goal:** a written plan that you approve before anything is built.

1. Open **Work**, then **Specs**. Press **New spec**.
   <!-- docs/SPECS.md:1-12 -->
2. Choose the type **Feature**. Describe one small feature in a sentence.
3. Press **Create**.
4. Read the requirements file. If it is right, press **Approve**. Do the
   same for the design file and the tasks file.
5. Press **Start building** only if you want to. Then press
   **Open the build in Projects** and review it as on Day 23.

**You are done when** all three files are approved.

**If it goes wrong:** if a file is wrong, do not approve it. Edit it or
create the spec again with a clearer sentence. Approval is the gate.

## Day 26: Connect one MCP server (15 minutes)

**Where:** Settings → Tools & connections → Apps

**Goal:** the app can read from one outside service, with your sign-in.

1. Open **Settings**, then **Tools & connections**, then **Apps**.
   <!-- docs/CONFIG.md "MCP servers", lines 2184-2270 -->
2. Pick one preset. Start with a read-only one, such as the read-only mail
   and calendar preset.
3. Follow the sign-in it shows. You sign in with your own account.
4. Press **Test**.
5. Switch the server on. Every server starts off.
6. Tick **Make available to the default agent**.
7. Open **Settings**, then **Workspace**, then **Home and notes**. Choose the mail tool and the calendar
   tool from the lists.

**You are done when** **Test** passes and the server shows as on.

**If it goes wrong:** connect only services you are allowed to connect. The
app trusts what a server says about itself, and that is not verified.
<!-- README.md:587 --> If unsure, stop here and leave it off.
**(unverified with a real account)**

## Day 27: Read mail and calendar, read-only (10 minutes)

**Where:** Inbox → Messages, then Calendar

**Goal:** see today's mail and meetings in one place, without sending.

1. Open **Inbox**, then **Messages**.
2. Press **Set up sources and rules** and confirm your mail source.
3. Press **Read now**.
4. Press **Dry-run triage**. It shows what it would do. It changes nothing.
5. On one message press **Save local draft**. The draft stays on your
   computer. <!-- docs/INBOX-SETUP.md:56-71 -->
6. Open **Inbox**, then **Calendar**. On one meeting press
   **Draft a prep brief**. <!-- README.md:118-120 -->

**You are done when** you have one local draft and one prep brief.

**If it goes wrong:** sending is off by default. If you ever turn it on,
each message needs you to type the recipient, press **Ask to send**, then
press **Approve and send** on a card that expires after 10 minutes. No
schedule and no model can start a send.
**(unverified with a real account)**

## Day 28: Share your setup safely (10 minutes)

**Where:** Userscripts, Lessons, Settings

**Goal:** a small bundle a friend can import, with no secrets in it.

1. Open **Work**, then **Userscripts**. Press **Export pack**.
2. Open **Knowledge**, then **Lessons**. Press **Export**.
   <!-- README.md:301-323 -->
3. Open **Data & privacy** again (Day 7, step 1). Read the list of what is safe
   to share.
4. Put the two files in a new folder. Open each in a text editor and check
   for anything personal.

**You are done when** you have a folder with two files you would be happy
to post in public.

**If it goes wrong:** never share the login token, the app's data folder or
`.desktop-data`. If one of those was shared by mistake, stop the app, revoke
paired devices and start again with a fresh login link.

## Day 29: Review your month (10 minutes)

**Where:** Activity → Usage, then CI Engine

**Goal:** know what the month cost and what it changed.

1. Open **Activity**, then **Usage**. Compare spend with your budget.
2. Open **Activity**, then **Sessions**. Count how many days you used it.
3. Open **Work**, then **CI Engine**. Count candidates kept, dismissed and
   added to the backlog.
4. Write three lines in **Quick capture**: what you use daily, what you
   never opened, what you want next.

**You are done when** your three lines are in today's note.

**If it goes wrong:** do not expect a time-saved number yet. The before and
after check compares 14 days before a go-live with 28 days after it. You do
not have that much data yet. <!-- docs/CONFIG.md "Candidates", lines 748-751 -->

## Day 30: Decide what stays on (10 minutes)

**Where:** Work → Command Centre

**Goal:** the app does only what you chose, and you know how to stop it.

1. Open **Work**, then **Automations**. Untick any job you do not want.
2. Open **Work**, then **CI Engine**. Decide: leave capture on, or press
   **Turn capture off**.
3. Open **Settings**, then **Apps**. Switch off any app you do
   not use.
4. Open **Work**, then **Command Centre**. Leave the kill switch off only
   if you want scheduled jobs to run. Otherwise press **Pause everything**.
5. Report how the month went. See
   [CONTRIBUTING.md](../CONTRIBUTING.md), "Test a day of the guide".

**You are done when** you can list what is on, from memory.

**If it goes wrong:** when in doubt, press **Pause everything**. You can
resume one thing at a time later.

### Week 4 self-check

1. When is a build merged into your project?
2. What does **Dry-run triage** change?
3. Name two things you must never share.

Answers: (1) Only when you press Accept. (2) Nothing. It only shows what it
would do. (3) The login token and the app's data folder.

---

## What this guide leaves out

These exist in the app but are not needed in the first month. Each has its
own doc.

| Feature | Read |
|---|---|
| Money, an optional budget app that is not installed by default | [MONEY.md](MONEY.md) |
| Desktop apps inside the window (Windows only) | [DESKTOP-APPS.md](DESKTOP-APPS.md) |
| Meeting notes from transcript files, as an optional local script | docs/FEATURES.md, "Meeting notes" |
| Every setting, in full | [CONFIG.md](CONFIG.md) |
| Provider and sign-in help | [CONNECTIONS.md](CONNECTIONS.md) |

## Found a wrong step?

Open an issue with the day number, what the guide said, and what your
screen showed. That is the most useful bug report this project can get.
