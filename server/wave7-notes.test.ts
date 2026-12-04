/**
 * server/wave7-notes.test.ts — wave 7 (#26): the quick note and the daily
 * split, over HTTP through createApp.
 *
 * The PARITY.md acceptance check, literally: `POST /api/notes/quick
 * {"text":"x"}` appends under `## Quick Capture` in the fixture daily note.
 * Then the security rules: the note's realpath must stay inside vault.root
 * (a symlinked note, daily folder or split folder is refused and nothing
 * outside changes), the text is size-capped, single-lined and redacted, and
 * the split never overwrites a file Vault Studio did not write.
 */
import { describe, it, expect, afterEach } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import type { Server } from "node:http";
import type { AddressInfo } from "node:net";
import { fileURLToPath } from "node:url";
import { createApp, type AppContext } from "./index.js";
import { studioPaths } from "./config.js";
import { ConfigSchema } from "../shared/types.js";
import { appendQuickNote, parseSections, slugOf, splitDailyNote, windowsSafeName, MAX_NOTE_BYTES, SPLIT_MANIFEST } from "./notes.js";
import crypto from "node:crypto";

/** Directory link: a junction on Windows (no privilege needed), a dir symlink elsewhere. Same confinement semantics via realpath. File symlinks stay fs.symlinkSync. */
function dirLink(target: string, linkPath: string): void {
  fs.symlinkSync(target, linkPath, process.platform === "win32" ? "junction" : "dir");
}

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const fixtureNote = path.join(repoRoot, "e2e", "fixtures", "vault", "2026-10-09.md");
/** 10:15 UTC on the fixture note's day. */
const NOW = new Date("2026-10-09T10:15:00Z");

interface Running {
  base: string;
  token: string;
  home: string;
  ws: string;
  vault: string;
  server: Server;
  ctx: AppContext;
}
const running: Running[] = [];
const temps: string[] = [];

async function start(opts: { vault?: Record<string, unknown> | null; dailyDir?: string; workspaceRoots?: string[] } = {}): Promise<Running> {
  const home = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "vs-w7n-home-")));
  const ws = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "vs-w7n-ws-")));
  const vault = path.join(ws, "vault");
  const daily = path.join(vault, opts.dailyDir ?? "");
  fs.mkdirSync(daily, { recursive: true });
  fs.copyFileSync(fixtureNote, path.join(daily, "2026-10-09.md"));
  const config = ConfigSchema.parse({
    providers: { mock: { type: "mock" } },
    defaultProvider: "mock",
    defaultModel: "mock-small",
    timezone: "UTC",
    workspaceRoots: opts.workspaceRoots ?? [ws],
    ...(opts.vault === null ? {} : { vault: opts.vault ?? { root: vault, ...(opts.dailyDir ? { dailyDir: opts.dailyDir } : {}) } }),
  });
  const ctx = createApp({ config, paths: studioPaths(home), kiroAgentsDir: null, clock: () => NOW });
  const server = ctx.app.listen(0, "127.0.0.1");
  await new Promise<void>((r) => server.once("listening", () => r()));
  const r: Running = { base: `http://127.0.0.1:${(server.address() as AddressInfo).port}`, token: ctx.token, home, ws, vault, server, ctx };
  running.push(r);
  return r;
}
function tempDir(prefix: string): string {
  const d = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), prefix)));
  temps.push(d);
  return d;
}
afterEach(async () => {
  while (running.length) {
    const r = running.pop()!;
    await new Promise<void>((res) => r.server.close(() => res()));
    fs.rmSync(r.home, { recursive: true, force: true });
    fs.rmSync(r.ws, { recursive: true, force: true });
  }
  while (temps.length) fs.rmSync(temps.pop()!, { recursive: true, force: true });
});

async function post(r: Running, p: string, body: unknown): Promise<{ status: number; body: Record<string, unknown> }> {
  const res = await fetch(`${r.base}${p}`, {
    method: "POST",
    headers: { "x-vault-token": r.token, "content-type": "application/json" },
    body: typeof body === "string" ? body : JSON.stringify(body),
  });
  return { status: res.status, body: (await res.json().catch(() => ({}))) as Record<string, unknown> };
}
const noteOf = (r: Running, rel = "2026-10-09.md"): string => fs.readFileSync(path.join(r.vault, rel), "utf8");
const quickSection = (md: string) => parseSections(md).filter((s) => /quick capture/i.test(s.title));

describe("#26 quick note: the literal acceptance check", () => {
  it('POST /api/notes/quick {"text":"x"} appends under ## Quick Capture in the fixture daily note', async () => {
    const r = await start();
    const res = await post(r, "/api/notes/quick", { text: "x" });
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ ok: true, date: "2026-10-09", file: "2026-10-09.md", line: "- 10:15 — x", created: false });
    const md = noteOf(r);
    expect(md).toContain("## Quick Capture\n\n- 10:15 — x\n");
    const q = quickSection(md);
    expect(q).toHaveLength(1);
    expect(q[0]!.level).toBe(2);
    expect(q[0]!.body).toBe("- 10:15 — x");
    // Nothing else in the note changed.
    expect(md.startsWith(fs.readFileSync(fixtureNote, "utf8").trimEnd())).toBe(true);
  });

  it("a second capture lands in the same section, after the first", async () => {
    const r = await start();
    expect((await post(r, "/api/notes/quick", { text: "first" })).status).toBe(200);
    expect((await post(r, "/api/notes/quick", { text: "second" })).status).toBe(200);
    const q = quickSection(noteOf(r));
    expect(q).toHaveLength(1);
    expect(q[0]!.body).toBe("- 10:15 — first\n- 10:15 — second");
  });

  it("an existing section in the middle of the note gets the line before the next heading; an emoji heading counts", async () => {
    const r = await start();
    fs.writeFileSync(path.join(r.vault, "2026-10-09.md"), "# Day\n\n## 📝 Quick Capture\n\n- 08:00 — earlier\n\n## Later\nbody\n");
    expect((await post(r, "/api/notes/quick", { text: "now" })).status).toBe(200);
    expect(noteOf(r)).toBe("# Day\n\n## 📝 Quick Capture\n\n- 08:00 — earlier\n- 10:15 — now\n\n## Later\nbody\n");
  });

  it("a Quick Capture heading inside a code fence is not the section", async () => {
    const r = await start();
    fs.writeFileSync(path.join(r.vault, "2026-10-09.md"), "# Day\n\n```\n## Quick Capture\n```\n");
    expect((await post(r, "/api/notes/quick", { text: "real" })).status).toBe(200);
    const md = noteOf(r);
    expect(md).toBe("# Day\n\n```\n## Quick Capture\n```\n\n## Quick Capture\n\n- 10:15 — real\n");
  });

  it("a day with no note gets a new note with the heading and the section", async () => {
    const r = await start();
    const res = await post(r, "/api/notes/quick", { text: "new day", date: "2026-10-10" });
    expect(res.status).toBe(200);
    expect(res.body["created"]).toBe(true);
    expect(noteOf(r, "2026-10-10.md")).toBe("# 2026-10-10\n\n## Quick Capture\n\n- 10:15 — new day\n");
  });

  it("dailyDir is honoured and created inside the vault when missing", async () => {
    const r = await start({ dailyDir: "Calendar" });
    fs.rmSync(path.join(r.vault, "Calendar"), { recursive: true });
    const res = await post(r, "/api/notes/quick", { text: "x" });
    expect(res.status).toBe(200);
    expect(res.body["file"]).toBe("Calendar/2026-10-09.md");
    expect(noteOf(r, "Calendar/2026-10-09.md")).toContain("## Quick Capture\n\n- 10:15 — x");
  });
});

describe("#26 quick note: input rules", () => {
  it("the text is one line: a newline cannot start a heading, a task or a new section", async () => {
    const r = await start();
    const res = await post(r, "/api/notes/quick", { text: "a\n## Evil\n- [ ] planted\r\u202Eb" });
    expect(res.status).toBe(200);
    const md = noteOf(r);
    expect(parseSections(md).map((s) => s.title)).not.toContain("Evil");
    expect(md).not.toContain("\n- [ ] planted");
    expect(md).not.toContain("\u202E");
    expect(quickSection(md)[0]!.body).toBe("- 10:15 — a ## Evil - [ ] planted b");
  });

  it("secrets in the text are redacted before they reach the note", async () => {
    const r = await start();
    const key = "AKIA" + "IOSFODNN7EXAMPLE";
    expect((await post(r, "/api/notes/quick", { text: `the key is ${key}` })).status).toBe(200);
    const md = noteOf(r);
    expect(md).not.toContain(key);
    expect(md).toContain("[redacted]");
  });

  it("refuses empty, oversized, non-string text, unknown fields and bad dates (nothing written)", async () => {
    const r = await start();
    const before = noteOf(r);
    for (const body of [{}, { text: "" }, { text: "   " }, { text: 5 }, { text: "x".repeat(2001) }, { text: "x", extra: 1 }, { text: "x", date: "../2026-10-09" }, { text: "x", date: "2026-02-30" }, []]) {
      const res = await post(r, "/api/notes/quick", body);
      expect(res.status, JSON.stringify(body)).toBe(400);
    }
    expect(noteOf(r)).toBe(before);
    expect(fs.readdirSync(r.vault)).toEqual(["2026-10-09.md"]);
  });

  it("refuses to grow a note past MAX_NOTE_BYTES (413, unchanged)", async () => {
    const r = await start();
    const big = `# Day\n\n${"y".repeat(MAX_NOTE_BYTES - 20)}\n`;
    fs.writeFileSync(path.join(r.vault, "2026-10-09.md"), big);
    const res = await post(r, "/api/notes/quick", { text: "x".repeat(100) });
    expect(res.status).toBe(413);
    expect(noteOf(r)).toBe(big);
  });

  it("no vault is a 404; a vault outside workspaceRoots is a 403", async () => {
    const r = await start({ vault: null });
    expect((await post(r, "/api/notes/quick", { text: "x" })).status).toBe(404);
    const elsewhere = tempDir("vs-w7n-out-");
    const r2 = await start({ vault: { root: elsewhere } });
    expect((await post(r2, "/api/notes/quick", { text: "x" })).status).toBe(403);
    expect(fs.readdirSync(elsewhere)).toEqual([]);
  });
});

describe("#26 quick note: realpath containment", () => {
  it("a daily note that is a symlink is refused (403) and its target is untouched, even inside the vault", async () => {
    const r = await start();
    const outside = tempDir("vs-w7n-out-");
    const target = path.join(outside, "secret.md");
    fs.writeFileSync(target, "# outside\n");
    fs.rmSync(path.join(r.vault, "2026-10-09.md"));
    fs.symlinkSync(target, path.join(r.vault, "2026-10-09.md"));
    expect((await post(r, "/api/notes/quick", { text: "x" })).status).toBe(403);
    expect(fs.readFileSync(target, "utf8")).toBe("# outside\n");
    // Pointing inside the vault is refused too: a write never follows a link.
    fs.writeFileSync(path.join(r.vault, "real.md"), "# real\n");
    fs.rmSync(path.join(r.vault, "2026-10-09.md"));
    fs.symlinkSync(path.join(r.vault, "real.md"), path.join(r.vault, "2026-10-09.md"));
    expect((await post(r, "/api/notes/quick", { text: "x" })).status).toBe(403);
    expect(fs.readFileSync(path.join(r.vault, "real.md"), "utf8")).toBe("# real\n");
  });

  it("a dailyDir that is a symlink out of the vault is refused and nothing is created outside", async () => {
    const r = await start({ dailyDir: "Calendar" });
    const outside = tempDir("vs-w7n-out-");
    fs.rmSync(path.join(r.vault, "Calendar"), { recursive: true });
    dirLink(outside, path.join(r.vault, "Calendar"));
    expect((await post(r, "/api/notes/quick", { text: "x", date: "2026-10-11" })).status).toBe(403);
    expect(fs.readdirSync(outside)).toEqual([]);
  });
});

describe("#26 daily split", () => {
  it("self-review: a daily folder that is the Vault Studio data home is refused for both writes (403, nothing written)", async () => {
    const ws = tempDir("vs-w7n-dh-");
    const dataHome = path.join(ws, "dh");
    fs.mkdirSync(dataHome);
    fs.copyFileSync(fixtureNote, path.join(dataHome, "2026-10-09.md"));
    const before = fs.readdirSync(dataHome).sort();
    const vault = { root: ws, dailyDir: "dh" };
    const q = appendQuickNote({ vault, workspaceRoots: [ws], date: "2026-10-09", text: "x", time: "10:15", secrets: [], dataHome });
    expect(q).toMatchObject({ ok: false, status: 403 });
    const s = splitDailyNote({ vault, workspaceRoots: [ws], date: "2026-10-09", secrets: [], dataHome });
    expect(s).toMatchObject({ ok: false, status: 403 });
    expect(fs.readdirSync(dataHome).sort()).toEqual(before);
    expect(fs.readFileSync(path.join(dataHome, "2026-10-09.md"), "utf8")).toBe(fs.readFileSync(fixtureNote, "utf8"));
  });

  it("self-review: over HTTP, a vault that IS the data home is refused (the route passes the data home)", async () => {
    const r = await start();
    // config.json can be hand-edited: point the LIVE config at the data home.
    r.ctx.config.workspaceRoots = [r.ws, r.home];
    r.ctx.config.vault = { root: r.home };
    const before = fs.readdirSync(r.home).sort();
    const q = await post(r, "/api/notes/quick", { text: "planted" });
    expect(q.status).toBe(403);
    expect(q.body["error"]).toMatch(/data home/);
    expect(fs.readdirSync(r.home).sort()).toEqual(before);
  });
  it("writes each ## section of the note to <date>/<slug>.md plus a README index", async () => {
    const r = await start();
    const res = await post(r, "/api/notes/split", { date: "2026-10-09" });
    expect(res.status).toBe(200);
    expect(res.body["folder"]).toBe("2026-10-09");
    const written = res.body["written"] as { title: string; file: string }[];
    expect(written.map((w) => w.title)).toEqual(["Agenda", "Tasks", "Inbox", "Notes"]);
    expect(written.map((w) => w.file)).toEqual(["2026-10-09/agenda.md", "2026-10-09/tasks.md", "2026-10-09/inbox.md", "2026-10-09/notes.md"]);
    const agenda = fs.readFileSync(path.join(r.vault, "2026-10-09", "agenda.md"), "utf8");
    expect(agenda.split("\n")[0]).toBe("<!-- vault-studio:split 2026-10-09 -->");
    expect(agenda).toContain("# Agenda\n");
    expect(agenda).toContain("- 09:00 — Team stand-up\n- 11:30 — Design review\n- 15:00 — Focus time");
    const index = fs.readFileSync(path.join(r.vault, "2026-10-09", "README.md"), "utf8");
    expect(res.body["index"]).toBe("2026-10-09/README.md");
    for (const w of ["agenda", "tasks", "inbox", "notes"]) expect(index).toContain(`[[${w}]]`);
    // Idempotent: a second run rewrites the same files byte for byte.
    const again = await post(r, "/api/notes/split", { date: "2026-10-09" });
    expect(again.status).toBe(200);
    expect(fs.readFileSync(path.join(r.vault, "2026-10-09", "agenda.md"), "utf8")).toBe(agenda);
  });

  it("never overwrites a file it did not write (skipped, untouched)", async () => {
    const r = await start();
    fs.mkdirSync(path.join(r.vault, "2026-10-09"));
    fs.writeFileSync(path.join(r.vault, "2026-10-09", "tasks.md"), "my own file\n");
    const res = await post(r, "/api/notes/split", { date: "2026-10-09" });
    expect(res.status).toBe(200);
    expect(res.body["skipped"]).toEqual([{ file: "2026-10-09/tasks.md", reason: "exists and was not written by Vault Studio" }]);
    expect(fs.readFileSync(path.join(r.vault, "2026-10-09", "tasks.md"), "utf8")).toBe("my own file\n");
  });

  it("slugs are filename-safe and unique; a section title cannot name a path", async () => {
    const r = await start();
    fs.writeFileSync(path.join(r.vault, "2026-10-09.md"), "# Day\n\n## ../../Escape\na\n\n## Escape\nb\n\n## ***\nc\n");
    const res = await post(r, "/api/notes/split", { date: "2026-10-09" });
    expect(res.status).toBe(200);
    expect((res.body["written"] as { file: string }[]).map((w) => w.file)).toEqual(["2026-10-09/escape.md", "2026-10-09/escape-2.md", "2026-10-09/section.md"]);
    expect(fs.readdirSync(r.ws).sort()).toEqual(["vault"]);
  });

  it("a split folder that is a symlink out of the vault is refused; nothing is written outside", async () => {
    const r = await start();
    const outside = tempDir("vs-w7n-out-");
    dirLink(outside, path.join(r.vault, "2026-10-09"));
    expect((await post(r, "/api/notes/split", { date: "2026-10-09" })).status).toBe(403);
    expect(fs.readdirSync(outside)).toEqual([]);
  });

  it("a split file that is a symlink is skipped and its target untouched", async () => {
    const r = await start();
    const outside = tempDir("vs-w7n-out-");
    fs.writeFileSync(path.join(outside, "t.md"), "<!-- vault-studio:split 2026-10-09 -->\nkeep\n");
    fs.mkdirSync(path.join(r.vault, "2026-10-09"));
    fs.symlinkSync(path.join(outside, "t.md"), path.join(r.vault, "2026-10-09", "tasks.md"));
    const res = await post(r, "/api/notes/split", { date: "2026-10-09" });
    expect(res.status).toBe(200);
    expect((res.body["skipped"] as { file: string }[]).map((s) => s.file)).toContain("2026-10-09/tasks.md");
    expect(fs.readFileSync(path.join(outside, "t.md"), "utf8")).toBe("<!-- vault-studio:split 2026-10-09 -->\nkeep\n");
  });

  it("a missing note is a 404; a bad date or body is a 400", async () => {
    const r = await start();
    expect((await post(r, "/api/notes/split", { date: "2026-10-01" })).status).toBe(404);
    expect((await post(r, "/api/notes/split", { date: "../x" })).status).toBe(400);
    expect((await post(r, "/api/notes/split", { date: "2026-10-09", more: true })).status).toBe(400);
  });
});

describe("wave 7 review follow-up: split keeps user edits, Windows-safe names", () => {
  it("m1: a split file the user edited (marker kept) is never overwritten; it is reported as edited, kept", async () => {
    const r = await start();
    expect((await post(r, "/api/notes/split", { date: "2026-10-09" })).status).toBe(200);
    const tasks = path.join(r.vault, "2026-10-09", "tasks.md");
    const edited = fs.readFileSync(tasks, "utf8") + "\nmy own follow-up note\n";
    fs.writeFileSync(tasks, edited);
    const again = await post(r, "/api/notes/split", { date: "2026-10-09" });
    expect(again.status).toBe(200);
    expect(again.body["skipped"]).toContainEqual({ file: "2026-10-09/tasks.md", reason: "edited, kept" });
    expect((again.body["written"] as { file: string }[]).map((w) => w.file)).not.toContain("2026-10-09/tasks.md");
    expect(fs.readFileSync(tasks, "utf8")).toBe(edited);
    // An unedited sibling is still refreshed.
    expect((again.body["written"] as { file: string }[]).map((w) => w.file)).toContain("2026-10-09/agenda.md");
    // A third run still keeps it (the record of what we wrote is not replaced by the user's version).
    const third = await post(r, "/api/notes/split", { date: "2026-10-09" });
    expect(third.body["skipped"]).toContainEqual({ file: "2026-10-09/tasks.md", reason: "edited, kept" });
    expect(fs.readFileSync(tasks, "utf8")).toBe(edited);
  });

  it("m1: the sha256 of each written file is recorded in a manifest inside the split folder", async () => {
    const r = await start();
    expect((await post(r, "/api/notes/split", { date: "2026-10-09" })).status).toBe(200);
    const dir = path.join(r.vault, "2026-10-09");
    const manifest = JSON.parse(fs.readFileSync(path.join(dir, SPLIT_MANIFEST), "utf8")) as { v: number; date: string; files: Record<string, string> };
    expect(manifest).toMatchObject({ v: 1, date: "2026-10-09" });
    expect(Object.keys(manifest.files).sort()).toEqual(["README.md", "agenda.md", "inbox.md", "notes.md", "tasks.md"]);
    for (const [name, hash] of Object.entries(manifest.files)) {
      expect(hash, name).toBe(crypto.createHash("sha256").update(fs.readFileSync(path.join(dir, name))).digest("hex"));
    }
  });

  it("m1: a marker file with no manifest record (the manifest lost, or an older split) is kept, not overwritten", async () => {
    const r = await start();
    expect((await post(r, "/api/notes/split", { date: "2026-10-09" })).status).toBe(200);
    const dir = path.join(r.vault, "2026-10-09");
    fs.rmSync(path.join(dir, SPLIT_MANIFEST));
    const before = fs.readFileSync(path.join(dir, "agenda.md"), "utf8");
    fs.writeFileSync(path.join(dir, "agenda.md"), before + "edit\n");
    const again = await post(r, "/api/notes/split", { date: "2026-10-09" });
    expect(again.body["skipped"]).toContainEqual({ file: "2026-10-09/agenda.md", reason: "edited, kept" });
    expect(fs.readFileSync(path.join(dir, "agenda.md"), "utf8")).toBe(before + "edit\n");
  });

  it("m1: a manifest that is a symlink is refused (403) and its target untouched", async () => {
    const r = await start();
    const outside = tempDir("vs-w7n-out-");
    fs.writeFileSync(path.join(outside, "m.json"), "keep\n");
    fs.mkdirSync(path.join(r.vault, "2026-10-09"));
    fs.symlinkSync(path.join(outside, "m.json"), path.join(r.vault, "2026-10-09", SPLIT_MANIFEST));
    expect((await post(r, "/api/notes/split", { date: "2026-10-09" })).status).toBe(403);
    expect(fs.readFileSync(path.join(outside, "m.json"), "utf8")).toBe("keep\n");
  });

  it("m2: Windows-reserved stems get a -section suffix; trailing dots and spaces are stripped", () => {
    for (const [title, slug] of [
      ["Con", "con-section"],
      ["NUL", "nul-section"],
      ["aux", "aux-section"],
      ["Prn", "prn-section"],
      // Mixed case on purpose: an all-caps "C-O-M + digit" reads as a site code to the leak scan.
      ["Com1", "com1-section"],
      ["lpt9", "lpt9-section"],
      ["Console", "console"],
      ["Con 2", "con-2"],
      ["Notes", "notes"],
    ] as const) {
      expect(slugOf(title), title).toBe(slug);
    }
    for (const [name, safe] of [
      ["con", "con-section"],
      ["CON.md", "CON-section.md"],
      ["nul.txt", "nul-section.txt"],
      ["Com3.tar.gz", "Com3-section.tar.gz"],
      ["notes. ", "notes"],
      ["report.md...", "report.md"],
      ["lpt1 . .", "lpt1-section"],
      ["console.md", "console.md"],
    ] as const) {
      expect(windowsSafeName(name), name).toBe(safe);
    }
  });

  it("m2: a ## Con / ## NUL heading splits to con-section.md / nul-section.md", async () => {
    const r = await start();
    fs.writeFileSync(path.join(r.vault, "2026-10-09.md"), "# Day\n\n## Con\na\n\n## NUL\nb\n\n## Aux\nc\n");
    const res = await post(r, "/api/notes/split", { date: "2026-10-09" });
    expect(res.status).toBe(200);
    expect((res.body["written"] as { file: string }[]).map((w) => w.file)).toEqual(["2026-10-09/con-section.md", "2026-10-09/nul-section.md", "2026-10-09/aux-section.md"]);
    for (const f of fs.readdirSync(path.join(r.vault, "2026-10-09"))) expect(f, f).not.toMatch(/^(con|prn|aux|nul|com\d|lpt\d)(\.|$)/i);
  });
});
