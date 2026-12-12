# Vault Studio

![Vault Studio](docs/brand/vault-studio-logo.png)

An open-source, self-hosted **agent workbench**. Chat with your coding agents through
the sign-ins you already have, let them build in a separate git worktree, and approve
what lands. It runs entirely on your own machine and binds to loopback by default.

![Connections workbench](docs/screenshots/connections-desktop.png)

**Status: developer preview.** Ready to evaluate, not a production agent runtime.
Native Windows is not release-ready: the interface works, but built-in shell execution,
permissions and process isolation are not resolved, so prefer a separately reviewed
Linux environment (WSL included) for running tools. Read [START-HERE.md](START-HERE.md)
and the [integration and security audit](docs/AUDIT-2026-10-12.md) before enabling tools.

## Try it

You need Node.js 22 or newer.

```sh
git clone https://github.com/wilsoopro/vault-studio.git
cd vault-studio
npm ci
npm run build
node scripts/start-local.mjs
```

Open the private `127.0.0.1` link it prints. This is the read-only preview: the real
app on empty temporary storage, with nothing connected and nothing saved. On Windows,
`INSTALL.cmd` sets it up and `START-PREVIEW.cmd` starts it. For the desktop app and the
full app see [START-HERE.md](START-HERE.md); for everything else,
[docs/SETUP.md](docs/SETUP.md).

## What you do in it

- **Chat with your agents.** Tabs and split panes, agents with their own system prompt
  and tool allowlist, built-in file, shell and web tools, and any MCP stdio server.
- **Let agents build, then accept or reject.** A build works in its own git worktree;
  you read the diff in Builds and decide.
- **Turn the jobs you repeat into fixes.** An opt-in recorder notes which pages and
  buttons you use, never page content, and ranks repeated steps by minutes a day.
- **Run your day beside them.** A morning brief of unread mail with drafted replies,
  a calendar with free gaps, and a memory you can correct.
- **See your time, spend and health.** Session time, a monthly budget that can block
  model calls, and health checks.
- **Keep desktop apps and commands close.** On Windows, open Claude desktop, the
  Antigravity IDE or Chrome inside Studio or dock them over it; Voice commands runs your
  listed commands by typing or voice.

Every view and feature: [docs/FEATURES.md](docs/FEATURES.md). New here? Follow the
[30-day guide](docs/30-DAY-GUIDE.md), one small job a day.

## Works with

- **Agent CLIs, with your own sign-in:** Claude Code, Kiro CLI, Antigravity CLI and
  Codex CLI.
- **API providers:** Amazon Bedrock (default), Anthropic, and any OpenAI-compatible
  endpoint (OpenAI, Ollama, LM Studio, vLLM).

No provider is configured on a fresh install. See [docs/CONNECTIONS.md](docs/CONNECTIONS.md).

## Approvals and security

Studio's own tools follow one of four approval modes: `ask`, `trust-reads`, `trust`
and a timed `yolo`. In every mode a denylist blocks catastrophic commands, a tool
whose name says it sends needs a human approval card, and every auto-approved call
is audited. That send check is a name match, and agent CLIs run their own tools
under their own permission modes, so read the limits in
[docs/SECURITY.md](docs/SECURITY.md) before you rely on it.

## More documentation

- [docs/AUTOMATIONS.md](docs/AUTOMATIONS.md): scheduled jobs, webhooks and unattended approvals
- [docs/CONFIG.md](docs/CONFIG.md): every config field
- [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md): layout and the SSE event protocol
- [docs/ROADMAP-30-DAYS.md](docs/ROADMAP-30-DAYS.md): what is planned next

## Development

```bash
npm run dev          # API (tsx watch, --dev-origins) + Vite dev server on :5173, proxied to the API
npm test             # unit + API tests (mock provider) + leak-scan
npm run e2e          # Playwright end-to-end against the mock provider
```

See [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md) for the layout and the SSE
event protocol. `--dev-origins` (on in `npm run dev`) trusts anything served on
`localhost:5173`: it gets full API access, so run only the Vite dev server there.

## License

Apache-2.0. See [LICENSE](LICENSE) and [NOTICE](NOTICE). Vault Studio's prompt
optimiser rubric and timed-approval design are modelled on patterns from the
open-source Kiro Crew project (credited in NOTICE).
