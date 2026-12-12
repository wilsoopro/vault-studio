# Contributing to Vault Studio

Thank you for helping. Small changes are welcome: a fixed step in a guide, a
clearer message, a bug fix with a test.

By sending a change you agree that it is your own work and that it can be
released under the project's Apache-2.0 licence.

## Before you start

- For a bug or an idea, open an issue first so two people do not do the same
  work. There are two templates: bug and idea.
- For a security problem, do not open an issue. Follow [SECURITY.md](SECURITY.md).
- Be kind. See [CODE_OF_CONDUCT.md](CODE_OF_CONDUCT.md).

## Set up

You need Node.js 22 or newer and git.

```bash
git clone https://github.com/wilsoopro/vault-studio.git
cd vault-studio
npm ci
```

## Build and test

Run these before you send a change. All three must pass.

| Command | What it does |
|---|---|
| `npm run build` | Type-checks the server and the web app, then builds the web app. |
| `npm test` | Runs the unit and API tests, then the leak scan. |
| `npm run leak-scan` | Runs only the leak scan. |

The leak scan fails if the tree holds personal or private strings, such as your
login name, your home path or a private host name.
It also refuses a tree that holds a `.desktop-data` folder, which `npm start`
creates. Run the tests in a checkout where you have not started the app, or move
that folder out first. Never commit it.

Browser tests are slower and optional for small changes:

```bash
npx playwright install chromium
npm run e2e
```

A browser test run can rewrite pictures in `docs/screenshots`. If you did not
mean to change them, run `git checkout -- docs/screenshots`.

To work on the app with live reload, run `npm run dev`. It serves the web app on
port 5173 and trusts anything served there, so run only this project's dev
server on that port.

## Branches and commits

- Branch from `main`. Name the branch for the change, for example
  `fix-folder-picker`.
- One change per pull request. Do not mix a fix with a tidy-up.
- Write commit messages in the
  [Conventional Commits](https://www.conventionalcommits.org/en/v1.0.0/) style:
  `type(scope): what changed`, in lower case, under 72 characters. Common types
  are `feat`, `fix`, `docs`, `test`, `build` and `refactor`. Say why in the body.
- Do not change dependency versions unless that is the point of the change.
- Do not delete a test to make the run pass. Change it to the new behaviour.

## No secrets, no private data

- Never commit a password, token, API key, cookie, or the sign-in link.
- Never commit your data home (`.desktop-data` or `~/.vault-studio`).
- Take names, addresses, account ids and tokens out of screenshots and logs.
  Use `example.com` in examples.
- Do not name private hosts, private tools or personal paths in code or docs.

## What a good change looks like

- New behaviour has a test. A bug fix has a test that failed before the fix.
- Words on screen are plain. Each control has one help line of 12 words or fewer.
- Safe defaults stay safe: the server listens on this computer only, and secrets
  stay in the private secrets file.
- Docs change with the code. If a page or button is renamed, update the docs
  that name it.
- In the pull request, say what you ran and what you could not check.

## Test a day of the guide

The smallest useful contribution is one day of the
[30-day guide](docs/30-DAY-GUIDE.md).

1. Pick a day and do it on your own computer, exactly as written.
2. Open an issue titled `Guide Day N: pass` or `Guide Day N: fail`.
3. Say your system, the app version from `VERSION.txt`, how many minutes it
   took, and the first step where your screen differed from the guide.

To write a new day, copy the shape of an existing one: where, goal, at most
seven numbered steps with the exact names on screen in bold, "You are done
when", and "If it goes wrong". Do not promise a result. If a step needs a real
account and you could not test it, write **(unverified with a real account)**.
