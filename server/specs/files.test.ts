/**
 * server/specs/files.test.ts — slug + unique name, the spec folder confined
 * to repoPath (names, symlinked .kiro / specs / doc files), docs read fresh,
 * and .spec-state.json read (missing / invalid = empty) and written.
 */
import { describe, it, expect, beforeEach, afterEach } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import {
  emptySpecState,
  ensureSpecDir,
  readSpecDocs,
  readSpecState,
  slugify,
  specDirExists,
  specDirFor,
  specDocExists,
  uniqueName,
  writeSpecState,
  SPEC_STATE_FILE,
} from "./files.js";

let root: string;
let repo: string;
let outside: string;

beforeEach(() => {
  root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "vs-specs-files-")));
  repo = path.join(root, "repo");
  outside = path.join(root, "outside");
  fs.mkdirSync(repo);
  fs.mkdirSync(outside);
});
afterEach(() => fs.rmSync(root, { recursive: true, force: true }));

describe("slugify / uniqueName", () => {
  it("makes a lower-case dashed name", () => {
    expect(slugify("Add Login + SSO!")).toBe("add-login-sso");
    expect(slugify("  Café   déjà vu  ")).toBe("cafe-deja-vu");
    expect(slugify("--x--")).toBe("x");
  });
  it("falls back to 'spec' for a title with no letters or digits", () => {
    expect(slugify("!!!")).toBe("spec");
    expect(slugify("")).toBe("spec");
  });
  it("caps the length and never ends in a dash", () => {
    const s = slugify("a ".repeat(100));
    expect(s.length).toBeLessThanOrEqual(50);
    expect(s.endsWith("-")).toBe(false);
  });
  it("appends -2, -3 ... past taken names and existing folders", () => {
    expect(uniqueName("x", new Set())).toBe("x");
    expect(uniqueName("x", new Set(["x"]))).toBe("x-2");
    expect(uniqueName("x", new Set(["x", "x-2"]), (n) => n === "x-3")).toBe("x-4");
  });
});

describe("spec folder", () => {
  it("creates .kiro/specs/<name>/ with an empty state file", () => {
    const dir = ensureSpecDir(repo, "demo");
    expect(dir).toBe(path.join(repo, ".kiro", "specs", "demo"));
    expect(specDirFor(repo, "demo")).toBe(dir);
    expect(specDirExists(repo, "demo")).toBe(true);
    expect(JSON.parse(fs.readFileSync(path.join(dir, SPEC_STATE_FILE), "utf8"))).toEqual({ decisions: [], blocking: null, context: {} });
  });

  it("does not overwrite an existing state file", () => {
    const dir = ensureSpecDir(repo, "demo");
    fs.writeFileSync(path.join(dir, SPEC_STATE_FILE), JSON.stringify({ blocking: "waiting" }));
    ensureSpecDir(repo, "demo");
    expect(readSpecState(repo, "demo").blocking).toBe("waiting");
  });

  it("refuses names outside SPEC_NAME_RE", () => {
    for (const bad of ["../x", "a/b", "Up", "", ".hidden"]) {
      expect(() => ensureSpecDir(repo, bad)).toThrow(/invalid spec name/);
      expect(() => specDirFor(repo, bad)).toThrow(/invalid spec name/);
    }
  });

  it("refuses a .kiro symlinked outside the repo and creates nothing there", () => {
    fs.symlinkSync(outside, path.join(repo, ".kiro"));
    expect(() => ensureSpecDir(repo, "demo")).toThrow(/outside the project folder/);
    expect(fs.readdirSync(outside)).toEqual([]);
  });

  it("refuses a specs folder symlinked outside the repo", () => {
    fs.mkdirSync(path.join(repo, ".kiro"));
    fs.symlinkSync(outside, path.join(repo, ".kiro", "specs"));
    expect(() => ensureSpecDir(repo, "demo")).toThrow(/outside the project folder/);
    expect(fs.readdirSync(outside)).toEqual([]);
  });

  it("refuses a missing repo folder", () => {
    expect(() => ensureSpecDir(path.join(root, "gone"), "demo")).toThrow(/does not exist/);
  });
});

describe("docs", () => {
  it("reads the docs that exist, fresh each call", () => {
    const dir = ensureSpecDir(repo, "demo");
    expect(readSpecDocs(repo, "demo")).toEqual({});
    fs.writeFileSync(path.join(dir, "requirements.md"), "# R\n");
    expect(readSpecDocs(repo, "demo")).toEqual({ requirements: "# R\n" });
    expect(specDocExists(repo, "demo", "requirements")).toBe(true);
    expect(specDocExists(repo, "demo", "tasks")).toBe(false);
    fs.writeFileSync(path.join(dir, "tasks.md"), "- [ ] t\n");
    fs.writeFileSync(path.join(dir, "requirements.md"), "# R2\n");
    expect(readSpecDocs(repo, "demo")).toEqual({ requirements: "# R2\n", tasks: "- [ ] t\n" });
  });

  it("treats a doc symlinked outside the repo as absent", () => {
    const dir = ensureSpecDir(repo, "demo");
    fs.writeFileSync(path.join(outside, "secret.md"), "outside text");
    fs.symlinkSync(path.join(outside, "secret.md"), path.join(dir, "design.md"));
    expect(readSpecDocs(repo, "demo")).toEqual({});
    expect(specDocExists(repo, "demo", "design")).toBe(false);
  });

  it("treats a folder named like a doc as absent", () => {
    const dir = ensureSpecDir(repo, "demo");
    fs.mkdirSync(path.join(dir, "tasks.md"));
    expect(readSpecDocs(repo, "demo")).toEqual({});
  });
});

describe(".spec-state.json", () => {
  it("is empty when the folder or file is missing", () => {
    expect(readSpecState(repo, "nothing")).toEqual(emptySpecState());
    const dir = ensureSpecDir(repo, "demo");
    fs.rmSync(path.join(dir, SPEC_STATE_FILE));
    expect(readSpecState(repo, "demo")).toEqual(emptySpecState());
  });

  it("is empty when the file is invalid JSON or the wrong shape", () => {
    const dir = ensureSpecDir(repo, "demo");
    fs.writeFileSync(path.join(dir, SPEC_STATE_FILE), "{ nope");
    expect(readSpecState(repo, "demo")).toEqual(emptySpecState());
    fs.writeFileSync(path.join(dir, SPEC_STATE_FILE), JSON.stringify({ decisions: [{ id: "x" }] }));
    expect(readSpecState(repo, "demo")).toEqual(emptySpecState());
  });

  it("is empty for an invalid name instead of throwing", () => {
    expect(readSpecState(repo, "../x")).toEqual(emptySpecState());
  });

  it("round-trips a written state atomically", () => {
    const dir = ensureSpecDir(repo, "demo");
    const state = {
      decisions: [{ id: "transport", title: "Transport", options: ["HTTPS", "WS"], recommended: "HTTPS", answer: "WS" }],
      blocking: "Drafting requirements.md",
      context: { template: "webex" },
    };
    writeSpecState(repo, "demo", state);
    expect(readSpecState(repo, "demo")).toEqual(state);
    expect(fs.readdirSync(dir).filter((n) => n.endsWith(".tmp"))).toEqual([]);
  });

  it("refuses to write an invalid state or into a missing folder", () => {
    ensureSpecDir(repo, "demo");
    expect(() => writeSpecState(repo, "demo", { decisions: [{ id: "", title: "", options: [], answer: null }], blocking: null, context: {} })).toThrow();
    expect(() => writeSpecState(repo, "missing", emptySpecState())).toThrow(/does not exist/);
  });

  it("refuses to write when the spec folder resolves outside the repo", () => {
    fs.mkdirSync(path.join(repo, ".kiro", "specs"), { recursive: true });
    fs.symlinkSync(outside, path.join(repo, ".kiro", "specs", "demo"));
    expect(() => writeSpecState(repo, "demo", emptySpecState())).toThrow(/outside the project folder/);
    expect(fs.readdirSync(outside)).toEqual([]);
  });
});
