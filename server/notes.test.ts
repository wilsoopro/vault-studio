/**
 * server/notes.test.ts — the vault daily-note reader (wave 1, F2).
 *
 * vault.root must sit inside a workspace root, and nothing the reader returns
 * may resolve outside vault.root (no traversal in the date, no symlink out).
 */
import { describe, it, expect, afterEach } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { isIsoDate, parseSections, readDailyNote, todayInZone, vaultRootProblem } from "./notes.js";

/** Directory link: a junction on Windows (no privilege needed), a dir symlink elsewhere. Same confinement semantics via realpath. File symlinks stay fs.symlinkSync. */
function dirLink(target: string, linkPath: string): void {
  fs.symlinkSync(target, linkPath, process.platform === "win32" ? "junction" : "dir");
}

const temps: string[] = [];
function tempDir(prefix: string): string {
  const d = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), prefix)));
  temps.push(d);
  return d;
}
afterEach(() => {
  while (temps.length) fs.rmSync(temps.pop()!, { recursive: true, force: true });
});

function workspaceWithVault(): { ws: string; vault: string } {
  const ws = tempDir("vs-notes-ws-");
  const vault = path.join(ws, "vault");
  fs.mkdirSync(path.join(vault, "Daily"), { recursive: true });
  fs.writeFileSync(path.join(vault, "Daily", "2026-10-09.md"), "# Day\n\n## Agenda\n- 09:00 — Stand-up\n\n## Notes\nok\n");
  return { ws, vault };
}

describe("isIsoDate", () => {
  it("accepts real calendar dates only", () => {
    expect(isIsoDate("2026-10-09")).toBe(true);
    expect(isIsoDate("2024-02-29")).toBe(true);
    for (const bad of ["2026-13-01", "2026-02-30", "2025-02-29", "26-10-09", "2026-10-9", "../2026-10-09", "2026-10-09/..", "2026-10-09.md", ""]) {
      expect(isIsoDate(bad), bad).toBe(false);
    }
  });
});

describe("parseSections", () => {
  it("splits on headings, keeping level and body", () => {
    const s = parseSections("# Title\nintro\n\n## Agenda\n- 09:00 a\n\n### Sub\nx\n## Notes\nend\n");
    expect(s.map((x) => [x.level, x.title])).toEqual([
      [1, "Title"],
      [2, "Agenda"],
      [3, "Sub"],
      [2, "Notes"],
    ]);
    expect(s[1]!.body).toBe("- 09:00 a");
    expect(s[3]!.body).toBe("end");
  });
  it("puts text before any heading in an untitled section and ignores headings in code fences", () => {
    const s = parseSections("lead\n```\n# not a heading\n```\n## Real\nbody");
    expect(s[0]).toEqual({ level: 0, title: "", body: "lead\n```\n# not a heading\n```" });
    expect(s[1]).toEqual({ level: 2, title: "Real", body: "body" });
  });
});

describe("todayInZone", () => {
  it("uses the configured zone, not the server clock's", () => {
    const now = new Date("2026-10-08T17:30:00Z");
    expect(todayInZone(now, "Asia/Singapore")).toBe("2026-10-09");
    expect(todayInZone(now, "UTC")).toBe("2026-10-08");
    expect(todayInZone(now, undefined)).toBe("2026-10-08"); // vitest pins TZ=UTC
  });
});

describe("vaultRootProblem", () => {
  it("accepts a vault inside a workspace root and refuses one outside", () => {
    const { ws, vault } = workspaceWithVault();
    const other = tempDir("vs-notes-other-");
    expect(vaultRootProblem({ root: vault }, [ws])).toBeNull();
    expect(vaultRootProblem({ root: ws }, [ws])).toBeNull();
    expect(vaultRootProblem({ root: other }, [ws])).toMatch(/inside one of workspaceRoots/);
    expect(vaultRootProblem({ root: path.join(ws, "..") }, [ws])).toMatch(/inside one of workspaceRoots/);
    expect(vaultRootProblem(undefined, [ws])).toBeNull();
  });
  it("refuses a vault.root that is a symlink to outside the workspace", () => {
    const { ws } = workspaceWithVault();
    const other = tempDir("vs-notes-other-");
    dirLink(other, path.join(ws, "escape"));
    expect(vaultRootProblem({ root: path.join(ws, "escape") }, [ws])).toMatch(/inside one of workspaceRoots/);
  });
  it("refuses a dailyDir that climbs out of the vault", () => {
    const { ws, vault } = workspaceWithVault();
    expect(vaultRootProblem({ root: vault, dailyDir: "../x" }, [ws])).toMatch(/dailyDir/);
    expect(vaultRootProblem({ root: vault, dailyDir: "/etc" }, [ws])).toMatch(/dailyDir/);
    expect(vaultRootProblem({ root: vault, dailyDir: "Daily" }, [ws])).toBeNull();
  });
});

describe("readDailyNote", () => {
  it("returns the markdown and its sections", () => {
    const { ws, vault } = workspaceWithVault();
    const r = readDailyNote({ vault: { root: vault, dailyDir: "Daily" }, workspaceRoots: [ws], date: "2026-10-09" });
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.markdown.startsWith("# Day")).toBe(true);
    expect(r.sections.map((s) => s.title)).toEqual(["Day", "Agenda", "Notes"]);
    expect(r.file).toBe(path.join("Daily", "2026-10-09.md"));
  });

  it("reports no-vault, no-note and bad dates distinctly", () => {
    const { ws, vault } = workspaceWithVault();
    expect(readDailyNote({ vault: undefined, workspaceRoots: [ws], date: "2026-10-09" })).toMatchObject({ ok: false, status: 404, reason: "no-vault" });
    expect(readDailyNote({ vault: { root: vault, dailyDir: "Daily" }, workspaceRoots: [ws], date: "2026-10-10" })).toMatchObject({ ok: false, status: 404, reason: "no-note" });
    expect(readDailyNote({ vault: { root: vault }, workspaceRoots: [ws], date: "../../etc/passwd" })).toMatchObject({ ok: false, status: 400, reason: "bad-date" });
  });

  it("refuses a vault.root outside the workspace roots at read time (hand-edited config)", () => {
    const { vault } = workspaceWithVault();
    const otherWs = tempDir("vs-notes-ws2-");
    expect(readDailyNote({ vault: { root: vault, dailyDir: "Daily" }, workspaceRoots: [otherWs], date: "2026-10-09" })).toMatchObject({ ok: false, status: 403, reason: "outside" });
  });

  it("refuses a note that is a symlink resolving outside vault.root", () => {
    const { ws, vault } = workspaceWithVault();
    const secret = path.join(ws, "secret.md");
    fs.writeFileSync(secret, "# secret\n");
    fs.symlinkSync(secret, path.join(vault, "Daily", "2026-10-11.md"));
    expect(readDailyNote({ vault: { root: vault, dailyDir: "Daily" }, workspaceRoots: [ws], date: "2026-10-11" })).toMatchObject({ ok: false, status: 403, reason: "outside" });
  });

  it("refuses a dailyDir that is a symlink out of the vault", () => {
    const { ws, vault } = workspaceWithVault();
    const outside = path.join(ws, "elsewhere");
    fs.mkdirSync(outside);
    fs.writeFileSync(path.join(outside, "2026-10-09.md"), "# outside\n");
    dirLink(outside, path.join(vault, "Linked"));
    expect(readDailyNote({ vault: { root: vault, dailyDir: "Linked" }, workspaceRoots: [ws], date: "2026-10-09" })).toMatchObject({ ok: false, status: 403, reason: "outside" });
  });

  it("allows a symlink that stays inside the vault", () => {
    const { ws, vault } = workspaceWithVault();
    fs.symlinkSync(path.join(vault, "Daily", "2026-10-09.md"), path.join(vault, "Daily", "2026-10-12.md"));
    expect(readDailyNote({ vault: { root: vault, dailyDir: "Daily" }, workspaceRoots: [ws], date: "2026-10-12" })).toMatchObject({ ok: true });
  });

  it("refuses a directory or an oversized file", () => {
    const { ws, vault } = workspaceWithVault();
    fs.mkdirSync(path.join(vault, "2026-10-13.md"));
    expect(readDailyNote({ vault: { root: vault }, workspaceRoots: [ws], date: "2026-10-13" })).toMatchObject({ ok: false, reason: "no-note" });
    fs.writeFileSync(path.join(vault, "2026-10-14.md"), "x".repeat(1024 * 1024 + 1));
    expect(readDailyNote({ vault: { root: vault }, workspaceRoots: [ws], date: "2026-10-14" })).toMatchObject({ ok: false, status: 413, reason: "too-large" });
  });
});
