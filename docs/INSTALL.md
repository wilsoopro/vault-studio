# Install and start

You need two things first:

- **Node.js 22 or newer**, from <https://nodejs.org/>.
- **The code**: `git clone` the repository, or download and unzip it.

Then run one command from the Vault Studio folder.

## The one command

| System | Command |
|---|---|
| Windows | Double-click `START.cmd` |
| macOS | `sh start.sh` |
| Linux | `sh start.sh` |
| Any system with Node.js | `npm start` |

All four run the same script, `scripts/start.mjs`.

Windows without Node.js: double-click `INSTALL.cmd` once.
It offers to install Node.js, then adds a desktop shortcut.

## What it does

1. Checks Node.js is version 22 or newer.
2. Installs the pinned dependencies if they are missing or out of date.
3. Builds the app if there is no build or the code is newer.
4. Starts the app on this computer only (address `127.0.0.1`).
5. Opens the app and prints a private sign-in link.

The first run takes a few minutes. Later runs skip steps 2 and 3.

The sign-in link works once, for two minutes.
If it has expired, stop the app and start it again.

Nothing is sent anywhere, and no account is opened.
The app starts with tools switched off until you choose otherwise in Settings.
Your data stays in the `.desktop-data` folder inside the Vault Studio folder.

## Stop it

Press `Ctrl+C` in the window that started it, or close that window.

## Update it

1. Stop the app.
2. Get the new code: `git pull` (or unzip the new download over the old folder).
3. Run the same command again. It reinstalls and rebuilds only what changed.

Your data in `.desktop-data` is kept.

## Other ways to start

| Goal | Command |
|---|---|
| Print the link, open nothing | `npm start -- --no-open` |
| Hide your PATH from agent CLIs | `npm start -- --no-cli-path` |
| Read-only preview, empty data | `npm run preview:local` |
| Print the sign-in link of a server you run yourself | `npm run token` |
| Show every option | `npm start -- --help` |

On Windows the same flags work after `START.cmd`, for example `START.cmd --preview`.

## If something goes wrong

| What you see | What to do |
|---|---|
| "needs Node.js 22 or newer" | Install Node.js from <https://nodejs.org/>, then run it again. |
| "Dependencies did not install" | Check your internet connection, then run it again. |
| "already running" | Use the window that is already open, or stop it first. |
| No browser opens | Copy the printed link into a browser within two minutes. |
