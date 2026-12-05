# Vault Studio: daily workflow guide and KiroCrew comparison

Written 22 October 2026. Document only; no code was changed for it, so no build or test was run for it. Every claim names its source. Where I could not confirm something, it says so.

Pinned KiroCrew commit: `7a1fd5e8920633437906d20b957c3170aa8cf9f3` (main HEAD at 2026-10-22T04:05:55Z, per the unpublished 22 October 2026 audit notes (`models-and-crew.md`), section 5). That audit fetched only these files at the pin: `src/kiro_crew/agent_sdk/backend_install.py`, `host_auth.py`, `backends.py`, `backends_launch.py`, `src/kiro_crew/acp/client_spawn_env.py`, `docs/guides/install.md`, `docs/guides/windows-install.md`. The README, the Slack and Teams guides and `harness-onboarding.md` were fetched from `main`, NOT the pin, so treat those rows as "main on 22 Oct", not pinned. `install.md` and `windows-install.md` were truncated at about 50,000 characters, so anything later in them was not read.

## 1. Four different things, and where Vault Studio sits

| Kind | What it is | KiroCrew (source) | Vault Studio today (source) |
|---|---|---|---|
| Agent workbench | A UI where you run an agent on your files and approve its tool calls | Crew runs agent backends (Kiro CLI, Claude Code, KAS, Codex, OpenCode, Pi, goose, DeepSeek Harness); the selector is a Preview feature behind Developer Mode ([agent-backends](https://kiro.dev/docs/crew/features/agent-backends.md)) | Yes, locally: chat, tools with approval, builds, memory. Release status is HOLD (the unpublished 22 October 2026 audit notes (`README.md`) line 3) |
| ACP | A standard protocol between a workbench and an agent process | Crew uses an ACP adapter for Codex: package `@agentclientprotocol/codex-acp` (`backends_launch.py` and `client_spawn_env.py` at the pin, per the audit section 5) | None. There is no ACP provider type; Studio runs `codex exec --json` directly (audit sections 1 and 3.1) |
| Messaging bot | The agent reachable from chat apps | Slack through Socket Mode, owner-only; Teams 1:1 chat through an Azure Bot with a public HTTPS endpoint, deny-by-default allow list (`main` docs, audit `integrations-and-decoder.md` section 3, E1 and E2) | None. No Slack or Teams bot, and no Crew gateway or session bridge (`integrations-and-decoder.md`, KiroCrew row: "Not integrated") |
| Full personal inbox | A client that reads, replies to and files all your mail and chat | Not what Crew's docs describe; I did not find a claim either way | Not this either. The Inbox reads through ONE configured MCP read tool per source, triages locally and saves local drafts; since 4 December 2026 a draft can also be sent through one configured send tool, one human approval per message (`docs/INBOX-SETUP.md`) (the unpublished 22 October 2026 implementation notes (`communications.md`)) |

Plain reading: Studio is a local workbench with an inbox that reads, and sends a draft only on a per-message human approval. It is not an ACP client, not a chat bot, and not a mail client. Do not describe it as any of those.

## 2. Install and sign-in comparison

- Studio does no installs. It detects a CLI (`--version`, optional sign-in check) and shows hint text (audit section 1, point 1). Crew's Codex path is a probed install that names missing components (audit sections 1 and 5).
- Two Codex packages exist and are not the same: Studio's hint is `@openai/codex`, Crew's is `@agentclientprotocol/codex-acp` (audit section 5).
- Crew's Codex backend requires Crew's sandbox ("Codex refuses to start while `agent.sandbox` is `off`", [agent-backends](https://kiro.dev/docs/crew/features/agent-backends.md)). Vault Studio on native Windows has no OS sandbox (section 4 below), so it is not equivalent.
- Windows: the audit reproduced `spawn EINVAL` for any `.cmd` shim in the original Studio. This implementation added a safe shim launcher; see `server/providers/cli/winshim.ts`. Its behaviour is described in the unpublished 22 October 2026 implementation notes (`independent-review.md`), item 7. Real sign-in with any provider has not been verified (audit README, models matrix T3 to T12 blocked).

## 3. Truthful read-only inbox workflow

What it does (source `communications.md`, "Setup contract"):
1. In Settings, MCP: add, enable and sign in to your own mail, Slack or Teams MCP server. Studio does not do that for you.
2. In Inbox, set up up to 6 sources: one registered server and ONE read tool each, optional page-size argument, max 100 items, fixed filter arguments up to 4 KB.
3. A tool is accepted only if its first word is list, get, search, read, fetch, find, query or history, and no write or act verb appears anywhere in its name; this holds even when the server says `readOnlyHint=true` (`server/communications/guard.ts`). Treat tool names and annotations as untrusted: a name that passes can still act on the remote side, so only configure servers and tools you have reviewed.
4. Reads stop being WAITED for after 30 s and are capped; a slow or non-cooperating MCP tool is not killed by that timeout, and the source stays busy (429) until the tool actually returns. States are explicit (not-configured, disabled, disconnected, blocked), never sample data.
5. "Dry-run triage" applies local rules and stores a report marked dry run. Nothing is changed in any account.
6. Drafts are local notes (up to 4000 characters, 100 kept). There is no reply, forward or remote-rule route (`server/communications/api.ts` header lists the read routes). Added 4 December 2026: an optional send of a draft through ONE configured send tool, only after a human approves that message's card (`server/communications/outbox.ts`; `docs/INBOX-SETUP.md`, "Sending a draft"). It is off until a send tool is set.
7. Privacy: the configured MCP server may be remote and sees your fixed filters, and any draft you approve for sending; its reply is shown to you. The Inbox itself sends nothing to a model (`DATA_NOTE` in `server/communications/api.ts`).
8. Slack and Teams content is untrusted text and the Slack or Teams channel is a transport, not an execution sandbox.

What it does not do: send, reply, mark read, create or edit mailbox rules, join meetings, or act as a bot. Joining a Teams call as a bot needs a registered calling bot, application permissions and admin consent (Microsoft Graph, [Create call](https://learn.microsoft.com/en-us/graph/api/application-post-calls?view=graph-rest-1.0), cited in `integrations-and-decoder.md` Addendum B). The Calendar can offer a safe link to open, nothing more.

Sending is a separate, later step. The existing approval engine already forces a human decision for outbound tools in every mode (`server/approval/engine.ts`, "tool that SENDS ... always needs a human"). Any future send must also name the destination and the provider before content leaves the machine (the unpublished 22 October 2026 implementation notes (`PLAN.md`), section C).

## 4. Automations, Windows, and what "safe" does and does not mean

- Native Windows has no OS sandbox. `docs/DESKTOP.md` says so directly: once you add a provider, CLI or MCP server and turn the kill switch off, the app can run tools and read the workspace as you. The built-in `shell` tool is refused on native Windows (`server/tools/builtins/shell.ts`).
- The daily desktop launcher (`START-DESKTOP.cmd`) does not start schedulers, auto-connect MCP servers, or call a model (`docs/DESKTOP.md`, "What it is, and is not"). Those safe defaults apply on first launch only; later launches keep your own saved choices, including a kill switch you turned off.
- Automations run unattended with a separate approval engine that ignores any interactive YOLO grant (`server/index.ts`, comment above `automationEngine`). They are not started by the launcher; turning them on is your decision, and I have not verified any schedule on this machine.
- Cancel and deadline: stopping a run is only guaranteed for tools that read the cancel signal. The follow-up web_fetch repair now forwards the run signal, cancels its response reader and bounds decoded input to 1 MiB (`server/tools/builtins/web.ts`, `web.test.ts`; fail-before and pass-after logs in the implementation folder). MCP cancellation remains unverified and file operations are synchronous; Stop is not a rollback. Other tools may complete after "cancelled". Do not treat Stop as an undo.
- A delegated sub-agent never inherits YOLO, and an external agent CLI as sub-agent is refused because it controls its own tools (`server/index.ts`, `spawnSubagent`). A CLI chosen as your main chat provider cannot enforce a local tool allowlist, so the app now refuses it for any agent that restricts its tools or MCP servers (`server/index.ts` ~L2017-2024, `agentRestrictsTools` in `server/approval/delegation.ts`). That includes the bundled `general`, `coder` and `reviewer` agents, which all set a `tools` list (`server/agents/loader.ts`). This is a real usability limit: to use Claude Code, Kiro CLI, Antigravity CLI or Codex CLI as the chat provider you must pick an agent with no tools or MCP restriction, and then the CLI runs with its own tool controls, not Studio's. Otherwise use a non-CLI provider. Tests: `server/cli-agent-guard.test.ts` (refusal for tools-restricted and MCP-restricted agents, with negative controls for a non-CLI provider and an unrestricted agent); The CLI-guard file passed 4/4 in the focused 22 October security slice; this does not verify a real provider account.

### Fetch boundary follow-up

The final `web_fetch` transport checks DNS answers at socket connection time, including mixed/private and mapped IPv4 results, and does not make a second unchecked lookup. It preserves the original Host and normal HTTPS certificate-name verification, checks every redirect, requests identity encoding (refuses compression), and shares one 30-second deadline across the fetch. Output decoding consumes at most 1 MiB; this is not a claim that the network stack never buffers beyond that. Translation/DNS64 ranges are conservatively refused. Local HTTP and injected-DNS tests passed; live public HTTPS/TLS integration is not verified. Network exceptions are surfaced by the existing tool executor (`server/sse.ts:419-432`), not swallowed. Evidence: `dns-negative.log`, `fetch-host-negative.log`, `closeout-regressions.log` in the implementation folder.

### Build recovery limits

The build runner checks protected data after engine verification and review, and on error/cancellation exits. A detected change stays a failure even if an engine catches the error. Learning/plugin changes are quarantined and restored when a validated copy exists; other protected configuration is named but not rolled back. If checking or restoration fails, the saved `.guard-snapshot/<build-id>` is retained for investigation and its location is reported. Do not install that copy blindly: an engine could have altered it. Retained snapshots can accumulate; review recovery and cleanup manually. This is after-the-fact detection, not isolation, and a surviving child can still write after the check. Windows descendant cancellation and private-file ACL protection remain release blockers. See the unpublished 22 October 2026 implementation notes (`GUARD-EXIT-RESULTS.md`) for the tests and limitations.

## 5. Account, production and compliance gates

Nothing here certifies compliance. The plan says: "No formal corporate compliance claim without policy-owner approval" (`PLAN.md`, section E). Before using real work content:
1. Confirm with the owner of your org's AI and data policy that the chosen provider and the chosen MCP server are allowed for that content. Studio cannot tell you.
2. Use approved installs and your own sign-ins. Do not point Studio at an internal build to use a personal login (audit README, "Claude personal"). Do not copy secrets from another tool.
3. Use a billing account you have identified. Install, sign-in, model access and billing identity are four separate facts, and Studio models only the first two weakly (audit section 1, point 2).
4. Bedrock: a catalogue listing is not proof of access or of a working invoke (audit section 3.4). The "Atlas 6" model name is unresolved (audit section 6).
5. Production or deployment actions are outside this app's daily use; none were performed in this work (`PLAN.md`).
6. Release status is still HOLD until the final verification evidence is accepted; see the verification files in the unpublished 22 October 2026 implementation notes and the independent review there.

## 6. Daily routine

1. Start with `START-DESKTOP.cmd`; open Inbox only after your MCP server is signed in.
2. Read one source, run a dry-run triage, read the report.
3. Write any reply as a local draft, then send it yourself in your mail or chat app.
4. Close with Ctrl+C in the console; closing the window does not stop the server (the unpublished 22 October 2026 implementation notes (`desktop.md`), Limits).

## References
- the unpublished 22 October 2026 audit notes (`models-and-crew.md`), `integrations-and-decoder.md`, `README.md`
- the unpublished 22 October 2026 implementation notes (`PLAN.md`), `communications.md`, `desktop.md`, `independent-review.md`
- `docs/DESKTOP.md`; `server/communications/{guard,api}.ts`; `server/providers/cli/winshim.ts`; `server/tools/builtins/shell.ts`; `server/approval/engine.ts`; `server/index.ts`
- https://kiro.dev/docs/crew/features/agent-backends.md
- https://learn.microsoft.com/en-us/graph/api/application-post-calls?view=graph-rest-1.0
- KiroCrew source at the pin: https://raw.githubusercontent.com/kirodotdev/KiroCrew/7a1fd5e8920633437906d20b957c3170aa8cf9f3/src/kiro_crew/agent_sdk/backend_install.py, https://raw.githubusercontent.com/kirodotdev/KiroCrew/7a1fd5e8920633437906d20b957c3170aa8cf9f3/src/kiro_crew/agent_sdk/host_auth.py, https://raw.githubusercontent.com/kirodotdev/KiroCrew/7a1fd5e8920633437906d20b957c3170aa8cf9f3/src/kiro_crew/agent_sdk/backends.py, https://raw.githubusercontent.com/kirodotdev/KiroCrew/7a1fd5e8920633437906d20b957c3170aa8cf9f3/src/kiro_crew/agent_sdk/backends_launch.py, https://raw.githubusercontent.com/kirodotdev/KiroCrew/7a1fd5e8920633437906d20b957c3170aa8cf9f3/src/kiro_crew/acp/client_spawn_env.py. Provenance: the audit fetched `backend_install.py`, `backends_launch.py`, `host_auth.py` and `client_spawn_env.py` with web_fetch; the cached response headers record the fetched URL but no status code. Separately, on 22 Oct 2026 I sent a HEAD request to all five URLs (including `backends.py`) and each returned HTTP 200.
