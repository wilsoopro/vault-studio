# Security

## Report a problem privately

Please do not open a public issue for a security problem.

1. Go to https://github.com/wilsoopro/vault-studio/security
2. Press **Report a vulnerability**.
3. Say what you found, how to make it happen, which version you used
   (`VERSION.txt`) and which system you were on.

Leave out real passwords, tokens and personal data. A made-up example is enough.

This is a small open-source project with no paid support. Reports are read and
answered as time allows. Please give a fix a fair chance before you publish the
details.

## What is in scope

Problems in this repository's code, such as:

- Reaching the app or its API without the sign-in token.
- A way to make the app listen beyond this computer without `allowRemote`.
- A file tool or the shell tool reading or writing outside the allowed folders,
  or reaching the guarded credential folders.
- A tool running without the approval the chosen safety level promises.
- A secret (token, API key, pasted AWS key) written to `config.json`, a log, an
  API reply or the git tree.
- A web page or a connected app making Vault Studio act for it.

## What is not in scope

- What an AI tool such as Claude Code or Codex CLI does with its own tools. It
  runs under its own permission settings, not Vault Studio's.
- A plugin you installed in your data home. Plugins run as trusted code.
- Someone who already has your sign-in token, your data home or your user
  account. The token gives full control by design.
- A shell command reading your files on Windows or Mac, or on Linux without
  bubblewrap. Commands are not boxed in there; the docs say so.
- Faults in a provider's service, or in a program Vault Studio starts but does
  not ship.

## Supported versions

Only the newest version gets fixes. The current version is 0.2.0.

## More

[docs/SECURITY.md](docs/SECURITY.md) describes what Vault Studio enforces and
where its limits are.
