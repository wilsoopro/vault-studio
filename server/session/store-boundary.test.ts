import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { SessionStore } from "./store.js";

let root: string;
let dir: string;
let store: SessionStore;
beforeEach(() => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), "vs-session-boundary-"));
  dir = path.join(root, "sessions");
  store = new SessionStore(dir);
});
afterEach(() => {
  vi.restoreAllMocks();
  fs.rmSync(root, { recursive: true, force: true });
});

const invalidIds = ["../outside", "..\\outside", "/outside", "C:\\outside", "a/b", "a\\b", "%2e%2e%2foutside", "a:b", "a.", "a ", "", ".", "..", "NUL", "con", "COM" + "1", "LPT" + "9", "x".repeat(129)];
describe("session store boundary", () => {
  it.each(invalidIds)("refuses unsafe id %j before writing", (id) => {
    vi.spyOn(fs, "appendFileSync").mockImplementation(() => { throw new Error("unexpected filesystem write"); });
    expect(() => store.create({ id })).toThrow(/invalid session id/i);
    expect(fs.existsSync(dir)).toBe(false);
  });

  it("all store operations reject traversal without touching the adjacent file", () => {
    fs.mkdirSync(dir);
    const outside = path.join(root, "outside.jsonl");
    const meta = { id: "../outside", title: "Protected", createdAt: 1, updatedAt: 1, pinned: false };
    const raw = JSON.stringify({ t: "meta", meta }) + "\n";
    fs.writeFileSync(outside, raw);
    const operations = [
      () => store.load("../outside"),
      () => store.append("../outside", { role: "user" as const, content: "x" }),
      () => store.appendError("../outside", "x"),
      () => store.rename("../outside", "x"),
      () => store.pin("../outside", true),
      () => store.setFolder("../outside", "x"),
      () => store.setRunSettings("../outside", { model: "x" }),
      () => store.fork("../outside"),
      () => store.delete("../outside"),
    ];
    for (const operation of operations) {
      expect(operation).toThrow(/invalid session id/i);
      expect(fs.readFileSync(outside, "utf8")).toBe(raw);
    }
  });

  it.each(["legacy-1", "brief_2026", "s", "A9", "x".repeat(128)])("preserves supported historical id %s", (id) => {
    store.create({ id, title: "Saved" });
    expect(store.load(id).meta.title).toBe("Saved");
  });

  it("rejects a hard-linked session before reading, writing or deleting", () => {
    store.create({ id: "safe" });
    const outside = path.join(root, "outside.jsonl");
    fs.linkSync(path.join(dir, "safe.jsonl"), outside);
    const raw = fs.readFileSync(outside, "utf8");
    expect(() => store.load("safe")).toThrow(/regular unlinked file/i);
    expect(() => store.append("safe", { role: "user", content: "x" })).toThrow(/regular unlinked file/i);
    expect(() => store.delete("safe")).toThrow(/regular unlinked file/i);
    expect(fs.readFileSync(outside, "utf8")).toBe(raw);
  });

  it("rejects metadata whose ID differs from its file", () => {
    store.create({ id: "safe" });
    const file = path.join(dir, "safe.jsonl");
    const raw = fs.readFileSync(file, "utf8").replace('"id":"safe"', '"id":"other"');
    fs.writeFileSync(file, raw);
    expect(() => store.load("safe")).toThrow(/session metadata id mismatch/i);
  });
});

describe("torn session tail", () => {
  function seed(tail: string): { file: string; raw: string } {
    store.create({ id: "recovery" });
    store.append("recovery", { role: "user", content: "intact" });
    const file = path.join(dir, "recovery.jsonl");
    fs.appendFileSync(file, tail);
    return { file, raw: fs.readFileSync(file, "utf8") };
  }

  it("loads intact turns and lists a torn-tail session without changing evidence", () => {
    const { file, raw } = seed('{"t":"turn","turn":');
    expect(store.load("recovery").turns.map((t) => t.message.content)).toEqual(["intact"]);
    expect(store.list().map((m) => m.id)).toEqual(["recovery"]);
    expect(fs.readFileSync(file, "utf8")).toBe(raw);
  });

  it("archives the exact damaged bytes before continuing", () => {
    const { file, raw } = seed('{"t":"turn","turn":');
    store.append("recovery", { role: "assistant", content: "continued" });
    expect(store.load("recovery").turns.map((t) => t.message.content)).toEqual(["intact", "continued"]);
    const archives = fs.readdirSync(dir).filter((name) => name.endsWith(".corrupt"));
    expect(archives).toHaveLength(1);
    expect(fs.readFileSync(path.join(dir, archives[0]!), "utf8")).toBe(raw);
    expect(fs.readFileSync(file, "utf8")).not.toBe(raw);
  });

  it("keeps complete final records even without a newline when appending", () => {
    const { file } = seed("");
    fs.writeFileSync(file, fs.readFileSync(file, "utf8").trimEnd());
    store.rename("recovery", "Continued");
    expect(store.load("recovery").turns).toHaveLength(1);
    expect(store.load("recovery").meta.title).toBe("Continued");
  });

  it("never skips corruption in a terminated record", () => {
    const { file, raw } = seed("{not json}\n");
    expect(() => store.load("recovery")).toThrow();
    expect(() => store.append("recovery", { role: "user", content: "x" })).toThrow();
    expect(fs.readFileSync(file, "utf8")).toBe(raw);
  });

  it("never treats a structurally invalid complete record as a torn write", () => {
    const { raw, file } = seed('{"t":"unexpected"}');
    expect(() => store.load("recovery")).toThrow();
    expect(fs.readFileSync(file, "utf8")).toBe(raw);
  });

  it("retention leaves recoverable damaged sessions for review", () => {
    const { file } = seed('{"t":');
    fs.utimesSync(file, 0, 0);
    expect(store.pruneOlderThan(1, Date.now() + 7 * 86400000)).toEqual([]);
    expect(fs.existsSync(file)).toBe(true);
  });
});
