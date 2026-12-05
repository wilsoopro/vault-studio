/**
 * server/builds/new-project.test.ts — the starter repository's first commit
 * must succeed whatever the machine's git identity looks like, and must never
 * write to the user's own git settings.
 */
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createStarterRepo } from "./new-project.js";

const GIT_ENV = ["GIT_CONFIG_GLOBAL", "GIT_CONFIG_NOSYSTEM", "GIT_AUTHOR_NAME", "GIT_AUTHOR_EMAIL", "GIT_COMMITTER_NAME", "GIT_COMMITTER_EMAIL", "EMAIL"] as const;

describe("createStarterRepo and the machine's git identity", () => {
  let dir = "";
  let saved: Record<string, string | undefined> = {};

  /** Point git at a private settings file holding exactly `text`, and nothing else. */
  const useGitSettings = (text: string): string => {
    const file = path.join(dir, "gitconfig");
    fs.writeFileSync(file, text);
    process.env["GIT_CONFIG_GLOBAL"] = file;
    process.env["GIT_CONFIG_NOSYSTEM"] = "1";
    return file;
  };
  const author = (repo: string): string => execFileSync("git", ["log", "-1", "--format=%an <%ae> / %cn <%ce>"], { cwd: repo, encoding: "utf8" }).trim();

  beforeEach(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), "vs-newproject-"));
    fs.mkdirSync(path.join(dir, "root"));
    saved = {};
    for (const k of GIT_ENV) {
      saved[k] = process.env[k];
      delete process.env[k];
    }
  });
  afterEach(() => {
    for (const k of GIT_ENV) {
      if (saved[k] === undefined) delete process.env[k];
      else process.env[k] = saved[k];
    }
    fs.rmSync(dir, { recursive: true, force: true });
  });

  it("a name git refuses (only punctuation) does not stop the first commit; the project gets Studio's own author and the user's settings are untouched", async () => {
    const text = "[user]\n\tname = ,,,\n\temail = someone@example.invalid\n";
    const file = useGitSettings(text);
    const repo = await createStarterRepo(path.join(dir, "root"), "Demo");
    expect(author(repo)).toBe("Vault Studio <vault-studio@localhost> / Vault Studio <vault-studio@localhost>");
    expect(fs.readFileSync(file, "utf8")).toBe(text);
  }, 30_000);

  it("an email with no name at all is handled the same way", async () => {
    useGitSettings("[user]\n\tname =\n\temail = someone@example.invalid\n");
    const repo = await createStarterRepo(path.join(dir, "root"), "Demo");
    expect(author(repo)).toBe("Vault Studio <vault-studio@localhost> / Vault Studio <vault-studio@localhost>");
  }, 30_000);

  it("no identity at all gets Studio's own author", async () => {
    useGitSettings("");
    const repo = await createStarterRepo(path.join(dir, "root"), "Demo");
    expect(author(repo)).toBe("Vault Studio <vault-studio@localhost> / Vault Studio <vault-studio@localhost>");
  }, 30_000);

  it("a usable identity is kept as the author", async () => {
    useGitSettings("[user]\n\tname = Sam Example\n\temail = sam@example.invalid\n");
    const repo = await createStarterRepo(path.join(dir, "root"), "Demo");
    expect(author(repo)).toBe("Sam Example <sam@example.invalid> / Sam Example <sam@example.invalid>");
  }, 30_000);
});
