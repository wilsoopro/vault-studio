/**
 * server/start-script.test.ts — the decisions behind the one-command start
 * (scripts/start-lib.mjs): is Node new enough, does it need an install, does
 * it need a build, what do the flags mean. Plus the default-browser opener
 * the desktop launcher falls back to, and the `vault-studio` bin wiring.
 */
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it } from "vitest";
import { BUILD_STAMP_FILE, buildStamp, MIN_NODE_MAJOR, needsBuild, needsInstall, nodeTooOld, nodeTooOldMessage, npmCliCandidates, parseBuildStamp, parseStartArgs, START_HELP } from "../scripts/start-lib.mjs";
import { defaultOpenerArgv } from "./desktop-browser.js";
import { spawnSync } from "node:child_process";
import { readCurrentStamp, sameFolder } from "../scripts/build-stamp.mjs";
import { realTmpdir } from "./tmp-testing.js";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

describe("nodeTooOld", () => {
  it.each([
    ["22.0.0", false],
    ["v22.23.3", false],
    ["24.1.0", false],
    ["21.9.9", true],
    ["18.20.4", true],
    ["", true],
    ["not-a-version", true],
  ])("%s -> %s", (version, expected) => {
    expect(nodeTooOld(version)).toBe(expected);
  });

  it("the message names the needed version, the one found, and where to get Node", () => {
    const message = nodeTooOldMessage("18.20.4");

    expect(message).toContain(`Node.js ${MIN_NODE_MAJOR} or newer`);
    expect(message).toContain("18.20.4");
    expect(message).toContain("https://nodejs.org/");
  });
});

describe("needsInstall", () => {
  it.each([
    ["dependencies are missing", { hasDependencies: false, lockMtimeMs: 1, installedLockMtimeMs: 2 }, true],
    ["installed after the lock file last changed", { hasDependencies: true, lockMtimeMs: 100, installedLockMtimeMs: 200 }, false],
    ["the lock file changed after the install (an update was pulled)", { hasDependencies: true, lockMtimeMs: 300, installedLockMtimeMs: 200 }, true],
    ["no install marker to compare with", { hasDependencies: true, lockMtimeMs: 300 }, false],
    ["no lock file to compare with", { hasDependencies: true, installedLockMtimeMs: 200 }, false],
  ])("%s", (_name, state, expected) => {
    expect(needsInstall(state)).toBe(expected);
  });
});

describe("needsBuild", () => {
  const commitA = "a".repeat(40);
  const commitB = "b".repeat(40);

  it.each([
    ["there is no build", { hasBuild: false, builtStamp: { version: "0.2.0", commit: commitA }, currentStamp: { version: "0.2.0", commit: commitA } }, true],
    ["a build without a stamp (made before stamps existed)", { hasBuild: true, currentStamp: { version: "0.2.0", commit: commitA } }, true],
    ["the build matches this version and commit", { hasBuild: true, builtStamp: { version: "0.2.0", commit: commitA }, currentStamp: { version: "0.2.0", commit: commitA } }, false],
    ["a zip copy whose build matches its version", { hasBuild: true, builtStamp: { version: "0.2.0", commit: null }, currentStamp: { version: "0.2.0", commit: null } }, false],
    ["a newer zip was unpacked over the old folder", { hasBuild: true, builtStamp: { version: "0.2.0", commit: null }, currentStamp: { version: "0.3.0", commit: null } }, true],
    ["a newer commit was pulled", { hasBuild: true, builtStamp: { version: "0.2.0", commit: commitA }, currentStamp: { version: "0.2.0", commit: commitB } }, true],
    ["an older tag was checked out", { hasBuild: true, builtStamp: { version: "0.3.0", commit: commitB }, currentStamp: { version: "0.2.0", commit: commitA } }, true],
    ["a zip was unpacked over a git-built folder", { hasBuild: true, builtStamp: { version: "0.2.0", commit: commitA }, currentStamp: { version: "0.2.0", commit: null } }, true],
  ])("%s -> %s", (_name, state, expected) => {
    expect(needsBuild(state)).toBe(expected);
  });
});

describe("buildStamp and parseBuildStamp", () => {
  const commit = "0123456789abcdef0123456789abcdef01234567";

  it("keeps the version and a full commit hash", () => {
    expect(buildStamp({ version: "0.2.0", commit: `${commit}\n` })).toEqual({ version: "0.2.0", commit });
  });

  it.each([undefined, "", "not a hash", "abc123"])("records no commit for %j", (value) => {
    expect(buildStamp({ version: "0.2.0", commit: value })).toEqual({ version: "0.2.0", commit: null });
  });

  it("reads back what was written", () => {
    const stamp = buildStamp({ version: "0.2.0", commit });

    expect(parseBuildStamp(JSON.stringify(stamp))).toEqual(stamp);
  });

  it.each([undefined, "", "{", "null", "[]", '{"commit":"x"}', '{"version":""}', '{"version":2}'])("treats %j as no stamp", (text) => {
    expect(parseBuildStamp(text)).toBeUndefined();
  });

  it("the stamp is a dotfile, which the static file handler does not serve", () => {
    expect(BUILD_STAMP_FILE.startsWith(".")).toBe(true);
  });
});

describe("readCurrentStamp and the git top level", () => {
  let tmp = "";
  const git = (cwd: string, ...args: string[]) => spawnSync("git", ["-c", "user.name=t", "-c", "user.email=t@example.com", ...args], { cwd, encoding: "utf8" });
  /** A git repository with one commit and a package.json; returns its folder. */
  function makeRepo(): string {
    tmp = fs.mkdtempSync(path.join(realTmpdir(), "vs-stamp-"));
    fs.writeFileSync(path.join(tmp, "package.json"), JSON.stringify({ version: "9.9.9" }));
    git(tmp, "init", "-q");
    git(tmp, "add", "package.json");
    git(tmp, "commit", "-q", "-m", "one");
    return tmp;
  }
  afterEach(() => {
    if (tmp) fs.rmSync(tmp, { recursive: true, force: true });
    tmp = "";
  });

  it("a git copy carries its own commit", () => {
    const repo = makeRepo();

    const stamp = readCurrentStamp(repo);

    expect(stamp).toEqual({ version: "9.9.9", commit: git(repo, "rev-parse", "HEAD").stdout.trim() });
    expect(stamp.commit).toMatch(/^[0-9a-f]{40}$/);
  });

  it("a zip copy unpacked inside another git repository does not take that repository's commit", () => {
    const inner = path.join(makeRepo(), "unpacked");
    fs.mkdirSync(inner);
    fs.writeFileSync(path.join(inner, "package.json"), JSON.stringify({ version: "0.2.0" }));

    expect(readCurrentStamp(inner)).toEqual({ version: "0.2.0", commit: null });
  });

  it.each([
    ["the same path", "/a/b", "/a/b", "linux", true],
    ["a parent folder", "/a", "/a/b", "linux", false],
    ["case differs on Linux", "/a/B", "/a/b", "linux", false],
    ["case differs on Windows", "/a/B", "/a/b", "win32", true],
    ["a parent folder on Windows", "/a", "/a/B", "win32", false],
  ] as const)("sameFolder: %s", (_name, a, b, platform, expected) => {
    expect(sameFolder(a, b, platform)).toBe(expected);
  });
});

describe("npmCliCandidates", () => {
  const nodeDir = "/opt/node/bin";
  const windowsLayout = "/opt/node/bin/node_modules/npm/bin/npm-cli.js";
  const unixLayout = "/opt/node/lib/node_modules/npm/bin/npm-cli.js";

  it("uses npm's own path from the environment when it is inside the running Node's install", () => {
    expect(npmCliCandidates(nodeDir, unixLayout, path.posix.join, "/")).toEqual([unixLayout, windowsLayout, unixLayout]);
  });

  it.each([
    ["is not set", undefined],
    ["points outside the Node install", "/tmp/elsewhere/node_modules/npm/bin/npm-cli.js"],
    ["climbs out of the Node install", "/opt/node/lib/node_modules/../../../../tmp/npm-cli.js"],
    ["only shares a name prefix with the install", "/opt/node/lib/node_modules-other/npm-cli.js"],
    ["is not npm's entry script", "/opt/node/lib/node_modules/yarn/bin/yarn.js"],
  ])("ignores the environment path when it %s", (_name, fromEnv) => {
    expect(npmCliCandidates(nodeDir, fromEnv, path.posix.join, "/")).toEqual([windowsLayout, unixLayout]);
  });
});

describe("parseStartArgs", () => {
  it.each([
    [[], { mode: "app", pass: [], bad: [] }],
    [["--no-open", "--no-cli-path"], { mode: "app", pass: ["--no-open", "--no-cli-path"], bad: [] }],
    [["--preview"], { mode: "preview", pass: [], bad: [] }],
    [["--full", "--acknowledge-risk"], { mode: "full", pass: ["--full", "--acknowledge-risk"], bad: [] }],
    // The acknowledgement is not added for the user: start-local.mjs refuses --full without it.
    [["--full"], { mode: "full", pass: ["--full"], bad: [] }],
    [["--help", "--bogus"], { mode: "help", pass: [], bad: [] }],
    [["--port=1"], { mode: "app", pass: [], bad: ["--port=1"] }],
    [["--preview", "--no-open"], { mode: "preview", pass: [], bad: ["--no-open"] }],
    [["--full", "--no-open"], { mode: "full", pass: ["--full"], bad: ["--no-open"] }],
  ] as const)("%j", (argv, expected) => {
    expect(parseStartArgs(argv)).toEqual(expected);
  });

  it("the help text names every mode", () => {
    expect(START_HELP).toContain("--no-open");
    expect(START_HELP).toContain("--preview");
    expect(START_HELP).toContain("--full --acknowledge-risk");
  });
});

describe("defaultOpenerArgv", () => {
  const link = "http://127.0.0.1:5000/__desktop/open?n=a";

  it.each([
    ["darwin", ["open", link]],
    ["linux", ["xdg-open", link]],
    ["freebsd", ["xdg-open", link]],
    ["win32", undefined],
  ] as const)("%s", (platform, expected) => {
    expect(defaultOpenerArgv(link, platform)).toEqual(expected);
  });

  it.each(["http://example.com/", "http://localhost:5000/", "https://127.0.0.1:5000/", "file:///etc/hosts"])("refuses %s", (url) => {
    expect(() => defaultOpenerArgv(url, "linux")).toThrow(/non-loopback/);
  });
});

describe("package wiring for the one command", () => {
  const pkg = JSON.parse(fs.readFileSync(path.join(root, "package.json"), "utf8")) as { bin: Record<string, string>; scripts: Record<string, string> };

  it("`npm start` and the vault-studio bin both run scripts/start.mjs, which starts with a node shebang", () => {
    expect(pkg.scripts["start"]).toBe("node scripts/start.mjs");
    expect(pkg.bin["vault-studio"]).toBe("scripts/start.mjs");
    expect(fs.readFileSync(path.join(root, "scripts", "start.mjs"), "utf8").startsWith("#!/usr/bin/env node\n")).toBe(true);
  });

  it("the token tool and the read-only preview stay reachable as npm scripts", () => {
    expect(pkg.scripts["token"]).toBe("node scripts/gen-token.mjs");
    expect(pkg.scripts["preview:local"]).toBe("node scripts/start-local.mjs");
  });
});
