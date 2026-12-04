/**
 * server/meeting-notes-script.test.ts — the optional local script
 * catalog/services/scripts/meeting-notes.mjs, run as a real child process in
 * a temp folder. It must stay local: read transcripts, write notes, and
 * never leave the folder it was started in.
 */
import { describe, it, expect, afterEach } from "vitest";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const script = path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "catalog", "services", "scripts", "meeting-notes.mjs");
const dirs: string[] = [];
afterEach(() => {
  while (dirs.length) fs.rmSync(dirs.pop()!, { recursive: true, force: true });
});

function work(files: Record<string, string>): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "meet-"));
  dirs.push(dir);
  for (const [rel, text] of Object.entries(files)) {
    fs.mkdirSync(path.dirname(path.join(dir, rel)), { recursive: true });
    fs.writeFileSync(path.join(dir, rel), text);
  }
  return dir;
}
const run = (cwd: string, ...args: string[]) => spawnSync(process.execPath, [script, ...args], { cwd, encoding: "utf8", timeout: 30_000 });

const VTT = [
  "WEBVTT",
  "",
  "0a1b2c3d-1111-2222-3333-4444aaaa6666/12-0",
  "00:00:01.000 --> 00:00:05.000",
  "<v Ann Lee>Morning all. Can you send the roster by Friday?</v>",
  "",
  "00:00:05.500 --> 00:00:09.000",
  "<v Bob Tran>Yes, I will send it tomorrow.</v>",
  "",
  "00:12:00.000 --> 00:12:30.000",
  "<v Ann Lee>Great. We agreed to go with two shifts. What about the Saturday cover plan?</v>",
  "",
].join("\n");

describe("meeting-notes script", () => {
  it("turns a Teams-style .vtt into notes: speakers, length, actions, decisions, questions, transcript", () => {
    const dir = work({ "Transcripts/Weekly_sync.vtt": VTT });
    const r = run(dir);
    expect(r.status, r.stderr).toBe(0);
    const md = fs.readFileSync(path.join(dir, "Meetings", "Weekly_sync.md"), "utf8");
    expect(md).toContain("# Weekly sync");
    expect(md).toContain("Length: about 12 minutes");
    expect(md).toContain("| Ann Lee | 2 | 23 | 79% |");
    expect(md).toMatch(/## Possible actions\n\n- `00:00:01` \*\*Ann Lee:\*\* Can you send the roster by Friday\?\n- `00:00:05` \*\*Bob Tran:\*\* Yes, I will send it tomorrow\./);
    expect(md).toMatch(/## Possible decisions\n\n- `00:12:00` \*\*Ann Lee:\*\* We agreed to go with two shifts\./);
    expect(md).toMatch(/## Questions asked\n\n- `00:12:00` \*\*Ann Lee:\*\* What about the Saturday cover plan\?/);
    expect(md).toContain("with no model");
    expect(md).not.toContain("0a1b2c3d");
  });

  it("reads .srt and plain 'Name: text' transcripts, and escapes markup from the transcript", () => {
    const dir = work({
      "Transcripts/a.srt": "1\n00:00:01,000 --> 00:00:03,000\nAnn: We need to book the room.\n\n2\n00:00:04,000 --> 00:00:06,000\nBob: <script>alert(1)</script> Fine by me.\n",
      "Transcripts/b.txt": "Ann: Hello there everyone.\nstill Ann talking here.\nBob: Shall we start the review now?\n",
    });
    expect(run(dir).status).toBe(0);
    const a = fs.readFileSync(path.join(dir, "Meetings", "a.md"), "utf8");
    expect(a).toContain("**Ann:** We need to book the room.");
    expect(a).not.toContain("<script>");
    const b = fs.readFileSync(path.join(dir, "Meetings", "b.md"), "utf8");
    expect(b).toContain("**Ann:** Hello there everyone. still Ann talking here.");
    expect(b).toContain("Length: not in the transcript");
    expect(b).toContain("**Bob:** Shall we start the review now?");
  });

  it("does not rebuild notes that are up to date, keeps hand edits, and rebuilds with --force", () => {
    const dir = work({ "Transcripts/m.vtt": VTT });
    expect(run(dir).status).toBe(0);
    const out = path.join(dir, "Meetings", "m.md");
    fs.writeFileSync(out, "my own edits");
    const again = run(dir);
    expect(again.stdout).toContain("0 written, 1 already up to date");
    expect(fs.readFileSync(out, "utf8")).toBe("my own edits");
    expect(run(dir, "--force").stdout).toContain("1 written");
    expect(fs.readFileSync(out, "utf8")).toContain("# m");
  });

  it("lists a recording with no transcript, transcribes nothing, and says so when the folder is missing", () => {
    const dir = work({ "Transcripts/Town_hall.mp4": "not really a video", "Transcripts/Weekly.mp4": "x", "Transcripts/Weekly.vtt": VTT });
    const r = run(dir);
    expect(r.stdout).toContain("no transcript for recording Town_hall.mp4");
    expect(r.stdout).not.toContain("recording Weekly.mp4");
    expect(fs.existsSync(path.join(dir, "Meetings", "Town_hall.md"))).toBe(false);
    const empty = work({});
    const e = run(empty);
    expect(e.status).toBe(0);
    expect(e.stdout).toContain('No "Transcripts" folder here yet');
    expect(fs.readdirSync(empty)).toEqual([]);
  });

  it("NEGATIVE CONTROL: refuses folders outside where it was started, and writes nothing there", () => {
    const outer = work({ "secret.vtt": VTT, "inner/Transcripts/m.vtt": VTT });
    const inner = path.join(outer, "inner");
    for (const args of [["--in", ".."], ["--out", "../leak"], ["--in", outer], ["--bogus"]]) {
      const r = run(inner, ...args);
      expect(r.status, args.join(" ")).toBe(2);
    }
    expect(fs.existsSync(path.join(outer, "leak"))).toBe(false);
    expect(fs.existsSync(path.join(outer, "Meetings"))).toBe(false);
    expect(fs.readdirSync(outer).sort()).toEqual(["inner", "secret.vtt"]);
  });

  it.skipIf(process.platform === "win32")("NEGATIVE CONTROL: a link in the output path, or as the notes file, is never followed", () => {
    const outside = work({});
    const dir = work({ "Transcripts/m.vtt": VTT });
    fs.symlinkSync(outside, path.join(dir, "link"));
    expect(run(dir, "--out", "link/newdir").status).toBe(2);
    expect(run(dir, "--out", "link").status).toBe(2);
    expect(fs.readdirSync(outside)).toEqual([]);
    fs.mkdirSync(path.join(dir, "Meetings"));
    fs.symlinkSync(path.join(outside, "stolen.md"), path.join(dir, "Meetings", "m.md"));
    const r = run(dir, "--force");
    expect(r.status).toBe(1);
    expect(r.stdout).toContain("is a link or not a plain file");
    expect(fs.readdirSync(outside)).toEqual([]);
  });

  it("reports an empty or oversized transcript as a failure without stopping the others", () => {
    const dir = work({ "Transcripts/empty.vtt": "WEBVTT\n\n", "Transcripts/good.vtt": VTT, "Transcripts/huge.txt": "x".repeat(5 * 1024 * 1024 + 1) });
    const r = run(dir);
    expect(r.status).toBe(1);
    expect(r.stdout).toContain("skipped empty.vtt: no spoken lines found");
    expect(r.stdout).toContain("skipped huge.txt: larger than 5 MB");
    expect(fs.existsSync(path.join(dir, "Meetings", "good.md"))).toBe(true);
  });
});
