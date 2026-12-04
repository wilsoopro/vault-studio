# Inbox set up

**Inbox → Set up** makes a small notes vault and schedules the Daily brief, one click per step.

Studio never signs in for you and never installs anything.

## Today

**Inbox → Today**, the Daily brief page, and the Home Daily brief card show one tracked list. Mail,
Slack DMs, mentions of you, and threads that mention you all stay on that list until you close them.
Got it, Snooze, Move and Undo in any of those places change that same list. Once every Set up step is
done, Inbox opens on Today. **Messages** stays the read-only view of a source: no send, reply or rule
changes. Follow-ups typed in today's note stay on the Home "Today's inbox" card.

## The steps

| Step | What Set up does | What you do |
|---|---|---|
| 1. Notes vault | Makes `Vault/` in Studio's first workspace folder, with `Daily/`, `Digests/`, a README and today's note, and saves it as your vault. Nothing that already exists is overwritten. | Press **Create my vault**. |
| 2. Daily brief schedule | Turns on the Daily brief job at the time and on the days you pick (06:00 on your work days to start with), on an API provider such as Bedrock. | Pick the time and days, press **Turn on**. |

**Check again** reads everything afresh, for example after you add a folder or a provider.

## Mail, calendar and Slack

Set up does not connect mail, calendar or Slack. Add their MCP servers in **Settings → MCP**: from a
preset, with **Import from Kiro / Claude Code**, or as your own server. Then, in **Settings → Home**,
pick the mail tool, the calendar tool, the Slack search tool and your own Slack DM id for the morning
summary. See `brief.mail`, `calendar`, `digests.slack` and `brief.digest` in [CONFIG.md](CONFIG.md).

## The schedule

The brief runs on Bedrock if you have it, else on your default provider if that is an API account.
Set up does not schedule it on a personal Claude or Gemini sign-in. If Studio is closed at the time,
the brief runs when you next open it. While the kill switch is on, scheduled runs are paused, and Set
up says so.

If you already have Daily brief jobs, Set up turns on the one you changed most recently rather than
adding another.

## Security

- Every action is a person's click, written to the audit log first (`inbox-setup`). If that write
  fails, nothing happens.
- Set up works only from Studio on the computer that runs it. A paired phone, another device or a
  published address can see where each step stands but cannot change anything (`403`).
- Settings are saved with the same checks as **Settings → Home**, including a vault inside your
  workspace folders. Errors are redacted and shortened.

## Verification

- Unit tests: `npx vitest run server/inbox-setup.test.ts web/src/lib/inbox-setup.test.ts`. They
  cover the schedule and vault helpers and every action through the routes.
- Page check: `e2e/inbox-setup.spec.ts` opens Inbox → Set up and checks that it shows the two steps.
