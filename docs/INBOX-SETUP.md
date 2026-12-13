# Inbox set up

The Inbox page is under **Show all tools**.

**Inbox → Set up** makes a small notes vault and schedules the Daily brief, one click per step.

Studio never signs in for you and never installs anything.

## Today

**Inbox → Today**, the Daily brief page, and the Home Daily brief card show one tracked list. Mail,
Slack DMs, mentions of you, and threads that mention you all stay on that list until you close them.
Got it, Snooze, Move and Undo in any of those places change that same list. Once every Set up step is
done, Inbox opens on Today. **Messages** reads a source and changes nothing in any account: no reply or rule
changes. Sending is off unless you turn it on (see "Sending a draft" below). Follow-ups typed in today's note stay on the Home "Today's inbox" card.

## The steps

| Step | What Set up does | What you do |
|---|---|---|
| 1. Notes vault | Makes `Vault/` in Studio's first workspace folder, with `Daily/`, `Digests/`, a README and today's note, and saves it as your vault. Nothing that already exists is overwritten. | Press **Create my vault**. |
| 2. Daily brief schedule | Turns on the Daily brief job at the time and on the days you pick (06:00 on your work days to start with), on an AI service with a key, such as AWS Bedrock. | Pick the time and days, press **Turn on**. |

**Check again** reads everything afresh, for example after you add a folder or a provider.

## Mail, calendar and Slack

Set up does not connect mail, calendar or Slack. Add their MCP servers in **Settings → Tools & connections → Apps**: from a
preset, with **Import from Kiro / Claude Code**, or as your own server. Then, in **Settings → Workspace → Home and notes**,
pick the mail tool, the calendar tool, the Slack search tool and your own Slack DM id for the morning
summary. See `brief.mail`, `calendar`, `digests.slack` and `brief.digest` in [CONFIG.md](CONFIG.md).

## The schedule

The brief runs on Bedrock if you have it, else on your default provider if that is an API account.
Set up does not schedule it on an agent CLI sign-in. If Studio is closed at the time,
the brief runs when you next open it. While the kill switch is on, scheduled runs are paused, and Set
up says so.

If you already have Daily brief jobs, Set up turns on the one you changed most recently rather than
adding another.

## Security

- Every action is a person's click, written to the audit log first (`inbox-setup`). If that write
  fails, nothing happens.
- Set up works only from Studio on the computer that runs it. A paired phone, another device or a
  published address can see where each step stands but cannot change anything (`403`).
- Settings are saved with the same checks as **Settings → Workspace → Home and notes**, including a vault inside your
  workspace folders. Errors are redacted and shortened.

## Verification

- Unit tests: `npx vitest run server/inbox-setup.test.ts web/src/lib/inbox-setup.test.ts`. They
  cover the schedule and vault helpers and every action through the routes.
- Page check: `e2e/inbox-setup.spec.ts` opens Inbox → Set up and checks that it shows the two steps.

## Sending a draft (optional, off by default)

A draft is a note on your machine. It leaves your machine only if you do all three of these:

1. In Inbox → Messages → "Set up sources and rules" → **Sending**, name the one send tool of your own
   mail server (the server you added in Settings → Tools & connections → Apps) and the arguments it takes: recipient, subject
   and message. Tools differ, so check the tool's description in Settings → Tools & connections → Apps. The name must be a plain
   send tool; a tool that deletes, forwards, files or changes rules is refused.
2. On a draft, type the recipient (up to 5 plain addresses) and press **Ask to send**. This sends
   nothing. It puts an approval card on the page that shows the tool and every value it will receive.
3. Press **Approve and send** on that card. Only then is the tool called, once.

What never happens: no scheduled send, no send started by a model or an automation, and no send from an
automatic approval (any safety level, the timed "No limits" one included). A card expires unanswered after 10 minutes. The
kill switch stops both new cards and approved sends. Turning Sending off, or changing the tool, cancels
any card that is still waiting. A draft that was sent is marked sent and cannot be sent twice.

The message goes through your mail server's MCP tool, so that provider sees it, the same as any mail you
send. Vault Studio does not sign in to mail for you and ships with no mail account. The code is
`server/communications/outbox.ts`; its tests are `server/communications/outbox.test.ts`.
