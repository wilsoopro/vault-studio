# Start here: your first day with Vault Studio

This guide takes you from nothing to a first chat. Allow about 20 minutes.

Vault Studio is free and runs on your own computer. Version 0.2.0 is tested on
Linux. Windows is a preview and macOS has not been tested, so on those two you may
meet faults. Please report them (see "If something is wrong" at the end).

## 1. Start the app

1. Install Node.js 22 or newer from https://nodejs.org/.
2. Get the code: download it from https://github.com/wilsoopro/vault-studio and
   unzip it into an ordinary folder, or clone it with git.
3. In the Vault Studio folder, run the one command:

   | System | Command |
   |---|---|
   | Windows | Double-click `START.cmd` |
   | Mac or Linux | `sh start.sh` |
   | Any system | `npm start` |

The first run takes a few minutes. It installs what is missing, builds the app,
starts it on this computer only (`127.0.0.1`) and opens it in your browser. It also
prints a private sign-in link. The link works once, for two minutes. Do not share it.

Leave the window that started the app open. To stop the app, press `Ctrl+C` in
that window. [docs/INSTALL.md](docs/INSTALL.md) covers updating and common faults.

## 2. Follow the setup

A setup opens the first time. It has five steps. Each step has **Skip for now**,
and **Finish later** closes it. You can open it again from the setup bar on Home.

![Setup step 1 of 5: Which AI do you use?](docs/screenshots/setup-step1.png)

1. **Which AI do you use?** Pick Claude, ChatGPT (Codex), Gemini, Kiro or AWS
   Bedrock.
2. **Sign in.** Press **Sign in** and finish in the window that opens. Vault Studio
   never sees your password. If the tool is not on your computer yet, the step
   shows **Not installed** and an **Install** link.
3. **Add your folders.** Add the folders you want the AI to work in. Adding a
   folder lets Vault Studio read and write in it. Start with one small folder.
4. **Connect apps.** Gmail, Google Drive and Calendar share one Google connection
   that starts read-only. It needs your own Google client id and secret. You can
   skip this step and come back later.
5. **Safety level.** Choose how often Vault Studio asks before it acts:
   - **Ask me**: it asks before every action.
   - **Ask before changes**: reading is free; it asks before it changes anything.
   - **Don't ask**: it asks only before shell commands, sends and memory saves.

   If you are not sure, choose **Ask before changes**.

![Setup step 5 of 5: Safety level, with the three choices](docs/screenshots/setup-step5.png)

The last screen lists any step still left to do and has a **Start a chat**
button. If you skipped every step it offers **Try the Demo AI** instead.

## 3. Find your way around

The menu on the left starts with six pages.

![Home after setup: a greeting, Start a chat and Open Projects, and one recent chat](docs/screenshots/home.png)

| Page | What it is for |
|---|---|
| Home | Your next step, the setup bar until setup is done, and your recent chats. |
| Chat | Talk to your AI. Open more than one chat in tabs. |
| Projects | Give the AI a piece of work, then keep or reject the result. |
| Vault Brain | A map and search of the projects in your folders. |
| Connections | Your AI sign-ins and connected apps. |
| Settings | Your AI, apps, folders, safety level, looks and phone. |

**Show all tools** at the bottom of the menu shows the other pages, such as Inbox,
Calendar, Memory and Usage. **Simple view** hides them again. A tool that this
computer cannot run stays hidden: Site Decoder needs a separate program, and
Desktop apps is for Windows only.

## 4. Send your first chat

1. Open **Chat**.
2. Under the message box, check the three choices: the agent, the AI and model,
   and the safety level.
3. Type a small request, for example
   `List the files in my folder and tell me what you see.`
4. Press **Send**. If Vault Studio asks before an action, read the card, then
   approve or deny it.

![The safety level menu in Chat: Ask me, Ask before changes, Don't ask, and More](docs/screenshots/safety-levels.png)

The pages also fit a phone-width screen:

![Home at phone width](docs/screenshots/phone-home.png)
![A chat at phone width](docs/screenshots/phone-chat.png)

If the AI is **Demo AI**, the reply only repeats your message. Pick a real AI in
**Settings**, under **Your AI**. A real chat with a paid AI can cost money. You
can set a monthly budget on the **Usage** page, which is under **Show all tools**.

## 5. Keep it safe

- Never share the sign-in link, the sign-in token, or the `.desktop-data` folder
  inside the Vault Studio folder. That folder holds your settings and your token.
- Add only the folders the AI needs. Your whole home folder, a whole disk and
  folders that hold passwords or keys are refused.
- Vault Studio's own file tools work only inside those folders. A command you
  approve, or an AI tool you sign in to, can reach further.
- The AI service you choose sees what you send to it. Vault Studio sends no
  usage data anywhere.
- On Linux, commands can be boxed in with bubblewrap when it is installed. On
  Windows and Mac they are not, so keep **Ask before changes** on. On Windows the
  built-in shell tool is switched off on purpose.
- An AI tool such as Claude Code or Codex CLI runs its own tools under its own
  permission settings. Vault Studio's safety level does not cover those.
- Scheduled jobs and project builds are paused when you first start. The pause
  button is on the **Command Centre** page, under **Show all tools**.

The full list of what is and is not protected is in
[docs/SECURITY.md](docs/SECURITY.md).

## 6. Other ways to start

Most people do not need these.

- **Read-only preview:** `START.cmd --preview` on Windows, or
  `npm run preview:local` anywhere. It shows the real app on empty, temporary
  data. Saving, uploads, chat and tools are all blocked. Nothing of yours is
  loaded. Normal shutdown removes the temporary data; a crash can leave it behind,
  and its path is printed at start.
- **Full server with your own settings:** `START.cmd --full` on Windows (it asks
  first), or `npm start -- --full --acknowledge-risk` anywhere. This uses the data
  home `~/.vault-studio` (or the folder named in `VAULT_STUDIO_HOME`) instead of
  `.desktop-data`. It loads your saved settings, plugins and connected apps, and it
  can run tools as you. Keep it on this computer only.
  [docs/SETUP.md](docs/SETUP.md) describes this setup.
- `START-DESKTOP.cmd` still works. It only passes on to `START.cmd`.

## 7. What next

- [docs/30-DAY-GUIDE.md](docs/30-DAY-GUIDE.md): one small job a day for a month.
- [docs/CONNECTIONS.md](docs/CONNECTIONS.md): sign-in help for each AI and for AWS.
- [docs/FEATURES.md](docs/FEATURES.md): what every page does.

## If something is wrong

- "needs Node.js 22 or newer": install Node.js, then run the command again.
- No browser opens: copy the printed link into a browser within two minutes.
- The sign-in link has expired: stop the app and start it again.
- Anything else: open an issue at
  https://github.com/wilsoopro/vault-studio/issues and say what you did, what you
  expected and what you saw. For a security problem, read
  [SECURITY.md](SECURITY.md) first and do not open a public issue.
