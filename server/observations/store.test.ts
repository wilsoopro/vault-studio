/**
 * server/observations/store.test.ts — the observation store's durability,
 * redaction, size-cap/rotation and the correction-signal detector.
 *
 *  - an observation records as one JSONL line and lists newest-first;
 *  - the AT: a secret in a tool argument is redacted before anything reaches
 *    disk (the raw file never contains it);
 *  - the file size-caps and rotates to `<file>.1`, keeping exactly one older
 *    generation, and `list()` still returns the most recent rows;
 *  - record() is failure-tolerant: an unwritable target yields `undefined`, it
 *    never throws (a store error must never break a chat turn);
 *  - detectCorrectionSignal flags "no/don't/instead" style user messages.
 *
 * Probe secrets are assembled from parts so this source carries no forbidden
 * literal (the repo-wide leak-scan reads test files too).
 */
import { describe, it, expect, beforeEach, afterEach } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { ObservationStore, detectCorrectionSignal } from "./store.js";

const AWS_KEY = "AKIA" + "ABCDEFGHIJKLMNOP";
const ACCOUNT = "4444" + "55556666"; // 12 digits once joined
const LITERAL = "sup3rsecretvalue";

let dir: string;
let file: string;

beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), "vs-observations-"));
  file = path.join(dir, "observations.jsonl");
});
afterEach(() => {
  fs.rmSync(dir, { recursive: true, force: true });
});

describe("ObservationStore — record / list", () => {
  it("records a tool round as one JSONL line and lists it back (newest first)", () => {
    const store = new ObservationStore(file);
    const a = store.record({ session: "s1", tool: "read_file", outcome: "ok", args: { path: "a.txt" }, result: "ok" });
    const b = store.record({ session: "s1", tool: "write_file", outcome: "err", args: { path: "b.txt" }, result: "boom" });
    expect(a?.tool).toBe("read_file");
    expect(b?.outcome).toBe("err");

    // Persisted: a fresh store reads the lines back, newest first.
    const list = new ObservationStore(file).list();
    expect(list).toHaveLength(2);
    expect(list[0]!.tool).toBe("write_file");
    expect(list[1]!.tool).toBe("read_file");
  });

  it("carries agent, correction and the capped summaries", () => {
    const store = new ObservationStore(file);
    const o = store.record({
      session: "s2",
      agent: "general",
      tool: "shell",
      outcome: "denied",
      args: { cmd: "ls" },
      result: "blocked",
      correction: true,
    })!;
    expect(o.agent).toBe("general");
    expect(o.correction).toBe(true);
    expect(o.outcome).toBe("denied");
    expect(o.args).toContain("ls");
  });
});

describe("ObservationStore — redaction (AT: a secret arg never reaches disk)", () => {
  it("redacts secrets in args/result before anything is written", () => {
    const store = new ObservationStore(file, { secrets: [LITERAL] });
    store.record({
      session: "s1",
      tool: "http_get",
      outcome: "ok",
      args: { url: "https://x", headers: { authorization: "Bearer " + AWS_KEY }, token: LITERAL },
      result: `used ${AWS_KEY} for account ${ACCOUNT} with ${LITERAL}`,
    });
    const raw = fs.readFileSync(file, "utf8");
    expect(raw).not.toContain(AWS_KEY);
    expect(raw).not.toContain(ACCOUNT);
    expect(raw).not.toContain(LITERAL);
    // The row still parses and is useful (tool + outcome survive).
    const [row] = new ObservationStore(file).list();
    expect(row!.tool).toBe("http_get");
    expect(row!.result).toContain("[redacted]");
  });

  it("VS-M2: a read_file of a .env-like body persists no secret value", () => {
    const pw = "hunter2" + "hunter2";
    const tok = "abcd1234" + "efgh";
    const dbUrlPass = "pg" + "Pass" + "w0rd";
    const envBody = [
      "# app settings",
      "NODE_ENV=production",
      `DB_PASSWORD=${pw}`,
      `API_TOKEN: ${tok}`,
      `DATABASE_URL=postgres://app:${dbUrlPass}@db.internal.test:5432/app`,
      'STRIPE_SECRET="' + "live" + "_value_" + "Zq9" + '"',
    ].join("\n");
    const store = new ObservationStore(file);
    store.record({ session: "s1", tool: "read_file", outcome: "ok", args: { path: ".env" }, result: envBody });
    const raw = fs.readFileSync(file, "utf8");
    for (const v of [pw, tok, dbUrlPass, "live_value_Zq9"]) expect(raw).not.toContain(v);
    const [row] = new ObservationStore(file).list();
    expect(row!.result).toContain("NODE_ENV=production");
    expect(row!.result).toContain("DB_PASSWORD");
  });
});

describe("ObservationStore — size-cap + rotation", () => {
  it("rotates to <file>.1 when the file passes the cap and keeps one generation", () => {
    const store = new ObservationStore(file, { maxBytes: 400 });
    for (let i = 0; i < 50; i++) {
      store.record({ session: "s", tool: `tool_${i}`, outcome: "ok", args: { i }, result: "r".repeat(20) });
    }
    // The rotated generation exists, and the live file was reset at rotation
    // (so it stays bounded rather than growing without limit).
    expect(fs.existsSync(`${file}.1`)).toBe(true);
    expect(fs.statSync(file).size).toBeLessThan(400 + 500);
    // The most recent round is still retrievable.
    const list = store.list();
    expect(list[0]!.tool).toBe("tool_49");
  });
});

describe("ObservationStore — failure tolerance", () => {
  it("returns undefined (never throws) when the target cannot be written", () => {
    // Make the parent a FILE so mkdirSync of the observations dir fails.
    const blocker = path.join(dir, "blocker");
    fs.writeFileSync(blocker, "x");
    const bad = new ObservationStore(path.join(blocker, "nested", "observations.jsonl"), { log: () => undefined });
    expect(() => bad.record({ session: "s", tool: "t", outcome: "ok", args: {}, result: "" })).not.toThrow();
    expect(bad.record({ session: "s", tool: "t", outcome: "ok", args: {}, result: "" })).toBeUndefined();
  });

  it("tolerates a torn/partial JSONL line in list()", () => {
    const store = new ObservationStore(file);
    store.record({ session: "s", tool: "ok_tool", outcome: "ok", args: {}, result: "" });
    fs.appendFileSync(file, '{ "id": "torn", not valid json\n', "utf8");
    const list = store.list();
    expect(list.map((o) => o.tool)).toContain("ok_tool");
    expect(list.find((o) => o.id === "torn")).toBeUndefined();
  });
});

describe("detectCorrectionSignal", () => {
  it("flags correction-style messages and ignores neutral ones", () => {
    expect(detectCorrectionSignal("no, don't do that")).toBe(true);
    expect(detectCorrectionSignal("use the other file instead")).toBe(true);
    expect(detectCorrectionSignal("actually, revert that")).toBe(true);
    expect(detectCorrectionSignal("please continue and summarise")).toBe(false);
    expect(detectCorrectionSignal("add a test for the parser")).toBe(false);
  });

  it("VS-M5: fires on genuine corrections", () => {
    for (const text of [
      "no, don't do that",
      "No. Use the staging bucket",
      "nope",
      "that's wrong",
      "That is not what I asked for",
      "you're wrong about the path",
      "stop doing that",
      "stop using sudo",
      "I said the second file",
      "I told you to run the tests first",
      "I meant the other branch",
      "don't touch the config",
      "do not delete anything",
      "undo that",
      "not what I wanted",
      "wrong file",
    ]) {
      expect(detectCorrectionSignal(text), text).toBe(true);
    }
  });

  it("VS-M5: ignores ordinary messages that merely contain correction words", () => {
    for (const text of [
      "no problem",
      "No problem, thanks!",
      "no worries, carry on",
      "it actually works now",
      "actually works, thanks",
      "stop the server",
      "stop the dev server and restart it",
      "I don't know which file it is",
      "don't worry about the tests",
      "what went wrong in the build?",
      "is there no way to do this?",
      "revert the commit from yesterday",
      "please summarise",
    ]) {
      expect(detectCorrectionSignal(text), text).toBe(false);
    }
  });

  it("review round 1: 'don't / do not' counts only when it refers back", () => {
    for (const text of [
      "don't do that",
      "Do not touch the config",
      "please don't do that again",
      "don't change it",
      "do not run this",
      "stop, do not delete anything",
    ]) {
      expect(detectCorrectionSignal(text), text).toBe(true);
    }
  });

  it("review round 1: a new instruction that includes 'do not' is not a correction", () => {
    for (const text of [
      "add a login page but do not change the API",
      "refactor the parser and don't touch the tests",
      "write the migration; do not drop any columns",
      "Create a README. Don't include the license text.",
    ]) {
      expect(detectCorrectionSignal(text), text).toBe(false);
    }
  });

  it("review round 2: a clause ends at a comma, 'stop' must be the correction itself, and 'don't worry' never counts", () => {
    for (const text of [
      "add a page but do not change the API, it is frozen",
      "add a stop button but do not change the API",
      "stop, don't worry",
      "Stop - don't worry about it",
      "the stop sign component; don't touch the tests",
    ]) {
      expect(detectCorrectionSignal(text), text).toBe(false);
    }
    for (const text of ["stop doing that", "stop that", "stop it", "stop, do not delete anything"]) {
      expect(detectCorrectionSignal(text), text).toBe(true);
    }
  });
});

describe("ObservationStore — VS-M5 turn-level correction records", () => {
  it("records a correction of an earlier turn with its tools and lessons", () => {
    const store = new ObservationStore(file);
    const row = store.recordCorrection(
      { session: "s1", agent: "general", turn: 2, correctedTurn: 1, tools: ["shell"], lessonIds: ["L1"] },
      5_000,
    )!;
    expect(row.kind).toBe("correction");
    expect(row.correction).toBe(true);
    expect(row.turn).toBe(2);
    expect(row.correctedTurn).toBe(1);
    expect(row.correctedTools).toEqual(["shell"]);
    expect(row.correctedLessonIds).toEqual(["L1"]);
    const [back] = new ObservationStore(file).list();
    expect(back).toEqual(row);
  });

  it("records a correction of a turn that used no tool", () => {
    const store = new ObservationStore(file);
    const row = store.recordCorrection({ session: "s1", turn: 3, correctedTurn: 2, tools: [], lessonIds: [] })!;
    expect(row.kind).toBe("correction");
    expect(row.correctedTools).toEqual([]);
    expect(store.list()).toHaveLength(1);
  });

  it("a tool round records its turn and is never itself marked as a correction", () => {
    const store = new ObservationStore(file);
    const row = store.record({ session: "s1", tool: "read_file", outcome: "ok", args: {}, result: "", turn: 2 })!;
    expect(row.kind).toBe("tool");
    expect(row.turn).toBe(2);
    expect(row.correction).toBe(false);
  });

  it("an old observation line (no kind/turn) still parses as a tool row", () => {
    fs.writeFileSync(
      file,
      JSON.stringify({ id: "o", ts: 1, session: "s", tool: "shell", outcome: "ok", args: "", result: "", correction: true }) + "\n",
    );
    const [row] = new ObservationStore(file).list();
    expect(row!.kind).toBe("tool");
    expect(row!.correctedTools).toEqual([]);
  });
});
