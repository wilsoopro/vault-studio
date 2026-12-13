/**
 * server/providers/cli/testing.ts — shared fixtures for the CLI adapter tests:
 * a temp directory of launchers named exactly like the real binaries
 * (`claude`, `agy`, `codex`, `kiro-cli`) that exec the matching fake in
 * __fixtures__/ under the current node. Not a test file itself (vitest only
 * collects *.test.ts).
 */
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { realTmpdir } from "../../tmp-testing.js";
import type { CliId } from "../../../shared/types.js";

export const FIXTURES_DIR = path.join(path.dirname(fileURLToPath(import.meta.url)), "__fixtures__");

/** Env names the fakes read; tests pass them through the env scrubber explicitly. */
export const FAKE_ENV_PASSTHROUGH = ["FAKE_CLI_SCENARIO", "FAKE_CLI_STATE", "FAKE_CLI_TARGET", "FAKE_CLI_PAYLOAD", "FAKE_CLI_WRAPPER", "FAKE_CLI_VERSION"];

const PROGRAM: Record<CliId, string> = { claude: "claude", antigravity: "agy", codex: "codex", kiro: "kiro-cli" };

export interface FakeBins {
  dir: string;
  /** Absolute path of the launcher for `cli`. */
  bin: (cli: CliId) => string;
  /** process.env plus the scenario/state the fakes should play. */
  env: (scenario?: string, state?: string) => NodeJS.ProcessEnv;
  cleanup: () => void;
}

/** The exact text `npm` (cmd-shim) writes for a node bin; the tail line is what winshim.ts parses. */
export function npmShim(rel: string): string {
  return [
    "@ECHO off", "GOTO start", ":find_dp0", "SET dp0=%~dp0", "EXIT /b", ":start", "SETLOCAL", "CALL :find_dp0", "",
    'IF EXIST "%dp0%\\node.exe" (', '  SET "_prog=%dp0%\\node.exe"', ") ELSE (", '  SET "_prog=node"',
    "  SET PATHEXT=%PATHEXT:;.JS;=;%", ")", "",
    `endLocal & goto #_undefined_# 2>NUL || title %COMSPEC% & "%_prog%"  "%dp0%\\${rel}" %*`, "",
  ].join("\r\n");
}

export function makeFakeBins(prefix = "vs-fakecli-"): FakeBins {
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(realTmpdir(), prefix)));
  const isWin = process.platform === "win32";
  if (isWin) {
    // Windows: the stock npm cmd-shim layout (shim + node_modules/<pkg>/<entry>.mjs) that
    // winshim.ts resolves to `node <entry>` — no shell, no arbitrary .cmd. Fixtures are copied
    // next to the entry so its relative imports (fake-lib.mjs) resolve.
    const pkgDir = path.join(dir, "node_modules", "vs-fake-cli");
    fs.mkdirSync(pkgDir, { recursive: true });
    for (const f of fs.readdirSync(FIXTURES_DIR)) fs.copyFileSync(path.join(FIXTURES_DIR, f), path.join(pkgDir, f));
    fs.writeFileSync(path.join(pkgDir, "package.json"), JSON.stringify({ name: "vs-fake-cli", version: "0.0.0" }));
  }
  for (const [cli, program] of Object.entries(PROGRAM) as [CliId, string][]) {
    const target = path.join(FIXTURES_DIR, `fake-${cli}.mjs`);
    const launcher = path.join(dir, program);
    if (isWin) {
      fs.writeFileSync(`${launcher}.cmd`, npmShim(`node_modules\\vs-fake-cli\\fake-${cli}.mjs`));
      continue;
    }
    fs.writeFileSync(launcher, `#!/bin/sh\nexec '${process.execPath}' '${target}' "$@"\n`);
    fs.chmodSync(launcher, 0o755);
  }
  return {
    dir,
    bin: (cli) => path.join(dir, PROGRAM[cli] + (isWin ? ".cmd" : "")),
    env: (scenario, state) => ({
      ...process.env,
      // Windows: a kiro run links %LOCALAPPDATA%\Kiro-Cli into its private HOME
      // (./kiro-home.ts). Tests never point that at the developer's real store.
      ...(isWin ? { LOCALAPPDATA: path.join(dir, "no-local-appdata") } : {}),
      ...(scenario ? { FAKE_CLI_SCENARIO: scenario } : {}),
      ...(state ? { FAKE_CLI_STATE: state } : {}),
    }),
    cleanup: () => fs.rmSync(dir, { recursive: true, force: true }),
  };
}

/** Read a recorded fixture as parsed JSON objects (one per line). */
export function readRecording(name: string): Record<string, unknown>[] {
  return fs
    .readFileSync(path.join(FIXTURES_DIR, name), "utf8")
    .split("\n")
    .filter((l) => l.trim() !== "")
    .map((l) => JSON.parse(l) as Record<string, unknown>);
}
