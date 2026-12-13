# Vault Studio

![Vault Studio](docs/brand/vault-studio-logo.png)

Vault Studio is a free app that runs on your own computer and lets you chat with
the AI you already use. The AI can read and change files in the folders you choose,
and it asks you first, at the safety level you set.

![The Chat page: your chats on the left, one chat with a Demo AI reply, and the agent, AI and safety level under the message box](docs/screenshots/chat.png)

## Start in 3 steps

You need [Node.js](https://nodejs.org/) 22 or newer.

1. **Get the code.** Download it from GitHub and unzip it, or run
   `git clone https://github.com/wilsoopro/vault-studio.git`.
2. **Run one command** in the Vault Studio folder: `npm start`.
   On Windows you can double-click `START.cmd`. On Mac or Linux you can run
   `sh start.sh`. The first run takes a few minutes. It installs what is missing,
   builds the app and opens it in your browser.
3. **Follow the setup.** Five short steps, each one can be skipped: which AI,
   sign in, add folders, connect apps, safety level.

More detail: [docs/INSTALL.md](docs/INSTALL.md). Your first day:
[START-HERE.md](START-HERE.md).

## What you can do

- Chat with your AI, in one chat or in several tabs.
- Let the AI's file tools work in folders you choose.
- Start a project and review each change before you keep it.
- Search your project notes in one place, Vault Brain.
- Connect mail, calendar and files, read-only to start.

The menu starts with six pages: Home, Chat, Projects, Vault Brain, Connections and
Settings. **Show all tools** at the bottom of the menu shows the rest. Every page is
described in [docs/FEATURES.md](docs/FEATURES.md).

## Works with

- **AI tools with your own sign-in:** Claude Code, Codex CLI, Antigravity CLI
  (Gemini) and Kiro CLI.
- **AWS Bedrock:** sign in with AWS, use access keys, or use a Bedrock API key.
- **Anthropic API**, and any OpenAI-compatible endpoint. That includes models that
  run on your own computer, such as Ollama and LM Studio.
- **Apps:** Gmail, Google Drive and Google Calendar (one read-only Google
  connection, with your own Google client id and secret), Outlook and Slack.

No AI is set up when you first start, and nothing is sent to any AI until you
choose one. See [docs/CONNECTIONS.md](docs/CONNECTIONS.md).

## Safety

- The app listens on your own computer only (`127.0.0.1`).
- One private sign-in token opens it. Do not share the token or the sign-in link.
- No usage data is sent anywhere. The AI service you choose sees what you send to it.
- Vault Studio's own file tools work only inside the folders you choose. A command
  you approve, or an AI tool you sign in to, can reach further.
- Safety levels: **Ask me**, **Ask before changes**, **Don't ask**, and
  **No limits (timed)**.
- On Linux, commands can be boxed in with bubblewrap. On Windows and Mac they are
  not, so keep **Ask before changes** on.

The limits are written down in [docs/SECURITY.md](docs/SECURITY.md). To report a
security problem, see [SECURITY.md](SECURITY.md).

## Status

Version 0.2.0. Changes are listed in [CHANGELOG.md](CHANGELOG.md).

| System | Status |
|---|---|
| Linux | Tested. |
| Windows | Preview. The Windows unit tests run on GitHub and are not yet proven. The built-in shell tool is switched off on Windows on purpose. |
| macOS | Not tested. |

## More to read

- [START-HERE.md](START-HERE.md): your first day
- [docs/30-DAY-GUIDE.md](docs/30-DAY-GUIDE.md): one small job a day for a month
- [docs/SETUP.md](docs/SETUP.md): setup by hand, and where your data is kept
- [docs/CONFIG.md](docs/CONFIG.md): every setting
- [docs/AUTOMATIONS.md](docs/AUTOMATIONS.md): scheduled jobs
- [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md): how the code is laid out
- [CONTRIBUTING.md](CONTRIBUTING.md): how to build, test and send a change

## Licence and credit

Free to use under the Apache-2.0 licence. See [LICENSE](LICENSE) and
[NOTICE](NOTICE). The timed safety level and the prompt optimiser were inspired by
the open-source [Kiro Crew](https://github.com/kirodotdev/kirocrew) project.
