/**
 * server/backlog/store.test.ts — the self-build backlog store: CRUD, the pick
 * order the self-build job relies on (per project, queued only, priority
 * high -> low, then oldest first, then id), validation, redaction on write,
 * persistence, and tolerance of a corrupt file.
 */
import { describe, it, expect, beforeEach, afterEach } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { BacklogStore } from "./store.js";

let dir: string;
let file: string;
let clock: number;
const mk = (extra: Partial<ConstructorParameters<typeof BacklogStore>[0]> = {}) =>
  new BacklogStore({ file, now: () => clock, log: () => undefined, ...extra });

beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), "vs-backlog-"));
  file = path.join(dir, "backlog.json");
  clock = 1_000;
});
afterEach(() => fs.rmSync(dir, { recursive: true, force: true }));

describe("BacklogStore", () => {
  it("creates with defaults (queued, manual, priority 50) and persists across instances", () => {
    const s = mk();
    const a = s.create({ projectId: "p", title: "First" });
    expect(a).toMatchObject({ projectId: "p", title: "First", status: "queued", source: "manual", priority: 50, description: "" });
    expect(mk().get(a.id)).toEqual(a);
  });

  it("picks the top QUEUED item for a project: priority desc, then oldest, then id", () => {
    const s = mk();
    const low = s.create({ projectId: "p", title: "low", priority: 10 });
    clock += 1;
    const highOld = s.create({ projectId: "p", title: "high old", priority: 90 });
    clock += 1;
    const highNew = s.create({ projectId: "p", title: "high new", priority: 90 });
    clock += 1;
    const otherProject = s.create({ projectId: "q", title: "other", priority: 100 });
    const started = s.create({ projectId: "p", title: "started", priority: 100 });
    s.update(started.id, { status: "started" });
    const dropped = s.create({ projectId: "p", title: "dropped", priority: 100 });
    s.update(dropped.id, { status: "dropped" });

    expect(s.nextQueued("p")?.id).toBe(highOld.id);
    s.update(highOld.id, { status: "started" });
    expect(s.nextQueued("p")?.id).toBe(highNew.id);
    s.update(highNew.id, { status: "done" });
    expect(s.nextQueued("p")?.id).toBe(low.id);
    s.update(low.id, { status: "started" });
    expect(s.nextQueued("p")).toBeUndefined();
    expect(s.nextQueued("q")?.id).toBe(otherProject.id);
  });

  it("list() shows queued items first, in pick order", () => {
    const s = mk();
    const a = s.create({ projectId: "p", title: "a", priority: 10 });
    clock += 1;
    const b = s.create({ projectId: "p", title: "b", priority: 80 });
    const c = s.create({ projectId: "p", title: "c", priority: 100 });
    s.update(c.id, { status: "started" });
    expect(s.list("p").map((i) => i.id)).toEqual([b.id, a.id, c.id]);
  });

  it("validates title, priority and status; unknown ids are undefined/false", () => {
    const s = mk();
    expect(() => s.create({ projectId: "p", title: "" })).toThrow();
    expect(() => s.create({ projectId: "p", title: "x", priority: 101 })).toThrow();
    expect(() => s.create({ projectId: "p", title: "x", priority: 1.5 })).toThrow();
    const a = s.create({ projectId: "p", title: "x" });
    expect(() => s.update(a.id, { status: "bogus" as never })).toThrow();
    expect(s.update("nope", { title: "y" })).toBeUndefined();
    expect(s.delete("nope")).toBe(false);
    expect(s.delete(a.id)).toBe(true);
    expect(s.list()).toEqual([]);
  });

  it("redacts literal secrets from title and description on write", () => {
    const s = mk({ secrets: ["sekrit-token-value"] });
    const a = s.create({ projectId: "p", title: "use sekrit-token-value", description: "key=sekrit-token-value" });
    expect(a.title).not.toContain("sekrit-token-value");
    expect(fs.readFileSync(file, "utf8")).not.toContain("sekrit-token-value");
  });

  it("moves a corrupt file aside instead of throwing or overwriting it silently", () => {
    fs.writeFileSync(file, "{not json");
    const s = mk();
    expect(s.list()).toEqual([]);
    s.create({ projectId: "p", title: "after" });
    expect(fs.readdirSync(dir).some((n) => n.startsWith("backlog.json.corrupt-"))).toBe(true);
  });

  it("deleteProject removes only that project's items", () => {
    const s = mk();
    s.create({ projectId: "p", title: "a" });
    s.create({ projectId: "q", title: "b" });
    expect(s.deleteProject("p")).toBe(1);
    expect(s.list().map((i) => i.projectId)).toEqual(["q"]);
  });
});
