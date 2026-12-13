/**
 * server/builds/testing.ts — shared fixtures for the builds tests: a throwaway
 * git repository under a temp dir, created with argv-array git calls (no
 * shell). Not a test file itself (vitest only collects *.test.ts).
 */
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { realTmpdir } from "../tmp-testing.js";

/** Identity + signing flags so fixture commits work on any host git config. */
const FIXTURE_GIT = ["-c", "user.name=fixture", "-c", "user.email=fixture@example.invalid", "-c", "commit.gpgsign=false"];

/** Run git synchronously in `cwd` with an env free of inherited GIT_DIR-style overrides. */
export function gitSync(cwd: string, args: string[]): string {
  const env = { ...process.env };
  delete env.GIT_DIR;
  delete env.GIT_WORK_TREE;
  delete env.GIT_INDEX_FILE;
  return execFileSync("git", [...FIXTURE_GIT, ...args], { cwd, env, encoding: "utf8" }).trim();
}

export interface FixtureRepo {
  /** Temp root holding the repo (and anything else the test wants). */
  root: string;
  /** The git checkout (base branch `main`, one commit). */
  repo: string;
  cleanup: () => void;
}

/** Create a repo on branch `main` with README.md committed. */
export function makeFixtureRepo(prefix = "vs-builds-"): FixtureRepo {
  // realpath: on macOS tmpdir is a symlink, and containment checks compare realpaths.
  // realTmpdir: on Windows it also turns a short folder name into the long one.
  const root = fs.realpathSync(fs.mkdtempSync(path.join(realTmpdir(), prefix)));
  const repo = path.join(root, "repo");
  fs.mkdirSync(repo);
  gitSync(repo, ["init", "-q", "-b", "main"]);
  fs.writeFileSync(path.join(repo, "README.md"), "# fixture\n");
  gitSync(repo, ["add", "README.md"]);
  gitSync(repo, ["commit", "-q", "-m", "init"]);
  return { root, repo, cleanup: () => fs.rmSync(root, { recursive: true, force: true }) };
}

/** A verify argv that passes only when `ok.txt` exists in the cwd. */
export const VERIFY_OK_TXT = ["node", "-e", "process.exit(require('fs').existsSync('ok.txt') ? 0 : 3)"];
