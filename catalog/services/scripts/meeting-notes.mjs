#!/usr/bin/env node
/**
 * catalog/services/scripts/meeting-notes.mjs — turn meeting transcripts you
 * already have (Teams, Zoom, Meet: .vtt, .srt or .txt) into one notes file
 * each. Local only: no network, no model, no account. Nothing is deleted or
 * overwritten unless the transcript is newer than its notes.
 *
 *   node meeting-notes.mjs                      read ./Transcripts, write ./Meetings
 *   node meeting-notes.mjs --in A --out B       other folders (inside this folder)
 *   node meeting-notes.mjs --force              rebuild notes that already exist
 *
 * What the notes hold: who spoke and how much, how long it ran, and the
 * lines that LOOK like actions, decisions and questions. Those are found by
 * keyword, not understood: check them against the meeting. For a written
 * summary, open the notes file in Vault Studio chat and ask for one.
 *
 * A recording (.mp4, .m4a, .mp3, .wav) is not transcribed here; one with no
 * transcript next to it is listed so you can download its transcript.
 */
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const MAX_BYTES = 5 * 1024 * 1024;
const MAX_FILES = 200;
const MAX_PICKS = 40;
const TRANSCRIPT_EXT = new Set([".vtt", ".srt", ".txt"]);
const RECORDING_EXT = new Set([".mp4", ".m4a", ".mp3", ".wav", ".webm"]);

const ACTION_RE = /\b(action item|action:|todo|to-do|i'll|i will|we'll|we will|you'll|can you|could you|please send|need to|needs to|follow up|follow-up|take that away|owner is|due (by|on)|by (monday|tuesday|wednesday|thursday|friday|tomorrow|end of (day|week|month)|eod|eow|next week))\b/i;
const DECISION_RE = /\b(decided|decision|agreed|we agree|approved|signed off|sign off|go with|going with|let's go ahead|we're going ahead|settled on|confirmed that)\b/i;

/** "00:01:02.500" or "01:02,500" to seconds, or undefined. */
export function toSeconds(stamp) {
  const m = /^(?:(\d{1,2}):)?(\d{1,2}):(\d{2})(?:[.,](\d{1,3}))?$/.exec(stamp.trim());
  if (!m) return undefined;
  return Number(m[1] ?? 0) * 3600 + Number(m[2]) * 60 + Number(m[3]) + Number((m[4] ?? "0").padEnd(3, "0")) / 1000;
}

const clean = (s) => s.replace(/<[^>]*>/g, "").replace(/[\u0000-\u0008\u000b-\u001f\u007f\u200b-\u200f\u202a-\u202e\u2066-\u2069]/g, "").replace(/\s+/g, " ").trim();
const cleanName = (s) => clean(s).replace(/[[\]()<>|`*_#]/g, "").slice(0, 60) || "Unknown";

/** Parse a transcript into turns: { speaker, text, start?, end? }. Consecutive lines by one speaker are joined. */
export function parseTranscript(text, ext) {
  const lines = text.replace(/^\ufeff/, "").split(/\r?\n/);
  const raw = [];
  if (ext === ".vtt" || ext === ".srt") {
    let start;
    let end;
    let buf = [];
    const flush = () => {
      if (buf.length === 0) return;
      const joined = buf.join(" ");
      const voice = /<v(?:\.[^\s>]+)*\s+([^>]+)>/.exec(joined);
      let speaker = voice ? cleanName(voice[1]) : undefined;
      let body = clean(joined);
      if (!speaker) {
        const named = /^([A-Z][\w .,'-]{0,58}?):\s+(.+)$/.exec(body);
        if (named) {
          speaker = cleanName(named[1]);
          body = named[2];
        }
      }
      if (body) raw.push({ speaker: speaker ?? "Unknown", text: body, start, end });
      buf = [];
    };
    for (const line of lines) {
      const cue = /^\s*([\d:.,]+)\s+-->\s+([\d:.,]+)/.exec(line);
      if (cue) {
        flush();
        start = toSeconds(cue[1]);
        end = toSeconds(cue[2]);
      } else if (line.trim() === "") {
        flush();
      } else if (start !== undefined && !/^(WEBVTT|NOTE\b|STYLE\b|REGION\b)/.test(line) && !/^\d+$/.test(line.trim()) && !/^[0-9a-f-]{20,}(\/\d+-\d+)?$/i.test(line.trim())) {
        buf.push(line);
      }
    }
    flush();
  } else {
    let lastSpeaker = "Unknown";
    for (const line of lines) {
      const body = clean(line);
      if (!body) continue;
      const m = /^(?:\[?(\d{1,2}:\d{2}(?::\d{2})?)\]?\s+)?([A-Z][\w .,'-]{0,58}?):\s+(.+)$/.exec(body);
      const onlyName = /^([A-Z][\w .,'-]{0,58}?)\s+(\d{1,2}:\d{2}(?::\d{2})?)$/.exec(body);
      if (m) {
        lastSpeaker = cleanName(m[2]);
        raw.push({ speaker: lastSpeaker, text: m[3], start: m[1] ? toSeconds(m[1]) : undefined, end: undefined });
      } else if (onlyName) {
        lastSpeaker = cleanName(onlyName[1]);
      } else {
        raw.push({ speaker: lastSpeaker, text: body, start: undefined, end: undefined });
      }
    }
  }
  const turns = [];
  for (const r of raw) {
    const last = turns[turns.length - 1];
    if (last && last.speaker === r.speaker) {
      last.text += ` ${r.text}`;
      if (r.end !== undefined) last.end = r.end;
    } else {
      turns.push({ ...r });
    }
  }
  return turns;
}

const sentences = (text) => text.split(/(?<=[.!?])\s+/).map((s) => s.trim()).filter((s) => s.length > 3);
const clock = (sec) => (sec === undefined ? "" : `${String(Math.floor(sec / 3600)).padStart(2, "0")}:${String(Math.floor((sec % 3600) / 60)).padStart(2, "0")}:${String(Math.floor(sec % 60)).padStart(2, "0")}`);
const mdText = (s, max) => s.replace(/([\\`*_[\]<>|#])/g, "\\$1").slice(0, max);

/** Build the notes for one transcript. `name` is the transcript's file name. */
export function buildNotes(name, turns) {
  const speakers = new Map();
  let first;
  let last;
  for (const t of turns) {
    const s = speakers.get(t.speaker) ?? { turns: 0, words: 0 };
    s.turns += 1;
    s.words += t.text.split(/\s+/).filter(Boolean).length;
    speakers.set(t.speaker, s);
    if (t.start !== undefined && first === undefined) first = t.start;
    if (t.end !== undefined) last = t.end;
    else if (t.start !== undefined) last = t.start;
  }
  const totalWords = [...speakers.values()].reduce((n, s) => n + s.words, 0);
  const picks = { actions: [], decisions: [], questions: [] };
  for (const t of turns) {
    for (const s of sentences(t.text)) {
      const row = { speaker: t.speaker, at: t.start, text: s };
      if (ACTION_RE.test(s)) picks.actions.push(row);
      else if (DECISION_RE.test(s)) picks.decisions.push(row);
      else if (s.endsWith("?") && s.split(/\s+/).length >= 4) picks.questions.push(row);
    }
  }
  const list = (rows, empty) => {
    if (rows.length === 0) return [`_${empty}_`];
    const out = rows.slice(0, MAX_PICKS).map((r) => `- ${r.at !== undefined ? `\`${clock(r.at)}\` ` : ""}**${mdText(r.speaker, 60)}:** ${mdText(r.text, 400)}`);
    if (rows.length > MAX_PICKS) out.push(`- _and ${rows.length - MAX_PICKS} more in the transcript below_`);
    return out;
  };
  const minutes = first !== undefined && last !== undefined && last > first ? Math.round((last - first) / 60) : undefined;
  const title = path.basename(name, path.extname(name)).replace(/[_-]+/g, " ").trim() || "Meeting";
  return [
    `# ${mdText(title, 120)}`,
    "",
    `Source: \`${name.replace(/`/g, "")}\``,
    minutes !== undefined ? `Length: about ${minutes} minute${minutes === 1 ? "" : "s"}` : "Length: not in the transcript",
    `Speakers: ${speakers.size}, words: ${totalWords}`,
    "",
    "> Built on this machine from the transcript, with no model. Actions, decisions and questions are lines found by keyword, so some will be wrong and some will be missing. Check them against the meeting.",
    "",
    "## Who spoke",
    "",
    "| Speaker | Turns | Words | Share |",
    "| --- | ---: | ---: | ---: |",
    ...[...speakers.entries()].sort((a, b) => b[1].words - a[1].words).map(([n, s]) => `| ${mdText(n, 60)} | ${s.turns} | ${s.words} | ${totalWords ? Math.round((s.words / totalWords) * 100) : 0}% |`),
    "",
    "## Possible actions",
    "",
    ...list(picks.actions, "No line matched an action keyword."),
    "",
    "## Possible decisions",
    "",
    ...list(picks.decisions, "No line matched a decision keyword."),
    "",
    "## Questions asked",
    "",
    ...list(picks.questions, "No question found."),
    "",
    "## Transcript",
    "",
    ...turns.map((t) => `${t.start !== undefined ? `\`${clock(t.start)}\` ` : ""}**${mdText(t.speaker, 60)}:** ${mdText(t.text, 20000)}`),
    "",
  ].join("\n");
}

function parseArgs(argv) {
  const o = { in: "Transcripts", out: "Meetings", force: false };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === "--force") o.force = true;
    else if ((a === "--in" || a === "--out") && argv[i + 1]) o[a.slice(2)] = argv[++i];
    else if (a === "--help" || a === "-h") o.help = true;
    else throw new Error(`unknown option "${a}" (use --in FOLDER, --out FOLDER, --force)`);
  }
  return o;
}

/**
 * A plain folder inside the current folder. Every part of the path is checked
 * BEFORE anything is created: a link (or anything that is not a folder) on
 * the way is refused, so nothing is read or made outside this folder.
 */
function inside(root, rel, mustExist) {
  const abs = path.resolve(root, rel);
  if (abs !== root && !abs.startsWith(root + path.sep)) throw new Error(`"${rel}" is outside this folder`);
  let cur = root;
  for (const part of path.relative(root, abs).split(path.sep).filter(Boolean)) {
    cur = path.join(cur, part);
    let st;
    try {
      st = fs.lstatSync(cur);
    } catch (err) {
      if (err.code !== "ENOENT") throw err;
      if (mustExist) return undefined;
      fs.mkdirSync(cur);
      continue;
    }
    if (st.isSymbolicLink() || !st.isDirectory()) throw new Error(`"${rel}" is not a plain folder inside this folder (links are refused)`);
  }
  return abs;
}

const lstatOrNone = (p) => {
  try {
    return fs.lstatSync(p);
  } catch (err) {
    if (err.code === "ENOENT") return undefined;
    throw err;
  }
};

export function run(argv, cwd = process.cwd(), print = console.log) {
  const o = parseArgs(argv);
  if (o.help) {
    print("Usage: node meeting-notes.mjs [--in Transcripts] [--out Meetings] [--force]");
    return 0;
  }
  const root = fs.realpathSync(cwd);
  const src = inside(root, o.in, true);
  if (!src) {
    print(`No "${o.in}" folder here yet. Make it, put transcript files (.vtt, .srt, .txt) in it, and run this again.`);
    return 0;
  }
  const files = fs.readdirSync(src, { withFileTypes: true }).filter((d) => d.isFile()).map((d) => d.name).sort().slice(0, MAX_FILES);
  const transcripts = files.filter((f) => TRANSCRIPT_EXT.has(path.extname(f).toLowerCase()));
  const stems = new Set(transcripts.map((f) => path.basename(f, path.extname(f)).toLowerCase()));
  const lonely = files.filter((f) => RECORDING_EXT.has(path.extname(f).toLowerCase()) && !stems.has(path.basename(f, path.extname(f)).toLowerCase()));
  let wrote = 0;
  let skipped = 0;
  let failed = 0;
  const dest = transcripts.length ? inside(root, o.out, false) : undefined;
  for (const f of transcripts) {
    const from = path.join(src, f);
    const to = path.join(dest, `${path.basename(f, path.extname(f))}.md`);
    try {
      const st = fs.statSync(from);
      if (st.size > MAX_BYTES) throw new Error("larger than 5 MB");
      const prev = lstatOrNone(to);
      if (prev && !prev.isFile()) throw new Error("its notes file is a link or not a plain file; left alone");
      if (!o.force && prev && prev.mtimeMs >= st.mtimeMs) {
        skipped += 1;
        continue;
      }
      const turns = parseTranscript(fs.readFileSync(from, "utf8"), path.extname(f).toLowerCase());
      if (turns.length === 0) throw new Error("no spoken lines found");
      // Write a new file beside it and swap it in: a link at the target is never written through.
      const tmp = `${to}.${process.pid}.tmp`;
      fs.rmSync(tmp, { force: true });
      fs.writeFileSync(tmp, buildNotes(f, turns), { flag: "wx" });
      fs.renameSync(tmp, to);
      wrote += 1;
      print(`wrote ${path.relative(root, to)} (${turns.length} turns)`);
    } catch (err) {
      failed += 1;
      print(`skipped ${f}: ${err.message}`);
    }
  }
  for (const f of lonely) print(`no transcript for recording ${f}: download its transcript (.vtt) from the meeting and put it next to it`);
  print(`${wrote} written, ${skipped} already up to date, ${failed} could not be read, ${lonely.length} recording(s) without a transcript.`);
  return failed > 0 ? 1 : 0;
}

if (process.argv[1] && fs.existsSync(process.argv[1]) && fs.realpathSync(process.argv[1]) === fs.realpathSync(fileURLToPath(import.meta.url))) {
  try {
    process.exitCode = run(process.argv.slice(2));
  } catch (err) {
    console.error(err.message);
    process.exitCode = 2;
  }
}
