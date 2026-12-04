/**
 * server/evolve/cluster.test.ts — the DETERMINISTIC clusterer.
 *
 * These pin the two invariants that make an unattended evolve safe to run: the
 * same inputs always produce the same proposals (same ids, same order,
 * regardless of row order), and a cluster is only proposed when it clears the
 * minimum size — and never when a live lesson already covers it.
 *
 * Probe secrets are assembled from parts so this source carries no forbidden
 * literal (the repo-wide leak-scan reads test files too).
 */
import { describe, it, expect } from "vitest";
import { ObservationSchema, LessonSchema, type Lesson, type Observation } from "../../shared/types.js";
import { clusterObservations } from "./cluster.js";

const AWS_KEY = "AKIA" + "ABCDEFGHIJKLMNOP";

let seq = 0;
function obs(tool: string, outcome: Observation["outcome"], over: Partial<Observation> = {}): Observation {
  seq++;
  return ObservationSchema.parse({ id: `o${seq}`, ts: 1_000 + seq, tool, outcome, ...over });
}

/** VS-M5: a turn-level correction row naming the corrected turn's tools. */
function correctionOf(tools: string[], over: Partial<Observation> = {}): Observation {
  return obs("(correction)", "ok", { kind: "correction", correction: true, correctedTools: tools, ...over });
}

function lesson(trigger: string): Lesson {
  return LessonSchema.parse({
    id: `l-${trigger}`,
    trigger,
    action: "x",
    confidence: 0.5,
    createdAt: 1,
    updatedAt: 1,
  });
}

const NOW = 10_000;

describe("clusterObservations", () => {
  it("proposes a negative lesson once trouble reaches the minimum (and not before)", () => {
    const twoTroubles = [obs("shell", "err"), obs("shell", "err")];
    expect(clusterObservations({ observations: twoTroubles, existingLessons: [], now: NOW })).toHaveLength(0);

    const threeTroubles = [
      obs("shell", "err"),
      obs("shell", "denied"),
      obs("shell", "ok", { turn: 1 }),
      correctionOf(["shell"]),
    ];
    const out = clusterObservations({ observations: threeTroubles, existingLessons: [], now: NOW });
    expect(out).toHaveLength(1);
    const p = out[0]!;
    expect(p.kind).toBe("lesson");
    expect(p.negative).toBe(true);
    expect(p.trigger).toBe("when the shell tool is used");
    expect(p.clusterKey).toBe("lesson:trouble:shell");
    expect(p.evidence.correctionCount).toBe(1);
  });

  it("VS-M5: a correction counts against the CORRECTED turn's tools, never the correcting turn's", () => {
    // Turn 1 used shell; the user corrected it, and turn 2 fixed it with read_file.
    const rows = [
      obs("shell", "ok", { turn: 1 }),
      correctionOf(["shell"], { turn: 2, correctedTurn: 1 }),
      obs("read_file", "ok", { turn: 2 }),
      correctionOf(["shell"], { turn: 3, correctedTurn: 2 }),
      correctionOf(["shell"], { turn: 4, correctedTurn: 3 }),
    ];
    const out = clusterObservations({ observations: rows, existingLessons: [], now: NOW });
    expect(out.map((p) => p.clusterKey)).toEqual(["lesson:trouble:shell"]);
    expect(out[0]!.evidence.correctionCount).toBe(3);
    // The correction rows are not a tool of their own.
    expect(JSON.stringify(out)).not.toContain("(correction)");
  });

  it("VS-M5: a legacy tool row flagged correction is not counted (it was mis-attributed)", () => {
    const rows = [obs("read_file", "ok", { correction: true }), obs("read_file", "ok", { correction: true }), obs("read_file", "ok", { correction: true })];
    const out = clusterObservations({ observations: rows, existingLessons: [], now: NOW });
    expect(out.some((p) => p.kind === "lesson")).toBe(false);
  });

  it("VS-M5: a correction of a turn that used no tool blames no tool", () => {
    const rows = [correctionOf([]), correctionOf([]), correctionOf([])];
    expect(clusterObservations({ observations: rows, existingLessons: [], now: NOW })).toEqual([]);
  });

  it("is deterministic: same ids and order regardless of input order", () => {
    const rows = [obs("shell", "err"), obs("shell", "err"), obs("shell", "err"), obs("fs_read", "ok"), obs("fs_read", "ok"), obs("fs_read", "ok"), obs("fs_read", "ok"), obs("fs_read", "ok")];
    const a = clusterObservations({ observations: rows, existingLessons: [], now: NOW });
    const b = clusterObservations({ observations: rows.slice().reverse(), existingLessons: [], now: NOW });
    expect(JSON.stringify(a)).toBe(JSON.stringify(b));
    // Two clusters (one trouble lesson, one skill), sorted by clusterKey.
    expect(a.map((p) => p.clusterKey)).toEqual(["lesson:trouble:shell", "skill:playbook:fs_read"]);
    expect(a[0]!.id).toBe(b[0]!.id);
  });

  it("proposes a skill for a tool used cleanly at least minSkill times", () => {
    const rows = Array.from({ length: 5 }, () => obs("fs_read", "ok"));
    const out = clusterObservations({ observations: rows, existingLessons: [], now: NOW });
    expect(out).toHaveLength(1);
    expect(out[0]!.kind).toBe("skill");
    expect(out[0]!.skillName).toBe("fs_read-playbook");
    expect(out[0]!.clusterKey).toBe("skill:playbook:fs_read");
  });

  it("VS-M6 AT: a generated skill body carries no tool-result or argument text, only names and counts", () => {
    const rows = Array.from({ length: 5 }, (_, i) =>
      obs("fs_read", "ok", { session: `s${i % 2}`, args: `{"path":"/srv/private-${i}.txt"}`, result: `SEEDED_RESULT_${i} contents` }),
    );
    const out = clusterObservations({ observations: rows, existingLessons: [], now: NOW });
    const body = out[0]!.body;
    expect(body).not.toMatch(/SEEDED_RESULT|contents|private-|\/srv/);
    expect(body).toContain("fs_read");
    expect(body).toContain("5 successful");
    expect(body).toContain("2 session(s)");
  });

  it("does not propose a skill when the tool also had trouble", () => {
    const rows = [...Array.from({ length: 5 }, () => obs("fs_read", "ok")), obs("fs_read", "err")];
    // 5 ok but 1 err: trouble !== 0 so no skill, and trouble (1) < min so no lesson.
    expect(clusterObservations({ observations: rows, existingLessons: [], now: NOW })).toHaveLength(0);
  });

  it("de-dups a trouble lesson against an existing live lesson with the same trigger", () => {
    const rows = [obs("shell", "err"), obs("shell", "err"), obs("shell", "err")];
    const existing = [lesson("when the shell tool is used")];
    expect(clusterObservations({ observations: rows, existingLessons: existing, now: NOW })).toHaveLength(0);
  });

  it("redacts secrets that appear in a sample before they reach a proposal", () => {
    const rows = [
      obs("shell", "err", { result: `boom ${AWS_KEY}` }),
      obs("shell", "err"),
      obs("shell", "err"),
    ];
    const out = clusterObservations({ observations: rows, existingLessons: [], now: NOW });
    expect(JSON.stringify(out)).not.toContain(AWS_KEY);
  });

  it("VS-M2: redacts a sample BEFORE cutting it, so no secret fragment survives the cut", () => {
    // "err: " (5) + 147 pad = 152, so the 160-char cut lands 8 chars into the key.
    const rows = [
      obs("shell", "err", { result: "x".repeat(146) + " " + AWS_KEY }),
      obs("shell", "err"),
      obs("shell", "err"),
    ];
    const out = clusterObservations({ observations: rows, existingLessons: [], now: NOW });
    expect(JSON.stringify(out)).not.toContain("AKIAABCD");
  });
});
