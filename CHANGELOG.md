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
- Site Decoder setup is three plain questions: where is the program, which AI
  should it use, and turn it on. Each one shows a tick or one red line with
  one fix, and **Check it works** tests it and makes sure it found the right
  program. Which AI is optional: the program chooses unless you pick one. The
  Site Decoder page uses the same words, and its buttons say what they do.
- Messages that point into Settings name the real place, for example
  "Settings > Workspace > Home and notes".
- The safety levels have one set of names on every screen: Ask me, Ask before
  changes, Don't ask, and No limits (timed).
- The built-in test AI is called Demo AI, and says that it only repeats your
  message.
- Two pages have new names: Voice commands and Site Decoder. The spoken wake
  word is now "studio"; the older words are still accepted.
- Projects is one page and one list for Vault Brain projects and builds.
- An empty chat shows one line of help and three starter requests.
- Home in Simple view is short: a greeting, one line that says what to do
  next, the setup bar until setup is done, and **Pick up where you left off**
  with your five most recent chats and the active project. The counts, the
  **Get started** checklist, today's note and today's inbox are on Home under
  **Show all tools**.
- Chat says "chat" everywhere it used to say "session", and the chat list is
  headed **Chats**. In Simple view Chat is one plain pane; side-by-side panes
  are under **Show all tools**.
- Projects with no project shows one line and one **New project** button.
- Connections is a plain list: one row per tool with a status (Ready, Needs
  sign-in, Not tested yet, Not installed) and one button for the next step.
  In Simple view that list is the whole page; the sign-in guides are one
  **Guides** fold under **Show all tools**.
- Voice commands is off until you turn it on in Settings → Assistant →
  Advanced. Until then its page, menu entry, button and shortcut are all off.
  Its button then sits in the top bar, where it cannot cover a page.
- With no AI set up, the app says "No AI is set up yet." with one **Set up
  your AI** button. Screens a new user meets say "AI" or "AI service" where
  they used to say "provider".
- The last setup screen follows what you did: "You are set up", "Setup saved"
  with the steps left to do, or "Nothing is set up yet".
- The menu is a little wider, so **Command Centre** is no longer cut short.

### Free to use

- The paid licence and the trial were removed. Vault Studio is free under the
  Apache-2.0 licence. **Check for updates** is still in Settings.

### Fixes

- When you connect the AWS app, its region and account fields are shown as
  plain text, not dots.
- **Log out** appears once, in the menu.
- Error text is plainer: a missing tool shows "Not installed" with one
  **Install** button.
- Site Decoder is found only through the command saved in its settings or a
  program on your PATH. Vault Studio no longer looks in guessed folders.
- The start command rebuilds the app when the build on disk is from another
  version or commit.
- **Check for updates** refuses a redirect and an oversized reply.

### Testing and docs

- Unit and browser tests run on GitHub for Linux. The Windows unit tests run
  there as a preview and pass; browser tests do not run on Windows, and the
  app has not been tried on a real Windows PC. macOS has not been tested.
- The docs were rewritten for a public reader, and working notes were removed.
  Every Settings path in them names the group, then Advanced where it applies,
  then the heading. The pictures were retaken from this version.

### Known limits

- Site Decoder is not available yet. It needs a separate program that is not
  public yet. Its page stays hidden until that program is set up.
- On Windows the built-in shell tool is switched off on purpose.
- Commands can be boxed in only on Linux, with bubblewrap installed.
- Google apps need your own Google client id and secret.
- Sign-in with a real AWS account, a real Google account and a real Windows PC
  has not been checked end to end.

## Earlier

Version 0.1.0 and the work before it were development previews and have no
changelog. The git history has the detail.
