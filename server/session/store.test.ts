import { describe, it, expect, beforeEach, afterEach } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { SessionStore, providerHistory } from "./store.js";

let dir: string;
let store: SessionStore;

beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), "vs-sess-"));
  store = new SessionStore(dir);
});
afterEach(() => {
  fs.rmSync(dir, { recursive: true, force: true });
});

describe("SessionStore", () => {
  it("creates, appends, and replays a session on load", () => {
    const meta = store.create({ title: "First" });
    store.append(meta.id, { role: "user", content: "hello" });
    store.append(meta.id, { role: "assistant", content: "hi there" });
    const rec = store.load(meta.id);
    expect(rec.meta.title).toBe("First");
    expect(rec.turns.map((t) => t.message.content)).toEqual(["hello", "hi there"]);
  });

  it("survives a restart (new store instance, same dir)", () => {
    const meta = store.create({ title: "Persist" });
    store.append(meta.id, { role: "user", content: "remember me" });
    const fresh = new SessionStore(dir);
    const rec = fresh.load(meta.id);
    expect(rec.turns[0]!.message.content).toBe("remember me");
  });

  it("rename and pin append new meta lines; last wins", () => {
    const meta = store.create({ title: "Old" });
    store.rename(meta.id, "New");
    store.pin(meta.id, true);
    const rec = store.load(meta.id);
    expect(rec.meta.title).toBe("New");
    expect(rec.meta.pinned).toBe(true);
  });

  it("lists sessions pinned-first then newest-updated-first", () => {
    const a = store.create({ title: "A" });
    const b = store.create({ title: "B" });
    store.append(b.id, { role: "user", content: "x" }); // b is newer
    store.pin(a.id, true); // a pinned
    const list = store.list();
    expect(list[0]!.id).toBe(a.id); // pinned first
    expect(list.map((m) => m.title)).toContain("B");
  });

  it("fork copies turns into a new id", () => {
    const src = store.create({ title: "Src" });
    store.append(src.id, { role: "user", content: "one" });
    const forked = store.fork(src.id);
    expect(forked.id).not.toBe(src.id);
    expect(forked.title).toContain("(fork)");
    const rec = store.load(forked.id);
    expect(rec.turns[0]!.message.content).toBe("one");
  });

  it("S1 A1: setRunSettings stores provider/model/agent; last write wins, omitted fields kept", () => {
    const meta = store.create({ title: "Run", provider: "alpha", model: "m1", agent: "general" });
    store.setRunSettings(meta.id, { provider: "beta", model: "m2" });
    store.setRunSettings(meta.id, { agent: "reviewer" });
    const rec = new SessionStore(dir).load(meta.id);
    expect(rec.meta).toMatchObject({ provider: "beta", model: "m2", agent: "reviewer", title: "Run" });
  });

  it("S1 A1: fork keeps the session's provider/model/agent", () => {
    const src = store.create({ title: "Src", provider: "beta", model: "m2", agent: "coder" });
    const forked = store.fork(src.id);
    expect(store.load(forked.id).meta).toMatchObject({ provider: "beta", model: "m2", agent: "coder" });
  });

  it("S1 A2: appendError persists a role 'error' turn; providerHistory leaves it out", () => {
    const meta = store.create({ title: "Err" });
    store.append(meta.id, { role: "user", content: "hi" });
    store.appendError(meta.id, "provider exploded");
    store.append(meta.id, { role: "user", content: "again" });
    const rec = new SessionStore(dir).load(meta.id);
    expect(rec.turns.map((t) => t.message.role)).toEqual(["user", "error", "user"]);
    expect(rec.turns[1]!.message.content).toBe("provider exploded");
    expect(providerHistory(rec.turns).map((m) => m.content)).toEqual(["hi", "again"]);
    // A fork carries the saved error with it (it is part of the transcript).
    const forked = store.fork(meta.id);
    expect(store.load(forked.id).turns.map((t) => t.message.role)).toEqual(["user", "error", "user"]);
  });

  it("delete removes the session", () => {
    const meta = store.create({ title: "Doomed" });
    store.delete(meta.id);
    expect(() => store.load(meta.id)).toThrow(/not found/);
  });
});
