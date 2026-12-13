# Automations

This page is under **Show all tools**: open **Work**, then **Automations**.

Vault Studio can run agents **unattended** — on a schedule, or when an external
service calls a webhook. Open **Automations** under **Work** (or press <kbd>⌘/Ctrl</kbd>+<kbd>K</kbd> → "Open automations"). Its
**Templates** card lists the built-in jobs (the Morning brief and the five
digests); each creates a disabled job you review and enable.

Every automation run creates a normal chat session titled `<name> - <time>`, so
its full transcript opens in the usual chat UI; each run is recorded (start, end,
status, trigger, and the session link). The last 100 runs per job/webhook are
kept.

## Unattended approvals

Because no human is present, automations may use only these approval modes
(the config names of the safety levels Ask me, Ask before changes and Don't
ask):

- **ask** — any tool that would need approval is **auto-denied** and logged.
- **trust-reads** (default) — read-only tools auto-approve; anything else is
  auto-denied.
- **trust** — everything auto-approves except the shell, a send and a memory
  save, which are auto-denied.

`yolo` is **not** allowed for automations (the API rejects it). In every mode the
same denylist that protects interactive chat still blocks catastrophic commands.
A tool that sends (see Security) is always auto-denied in an automation.

**Templates.** `GET /api/automations/templates` lists built-in templates;
`POST /api/automations/templates/<id>` creates a disabled job from one. The
first is the **Morning brief** (`trust-reads`, weekdays 07:30).

## Scheduled jobs

A job has a name, a prompt, an agent, an optional provider/model (defaults to
your configured default), an approval mode, and a schedule — either a **5-field
cron** expression (`minute hour day-of-month month day-of-week`) or an
**every-N-minutes** interval. The create/edit form previews the next three fire
times.

The scheduler runs in-process and survives a restart. It runs **one instance per
job at a time** (an overlapping fire is skipped and logged), caps the number of
concurrent runs across all jobs, and **skips** (does not replay) any runs that
were due while the server was down — there is no catch-up storm. **New jobs are
created disabled**; enable them from the list when you are ready. Use **Run now**
to trigger a job on demand; it obeys the same limits (409 while that job is
already running, 429 when the concurrency cap is full).

## Webhooks

Create a webhook to get a one-time **secret** (shown once — copy it then) and a
trigger URL. Fire it with an HTTP POST carrying the secret as a bearer token:

The port is 5480 when you run the server yourself. The start command picks a
free port each time, so use the port in your browser's address bar.

```bash
curl -X POST http://127.0.0.1:5480/api/hooks/<id> \
  -H "Authorization: Bearer <secret>" \
  -H "Content-Type: application/json" \
  -d '{"title":"hello"}'
```

The secret is stored only as a salted hash and compared in constant time. The
JSON body is available to the prompt template via `{{body}}` (the whole payload)
or `{{body.field.path}}` (one field); a request body over 64 KB is refused with
413, and inserted values are truncated to 64 KB. Each webhook is rate-limited
(default 10 requests/minute). A trigger that arrives while that webhook's
previous run is still going gets 409, and one over the shared concurrency cap
gets 429; both are recorded as `skipped` runs in the webhook's history. The
webhook endpoint
authenticates with its own secret rather than the UI token, and the server still
binds to loopback only — reach it from another machine over the same SSH tunnel
described above.
