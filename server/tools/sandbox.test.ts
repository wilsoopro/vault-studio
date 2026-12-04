import { describe, it, expect, beforeEach, afterEach } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { Sandbox, SandboxError } from "./sandbox.js";

/** Directory link: a junction on Windows (no privilege needed), a dir symlink elsewhere. Same confinement semantics via realpath. */
function dirLink(target: string, linkPath: string): void {
  fs.symlinkSync(target, linkPath, process.platform === "win32" ? "junction" : "dir");
}

let root: string;
let outside: string;

beforeEach(() => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), "vs-root-"));
  outside = fs.mkdtempSync(path.join(os.tmpdir(), "vs-outside-"));
});
afterEach(() => {
  fs.rmSync(root, { recursive: true, force: true });
  fs.rmSync(outside, { recursive: true, force: true });
});

describe("Sandbox.confine", () => {
  it("allows a path inside a workspace root", () => {
    const sb = new Sandbox([root]);
    const p = sb.confine("sub/file.txt");
    expect(p.startsWith(fs.realpathSync(root))).toBe(true);
  });

  it("rejects an absolute path outside every root", () => {
    const sb = new Sandbox([root]);
    expect(() => sb.confine(path.join(outside, "x.txt"))).toThrow(SandboxError);
  });

  it("rejects a .. traversal escaping the root", () => {
    const sb = new Sandbox([root]);
    expect(() => sb.confine("../escape.txt")).toThrow(SandboxError);
  });

  it("rejects a symlink that points outside the root", () => {
    // root/link -> outside ; confining root/link/secret must be rejected.
    const link = path.join(root, "link");
    dirLink(outside, link);
    fs.writeFileSync(path.join(outside, "secret"), "s");
    const sb = new Sandbox([root]);
    expect(() => sb.confine("link/secret")).toThrow(SandboxError);
  });

  it("rejects writing through a symlinked parent dir to outside", () => {
    // A not-yet-existing target under a symlinked ancestor must still be caught.
    const link = path.join(root, "escape-dir");
    dirLink(outside, link);
    const sb = new Sandbox([root]);
    expect(() => sb.confine("escape-dir/new-file.txt")).toThrow(SandboxError);
  });
});

describe("Sandbox.confineWrite (review round 2)", () => {
  it("refuses a protected path, anything under it, and a symlink that resolves into it", () => {
    const base = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "vs-cw-")));
    try {
      const home = path.join(base, "home");
      fs.mkdirSync(path.join(home, "skills"), { recursive: true });
      const sb = new Sandbox([base], { protectedPaths: [path.join(home, "skills"), path.join(home, "lessons.json")] });
      expect(() => sb.confineWrite(path.join(home, "skills", "x.md"))).toThrow(/protected/);
      expect(() => sb.confineWrite(path.join(home, "skills"))).toThrow(/protected/);
      expect(() => sb.confineWrite(path.join(home, "lessons.json"))).toThrow(/protected/);
      dirLink(path.join(home, "skills"), path.join(base, "link"));
      expect(() => sb.confineWrite(path.join(base, "link", "x.md"))).toThrow(/protected/);
      // Reads and ordinary writes are unaffected.
      expect(sb.confine(path.join(home, "lessons.json"))).toBe(path.join(home, "lessons.json"));
      expect(sb.confineWrite(path.join(home, "lessons.json.bak"))).toBe(path.join(home, "lessons.json.bak"));
      expect(sb.confineWrite(path.join(base, "notes.md"))).toBe(path.join(base, "notes.md"));
    } finally {
      fs.rmSync(base, { recursive: true, force: true });
    }
  });
});

describe("Sandbox.confineWrite on a case-insensitive filesystem (review round 3)", () => {
  it("refuses a differently-cased spelling of a protected path on darwin and win32", () => {
    const base = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "vs-cw-ci-")));
    try {
      const home = path.join(base, "home");
      fs.mkdirSync(path.join(home, "skills"), { recursive: true });
      const protectedPaths = [path.join(home, "skills"), path.join(home, "skills-manifest.json")];
      for (const platform of ["darwin", "win32"] as const) {
        const sb = new Sandbox([base], { protectedPaths, platform });
        expect(() => sb.confineWrite(path.join(home, "Skills", "evil.md")), platform).toThrow(/protected/);
        expect(() => sb.confineWrite(path.join(home, "SKILLS-MANIFEST.JSON")), platform).toThrow(/protected/);
        expect(() => sb.confineWrite(path.join(base, "HOME", "skills", "x.md")), platform).toThrow(/protected/);
        expect(sb.confineWrite(path.join(base, "notes.md")), platform).toBe(path.join(base, "notes.md"));
      }
      // Linux is case-sensitive: "Skills" is a different directory there.
      const linux = new Sandbox([base], { protectedPaths, platform: "linux" });
      // Observe the real filesystem: the positive control only holds where "Skills" is a distinct directory.
      const fsCaseInsensitive = fs.existsSync(path.join(home, "Skills"));
      if (fsCaseInsensitive) {
        // Same directory on this FS; realpath canonicalises it, so the protection must still hold.
        expect(() => linux.confineWrite(path.join(home, "Skills", "evil.md"))).toThrow(/protected/);
      } else {
        expect(linux.confineWrite(path.join(home, "Skills", "evil.md"))).toBe(path.join(home, "Skills", "evil.md"));
      }
      expect(() => linux.confineWrite(path.join(home, "skills", "evil.md"))).toThrow(/protected/);
    } finally {
      fs.rmSync(base, { recursive: true, force: true });
    }
  });
});

describe("Sandbox.setRoots (S2: roots replaced live)", () => {
  it("swaps the roots in place: the new root is confined at once, the old one escapes, duplicates drop, empty is refused", () => {
    const sb = new Sandbox([root]);
    expect(() => sb.confine(path.join(outside, "x.txt"))).toThrow(SandboxError);
    sb.setRoots([outside, `${outside}/`, outside]);
    expect(sb.roots).toEqual([fs.realpathSync(outside)]);
    expect(sb.confine(path.join(outside, "x.txt"))).toBe(path.join(fs.realpathSync(outside), "x.txt"));
    expect(() => sb.confine(path.join(root, "x.txt"))).toThrow(SandboxError);
    expect(() => sb.setRoots([])).toThrow(SandboxError);
    expect(sb.roots).toEqual([fs.realpathSync(outside)]);
  });
});
