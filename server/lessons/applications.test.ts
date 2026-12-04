/**
 * server/lessons/applications.test.ts — the lesson-application log (item 6).
 *
 * One line per (lesson, application): which lesson was re-injected, in which
 * session, and when. It mirrors the observations store's durability contract —
 * append-only JSONL, size-capped with ONE rotated generation, non-throwing
 * record(), and a torn final line tolerated on read — so logging an application
 * can never break a chat turn.
 */
import { describe, it, expect, beforeEach, afterEach } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { LessonApplicationStore } from "./applications.js";

let dir: string;
let file: string;

beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), "vs-lesson-apps-"));
  file = path.join(dir, "lesson-applications.jsonl");
});
afterEach(() => {
  fs.rmSync(dir, { recursive: true, force: true });
});

describe("LessonApplicationStore", () => {
  it("records an application and lists it newest-first", () => {
    const store = new LessonApplicationStore(file);
    store.record({ lessonId: "L1", session: "s1" }, 1000);
    store.record({ lessonId: "L2", session: "s1" }, 2000);
    const all = store.list();
    expect(all.map((a) => a.lessonId)).toEqual(["L2", "L1"]);
    expect(all[0]!.session).toBe("s1");
    expect(all[0]!.ts).toBe(2000);
    // Persisted: a fresh instance reads the same lines back.
    expect(new LessonApplicationStore(file).list()).toHaveLength(2);
  });

  it("never throws and returns undefined when the target is unwritable", () => {
    // Point the store at a path whose parent is a FILE, so mkdir/append fails.
    const asFile = path.join(dir, "blocker");
    fs.writeFileSync(asFile, "x");
    const store = new LessonApplicationStore(path.join(asFile, "nope.jsonl"), { log: () => undefined });
    expect(store.record({ lessonId: "L1", session: "s1" })).toBeUndefined();
    expect(store.list()).toEqual([]);
  });

  it("rotates to a single older generation at the size cap", () => {
    const store = new LessonApplicationStore(file, { maxBytes: 200, log: () => undefined });
    for (let i = 0; i < 20; i++) store.record({ lessonId: `L${i}`, session: "s1" }, 1000 + i);
    // Exactly ONE older generation is kept (older records fall off), like the
    // observations store — so the newest record is retrievable but not all 20.
    expect(fs.existsSync(`${file}.1`)).toBe(true);
    const all = store.list(1000);
    expect(all.length).toBeGreaterThan(0);
    expect(all.length).toBeLessThan(20);
    expect(all.some((a) => a.lessonId === "L19")).toBe(true);
  });

  it("tolerates a torn final JSONL line", () => {
    const store = new LessonApplicationStore(file);
    store.record({ lessonId: "L1", session: "s1" }, 1000);
    fs.appendFileSync(file, '{ "lessonId": "torn", ', "utf8");
    const all = store.list();
    expect(all).toHaveLength(1);
    expect(all[0]!.lessonId).toBe("L1");
  });

  it("clears every generation", () => {
    const store = new LessonApplicationStore(file, { maxBytes: 200, log: () => undefined });
    for (let i = 0; i < 20; i++) store.record({ lessonId: `L${i}`, session: "s1" }, 1000 + i);
    expect(store.clear()).toBe(true);
    expect(store.list()).toEqual([]);
  });
});
