# Money

Money is switched off by default, so the menu does not show it until you turn it on (see "Installing or excluding Money" below).

Money is a PIN-locked bank and budget dashboard for Australian banks, built into Vault Studio.
Once it is on, the menu gains an **Apps** group below its pages, in Simple view and under **Show all tools** alike; open **Money** there. Home also shows a Money card with this month's
spending against budget, or "Not set up" / "Locked" when there is nothing to show yet.

## Installing or excluding Money

Money is optional and **excluded by default**. To install it, add this to `config.json` in your
data home (`~/.vault-studio` unless `VAULT_STUDIO_HOME` is set) and restart Vault Studio:

```json
"apps": { "money": true }
```

Set it back to `false` (or remove it) and restart to exclude Money again. Excluding it removes the
rail entry, Home card, panel and `/api/plugins/money` routes; your encrypted vault in
`<home>/money` stays on disk, so turning Money back on later picks up where you left off. To
remove your Money data for good, exclude it first, then delete `<home>/money`.

The first time you open it, Money asks you to choose a PIN (6 to 12 digits) and shows a recovery
key once. Write the recovery key down somewhere safe before you continue.

## Connecting banks

- **Any bank, credit union or card:** export transactions from the bank's internet banking and
  import the file. OFX is the most reliable, then QIF, then CSV. CSV layouts are detected
  automatically (CommBank, Westpac, NAB, ANZ, ING, Macquarie and others). If a layout can't be
  read, Money asks which column is which. Re-importing an export that overlaps an earlier one
  skips the transactions that are already there.
- **Up Bank:** live sync with an Up Personal Access Token, which is read-only (create one at
  api.up.com.au).
- **Manual accounts:** super, property, a car or a loan, so net worth is complete.

Money never asks for a bank password. No other Australian bank offers customers a personal API;
automatic sync for every bank would need a paid open-banking (CDR) aggregator such as Basiq.

## Where data lives

Everything is in `<data home>/money/` (in the desktop app, `.desktop-data/money/`):

- `vault.json`: your accounts, transactions, rules, budgets and settings, encrypted.
- `vault.json.bak`: the previous good copy, used if the latest write is damaged.
- `lockout.json`: the count of wrong PINs and the current wait. It holds no secrets.

Money's own code lives in the app, not in the data home, so updating Studio never touches this
folder.

## What the PIN protects

- The vault is encrypted with AES-256-GCM. The key is unlocked by your PIN (stretched with
  scrypt) and, on Windows, by a device secret held by Windows DPAPI for your user account. A
  copied `vault.json` can't be opened on another computer or under another Windows account with
  the PIN alone.
- The recovery key opens the vault on any computer and lets you set a new PIN. It is shown once,
  at setup.
- 4 wrong PINs are free. After that, each try waits 30 seconds, and the wait doubles with every
  further wrong PIN up to 1 hour. Even the right PIN has to wait.
- Money locks itself after 5 minutes without use. You can change this in Money's settings to
  anything from 1 to 60 minutes.

## This computer only

Every Money route is a POST under `/api/plugins/money/*`, behind Studio's own sign-in, and
refuses any request that is not from this computer's own Studio. Paired phones, other devices on
the network and requests sent to another host name get 403 `this_computer_only` before anything
runs. The Home card hides amounts while Money is locked and while any phone is paired with
Studio.

Limit: the PIN can't protect against software that is already running as your Windows user
while you are signed in. Keep the computer locked when you step away and keep it up to date.

## Analysis stays on this computer

Budgets, averages, month-end projections, regular payments, unusual activity and net worth are
all worked out on this computer. No AI model and no cloud service sees your transactions.

## Source and tests

- `server/money/plugin.mjs`: the routes and the Home card line.
- `server/money/panel.html`: the app's screens. It runs in Studio's sandboxed panel frame with no
  network access and reaches its routes only through Studio's panel bridge.
- `server/money/lib/`: `vault` (encryption), `importers` (CSV, OFX, QIF), `categories` (rules),
  `store`, `analytics`, `banks` (the bank directory), `up` (the Up API client) and `local-only`
  (the this-computer checks).
- `server/money/builtin.ts`: registers Money with Studio as a built-in app.

Run the tests with `npx vitest run server/money`. The real Windows DPAPI round trip runs only on
Windows.

## Moving from the old data-home copy

Earlier versions installed Money as a data-home app in `<data home>/plugins/money/`. Studio now
ignores that folder and never loads its code. The startup log shows:

```
[vault-studio] plugin rejected: money: an app with this id is built into Studio, so this data-home copy is not loaded
```

Your data folder, `<data home>/money/`, is unchanged, so the same PIN and recovery key open it.
Once you have opened Money and checked your accounts are there, you can delete
`<data home>/plugins/money/`.
