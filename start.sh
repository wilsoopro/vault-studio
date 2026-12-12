#!/bin/sh
# Vault Studio: the one command for macOS and Linux. Everything it does is in
# scripts/start.mjs (install what is missing, build, start, open the app).
cd "$(dirname "$0")" || exit 1
if ! command -v node >/dev/null 2>&1; then
  echo "Vault Studio needs Node.js 22 or newer. Get it from https://nodejs.org/ then run this again."
  exit 1
fi
node scripts/start.mjs "$@"
