/**
 * server/brain-starter.test.ts — the Vault Brain starter STATE.md: written
 * only into an existing folder inside the allowed folders (by realpath),
 * never over an existing STATE.md.
 */
import { afterEach, describe, expect, it } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { scanBrain } from "./brain.js";
import { starterTarget, starterText, writeStarter } from "./brain-starter.js";

const NOW = new Date("2026-12-12T08:00:00Z");
const tmps: string[] = [];
function tmp(prefix: string): string {
  // realpath: the temp folder itself can sit behind a symlink.
  const d = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), prefix)));
  tmps.push(d);
  return d;
}
afterEach(() => {
  while (tmps.length) fs.rmSync(tmps.pop()!, { recursive: true, force: true });
});

describe("starterTarget (path checks)", () => {
  it("accepts an allowed folder itself and a folder inside one", () => {
    const ws = tmp("vs-starter-ws-");
    fs.mkdirSync(path.join(ws, "notes", "alpha"), { recursive: true });
    expect(starterTarget(ws, [ws])).toEqual({ ok: true, file: path.join(ws, "STATE.md"), name: path.basename(ws) });
    expect(starterTarget(path.join(ws, "notes", "alpha"), [ws])).toEqual({ ok: true, file: path.join(ws, "notes", "alpha", "STATE.md"), name: "alpha" });
  });

  it.each([
    [undefined, 400],
    [42, 400],
    ["", 400],
    ["   ", 400],
    ["notes/alpha", 400],
    ["/a\0b", 400],
    [`/${"x".repeat(5000)}`, 400],
  ])("refuses a bad folder value %j with %i", (folder, status) => {
    expect(starterTarget(folder, [tmp("vs-starter-ws-")])).toMatchObject({ ok: false, status });
  });

  it("refuses a folder outside the allowed folders, existing or not, with the same answer", () => {
    const ws = tmp("vs-starter-ws-");
    const outside = tmp("vs-starter-out-");
    const want = { ok: false, status: 403, error: "that folder is not inside your allowed folders; add it first" };
    expect(starterTarget(outside, [ws])).toEqual(want);
    expect(starterTarget(path.join(outside, "missing"), [ws])).toEqual(want);
    // `..` out of the allowed folder, and a sibling whose name only starts the same.
    expect(starterTarget(path.join(ws, "..", path.basename(outside)), [ws])).toEqual(want);
    expect(starterTarget(`${ws}-other`, [ws])).toEqual(want);
    expect(starterTarget(outside, [])).toEqual(want);
  });

  it("refuses a folder reached through a symlink that leaves the allowed folders", () => {
    const ws = tmp("vs-starter-ws-");
    const outside = tmp("vs-starter-out-");
    fs.symlinkSync(outside, path.join(ws, "link"), process.platform === "win32" ? "junction" : "dir");
    expect(starterTarget(path.join(ws, "link"), [ws])).toMatchObject({ ok: false, status: 403 });
    expect(fs.existsSync(path.join(outside, "STATE.md"))).toBe(false);
  });

  it("refuses a missing folder, a file, and a hidden folder inside the allowed folders", () => {
    const ws = tmp("vs-starter-ws-");
    fs.writeFileSync(path.join(ws, "a.txt"), "x");
    fs.mkdirSync(path.join(ws, ".secret", "deep"), { recursive: true });
    expect(starterTarget(path.join(ws, "missing"), [ws])).toMatchObject({ ok: false, status: 404 });
    expect(starterTarget(path.join(ws, "a.txt"), [ws])).toMatchObject({ ok: false, status: 400 });
    expect(starterTarget(path.join(ws, ".secret", "deep"), [ws])).toMatchObject({ ok: false, status: 403, error: "that is a hidden folder; pick a normal folder" });
  });

  it("a folder that vanishes after its path was resolved is a 404, not a throw", () => {
    const ws = tmp("vs-starter-ws-");
    const gone = (): boolean => {
      throw Object.assign(new Error("gone"), { code: "ENOENT" });
    };
    expect(starterTarget(ws, [ws], gone)).toEqual({ ok: false, status: 404, error: "that folder does not exist" });
  });

  it("refuses a folder that already has a STATE.md, a dangling symlink of that name included", () => {
    const ws = tmp("vs-starter-ws-");
    fs.mkdirSync(path.join(ws, "has"));
    fs.writeFileSync(path.join(ws, "has", "STATE.md"), "mine");
    fs.mkdirSync(path.join(ws, "dangling"));
    fs.symlinkSync(path.join(ws, "nowhere.md"), path.join(ws, "dangling", "STATE.md"));
    expect(starterTarget(path.join(ws, "has"), [ws])).toMatchObject({ ok: false, status: 409 });
    expect(starterTarget(path.join(ws, "dangling"), [ws])).toMatchObject({ ok: false, status: 409 });
  });
});

describe("writeStarter", () => {
  it("writes a short STATE.md the Brain reads as a project, and never writes it twice", async () => {
    const ws = tmp("vs-starter-ws-");
    const dir = path.join(ws, "My Notes");
    fs.mkdirSync(dir);
    expect(writeStarter(dir, [ws], NOW)).toMatchObject({ ok: true, name: "My Notes" });
    const text = fs.readFileSync(path.join(dir, "STATE.md"), "utf8");
    expect(text).toBe(starterText("My Notes", NOW));
    expect(text.split("\n").length).toBeLessThan(20);
    // The folder is a project now: as a sub-folder of a Brain folder, and as the Brain folder itself.
    const sub = await scanBrain({ roots: [ws], workspaceRoots: [ws], inventoryFile: undefined, now: NOW });
    expect(sub.snapshot.projects).toHaveLength(1);
    expect(sub.snapshot.projects[0]).toMatchObject({ name: "My Notes", active: true, state: { present: true, headline: "New project. Say what it is in one line.", lastUpdated: "2026-12-12" } });
    const self = await scanBrain({ roots: [dir], workspaceRoots: [ws], inventoryFile: undefined, now: NOW });
    expect(self.snapshot.projects.map((p) => p.name)).toEqual(["My Notes"]);
    // A second press changes nothing.
    fs.writeFileSync(path.join(dir, "STATE.md"), "edited by the user");
    expect(writeStarter(dir, [ws], NOW)).toMatchObject({ ok: false, status: 409 });
    expect(fs.readFileSync(path.join(dir, "STATE.md"), "utf8")).toBe("edited by the user");
  });

  it("writes nothing for a refused folder", () => {
    const ws = tmp("vs-starter-ws-");
    const outside = tmp("vs-starter-out-");
    expect(writeStarter(outside, [ws], NOW)).toMatchObject({ ok: false, status: 403 });
    expect(fs.readdirSync(outside)).toEqual([]);
  });
});

describe("starterText", () => {
  it("keeps the title on one line", () => {
    expect(starterText("a\nb", NOW).split("\n")[0]).toBe("# a b");
    expect(starterText("", NOW).split("\n")[0]).toBe("# Project");
  });
});
