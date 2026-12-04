# Roadmap: the next 30 days

Status: **draft plan**. Nothing here is promised. Items move when someone
does the work and the check passes.

This roadmap pairs with [30-DAY-GUIDE.md](30-DAY-GUIDE.md). The guide is what
a new user does in their first month. This file is what the project does in
the same month so that the guide becomes true on every machine.

## How to read it

- **What**: the change, in one sentence.
- **Why**: what a user gets.
- **Done when**: a check a stranger can run without asking anyone.
- **Size**: S is under half a day. M is one to three days. L is a week or
  more.
- **Good first issue**: yes means no deep knowledge of the code is needed.
- **Evidence**: where the gap shows in the repo today. "Proposed" means the
  feature is not in the repo yet and the scope is still open. Line numbers
  were read from the working tree on 4 Dec 2026, at commit `aac17d2`. The
  next commit, `0ddbf82`, added two lines near the top of `README.md`, so
  from that commit on, add 2 to every `README.md` line number. No other
  cited file moved. Files change, so treat the file and section as the
  stable reference.

Four weekly themes:

| Week | Theme | Items |
|---|---|---|
| 1 | A first run you can trust | 5 |
| 2 | Proof with real accounts | 5 |
| 3 | Notes, capture and safer connectors | 5 |
| 4 | The personal side, and polish | 5 |

---

## Week 1: A first run you can trust

A new user should reach a first answer without editing a file by hand.

### 1.1 One-click model setup

- **What:** the setup wizard finds a local model server that is already
  running, offers one button to use it, then sends one real prompt to prove
  it answers.
- **Why:** today a passing **Test connection** only proves the app can list
  models. New users think they are done when they are not.
- **Done when:** on a clean install with a local model server running, a
  stranger opens the wizard, presses one button, and gets an answer to
  "hello" in Chat without opening `config.json`.
- **Size:** M
- **Good first issue:** no
- **Evidence:** `README.md:473`; `docs/CONNECTIONS.md:235-241`.

### 1.2 Guided first-run tour video

- **What:** a short screen recording, under three minutes, that walks from
  the login link to the first chat. Real app capture, with captions.
- **Why:** many people will not read a guide. They will watch one.
- **Done when:** the README links the video; a captions file sits next to
  it; every screen shown matches the app at the tagged version; no personal
  data, account name or real mail is visible in any frame.
- **Size:** S
- **Good first issue:** no (the maintainer records it)
- **Evidence:** `docs/screenshots/` holds still images only. No video exists.

### 1.3 Click through Days 0 to 7 of the guide on a clean machine

- **What:** one person follows the guide's first week on a machine that has
  never run the app, and fixes every step that does not match the screen.
- **Why:** the guide was written from source and docs, not from a
  click-through.
- **Done when:** an issue lists each of Days 0 to 7 with pass or fail, the
  system used, and the app version; every fail has a merged fix to the guide
  or the app.
- **Size:** S
- **Good first issue:** yes
- **Evidence:** `START-HERE.md:126-131`; the note at the top of the guide.

### 1.4 A contributing guide and issue templates

- **What:** add `CONTRIBUTING.md` and two issue templates: "a guide step is
  wrong" and "feature idea".
- **Why:** a new contributor should know how to help in five minutes.
- **Done when:** the repository's new-issue page offers both templates, and
  `CONTRIBUTING.md` explains how to run the tests and the leak scan.
- **Size:** S
- **Good first issue:** yes
- **Evidence:** no `CONTRIBUTING.md` in the repo root or `docs/`.

### 1.5 Make the sign-in status docs agree

- **What:** two docs disagree on whether one agent command-line tool was
  checked against a live sign-in. Decide which is true and fix the other.
- **Why:** users plan around what the docs say is verified.
- **Done when:** a search of `README.md` and `docs/CONNECTIONS.md` finds one
  consistent statement, with the tool version and date it was checked.
- **Size:** S
- **Good first issue:** yes
- **Evidence:** `README.md:277` against `docs/CONNECTIONS.md:141-143`.

---

## Week 2: Proof with real accounts

The audit used no real mail, calendar or model account. This week replaces
"should work" with "was seen to work, on this date".

### 2.1 Real-account test matrix

- **What:** a table of model, mail and calendar services, each tested by a
  volunteer with their own account, with the result written down.
- **Why:** users can see at a glance whether their service was ever tried.
- **Done when:** `docs/TEST-MATRIX.md` exists with one row per service and
  columns for date, app version, system, result and a link to an issue with
  redacted evidence. Untested rows say "not tested". No row is left blank.
- **Size:** M
- **Good first issue:** yes (one row per volunteer)
- **Evidence:** `START-HERE.md:126-131`; `docs/AUDIT-2026-10-12.md` gap G7.

### 2.2 One verified real chat per provider

- **What:** for each supported provider, one non-sensitive prompt sent and
  answered, with the cost the app recorded.
- **Why:** this is the audit's own release gate for sign-in.
- **Done when:** each provider row in the test matrix links to a redacted
  screenshot of the answer and the Usage line for that call.
- **Size:** M
- **Good first issue:** no (costs a little money on the tester's account)
- **Evidence:** `docs/AUDIT-2026-10-12.md` release gate 7; `README.md:36`.

### 2.3 Check the app window and phone pairing by eye

- **What:** launch the desktop window, sign in, then pair a real phone with
  the code under **Log in my phone**, and record what happens.
- **Why:** both flows were only checked by script.
- **Done when:** `docs/DESKTOP.md` no longer says "NOT visually verified",
  and two photos or screenshots are linked from it.
- **Size:** S
- **Good first issue:** yes
- **Evidence:** `docs/DESKTOP.md:32`.

### 2.4 Triage the failing tests on native Windows

- **What:** sort the native Windows test failures into "fix", "skip with a
  reason" and "not supported", and fix the first group.
- **Why:** many first users are on Windows. The shell tool has no Windows
  path yet.
- **Done when:** `npm test` on native Windows reports zero failures, or
  every remaining failure is listed by name with a reason in
  `docs/TEST-RESULTS-*.md` and the README states what is unsupported.
- **Size:** L
- **Good first issue:** no
- **Evidence:** `START-HERE.md:126-131`; `README.md:31-36`;
  `docs/AUDIT-2026-10-12.md` gap G1.

### 2.5 A sign-in status check for every agent tool

- **What:** one agent command-line tool has no way to report whether the
  user is signed in. Add a safe check, or show "unknown" with the exact
  command to run.
- **Why:** "installed" is not "ready". Users find out mid-build.
- **Done when:** **Check all** on the Tools & connections board shows signed
  in, signed out or unknown for every tool, never a blank.
- **Size:** M
- **Good first issue:** no
- **Evidence:** `README.md:267`; `docs/CONNECTIONS.md:127`.

---

## Week 3: Notes, capture and safer connectors

### 3.1 Desktop sensor for macOS and Linux

- **What:** the desktop sensor that reports which app is in front, by type
  or program name only, runs on macOS and on one common Linux desktop.
- **Why:** the recorder sees only the browser on those systems today.
- **Done when:** on macOS and on one Linux desktop,
  `python3 vault-desktop-sensor.py --once` exits with code 0, **Events
  kept** in the CI Engine rises by one, and the page no longer says
  "Windows only for now". Window titles and file names are still never sent.
- **Size:** L
- **Good first issue:** no
- **Evidence:** `web/src/pages/CiEngine.tsx:377`; `sensors/` holds one
  script.

### 3.2 Meeting transcript summaries, as optional local scripts

- **What:** the meeting notes script already turns transcript files from a
  meeting app into notes. Add a button that runs it, and a sample transcript
  to try it with.
- **Why:** it works today but you must copy a file and edit a config by
  hand to use it.
- **Done when:** a stranger drops the sample `.vtt` file into the
  transcripts folder, presses one button, and a notes file appears, with the
  network unplugged. It stays optional and off until the user adds it.
- **Size:** M
- **Good first issue:** yes
- **Evidence:** `README.md:155-162`;
  `catalog/services/commands.example.json:33-36`.

### 3.3 Call Notes (proposed)

- **What:** a place to write notes during a call, saved to the vault as one
  note per call, with the actions pulled to the top. Typed notes only. No
  recording and no transcription.
- **Why:** actions from calls get lost. A note that is filed the same way
  every time can feed the Daily brief.
- **Done when:** a stranger opens Call Notes, types three lines with one
  action, saves, and finds a dated note in the vault whose first section
  lists that action. Scope to be confirmed by the maintainer before work
  starts.
- **Size:** M
- **Good first issue:** no
- **Evidence:** proposed. Not in the repo today.

### 3.4 A folder picker in the build project form

- **What:** let the user pick the project folder instead of typing a path.
- **Why:** typing a path is where new users make mistakes.
- **Done when:** **Add existing repo** opens the same folder picker that
  **Allowed folders** uses, and refuses a folder outside the allowed list
  with a plain message.
- **Size:** S
- **Good first issue:** yes
- **Evidence:** `web/src/components/ProjectEditor.tsx:12`; `docs/CONFIG.md`, "Projects (build projects)"..

### 3.5 Connector tools ask first unless they prove they only read

- **What:** a tool from a connected server that does not declare itself
  read-only needs approval, even in the trust mode.
- **Why:** today the app relies on the tool's name to spot one that sends.
- **Done when:** a test server with one unlabelled tool triggers an
  approval card in every approval mode, and a test covers it.
- **Size:** M
- **Good first issue:** no
- **Evidence:** `docs/AUDIT-2026-10-12.md` gap G3; `README.md:587`.

---

## Week 4: The personal side, and polish

### 4.1 Money walkthrough polish

- **What:** a first-use walkthrough for the optional Money app: turn it on
  from Settings, set a PIN, save the recovery key, import a sample file.
- **Why:** today it is installed by editing `config.json` by hand, and the
  recovery key is shown only once.
- **Done when:** a stranger turns Money on without opening a file, imports
  the bundled sample statement, sees a balance, and is asked to confirm they
  saved the recovery key before continuing. Sample data only.
- **Size:** M
- **Good first issue:** no
- **Evidence:** `docs/MONEY.md:7-22`; `README.md:129-131`.

### 4.2 Personal hub (proposed)

- **What:** one page for life outside work: personal calendar layer,
  birthdays, personal tasks and, if installed, the Money card.
- **Why:** the parts exist in separate views. People want one place to look
  on a weekend.
- **Done when:** a stranger with one personal calendar feed and one task
  sees both on a single page, and nothing from a work source shows unless
  they add it. Scope to be confirmed by the maintainer before work starts.
- **Size:** L
- **Good first issue:** no
- **Evidence:** proposed. Not in the repo today. The Calendar Hub already
  has a Personal layer (`docs/CALENDAR-HUB.md`).

### 4.3 Sign in to a calendar account directly

- **What:** connect a calendar with the provider's own sign-in instead of a
  secret feed link. Off by default. Still read-only.
- **Why:** a feed link works like a password and is easy to leak.
- **Done when:** a stranger connects a test calendar account through a
  sign-in page, sees events, and can revoke access from the app. No event is
  ever written back.
- **Size:** L
- **Good first issue:** no
- **Evidence:** `docs/CALENDAR-HUB.md:307-314`.

### 4.4 Click through Days 8 to 30 of the guide, with screenshots

- **What:** finish the click-through started in item 1.3, and add one
  screenshot per week to the guide.
- **Why:** a guide that was followed end to end is worth more than one that
  reads well.
- **Done when:** an issue lists Days 8 to 30 with pass, fail or "needs an
  account", and the guide's "unverified with a real account" marks are
  removed only where the test matrix has a passing row.
- **Size:** M
- **Good first issue:** yes (one day per contributor)
- **Evidence:** the marks in `docs/30-DAY-GUIDE.md`.

### 4.5 Write up the month

- **What:** a short, honest summary: what shipped, what slipped, the test
  counts on each system, and what is still unverified.
- **Why:** trust comes from saying what did not get done.
- **Done when:** `docs/` has a dated retro file that links every roadmap
  item to an issue or a merged change, and `START-HERE.md` carries the new
  test counts.
- **Size:** S
- **Good first issue:** no
- **Evidence:** `START-HERE.md:3` still reads "Release HOLD".

---

## Not in this month

Listed so nobody thinks they were forgotten.

- Writing back to a calendar, and turning mail into events
  (`docs/CALENDAR-HUB.md:307-311`).
- Resuming a build after a restart (`docs/AUDIT-2026-10-12.md`, matrix row
  "Durable tasks").
- A sandbox for builds on Windows and macOS
  (`docs/AUDIT-2026-10-12.md` section 3).

## How to contribute a day

The smallest useful contribution is one day of the guide.

**Test a day**

1. Pick a day from [30-DAY-GUIDE.md](30-DAY-GUIDE.md) that nobody has
   reported on yet.
2. Do it on your own machine, exactly as written.
3. Open an issue titled `Guide Day N: pass` or `Guide Day N: fail`.
4. Say your system, the app version from `VERSION.txt`, how many minutes it
   took, and the first step where your screen differed.
5. Remove names, addresses, account ids and tokens from any screenshot
   before you attach it. Use `example.com` in examples.

**Write a new day**

A day must fit this shape. If it does not fit, it is two days.

```markdown
## Day N: One goal in plain words (5 to 15 minutes)

**Where:** Destination → View

**Goal:** one sentence a new user would say out loud.

1. Numbered steps, at most seven.
2. Use the exact names on the screen, in bold.

**You are done when** one thing the user can see.

**If it goes wrong:** the most likely problem and its fix, in two lines.
```

Rules for a new day:

- Cite the source file and line for anything that is not obvious, in an
  HTML comment next to the claim.
- Do not promise a result. Say what the app does, not what it will save.
- If a step needs a real account and you could not test it, write
  **(unverified with a real account)**.
- Short sentences. Plain words. No company names, no private hostnames, no
  personal paths.

**Pick up a roadmap item**

Items marked "Good first issue: yes" are the place to start. Comment on the
issue before you begin so two people do not do the same work. A change is
ready when its "Done when" check passes on your machine and you say how you
ran it.
