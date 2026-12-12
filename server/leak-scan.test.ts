import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const scanner = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "scripts", "leak-scan.mjs");

function runScan(root: string, env: Record<string, string> = {}, flags: string[] = []) {
  return spawnSync(process.execPath, [scanner, root, ...flags], { encoding: "utf8", env: { ...process.env, ...env } });
}

// Probe strings are assembled from parts at runtime so THIS source file never
// contains a forbidden literal (the repo-wide scan reads test files too).
const SITE_CODE = "PER" + "4";
const ACCOUNT_ID = "1234567" + "89012"; // 12 digits once joined
const A2Z_HOST = "build." + "a2z" + ".com";
const TOOL_NAME = "Isen" + "gard";
const NPM_SCOPE = "@am" + "zn/";
const AGENT_HOME = "." + "aki";

let dir: string;
beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), "vs-leak-"));
});
afterEach(() => {
  fs.rmSync(dir, { recursive: true, force: true });
});

describe("leak-scan.mjs", () => {
  it("with --distribution, refuses a source package containing desktop user state without printing its content", () => {
    fs.mkdirSync(path.join(dir, ".desktop-data"));
    fs.writeFileSync(path.join(dir, ".desktop-data", "private.txt"), "private content must not be printed");
    const r = runScan(dir, {}, ["--distribution"]);
    expect(r.status).toBe(1);
    expect(r.stderr).toContain("source-only staging copy");
    expect(r.stderr).not.toContain("private content must not be printed");
  });

  it("takes --distribution before the folder too", () => {
    fs.mkdirSync(path.join(dir, ".desktop-data"));

    const r = spawnSync(process.execPath, [scanner, "--distribution", dir], { encoding: "utf8" });

    expect(r.status).toBe(1);
    expect(r.stderr).toContain("source-only staging copy");
  });

  it("without --distribution, passes over desktop user state: it is not read, reported or printed", () => {
    fs.mkdirSync(path.join(dir, ".desktop-data"));
    // A site code would fail the scan if this file were read.
    fs.writeFileSync(path.join(dir, ".desktop-data", "private.txt"), `private content must not be printed ${SITE_CODE}`);

    const r = runScan(dir);

    expect(r.status).toBe(0);
    expect(r.stdout + r.stderr).not.toContain("private content must not be printed");
  });

  it("with --distribution and no desktop user state, exits 0 on a clean tree", () => {
    fs.writeFileSync(path.join(dir, "ok.ts"), "export const x = 1; // all clear\n");

    const r = runScan(dir, {}, ["--distribution"]);

    expect(r.status).toBe(0);
  });
  it("exits 0 on a clean tree", () => {
    fs.writeFileSync(path.join(dir, "ok.ts"), "export const x = 1; // all clear\n");
    const r = runScan(dir);
    expect(r.status).toBe(0);
  });

  it("exits 1 on a site code", () => {
    fs.writeFileSync(path.join(dir, "bad.ts"), `const site = '${SITE_CODE}';\n`);
    const r = runScan(dir);
    expect(r.status).toBe(1);
    expect(r.stderr).toContain("site code");
  });

  it("exits 1 on a 12-digit account id and an internal host", () => {
    fs.writeFileSync(path.join(dir, "bad.md"), `account ${ACCOUNT_ID} at host ${A2Z_HOST}\n`);
    const r = runScan(dir);
    expect(r.status).toBe(1);
    expect(r.stderr).toContain("12-digit account id");
    expect(r.stderr).toContain("internal a2z host");
  });

  it("exits 1 on an internal tool name", () => {
    fs.writeFileSync(path.join(dir, "bad.txt"), `deploy via ${TOOL_NAME}\n`);
    const r = runScan(dir);
    expect(r.status).toBe(1);
    expect(r.stderr).toContain("internal tool name");
  });

  // Strengthened rules (round C): an AWS access key id and an extra internal
  // CLI name added to the tool-name rule. Probe strings are assembled from
  // parts so this test file never embeds the forbidden literal itself.
  it("exits 1 on an AWS access key id", () => {
    const key = "AKIA" + "ABCDEFGHIJKLMNOP"; // AKIA + 16 chars once joined
    fs.writeFileSync(path.join(dir, "bad.ts"), `const k = '${key}';\n`);
    const r = runScan(dir);
    expect(r.status).toBe(1);
    expect(r.stderr).toContain("aws access key id");
  });

  it("exits 1 on the extra internal tool name", () => {
    const tool = "a" + "da"; // the internal auth CLI, assembled from parts
    fs.writeFileSync(path.join(dir, "bad.md"), `authenticate with ${tool} credentials\n`);
    const r = runScan(dir);
    expect(r.status).toBe(1);
    expect(r.stderr).toContain("internal tool name");
  });

  // Overhaul review m7: an internal installer command shown to every user.
  // The bare word stays allowed (the CLI engines' wrapper-passthrough folder).
  it("exits 1 on an internal installer command, but not on the bare passthrough folder name", () => {
    const cmd = "tool" + "box install kiro-cli";
    fs.writeFileSync(path.join(dir, "bad.ts"), `const step = '${cmd}';\n`);
    const r = runScan(dir);
    expect(r.status).toBe(1);
    expect(r.stderr).toContain("internal installer command");
    fs.writeFileSync(path.join(dir, "bad.ts"), `const home = ['.${"tool" + "box"}'];\n`);
    expect(runScan(dir).status).toBe(0);
  });

  // M2 regression: the CodeArtifact mirror leak lived in package-lock.json,
  // which the scanner used to skip — so the account id in every `resolved` URL
  // went undetected. The lockfile must now be scanned, and a CodeArtifact host
  // must be caught by its own rule.
  const CODEARTIFACT_HOST =
    "amazon-" + "111122" + "223333" + ".d." + "codeartifact" + ".us-west-2.amazonaws.com";

  it("scans package-lock.json (no longer skipped) and flags a CodeArtifact host", () => {
    fs.writeFileSync(
      path.join(dir, "package-lock.json"),
      JSON.stringify(
        {
          name: "x",
          lockfileVersion: 3,
          packages: {
            "node_modules/express": {
              resolved: `https://${CODEARTIFACT_HOST}/npm/shared/express/-/express-5.0.0.tgz`,
            },
          },
        },
        null,
        2,
      ) + "\n",
    );
    const r = runScan(dir);
    expect(r.status).toBe(1);
    expect(r.stderr).toContain("package-lock.json");
    expect(r.stderr).toContain("codeartifact host");
  });

  it.each(["package.json", "package-lock.json"])("exits 1 on an employer npm scope in %s", (name) => {
    fs.writeFileSync(path.join(dir, name), `{"name":"${NPM_SCOPE}vault-studio"}\n`);
    const r = runScan(dir);
    expect(r.status).toBe(1);
    expect(r.stderr).toContain("employer npm scope");
  });

  it("allows the employer npm scope outside the package manifests", () => {
    fs.writeFileSync(path.join(dir, "note.md"), `Do not name the package ${NPM_SCOPE}vault-studio.\n`);
    const r = runScan(dir);
    expect(r.status).toBe(0);
  });

  it.each([`~/${AGENT_HOME}/tmp`, `path.join(os.homedir(), "${AGENT_HOME}")`])("exits 1 on the private agent home folder: %#", (text) => {
    fs.writeFileSync(path.join(dir, "bad.ts"), `// ${text}\n`);
    const r = runScan(dir);
    expect(r.status).toBe(1);
    expect(r.stderr).toContain("private agent home folder");
  });

  it("does not flag a file extension that only looks like the private agent home folder", () => {
    fs.writeFileSync(path.join(dir, "ok.md"), `Open notes${AGENT_HOME} or ${AGENT_HOME}do.\n`);
    const r = runScan(dir);
    expect(r.status).toBe(0);
  });

  it("flags a CodeArtifact host in any scanned file", () => {
    fs.writeFileSync(path.join(dir, "bad.json"), `{"registry":"https://${CODEARTIFACT_HOST}/"}\n`);
    const r = runScan(dir);
    expect(r.status).toBe(1);
    expect(r.stderr).toContain("codeartifact host");
  });
});

/**
 * Review M3 (vo3): a test once read the developer's own data home and
 * asserted the personal ids in it, which the scanner above cannot see (the
 * ids are not internal words). A leak-scan rule for that id style would
 * false-positive on shared/mcp-known.ts, so this guard is targeted instead:
 * no test or e2e spec may build a path from the OS home dir into the data
 * home folder. A line that only ASSERTS the default path (an expect(...)) is
 * not a read, so it is allowed.
 */
describe("no test reads the live data home", () => {
  const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
  const DATA_HOME = "." + "vault-studio";
  const SKIP = new Set(["node_modules", ".git", "dist", "test-results", "coverage"]);
  function* testFiles(d: string): Generator<string> {
    for (const e of fs.readdirSync(d, { withFileTypes: true })) {
      if (SKIP.has(e.name)) continue;
      const full = path.join(d, e.name);
      if (e.isDirectory()) yield* testFiles(full);
      else if (/\.(test|spec)\.tsx?$/.test(e.name)) yield full;
    }
  }

  it("finds no test line joining homedir() with the data home folder", () => {
    const hits: string[] = [];
    let scanned = 0;
    for (const file of testFiles(repoRoot)) {
      scanned++;
      fs.readFileSync(file, "utf8")
        .split("\n")
        .forEach((line, i) => {
          if (/homedir\(\)/.test(line) && line.includes(DATA_HOME) && !/\bexpect\(/.test(line)) hits.push(`${path.relative(repoRoot, file)}:${i + 1}`);
        });
    }
    expect(scanned).toBeGreaterThan(50);
    expect(hits).toEqual([]);
  });

  it("would catch the pattern it guards against", () => {
    const line = `const liveHome = path.join(os.homedir(), "${DATA_HOME}");`;
    expect(/homedir\(\)/.test(line) && line.includes(DATA_HOME) && !/\bexpect\(/.test(line)).toBe(true);
  });
  // Regression: the first public build failed because the hosted build
  // machine's login is an everyday word used throughout the code and docs.
  describe("current user login rule", () => {
    const CI_LOGIN = "run" + "ner";
    it("does not ban a shared build-machine login or its home folder", () => {
      fs.writeFileSync(path.join(dir, "ok.md"), `The build ${CI_LOGIN} starts in /home/${CI_LOGIN}/work.\n`);
      const r = runScan(dir, { LEAK_SCAN_LOGIN: CI_LOGIN, LEAK_SCAN_HOME: `/home/${CI_LOGIN}` });
      expect(r.stderr).toBe("");
      expect(r.status).toBe(0);
    });

    it("still bans a personal login and that person's home folder", () => {
      fs.writeFileSync(path.join(dir, "bad.md"), "written by zqpersonx\nsaved in /home/zqpersonx/notes\n");
      const r = runScan(dir, { LEAK_SCAN_LOGIN: "zqpersonx", LEAK_SCAN_HOME: "/home/zqpersonx" });
      expect(r.status).toBe(1);
      expect(r.stderr).toContain("current user login");
      expect(r.stderr).toContain("home path");
    });
  });
});
