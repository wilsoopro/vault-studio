# Connect real accounts and tools

Researched 12 October 2026. **No real provider sign-in or inference was exercised.**
The UI and offline checks do not grant access. See [release gates](AUDIT-2026-10-12.md)
and [test results](TEST-RESULTS-2026-10-12.md) before enabling execution.

## Recommended setup

Use an isolated Linux environment for evaluation, preferably with bubblewrap for
shell/build filesystem isolation. Native Windows execution is not release-ready;
a Windows browser displaying Studio does not prove its shell or CLI adapter works.
WSL is a separate environment: install and sign in inside the same distribution,
OS user and host that runs Studio. WSL and Linux have not been live-validated here.

Keep work and personal use in separate OS users or isolated environments. Separate
Studio data directories alone do not isolate CLI credentials, tools or network
access. Use only approved providers for internal/customer data. Never put passwords,
OAuth tokens, cookies or AWS keys in a prompt or source file.

Open **Connections**. The flow is **choose account > sign in locally > attach
context > review and run**. The page does not run login commands for you. Use the
provider's own browser/terminal login. A saved toggle is configuration, not access.

**Settings > Tools & connections** shows every tool on one board: the agent
CLIs, AWS Bedrock, the Anthropic API, OpenAI/local, MCP, Skills, Slacker and
Userscripts. Opening Settings runs only local checks: each CLI's version and
login command, the AWS CLI, and the profile **names** in your AWS config file.
The credentials file is never opened. Press **Check all** to load model lists
too. **Install** and **Sign in** only show the official command to copy. Run it
in your own terminal on the Studio host, then press Check all. **Set up** opens
the existing editor. **Test with one prompt** on a saved provider sends one
short real prompt after you confirm it. It may cost a little, and it counts in
Usage and the monthly budget.

## Claude Code, external account

1. Follow Anthropic's [platform-specific installation guide](https://code.claude.com/docs/en/setup).
2. Run `claude`. First launch opens browser sign-in. Choose your own Pro/Max
   subscription, assigned Team/Enterprise seat, or authorised Console account.
   Inside Claude Code, `/login` changes or renews login; `/status` shows the active
   identity and authentication method. `/logout` signs out.
3. In Connections > Configure agent CLIs, enable **Use for chat** for Claude, then
   choose that CLI in Chat. Its official account owns billing and limits.
4. A Claude subscription does not configure Studio's **Anthropic API provider**.
   That provider needs a separately authorised API key. Never paste a subscription
   token into its API-key field.
5. For AWS billing, prefer Studio's native Bedrock provider below. Claude also has
   its own `/setup-bedrock` wizard, but Studio strips inherited AWS environment
   variables from child CLI runs. Any CLI-owned settings and credential retrieval
   must work in that child environment; this path has not been live-verified.

### A work Claude and a personal Claude side by side (2026-11-01)

Claude Code keeps its sign-in and settings in one config folder (`~/.claude`,
or wherever `CLAUDE_CONFIG_DIR` points). A second folder is a second sign-in.
Studio can run a second `cli` provider entry against it.

**Self-serve (Settings → Agent CLIs → Claude Code → Advanced → Add a second
account):** type a label such as `personal`, press **1. Open sign-in window**
(Studio makes `~/.claude-personal` and opens Claude Code's own sign-in with
`CLAUDE_CONFIG_DIR` pointing at it; sign in there and close the window), then
press **2. Check and add** (Studio probes that folder's sign-in and adds the
provider `claude-personal`). If your second account uses a different install of
Claude Code, put its full path in **Program path** first. On a host where Studio
cannot open a window (Linux, WSL), step 1 shows the exact line to run instead.
The same block appears on the Codex and Gemini CLI rows; Kiro and Antigravity
document no config-folder variable, so it does not.

Decide the policy first. On a work computer, a personal account must never be
given work content; this document's "Recommended setup" asks for separate OS
users or environments. Studio keeps the two entries apart by config folder and
workspace, but it cannot police what you type into the personal pane.

The manual route, which the self-serve steps automate:

1. Install the Claude Code you want for the personal account (Anthropic's native
   installer; it does not need npm). If your work Claude Code is a managed build,
   leave it where it is and note the new program's full path.
2. In your own terminal, sign in once with the folder set, for example (PowerShell):

   ```powershell
   $env:CLAUDE_CONFIG_DIR = "$env:USERPROFILE\.claude-personal"
   & "$env:USERPROFILE\.local\bin\claude.exe"
   ```

   then `/login` with the personal account, `/status` to check it, and quit.
3. In Settings → Providers, add a provider named e.g. `claude-personal` of type
   Agent CLI, CLI Claude Code, and open **Second account for this CLI**: enter the
   same folder as **Config folder** and, if it is a different install, the
   program's full path as **Program path**. Save, then **Test connection**: for a
   `cli` entry the button runs the install and sign-in probe under that folder and
   says so, naming neither the path nor the account.
4. In Chat, the provider dropdown now offers both `claude` (work) and
   `claude-personal`. Each pane keeps its own choice; the Usage ledger records
   the provider name per call.

What Studio does and does not do here: it creates an empty folder in your home,
opens the official CLI in a visible window with one environment variable set,
and later asks the CLI whether that folder is signed in. It never sees, stores or
relays the password, token or account name. Removing the account is removing the
provider entry under Providers; the folder (and the CLI's cached sign-in in it)
stays yours to delete.

The same fields work for Codex (`CODEX_HOME`) and the Gemini CLI (`GEMINI_CLI_HOME`).
Kiro and Antigravity document no config-folder variable, so a `configDir` on their
entries is refused. Config reference: `docs/CONFIG.md`, "Provider config".

Sources: [authentication](https://code.claude.com/docs/en/authentication),
[Claude on Bedrock](https://code.claude.com/docs/en/amazon-bedrock).

## Gemini CLI

1. Follow Google's [installation guide](https://geminicli.com/docs/get-started/installation/).
2. Run `gemini` and choose the authorised route:
   - **Sign in with Google:** personal free, AI Pro and Ultra accounts are supported.
     Organisation accounts and some other cases require a Cloud project.
   - **Gemini API key:** create an authorised key through the official guide.
     Studio scrubs inherited key variables; Gemini documents a CLI-owned
     `.gemini/.env` file. Keep it private and outside reviewed workspace content.
   - **Vertex AI:** needs an enabled project, location and an approved credential
     method such as Application Default Credentials. Follow the official account
     prerequisites rather than copying a service-account key into this project.
3. Google states that headless mode can reuse cached authentication. If none is
   cached, configure a supported key or Vertex route. Google sign-in is not
   universally restricted to paid accounts.
4. Enable the Gemini CLI for chat in Studio. This adapter has **no non-interactive
   login-status probe**, so installed remains unverified. One non-sensitive real
   request is needed to validate the adapter with your installed version.
5. **Personal Google accounts (2026-11-01 note):** since 18 June 2026 the Gemini
   CLI refuses Google sign-in for free, AI Pro and AI Ultra individual accounts
   (`IneligibleTierError … migrate to the Antigravity suite`). Only Code Assist
   Standard/Enterprise licences and API-key / Vertex routes still work here. A
   subscription belongs on the Antigravity CLI below.

Sources: [Google authentication guide](https://geminicli.com/docs/get-started/authentication/),
[Gemini Code Assist consumer deprecation](https://developers.google.com/gemini-code-assist/docs/deprecations/code-assist-individuals).

## Antigravity CLI (Gemini subscription)

Google's successor to the Gemini CLI; the program is `agy`. Added 2026-11-01 and
written from the official headless documentation. Verified on this machine
against agy 1.4.12 on 2026-11-01: sign-in probe succeeded and a headless
"OK" prompt returned text.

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
   current installer and supported OS. That page returned only a page shell to
   this audit, so no installer command or native-Windows support is asserted here.
2. Run `kiro-cli login`. AWS documents Builder ID, Google, GitHub and IAM Identity
   Center routes. For organisational access, get the assigned start URL, Identity
   Center region and entitlement from the administrator. Do not invent them.
3. Run `kiro-cli whoami` to check the active identity. `kiro-cli logout` signs out.
   For a remote/browser-limited host, AWS documents `kiro-cli login --use-device-flow`,
   with restrictions on external identity-provider authentication.
4. Enable Kiro CLI for chat. Kiro login does **not** supply AWS credentials for
   Bedrock, and this adapter does **not** connect a KiroCrew gateway or its sessions.

Source: [AWS Kiro authentication guidance](https://repost.aws/knowledge-center/kiro-iam-identity-center-auth).

## AWS account outside an organisation

1. If you need a new account, follow [AWS account creation](https://docs.aws.amazon.com/accounts/latest/reference/manage-acct/create-aws-account.html).
   Use a controlled email address, contact and payment details, complete verification
   and choose support. Account creation may establish billing obligations. Studio
   neither creates the account nor supplies payment or account details.
2. Secure the root user with MFA and do not create root access keys. Set up an
   authorised role or IAM Identity Center assignment for daily access. A personal
   account does not automatically have Identity Center configured.
3. Install AWS CLI v2 from the official guide, then follow the
   [SSO setup process](https://docs.aws.amazon.com/cli/latest/userguide/cli-configure-sso.html).
   With the administrator-provided start URL/issuer URL and SSO region, run
   `aws configure sso`, select the actual account and role, and name the profile.
   The Identity Center region can differ from the Bedrock region.
4. Enter that **actual profile name** in Connections > AWS & API access. The page
   formats `aws sso login` and `aws sts get-caller-identity` commands for you without
   saving or executing them. Check the resulting account and role before continuing.
   If using another supported temporary-credential route, follow its official
   instructions instead of assuming an SSO login applies.

## AWS account managed by an organisation

1. Request an approved development account and least-privilege role through the
   organisation's account owner. Confirm approved providers, data classification,
   billing ownership and regions before sending data.
2. Obtain temporary credentials through its approved credential tool. A corporate
   browser login alone does not grant AWS IAM permissions. Standard `aws configure sso` is appropriate only if this account actually uses IAM Identity Center.
3. Verify the identity for the exact profile on the Studio host. Enter that profile
   and approved region in the Bedrock provider. Never copy internal browser cookies
   or credentials into Studio, the repository, or a personal cloud account.
4. Internal tool names and account-specific instructions intentionally stay outside
   this shareable repository. No internal account grant was verified by this audit.

## Bedrock permissions and verification

The native adapter calls `ListFoundationModels`, `ListInferenceProfiles` and
`ConverseStream`. Ask your account administrator to allow the listing operations
and `bedrock:InvokeModelWithResponseStream` for the chosen models/inference profiles.
ConverseStream uses that IAM action. Resource scoping differs between listing and
inference; cross-region profiles can require destination-model permissions. Do not
solve an access error by granting AdministratorAccess.

For cross-account use, the source identity needs `sts:AssumeRole` and the destination
role needs a matching trust policy. Set Studio's optional `roleArn` only for that
approved role. A base-profile STS result alone does not validate the assumed role.

Check model availability in the chosen region, any provider use-case requirements,
Marketplace agreement/permissions, account quotas and organisational restrictions.
Anthropic's use-case process may be required. The account administrator should
handle subscription prerequisites; they are not ordinary runtime permissions.

In **Connections > AWS & API access > Configure API providers and Bedrock**, set the
region and optional profile/role. Load models, select a real model and save.

| Check | What success proves |
|---|---|
| CLI installed / version | A program was found and responded, not login |
| CLI identity/status | A reported login state at that time, not model access |
| AWS STS identity | Credentials resolve to that account/role, not Bedrock permissions |
| Studio Test connection | `listModels()` succeeded, not inference |
| Non-sensitive real chat | That model call worked at that time; may incur charges |

Set a budget before the last step. Budget enforcement is only as complete as the
configured prices and usage reported by each provider. No real chat was run here.
The pinned AWS SDK uses SigV4; **Bedrock bearer API keys are not supported in this
build**, despite their availability in newer AWS tooling.

Sources: [Bedrock model access](https://docs.aws.amazon.com/bedrock/latest/userguide/model-access.html),
[ConverseStream permissions](https://docs.aws.amazon.com/bedrock/latest/APIReference/API_runtime_ConverseStream.html).
Implementation: `server/providers/bedrock.ts`, `server/index.ts` (`/providers/test`).

## Context, MCP, skills and apps

- **Folders/files:** grant only the required roots. Existing file upload/browse is
  not a universal document-to-chat attachment feature.
- **MCP:** import/preview configurations, review transport, commands and secrets,
  test selected servers, then grant the agent an explicit server allowlist.
- **ECC:** reviewed `SKILL.md` folders can use Studio's import flow. This does not
  install ECC hooks, rules, plugins, AgentShield or its orchestration services.
  ECC-in-CLI behaviour depends on the supported CLI's own configuration and
  permissions. Compatibility of individual ECC skills remains untested.
- **KiroCrew:** no gateway/session/approval bridge is implemented. A Kiro CLI
  adapter is not full Crew compatibility.
- **Panels:** browser frames are sandboxed, but server plugins run as trusted code
  with the server user's privileges. Review them before loading.

Child CLI tool calls do not pass through Studio's per-tool approval cards.
Keep **Use my own agents & plugins** off until you have reviewed its wider access.
Use separate OS users/environments for different trust levels. The app cannot
safely promise to attach everything automatically.

## Import from Kiro

If you already use Kiro, the quickest route is **Tools & connections > MCP tools >
Import from Kiro** (also Settings > MCP > *Import from Kiro / Claude Code*). It
reads `~/.kiro/settings/mcp.json` and your Kiro agent files and lists what it
finds. Every import is created **switched off**: press *Test* on each row, then
switch it on.

A preset that launches a program by name (for example one from your local
preset pack, next section) says **Found on this machine** or **Not found on
this machine**, and shows as already added when an imported server already
launches that program, so the same server is not added twice.

## Local preset pack

Settings > MCP lists the built-in presets. You can add your own presets —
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
- Local presets carry a **Local pack** badge in Settings > MCP.
- `licence`, `docsUrl`, `docsText` and `version` are optional for a local
  preset.
- Nothing in the file is launched. The values you fill in when you add the
  server still go through the normal `secret://` flow — never put secrets in
  this file. Restart Studio after editing it.
