/**
 * server/builds/store.test.ts — the build store: the state-transition TABLE
 * (every from/to pair, so a stray edge cannot be added silently), id/path
 * safety, persistence, redacted timeline, the pending-review count and corrupt
 * file quarantine.
 */
import { describe, it, expect, beforeEach, afterEach } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { BuildStatusSchema, type BuildStatus } from "../../shared/types.js";
import { BuildStore, BUILD_TRANSITIONS, canTransition, IllegalTransitionError, isValidBuildId } from "./store.js";

const ALL = BuildStatusSchema.options;

/** The expected legal edges, written out independently of the implementation. */
const EXPECTED: Record<BuildStatus, BuildStatus[]> = {
  queued: ["planning", "failed", "cancelled"],
  planning: ["building", "failed", "cancelled"],
  building: ["verifying", "failed", "cancelled"],
  verifying: ["reviewing", "failed", "cancelled"],
  reviewing: ["ready", "failed", "cancelled"],
  ready: ["accepted", "rejected"],
  accepted: [],
  rejected: [],
  failed: [],
  cancelled: [],
};

let dir: string;
let store: BuildStore;
const TOKEN = "f".repeat(64);

beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), "vs-build-store-"));
  store = new BuildStore({ dir, secrets: [TOKEN] });
});
afterEach(() => fs.rmSync(dir, { recursive: true, force: true }));

function newBuild() {
  return store.create({ projectId: "p", title: "t", description: "d", engine: "fake", baseBranch: "main" });
}

describe("state table", () => {
  it("allows exactly the expected edges and nothing else", () => {
    for (const from of ALL) {
      for (const to of ALL) {
        expect(canTransition(from, to), `${from} -> ${to}`).toBe(EXPECTED[from].includes(to));
      }
      expect([...BUILD_TRANSITIONS[from]].sort()).toEqual([...EXPECTED[from]].sort());
    }
  });

  it("walks the happy path and refuses a skipped step", () => {
    const b = newBuild();
    expect(b.status).toBe("queued");
    expect(() => store.transition(b.id, "ready")).toThrow(IllegalTransitionError);
    for (const s of ["planning", "building", "verifying", "reviewing", "ready", "accepted"] as const) {
      expect(store.transition(b.id, s).status).toBe(s);
    }
    // Terminal: nothing leaves accepted.
    expect(() => store.transition(b.id, "rejected")).toThrow(IllegalTransitionError);
    // Every state change is on the timeline.
    const states = store.timeline(b.id).filter((e) => e.kind === "state").map((e) => e.message);
    expect(states).toEqual([
      "queued",
      "queued -> planning",
      "planning -> building",
      "building -> verifying",
      "verifying -> reviewing",
      "reviewing -> ready",
      "ready -> accepted",
    ]);
  });

  it("a same-state transition is an idempotent no-op", () => {
    const b = newBuild();
    expect(store.transition(b.id, "queued").status).toBe("queued");
  });
});

describe("records", () => {
  it("assigns a path-safe id and a vs-build/<id> branch, and persists across instances", () => {
    const b = newBuild();
    expect(isValidBuildId(b.id)).toBe(true);
    expect(b.branch).toBe(`vs-build/${b.id}`);
    const again = new BuildStore({ dir });
    expect(again.get(b.id)?.title).toBe("t");
    expect(again.list().map((x) => x.id)).toEqual([b.id]);
  });

  it("rejects traversal-shaped ids instead of touching the filesystem", () => {
    expect(isValidBuildId("../etc")).toBe(false);
    expect(store.get("../../x")).toBeUndefined();
    expect(() => store.transition("../x", "failed")).toThrow(/not found/);
  });

  it("redacts secrets in timeline events and errors", () => {
    const b = newBuild();
    const akia = "AKIA" + "ABCDEFGHIJKLMNOP";
    store.appendEvent(b.id, { kind: "note", message: `token ${TOKEN} key ${akia}`, data: { apiKey: "sk-live", n: 1 } });
    const ev = store.timeline(b.id).at(-1)!;
    expect(ev.message).not.toContain(TOKEN);
    expect(ev.message).not.toContain(akia);
    expect(ev.data).toEqual({ apiKey: "[redacted]", n: 1 });
    const failed = store.transition(b.id, "failed", { error: `boom ${TOKEN}` });
    expect(failed.error).toBe("boom [redacted]");
  });

  it("counts queued + running + ready as pending review", () => {
    const a = newBuild();
    const b = newBuild();
    const c = newBuild();
    newBuild();
    store.transition(b.id, "planning");
    for (const s of ["planning", "building", "verifying", "reviewing", "ready"] as const) store.transition(c.id, s);
    store.transition(a.id, "cancelled");
    // b (planning) + c (ready) + the 4th (queued); a is cancelled.
    expect(store.pendingReviewCount()).toBe(3);
  });

  it("quarantines a corrupt build.json rather than crashing list()", () => {
    const b = newBuild();
    fs.writeFileSync(path.join(dir, b.id, "build.json"), "{not json");
    const fresh = new BuildStore({ dir, log: () => {} });
    expect(fresh.list()).toEqual([]);
    expect(fs.readdirSync(path.join(dir, b.id)).some((f) => f.startsWith("build.json.corrupt-"))).toBe(true);
  });
});

describe("projects", () => {
  it("upserts, lists and deletes projects", () => {
    store.saveProject({
      id: "demo",
      name: "Demo",
      repoPath: "/tmp/demo",
      baseBranch: "main",
      verify: ["npm", "test"],
      verifyTimeoutSec: 600,
      allowedPaths: ["."],
      envPassthrough: [],
    });
    expect(store.getProject("demo")?.verify).toEqual(["npm", "test"]);
    expect(new BuildStore({ dir }).listProjects()).toHaveLength(1);
    expect(store.deleteProject("demo")).toBe(true);
    expect(store.listProjects()).toEqual([]);
  });
});
