# Connect real accounts and tools

How to sign in to each AI and connect your apps. The setup that opens on first
start covers the common cases; this page has the detail.

Most of these steps were written from each provider's own documentation and from
the code. Only the Antigravity CLI steps were run against a real account. If your
screen differs, trust the screen and open an issue.

## Before you start

Vault Studio is tested on Linux. With bubblewrap installed, Linux can also box in
shell commands and builds. Windows is a preview: the built-in shell tool is switched
off there, and AI tools may behave differently. macOS has not been tested. If you
use WSL, install and sign in to each AI tool inside the same WSL system and user
that runs Vault Studio.

To keep two accounts fully apart, use two user accounts on your computer. Separate
Vault Studio data folders alone do not keep sign-ins, tools or network access apart.
Each provider sees what you send it, so read its terms first. Never put passwords,
tokens, cookies or AWS keys in a chat or a source file.

Open **Connections**. The top of the page lists your tools in three groups:
**AI tools on this computer**, **AI services with a key** and **Other tools**.
Each row has a status (**Not checked** until you press **Check all**, then
**Ready**, **Needs sign-in**, **Not tested yet**, **Not installed** or **Not
set up**) and one button for the next step: **Install**, **Sign in** or **Set
up**. Use the provider's own browser/terminal login.

![The Connections page before Check all is pressed: one row per tool, each with a status and one button](screenshots/connections.png)

In Simple view the page shows only this list. Under **Show all tools** it also has one **Guides** fold with the
sign-in guides. In **Guides > Set up AI tools on this computer**, or in
**Settings → Tools & connections → Advanced → AI tools on this computer**, **Sign in** on an installed
tool opens its own sign-in window on Windows, from loopback only. Studio never
sees your password and checks again when its window gets focus. A saved toggle
is configuration, not access.

The four rows are Claude Code, Kiro CLI, Antigravity CLI and Codex CLI. Each has
a one-line next step and a status: **Not installed**, **Installed, sign-in not
checked**, **Sign-in needed** or **Signed in**. The default tool has a **Chat
default** chip. **Make default** on another installed tool that does not report
Sign-in needed turns on **Use for chat**, runs the provider's install and sign-in
check, and only if it passes makes that provider the default on model `default`.
It also creates the unrestricted `cli` agent if missing, just like the wizard.
A check that cannot confirm sign-in reports that limitation; it does not prove
a model request will work.

**Settings > Tools & connections** shows every tool on one board: the agent
CLIs, AWS Bedrock, the Anthropic API, OpenAI/local, MCP, Skills, Site Decoder and
Userscripts. Opening Settings runs only local checks: each CLI's version and
login command, the AWS CLI, and the profile **names** in your AWS config file.
The credentials file is never opened. Press **Check all** to load model lists
too. On this board, **Install** and **Sign in** only show the official command
to copy. Run it in your own terminal on the computer that runs Vault Studio, then press Check all.
**Set up** opens the existing editor. **Send one test message** on a saved provider sends one
short real prompt after you confirm it. It may cost a little, and it counts in
Usage and the monthly budget.

## Claude Code

1. Follow Anthropic's [platform-specific installation guide](https://code.claude.com/docs/en/setup).
2. Run `claude`. First launch opens browser sign-in. Choose your own Pro or Max
   plan, a Team or Enterprise seat you have been given, or a Console account.
   Inside Claude Code, `/login` changes or renews login; `/status` shows the active
   identity and authentication method. `/logout` signs out.
3. In Connections > Guides > Set up AI tools on this computer (under **Show all
   tools**), enable **Use for chat** for Claude, then
   choose that CLI in Chat. Its official account owns billing and limits.
4. A Claude subscription does not configure Studio's **Anthropic API provider**.
   That provider needs its own API key. Never paste a subscription token into its
   API-key field.
5. To pay through AWS, use the AWS Bedrock sign-in below. Claude Code also has its
   own `/setup-bedrock` wizard, but Vault Studio removes AWS environment variables
   from the tools it starts, so that route may not work here. It has not been tried.

### Two Claude accounts side by side

Claude Code keeps its sign-in and settings in one config folder (`~/.claude`,
or wherever `CLAUDE_CONFIG_DIR` points). A second folder is a second sign-in.
Studio can run a second `cli` provider entry against it.

**Self-serve (Settings → Tools & connections → Advanced → AI tools on this computer → Claude Code → Advanced → Add a second
account):** type a label such as `personal`, press **1. Open sign-in window**
(Studio makes `~/.claude-personal` and opens Claude Code's own sign-in with
`CLAUDE_CONFIG_DIR` pointing at it; sign in there and close the window), then
press **2. Check and add** (Studio probes that folder's sign-in and adds the
provider `claude-personal`). If your second account uses a different install of
Claude Code, put its full path in **Program path** first. On a host where Studio
cannot open a window (Linux, WSL), step 1 shows the exact line to run instead.
The same block appears on the Codex CLI row; Kiro and Antigravity
document no config-folder variable, so it does not.

Vault Studio keeps the two entries apart by config folder. It cannot check what
you type into each chat, so look at which account a chat uses before you send.

The same steps by hand:

1. If the second account needs a different install of Claude Code, install it
   (Anthropic's native installer; it does not need npm) and note the new
   program's full path.
2. In your own terminal, sign in once with the folder set, for example (PowerShell):

   ```powershell
   $env:CLAUDE_CONFIG_DIR = "$env:USERPROFILE\.claude-personal"
   & "$env:USERPROFILE\.local\bin\claude.exe"
   ```

   then `/login` with the personal account, `/status` to check it, and quit.
3. In Settings → Tools & connections → Advanced → AI services and prices, add a provider named e.g. `claude-personal` of type
   Agent CLI, CLI Claude Code, and open **Second account for this CLI**: enter the
   same folder as **Config folder** and, if it is a different install, the
   program's full path as **Program path**. Save, then **Check it works**: for a
   `cli` entry the button runs the install and sign-in probe under that folder and
   says so, naming neither the path nor the account.
4. In Chat, the model picker now offers both `claude` and `claude-personal`. Each pane keeps its own choice; the Usage ledger
   records the provider name per call.

What Studio does and does not do here: it creates an empty folder in your home,
opens the official CLI in a visible window with one environment variable set,
and later asks the CLI whether that folder is signed in. It never sees, stores or
relays the password, token or account name. Removing the account is removing the
provider entry under Providers; the folder (and the CLI's cached sign-in in it)
stays yours to delete.

The same fields work for Codex (`CODEX_HOME`).
Kiro and Antigravity document no config-folder variable, so a `configDir` on their
entries is refused. Config reference: `docs/CONFIG.md`, "Provider config".

Sources: [authentication](https://code.claude.com/docs/en/authentication),
[Claude on Bedrock](https://code.claude.com/docs/en/amazon-bedrock).

## Antigravity CLI (Gemini subscription)

Antigravity replaced the Gemini CLI, which Vault Studio no longer supports. The
program is `agy`. These steps were checked against agy 1.4.12 on 1 November 2026:
the sign-in check passed and a short prompt returned text.

1. Install from [antigravity.google/docs/cli](https://antigravity.google/docs/cli)
   (a single native binary; no Node). Make sure `agy` is on the PATH Studio sees,
   or set its full path on the CLI row in Settings.
2. Run `agy` once in your own terminal and choose **Sign in with Google** with the
   account that holds your subscription. The sign-in is cached under `~/.gemini`.
3. Check it: `agy -p /quota` prints your plan and remaining quota without starting
   an agent turn. Studio uses the same zero-turn query as its login probe
   (exit 0 = signed in; an authentication error = sign-in needed).
4. Enable Antigravity for chat in Studio and pick it in Chat. Chat runs
   `agy -p <prompt> --output-format stream-json` with no `--mode`. agy 1.4.12
   has no "default" mode; omitting it is request-review, so tools that need
   approval are refused in a headless run. Builds run `--mode accept-edits` and
   need **Use my own agents & plugins** on, because a build's private HOME hides
   `~/.gemini` and agy documents no pointer variable for another location.
5. Known risk reported by third parties: some `agy` versions print nothing when
   stdout is not a real terminal. If Studio shows an empty reply with exit 0,
   that is the cause; report the `agy --version` so the adapter can be adjusted.

Source: [Antigravity CLI headless mode](https://antigravity.google/docs/cli/headless).

## Kiro CLI

1. Use the official [Kiro CLI documentation](https://kiro.dev/docs/cli/) for the
   current installer and the systems it supports. This page does not repeat them.
2. Run `kiro-cli login`. AWS documents Builder ID, Google, GitHub and IAM Identity
   Center sign-ins. For IAM Identity Center you need the start URL and region from
   whoever manages that account.
3. Run `kiro-cli whoami` to check the active identity. `kiro-cli logout` signs out.
   For a remote/browser-limited host, AWS documents `kiro-cli login --use-device-flow`,
   with restrictions on external identity-provider authentication.
4. Enable Kiro CLI for chat. A Kiro sign-in does **not** sign you in to AWS
   Bedrock; that is a separate sign-in.

Source: [AWS Kiro authentication guidance](https://repost.aws/knowledge-center/kiro-iam-identity-center-auth).

## AWS Bedrock

The **AWS Bedrock sign-in** card offers three ways to sign in. Pick one.

| Way | What you need |
|---|---|
| **Sign in with AWS** | The AWS CLI on this computer. It opens your browser; Vault Studio never sees your password. |
| **Paste access keys** | An access key ID and secret access key, and a session token if the keys are temporary. |
| **Paste a Bedrock API key** | A key from AWS Console > Bedrock > API keys. |

Pasted keys are kept in a private file on this computer and are never shown again.
Choose the **Region** where your Bedrock models run, press **Check it works** to
list your models, then tick the model new chats start with.

### If you need an AWS account

1. Follow [AWS account creation](https://docs.aws.amazon.com/accounts/latest/reference/manage-acct/create-aws-account.html).
   An AWS account can cost money. Vault Studio does not create the account or
   supply payment details.
2. Turn on MFA for the root user and do not create root access keys. Use a role
   or an IAM Identity Center user for daily work.
3. For **Sign in with AWS**, install AWS CLI v2 from the official guide. If your
   account uses IAM Identity Center, follow the
   [SSO setup process](https://docs.aws.amazon.com/cli/latest/userguide/cli-configure-sso.html):
   run `aws configure sso`, choose the account and role, and name the profile.
4. Run `aws sts get-caller-identity` to check which account and role you are
   signed in to before you continue.

If someone else manages the AWS account, ask them for a role with only the
permissions below, and for the region to use.

### Bedrock permissions

Vault Studio calls `ListFoundationModels`, `ListInferenceProfiles` and
`ConverseStream`. Your role needs the listing actions and
`bedrock:InvokeModelWithResponseStream` for the models you choose. Cross-region
inference profiles can need permission on the destination models too. Do not fix
an access error by granting AdministratorAccess.

To use a role in another account, your sign-in needs `sts:AssumeRole` and that
role needs a matching trust policy. Set the optional `roleArn` only for that role.

Also check that the model is offered in your region and that your account has
access to it. Some Anthropic models ask for a short use-case form first; the card
links to it when AWS reports that.

| Check | What success proves |
|---|---|
| CLI installed / version | A program was found and responded, not login |
| CLI identity/status | A reported login state at that time, not model access |
| AWS STS identity | Credentials resolve to that account/role, not Bedrock permissions |
| Studio Check it works | `listModels()` succeeded, not inference |
| Non-sensitive real chat | That model call worked at that time; may incur charges |

Set a budget before the last step. The budget is only as complete as the prices
you loaded and the usage each provider reports.

Sources: [Bedrock model access](https://docs.aws.amazon.com/bedrock/latest/userguide/model-access.html),
[ConverseStream permissions](https://docs.aws.amazon.com/bedrock/latest/APIReference/API_runtime_ConverseStream.html).
Implementation: `server/providers/bedrock.ts`, `server/index.ts` (`/providers/test`).

## Context, MCP, skills and apps

- **Folders/files:** grant only the required roots. Existing file upload/browse is
  not a universal document-to-chat attachment feature.
- **MCP:** import/preview configurations, review transport, commands and secrets,
  test selected servers, then grant the agent an explicit server allowlist.
- **Skills:** a folder with a `SKILL.md` file can be imported as a skill. Only
  the skill text is imported: hooks, rules and plugins that came with it are not
  installed.
- **Apps:** Gmail, Google Drive and Calendar share one Google connection. It
  starts read-only and needs your own Google Cloud OAuth client id and secret.
  Outlook and Slack have their own cards. Browser is shown as **Coming soon**.
- **Panels:** browser frames are sandboxed, but server plugins run as trusted code
  with the server user's privileges. Review them before loading.

An AI tool such as Claude Code runs its own tools under its own permission
settings; those calls do not show Vault Studio's approval cards. For the same
reason, an AI tool cannot be the chat AI for an agent that has a tool list or an
app list: Vault Studio refuses it, because it could not enforce the list. Use an
agent with no such list, or an API provider.
Keep **Use my own agents & plugins** off until you have read what it adds.

## Import from Kiro

If you already use Kiro, the quickest route is **Tools & connections > MCP tools >
Import from Kiro** (also Settings > Tools & connections > Apps > *Import from Kiro / Claude Code*). It
reads `~/.kiro/settings/mcp.json` and your Kiro agent files and lists what it
finds. Every import is created **switched off**: press *Test* on each row, then
switch it on.

A preset that launches a program by name (for example one from your local
preset pack, next section) says **Found on this machine** or **Not found on
this machine**, and shows as already added when an imported server already
launches that program, so the same server is not added twice.

## Local preset pack

Settings > Tools & connections > Apps lists the built-in presets. You can add your own presets —
for servers whose details you would rather keep out of any shared config — by
placing a file at `mcp-presets.local.json` in your data home
(`$VAULT_STUDIO_HOME`, default `~/.vault-studio`; on Windows
`%USERPROFILE%\.vault-studio`). The file is read-only to Studio and is never
copied into the repo.

Shape — the same `{ "presets": [ ... ] }` objects as the built-ins:

```json
{
  "presets": [
    {
      "id": "acme-notes",
      "name": "Acme Notes",
      "description": "Read your Acme notes (read-only).",
      "transport": "stdio",
      "command": "acme-notes-mcp",
      "args": ["--read-only"],
      "env": [
        { "key": "ACME_TOKEN", "label": "Your Acme API token", "required": true }
      ],
      "setupNote": "Install acme-notes-mcp and sign in first; its command must be on your PATH."
    }
  ]
}
```

Rules, applied when the file is read:

- Each entry is validated with the same checks as a server you add by hand
  (id pattern, a stdio `command` with string `args`/`env`, or an http `url`
  with `headers`). An invalid entry is skipped with a warning in the server
  log; the rest still load.
- A built-in preset always wins an id clash — a local entry reusing a built-in
  id is skipped.
- Local presets carry a **Local pack** badge in Settings > Tools & connections > Apps.
- `licence`, `docsUrl`, `docsText` and `version` are optional for a local
  preset.
- Nothing in the file is launched. The values you fill in when you add the
  server still go through the normal `secret://` flow — never put secrets in
  this file. Restart Studio after editing it.
