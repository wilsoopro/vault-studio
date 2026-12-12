# Changelog

What changed for a person who uses Vault Studio. Newest first.

## 0.2.0

The first version meant for public use.

### Starting

- One command starts the app: `npm start`, `START.cmd` on Windows, or
  `sh start.sh` on Mac and Linux. It installs what is missing, builds the app if
  needed, starts it on this computer only and opens it. See
  [docs/INSTALL.md](docs/INSTALL.md).
- On Mac and Linux the app now opens in your default browser. Before, those
  systems only got a printed link.
- `START-PREVIEW.cmd` and `START-FULL-APP.cmd` are gone. Use
  `START.cmd --preview` and `START.cmd --full`. `START-DESKTOP.cmd` still works
  and passes on to `START.cmd`.

### Setup

- The first-run setup has five steps, and each one can be skipped: which AI,
  sign in, add folders, connect apps, safety level. It picks up where you left
  off, and Home shows how far you are.
- AWS Bedrock has a sign-in card with three ways in: sign in with AWS, paste
  access keys, or paste a Bedrock API key. Pasted keys go to a private file on
  your computer.
- Apps connect from cards with one **Connect** button: Gmail, Google Drive and
  Calendar (one Google connection that starts read-only), Outlook and Slack.
  Browser is shown as "Coming soon".
- Settings has four groups. The everyday settings are open and the rest sit
  under **Advanced**. One **Save** button saves the page.

### Menu and words

- The menu starts in Simple view with six pages: Home, Chat, Projects, Vault
  Brain, Connections and Settings. **Show all tools** shows the rest.
- Pages this computer cannot use are hidden: Site Decoder without its separate
  program, Desktop apps anywhere but Windows, and Panels with no plugin.
- The safety levels have one set of names on every screen: Ask me, Ask before
  changes, Don't ask, and No limits (timed).
- The built-in test AI is called Demo AI, and says that it only repeats your
  message.
- Two pages have new names: Voice commands and Site Decoder. The spoken wake
  word is now "studio"; the older words are still accepted.
- Projects is one page and one list for Vault Brain projects and builds.
- An empty chat shows one line of help and three starter requests.

### Free to use

- The paid licence and the trial were removed. Vault Studio is free under the
  Apache-2.0 licence. **Check for updates** is still in Settings.

### Fixes

- When you connect the AWS app, its region and account fields are shown as
  plain text, not dots.
- **Log out** appears once, in the menu.
- Error text is plainer: a missing tool shows "Not installed" with one
  **Install** button.

### Testing and docs

- Unit and browser tests run on GitHub for Linux. The Windows unit tests run
  there as a preview and are not yet proven. macOS has not been tested.
- The docs were rewritten for a public reader, and working notes were removed.

### Known limits

- On Windows the built-in shell tool is switched off on purpose.
- Commands can be boxed in only on Linux, with bubblewrap installed.
- Google apps need your own Google client id and secret.
- Sign-in with a real AWS account, a real Google account and a real Windows PC
  has not been checked end to end.

## Earlier

Version 0.1.0 and the work before it were development previews and have no
changelog. The git history has the detail.
