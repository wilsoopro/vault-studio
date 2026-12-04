/**
 * server/automations/store.test.ts — AutomationStore durability (review round 2).
 *
 *  - Fix 9: a corrupt automations.json is moved aside to
 *    `automations.json.corrupt-<timestamp>` (and logged) BEFORE anything can be
 *    written over it, so the operator's jobs survive for manual recovery.
 *  - Fix 6: runs left "running" by a previous process are marked as errors.
 */
import { describe, it, expect, beforeEach, afterEach } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { AutomationStore } from "./store.js";
import { AutomationJobSchema } from "../../shared/types.js";

let dir: string;
let file: string;

beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), "vs-astore-"));
  file = path.join(dir, "automations.json");
});

afterEach(() => {
  fs.rmSync(dir, { recursive: true, force: true });
});

const corruptCopies = (): string[] => fs.readdirSync(dir).filter((n) => n.startsWith("automations.json.corrupt-"));

describe("AutomationStore — corrupt file (fix 9)", () => {
  it("moves a corrupt file aside before the first write can overwrite it", () => {
    const garbage = '{ "jobs": [ { "id": "precious", '; // truncated JSON
    fs.writeFileSync(file, garbage);
    const logs: string[] = [];
    const store = new AutomationStore(file, { log: (m) => logs.push(m) });

    // The corrupt original is preserved byte-for-byte under a timestamped name.
    const copies = corruptCopies();
    expect(copies).toHaveLength(1);
    expect(copies[0]).toMatch(/^automations\.json\.corrupt-\d{4}-\d{2}-\d{2}T[\d-]+Z$/);
    expect(fs.readFileSync(path.join(dir, copies[0]!), "utf8")).toBe(garbage);
    expect(logs.join("\n")).toMatch(/corrupt/i);

    // The store starts empty, and a write produces a fresh valid file without
    // touching the preserved copy.
    expect(store.listJobs()).toEqual([]);
    const now = Date.now();
    store.putJob(
      AutomationJobSchema.parse({
        id: "j1",
        name: "J",
        schedule: { kind: "every", minutes: 5 },
        createdAt: now,
        updatedAt: now,
      }),
    );
    expect(JSON.parse(fs.readFileSync(file, "utf8")).jobs).toHaveLength(1);
    expect(fs.readFileSync(path.join(dir, copies[0]!), "utf8")).toBe(garbage);
  });

  it("moves aside a file that is valid JSON but fails the schema", () => {
    fs.writeFileSync(file, JSON.stringify({ jobs: [{ id: 1 }] }));
    new AutomationStore(file, { log: () => undefined });
    expect(corruptCopies()).toHaveLength(1);
  });

  it("leaves a healthy file in place (no corrupt copy)", () => {
    fs.writeFileSync(file, JSON.stringify({ version: 1, jobs: [] }));
    new AutomationStore(file, { log: () => undefined });
    expect(corruptCopies()).toHaveLength(0);
    expect(fs.existsSync(file)).toBe(true);
  });
});

describe("AutomationStore — interrupted runs (fix 6)", () => {
  it("marks runs left 'running' as error 'interrupted by restart' and leaves finished runs alone", () => {
    const store = new AutomationStore(file);
    store.addRun({ id: "r1", ownerKind: "job", ownerId: "j", trigger: "schedule", status: "running", startedAt: 1 });
    store.addRun({ id: "r2", ownerKind: "job", ownerId: "j", trigger: "manual", status: "ok", startedAt: 2, endedAt: 3 });

    // A new process reading the same file.
    const reopened = new AutomationStore(file);
    expect(reopened.markInterruptedRuns("interrupted by restart", 99)).toBe(1);
    const runs = reopened.listRuns("job", "j");
    const r1 = runs.find((r) => r.id === "r1")!;
    expect(r1.status).toBe("error");
    expect(r1.error).toBe("interrupted by restart");
    expect(r1.endedAt).toBe(99);
    expect(runs.find((r) => r.id === "r2")!.status).toBe("ok");
    // Persisted, not just in memory.
    expect(new AutomationStore(file).listRuns("job", "j").find((r) => r.id === "r1")!.status).toBe("error");
  });
});
