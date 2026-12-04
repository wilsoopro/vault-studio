/**
 * web/src/lib/editors.test.ts — S3: the project / service editor helpers.
 * Commands are one argument per line and never split on spaces; a whole
 * command on one line gets a hint (the server refuses it); the service form
 * maps to the strict entry shape with blank optional fields omitted.
 */
import { describe, expect, it } from "vitest";
import { argvFromLines, argvLinesHint, argvToLines, looksAbsolute, repoPathHint, serviceEntryFromForm, serviceFormFromEntry } from "./editors";

describe("S3 editor helpers", () => {
  it("argv is one argument per line, trimmed, blank lines dropped, never split on spaces", () => {
    expect(argvFromLines("npm\n run \n\ndev\r\n")).toEqual(["npm", "run", "dev"]);
    expect(argvFromLines("node\nmy script.mjs")).toEqual(["node", "my script.mjs"]);
    expect(argvToLines(["npm", "test"])).toBe("npm\ntest");
    expect(argvToLines(undefined)).toBe("");
    expect(argvLinesHint("npm run dev")).toMatch(/own line/);
    expect(argvLinesHint("npm\nrun\ndev")).toBeUndefined();
    expect(argvLinesHint("")).toBeUndefined();
  });

  it("repo path feedback: absolute only (POSIX, drive, UNC)", () => {
    expect(looksAbsolute("/srv/app")).toBe(true);
    expect(looksAbsolute("C:\\code\\app")).toBe(true);
    expect(looksAbsolute("\\\\host\\share")).toBe(true);
    expect(repoPathHint("code/app")).toMatch(/absolute path/);
    expect(repoPathHint("/srv/app")).toBeUndefined();
    expect(repoPathHint("  ")).toBeUndefined();
  });

  it("a service form round-trips an entry and omits blank optional fields", () => {
    const entry = { id: "notes-app", label: "Notes", port: 3000, scheme: "https" as const, path: "/app", argv: ["npm", "run", "dev"], cwd: "notes", confirm: true, startTimeoutSec: 30, platforms: ["linux"] };
    expect(serviceEntryFromForm(serviceFormFromEntry(entry))).toEqual({ entry });
    const bare = { ...serviceFormFromEntry(), id: "x", port: "8080" };
    expect(serviceEntryFromForm(bare)).toEqual({ entry: { id: "x", port: 8080 } });
  });

  it("a service form names its first problem", () => {
    const f = { ...serviceFormFromEntry(), id: "ok", port: "80" };
    expect(serviceEntryFromForm({ ...f, id: "Bad Id" })).toEqual({ error: expect.stringMatching(/id/) });
    expect(serviceEntryFromForm({ ...f, port: "70000" })).toEqual({ error: expect.stringMatching(/port/) });
    expect(serviceEntryFromForm({ ...f, path: "//evil" })).toEqual({ error: expect.stringMatching(/single \//) });
    expect(serviceEntryFromForm({ ...f, argv: "npm run dev" })).toEqual({ error: expect.stringMatching(/own line/) });
    expect(serviceEntryFromForm({ ...f, startTimeoutSec: "500" })).toEqual({ error: expect.stringMatching(/1 to 120/) });
  });
});
