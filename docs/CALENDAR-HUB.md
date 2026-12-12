# Calendar Hub

This page is under **Show all tools**: open **Inbox**, then **Calendar Hub**.

The Calendar Hub is one agenda built from read-only sources: your work
calendar, a personal calendar feed, your team's birthdays and work
anniversaries, the Daily brief's tasks and your site's repeating rhythm
(shifts, stand-ups, reviews). Rules decide what matters, reminders reach you on
the desktop, in the browser or in your own Slack DM, and Studio prepares
drafts (a birthday note, a meeting prep sheet, a shift handover) in your vault
before you need them.

Sync is one way: Studio reads your calendars and never changes them. Nothing
is sent without your approval on a card.

Open it from **Inbox → Calendar Hub** (short name "Hub"). Every setting on this
page is also described in [CONFIG.md](CONFIG.md#calendar-hub).

## The page

- **Header:** the 14-day range, `‹ Previous`, `Today`, `Next ›` and **Sync
  now**. Sync now reads every source that is on, prepares the drafts that are
  due and delivers the reminders that are due.
- **Layers:** five chips (Work, Personal, People, Tasks, Site) with the number
  of events in each. Select a chip to hide or show that layer. The choice is
  saved.
- **Sources:** one row per source with its type, layer, last sync, the
  `+added ~changed −removed` counts, any error or warning, and Remove. **Add a
  source** opens a chooser; each choice opens a setup card with the numbered
  steps below and the form. The steps are copied from the cards, which use
  short names: "Settings → MCP" is Settings → Tools & connections → Apps,
  "Settings → Home" is Settings → Workspace → Home and notes, and
  "Settings → Home → Calendar" is the **Work hours and calendar** box there.
- **Rules**, **Notifications**, **Agenda** (grouped by day, with an importance
  badge, a kind tag, the reminder leads and a Draft link), **Reminders** (fired
  and next) and **Drafts** (the list and any send waiting for approval).

Select an event to see its details as plain text, its planned reminders, its
draft and, for an online meeting, the Join link.

## Sources

Each source feeds exactly one layer. You can have up to 20 sources.

### Calendar feed (ICS link)

Use this for a personal Google calendar, a public-holiday feed, or any
calendar app that offers an ICS subscription address.

1. Google Calendar: on a computer, open Settings, choose your calendar under Settings for my calendars, select Integrate calendar, and copy the Secret address in iCal format.
2. Paste the address below, give the feed a name and choose its layer (Personal for a home calendar, Site for public holidays), then select Add and Sync now.
3. Treat the address like a password: anyone who has it can read that calendar. Studio keeps it in its secret store (secrets.json), never in config.json or logs, and shows only the host. If it leaks, select Reset in Google Calendar and add the new address here.
4. Outlook work or school account: to see a personal Outlook.com or Google calendar inside Outlook instead, open Outlook on the web, go to Calendar, select Add calendar, then Add personal calendars. That link is made in Outlook, not here.
5. Any other calendar app that offers an ICS or webcal:// subscription address works the same way. Studio only reads the feed; it never changes the calendar.

Official help:

- [Google: secret address in iCal format](https://support.google.com/calendar/answer/37648)
- [Outlook: add personal calendars](https://support.microsoft.com/en-us/office/show-personal-events-on-your-work-or-school-calendar-6ffc71a9-0943-415a-8482-ce0122528a35)

What Studio accepts: `https://` addresses (a `webcal://` address is read as
`https://`). It refuses addresses with a user name or password in them, IP
addresses, `localhost`, `.local` and `.internal` hosts, and addresses longer
than 2048 characters. It follows at most 3 redirects and checks each one. A
feed is capped at 5 MiB and 5000 events, and a repeating event at 1000
occurrences. After the first read Studio asks the server whether the feed
changed (`If-None-Match` / `If-Modified-Since`), so an unchanged feed costs
almost nothing.

### Work calendar through an MCP server

1. In Settings → MCP, add your calendar's MCP server and enable it. For Microsoft 365, use the ms365-outlook preset (it starts read-only) and sign in as its setup note says.
2. In Settings → Home → Calendar, pick that server and its list tool. For ms365-outlook: tool list-calendar-events, start argument startDateTime, end argument endDateTime.
3. Add an MCP source here and choose its layer (usually Work). Studio reads 7 days per call, from up to 14 days back to up to 28 days ahead, with that read-only tool.
4. Google: the google-workspace preset has no calendar, and the google preset's calendar tool answers in plain text, which this view cannot read. To bring in a Google calendar, use its secret iCal address (the ICS card).
5. Only a read tool is accepted (one the server marks read-only, or a list_/get_ style name with no write verb); a create, update or delete tool is refused when you save and again on every read.

Official help:

- [Google: secret address in iCal format](https://support.google.com/calendar/answer/37648)

Notes:

- The MCP setup card can also take its own server, list tool and start/end
  argument names, so a second calendar server can feed a different layer.
  Leave them blank to use the calendar from Settings → Workspace → Home and notes → Work hours and calendar.
- **Google through an MCP server.** The shipped `google-workspace` and
  `google` presets run the open-source Google Workspace MCP server
  ([taylorwilsdon/google_workspace_mcp](https://github.com/taylorwilsdon/google_workspace_mcp)).
  `google` includes the calendar service, so agents can read (and, with
  Read-only off, change) your Google Calendar. Its event list (`get_events`)
  comes back as plain text rather than JSON, so the Calendar view and this
  hub cannot read it: for those, use the secret iCal address.
- Cancelled meetings stay on the agenda, struck through, and get no
  reminders. An event that is no longer in the re-read window is removed.

### Team birthdays and anniversaries (roster file)

1. Ask each person first. Only people who agree to have their birthday or work anniversary on your calendar go in the file.
2. Make a CSV file inside your vault (the folder set in Settings → Home), for example People/roster.csv. Its first line is the header name,birthday,anniversary,consent (a team column is allowed and ignored).
3. Add one row per person, for example: Sam Example,--03-14,15 Jun,yes. Write dates as --MM-DD or as a day and an English month name (14 Mar, 14 March, Mar 14). A numeric date such as 14/03 is refused because it could be read two ways.
4. Day and month only: leave the year out. If a cell has a year, Studio drops it, never stores it, and shows a warning so you can remove it from the file.
5. The consent column must say yes, y, true or 1. Any other value counts as no: that row gives no event and its name is not stored anywhere.
6. Add a People source here with the file's path inside the vault and choose the People layer. Studio reads the file on every sync and never changes it. A 29 February date shows on 28 February in years that are not leap years.

A synthetic example (`People/roster.csv`):

```csv
name,birthday,anniversary,consent,team
Sam Example,--03-14,15 Jun,yes,Inbound
Alex Sample,29 Feb,,yes,Outbound
Jo Placeholder,--11-02,--04-01,no,Inbound
```

Sam gets a birthday on 14 March and a work anniversary on 15 June. Alex's
birthday shows on 28 February in 2027 and on 29 February in 2028. Jo said no,
so Jo's row gives no event and Jo's name is not stored. The file can hold up
to 500 rows; a name can be up to 80 characters.

**Consent.** Birthdays are personal data. Keep the file to people who said
yes, keep it in your own vault, and remove a person when they ask. Studio
stores only the day and month of each date, never a year.

### Tasks from the Daily brief

1. Tasks come from the tracked list in Inbox → Daily brief. Set up the Daily brief first if you have not.
2. A snoozed item shows as an all-day task on the day its snooze ends. An open item in From VIPs or Needs you today shows as an all-day task today.
3. Add a Tasks source here and choose the Tasks layer. Each sync reads the list again, so a closed item leaves the agenda on the next sync.
4. Nothing is sent or changed: closing, snoozing and moving items stays in the Daily brief.

### Site rhythm (shifts, stand-ups, reviews)

1. List the repeating parts of your site's week: shifts, stand-ups, reviews and peak days. Up to 20 patterns per source.
2. Weekly: pick the days and how often it repeats (every 1 to 8 weeks). For every 2 weeks or more, give a date in a week it runs.
3. On/off cycle: for rosters such as 4 on, 4 off, give the days on, the days off and the first day on.
4. Times are in your Studio time zone (Settings → Home). An end time at or before the start time runs overnight into the next day.
5. Public holidays: add your public-holiday ICS feed with the Calendar feed (ICS link) card and choose the Site layer.
6. Add a Site rhythm source here and choose the Site layer.

## Rules

A rule sets an event's importance, its reminders and its draft. Use **Add a
rule** for the form or **Add starter rules** for a ready set.

- Inside one rule every condition you fill in must match. Inside a list
  (keywords, organisers) any entry may match.
- **Keywords** match whole words or phrases in the title, ignoring case:
  `review` matches "Weekly review" but not "Reviewer sync".
- **Organiser** matches part of the organiser's display name, ignoring case.
- **Layers**, **kinds** (Event, Birthday, Anniversary, Task, Site) and
  **attendee counts** (at least / at most) narrow it further.
- Every matching rule applies. The highest importance wins (High over Normal
  over Low). The reminders of all matching rules are combined, without
  repeats. The draft comes from the first matching rule that names one.
- A rule needs at least one condition. You can have up to 50 rules and 5
  reminders per rule. A cancelled event gets no reminders.

The rules are saved in `config.json` under `calendarHub.rules`. Two examples:

```json
{
  "id": "ops-reviews",
  "name": "Ops reviews",
  "when": { "keywords": ["weekly review", "safety walk"], "layers": ["work"] },
  "importance": "high",
  "reminders": ["1d 15:00", "30m"],
  "draft": "meeting-prep"
}
```

```json
{
  "id": "team-birthdays",
  "name": "Team birthdays",
  "when": { "kinds": ["birthday"] },
  "importance": "normal",
  "reminders": ["7d", "1d 09:00"],
  "draft": "birthday-note"
}
```

The starter rules are: team birthdays and work anniversaries (`7d`,
`1d 09:00`, a note), "weekly review" (`1d 15:00`, `30m`, a pre-read), meetings
with 8 or more people (`30m`, meeting prep), "handover" (`15m`, a shift
handover) and "out of office" / "annual leave" (`3d`, an out-of-office and
cover note).

### Reminder times

| Written | Means |
| --- | --- |
| `30m` | 30 minutes before the start (up to `1440m`) |
| `2h` | 2 hours before the start (up to `168h`) |
| `1d` | 1 day before the start (up to `60d`) |
| `1w` | 1 week before the start (up to `8w`) |
| `1d 09:00` | at 09:00 on the day before the event's date, in your Studio time zone |
| `1w 08:30` | at 08:30 one week before the event's date |
| `0d 09:00` | at 09:00 on the event's date |
| `0m` | at the start |

A clock time is allowed only with `d` or `w`. An all-day event starts at
local midnight, so `30m` on a birthday comes due at 23:30 the evening before.
That is in quiet hours with the default schedule, so it arrives at 09:00 on
the day. For all-day events, a lead with a clock time (`1d 09:00`,
`0d 09:00`) says what you mean.

## Notifications

A reminder fires once, while its time has come and the event has not ended.
Choose the channels on the **Notifications** card:

- **Desktop** (on by default) works while Studio runs:
  - Windows: a Windows notification shown by Windows PowerShell 5.1
    (`scripts/windows/notify-toast.ps1`). The text is passed in environment
    variables, never on the command line.
  - macOS: `osascript display notification`.
  - Linux: `notify-send` (install your distribution's `libnotify` tools if it
    is missing; the fired reminder then says "notify-send is not installed").
  - Other systems: not supported; the reminder still shows on the page.
- **Browser** (on by default): select **Enable browser notifications** once
  and allow it. A browser notification shows while a Studio tab is open, once
  even with two tabs.
- **Slack** (off by default): a message to your own Slack DM, the same post
  the Daily brief uses for its digest. Set up the Daily brief's Slack server,
  send tool and self-DM first (Settings → Workspace → Home and notes → Daily brief); the card tells
  you what is missing. It only ever posts to that DM.

**Send a test notification** sends one through every channel that is on and
tells you what happened.

### Quiet hours

Quiet hours are every time outside your work hours (`schedule.start` to
`schedule.end`, Settings → Workspace → Home and notes), on every day of the week. Days off are
ignored on purpose, because birthdays and personal events fall on them. A
reminder that comes due in quiet hours waits and fires at the next start of
your work hours, if the event has not ended by then. With the default 09:00 to
17:00 schedule, a `1d 07:00` reminder arrives at 09:00. The Notifications card
shows your quiet hours.

If Studio was closed when a reminder came due, it fires on the next check
(once a minute) if the event has not ended, marked "Late". At most 10
reminders go out per minute; any more follow on the next minutes.

### Kill switch

When the kill switch is on, the Calendar Hub does nothing on its own: no
scheduled sync, no reminders, no drafts prepared ahead, no test notification
and no new send card. **Sync now** still reads your sources, and the page
shows a banner that reminders are paused.

## Drafts

A rule with a draft template prepares a markdown file in your vault before the
event: when the event is within `calendarHub.drafts.aheadDays` days (2 by
default; 0 turns this off) or when its first reminder fires. You can also open
an event and select **Prepare draft** with any template.

| Template | What it contains |
| --- | --- |
| Birthday note | A short message to the person and a checklist |
| Anniversary note | A work-anniversary message and a checklist |
| Meeting prep | Time, place, organiser, attendee count, the invitation notes, then headings for goal, what to bring, questions, decisions and actions |
| Weekly review pre-read | The open and snoozed items from the Daily brief's tracked list, then wins, risks, asks and next week's priorities |
| Shift handover | Safety, people, equipment, the "needs you today" items, and the next shift's priorities |
| Out of office and cover | A cover table, a draft out-of-office reply and a checklist (Studio does not change your mail or calendar) |

- Files go to `<vault>/Drafts/<YYYY-MM-DD>-<title>-<id>.md` (the folder is
  `calendarHub.drafts.folder`). The first line is
  `<!-- vault-studio calendar-hub draft v1 -->`. Drafts are never written
  outside the vault or into Studio's data home.
- Text that came from a calendar or a file is shown as plain text in the
  draft: it is put on one line, images are removed, and markdown and HTML
  characters are escaped.
- Once you edit a draft, Studio never changes it again: **Regenerate** and the
  prep brief are refused. A file without the first-line marker is never
  touched. A draft you deleted is not written again unless you select
  Regenerate.
- **Draft prep brief with model** (timed events only) sends the meeting's
  details to your default model, which gets no tools, and adds its answer
  under `## Prep brief (model)`. It counts against your usage budget.

### Sending a draft

Sending is optional. It uses the Daily brief's Slack send setting
(`brief.slack`: a send tool and a channel). Select **Send to …** on an open
draft: Studio creates an approval card under **Drafts** that shows the tool
and every argument it will receive. The message is sent once, only when you
select **Approve and send**. Deny sends nothing; an unanswered card expires.
An automatic approval (any safety level, including the timed "No limits" one) never sends a
draft. A draft that was sent cannot be sent again.

## Privacy

- **One way.** Studio reads calendars and files; no Calendar Hub code calls a
  write tool. MCP reads must pass the read-only tool check every time. The
  only thing that can leave Studio is a draft you approve on a card.
- **The ICS address is a credential.** It is kept in `secrets.json` as
  `secret://calendar-hub/ics/<id>`; `config.json` holds only that reference.
  The page shows the host only, and logs and error messages never include the
  address. Removing the source deletes the stored address.
- **The roster stays in your vault.** Studio reads it and never changes it.
  Rows without consent are dropped before anything else, and only the day and
  month of a date are kept.
- **No attendee names** are stored, only the number of attendees.
- **Calendar text is untrusted.** Titles, places and descriptions are shown as
  plain text and cleaned of control characters.
- Stored events, reminders and the draft list live in
  `<data home>/calendar-hub/` (files readable only by you). Builds and agent
  tools cannot read that folder.

## Future work (not built)

- Writing back to a calendar (accepting, creating or moving events).
- A direct Google Calendar connection with Google sign-in (OAuth).
- Turning email into events, and mail move or categorise rules.

If any of these is added, it will be off by default and every change will go
through an approval card.

## Known limits

- The ICS reader covers the common subset: all-day, UTC and time-zone events,
  daily, weekly, monthly and yearly repeats with `INTERVAL`, `COUNT`,
  `UNTIL`, `BYDAY`, `BYMONTHDAY`, `BYMONTH`, exceptions (`EXDATE`) and moved
  occurrences. A repeat rule with other parts (for example `BYSETPOS`) keeps
  the first occurrence only and shows a warning.
- An MCP source reads at most 14 days back and 28 days ahead.
- Reminders and desktop notifications only happen while Studio is running.
  A browser notification needs an open Studio tab.
- The Windows notification uses Windows PowerShell's app identity. If your
  system hides notifications from it, the reminder still shows on the page.
- A reminder is delivered at most once. If Studio stops in the middle of
  delivering it, that one reminder can be lost; it is never repeated.
- Quiet hours apply on every day; there is no separate weekend window.
- The draft list keeps the newest 500 drafts. The reminder list keeps every
  reminder whose event has not ended; after the event ends it keeps the
  newest 1000 for 60 days.
