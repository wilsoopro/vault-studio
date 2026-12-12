/**
 * server/start-script.test.ts — the decisions behind the one-command start
 * (scripts/start-lib.mjs): is Node new enough, does it need an install, does
 * it need a build, what do the flags mean. Plus the default-browser opener
 * the desktop launcher falls back to, and the `vault-studio` bin wiring.
 */
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { MIN_NODE_MAJOR, needsBuild, needsInstall, nodeTooOld, nodeTooOldMessage, parseStartArgs, START_HELP } from "../scripts/start-lib.mjs";
import { defaultOpenerArgv } from "./desktop-browser.js";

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
  it.each([
    ["there is no build", { sourceCommitMs: 100 }, true],
    ["no build and no git history", {}, true],
    ["the build is newer than the newest commit", { distMtimeMs: 200, sourceCommitMs: 100 }, false],
    ["the build is older than the newest commit", { distMtimeMs: 100, sourceCommitMs: 200 }, true],
    ["a built copy without git history", { distMtimeMs: 100 }, false],
  ])("%s", (_name, state, expected) => {
    expect(needsBuild(state)).toBe(expected);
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
