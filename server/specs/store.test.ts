/**
 * server/specs/store.test.ts — specs.json: create/list/get/update/delete,
 * unique names per project, redaction on write, atomic write, corrupt file
 * moved aside.
 */
import { describe, it, expect, beforeEach, afterEach } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { SpecStore } from "./store.js";

let dir: string;
let file: string;
let clock: number;
let logs: string[];
const mk = (secrets: string[] = []) => new SpecStore({ file, secrets, now: () => clock++, log: (m) => logs.push(m) });

beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), "vs-specs-store-"));
  file = path.join(dir, "specs.json");
  clock = 1000;
  logs = [];
});
afterEach(() => fs.rmSync(dir, { recursive: true, force: true }));

describe("SpecStore", () => {
  it("starts empty when the file is absent", () => {
    expect(mk().list()).toEqual([]);
    expect(fs.existsSync(file)).toBe(false);
  });

  it("creates a spec with defaults and reads it back from disk", () => {
    const s = mk().create({ projectId: "p1", name: "add-login", title: "  Add login  ", idea: "users sign in" });
    expect(s).toMatchObject({ projectId: "p1", name: "add-login", title: "Add login", type: "feature", phase: "requirements", idea: "users sign in" });
    expect(s.approved).toEqual({ requirements: false, design: false, tasks: false });
    const again = mk().get(s.id);
    expect(again).toEqual(s);
    expect(JSON.parse(fs.readFileSync(file, "utf8")).specs).toHaveLength(1);
  });

  it("lists newest first and filters by project", () => {
    const st = mk();
    const a = st.create({ projectId: "p1", name: "a", title: "A" });
    const b = st.create({ projectId: "p2", name: "b", title: "B" });
    const c = st.create({ projectId: "p1", name: "c", title: "C" });
    expect(st.list().map((s) => s.id)).toEqual([c.id, b.id, a.id]);
    expect(st.list("p1").map((s) => s.id)).toEqual([c.id, a.id]);
    expect([...st.namesIn("p1")].sort()).toEqual(["a", "c"]);
  });

  it("refuses a duplicate name in the same project but allows it in another", () => {
    const st = mk();
    st.create({ projectId: "p1", name: "same", title: "x" });
    expect(() => st.create({ projectId: "p1", name: "same", title: "y" })).toThrow(/already exists/);
    expect(st.create({ projectId: "p2", name: "same", title: "z" }).name).toBe("same");
  });

  it("rejects a name that does not match SPEC_NAME_RE", () => {
    expect(() => mk().create({ projectId: "p1", name: "../escape", title: "x" })).toThrow();
    expect(() => mk().create({ projectId: "p1", name: "Upper", title: "x" })).toThrow();
  });

  it("merges approval per doc and bumps updatedAt", () => {
    const st = mk();
    const s = st.create({ projectId: "p1", name: "a", title: "A" });
    const u = st.update(s.id, { approved: { requirements: true } })!;
    expect(u.approved).toEqual({ requirements: true, design: false, tasks: false });
    const v = st.update(s.id, { approved: { tasks: true }, phase: "design", buildId: "b1" })!;
    expect(v.approved).toEqual({ requirements: true, design: false, tasks: true });
    expect(v.phase).toBe("design");
    expect(v.buildId).toBe("b1");
    expect(v.updatedAt).toBeGreaterThan(s.updatedAt);
    expect(st.update("nope", { phase: "ready" })).toBeUndefined();
  });

  it("deletes a record", () => {
    const st = mk();
    const s = st.create({ projectId: "p1", name: "a", title: "A" });
    expect(st.delete(s.id)).toBe(true);
    expect(st.delete(s.id)).toBe(false);
    expect(st.list()).toEqual([]);
  });

  it("redacts literal secrets from title and idea on write", () => {
    const secret = "sk-test-" + "z".repeat(24);
    const s = mk([secret]).create({ projectId: "p1", name: "a", title: `T ${secret}`, idea: `key ${secret}` });
    expect(s.title).not.toContain(secret);
    expect(s.idea).not.toContain(secret);
    expect(fs.readFileSync(file, "utf8")).not.toContain(secret);
  });

  it("moves a corrupt file aside instead of writing over it", () => {
    fs.writeFileSync(file, "{ not json");
    const st = mk();
    expect(st.list()).toEqual([]);
    const aside = fs.readdirSync(dir).filter((n) => n.startsWith("specs.json.corrupt-"));
    expect(aside).toHaveLength(1);
    expect(fs.readFileSync(path.join(dir, aside[0]!), "utf8")).toBe("{ not json");
    expect(logs.some((l) => l.includes("moved aside"))).toBe(true);
  });

  it("leaves no temp files behind after writes", () => {
    const st = mk();
    st.create({ projectId: "p1", name: "a", title: "A" });
    st.create({ projectId: "p1", name: "b", title: "B" });
    expect(fs.readdirSync(dir).filter((n) => n.endsWith(".tmp"))).toEqual([]);
  });
});
