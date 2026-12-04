/**
 * server/evolve/store.test.ts — the evolve store: config + scheduler state +
 * the staging area for proposals, with atomic writes, corrupt-quarantine,
 * on-disk redaction and filesystem-safe ids.
 *
 * Probe secrets are assembled from parts so this source carries no forbidden
 * literal (the repo-wide leak-scan reads test files too).
 */
import { describe, it, expect, beforeEach, afterEach } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { EvolveProposalSchema, type EvolveProposal } from "../../shared/types.js";
import { EvolveStore, EVOLVE_JOB_ID } from "./store.js";

const AWS_KEY = "AKIA" + "ABCDEFGHIJKLMNOP";

let dir: string;
let file: string;
let stagingDir: string;

beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), "vs-evolve-store-"));
  file = path.join(dir, "evolve.json");
  stagingDir = path.join(dir, "evolve-staging");
});

afterEach(() => {
  fs.rmSync(dir, { recursive: true, force: true });
});

function makeStore(secrets?: string[]): EvolveStore {
  return new EvolveStore({ file, stagingDir, log: () => undefined, ...(secrets ? { secrets } : {}) });
}

function proposal(over: Partial<EvolveProposal> = {}): EvolveProposal {
  return EvolveProposalSchema.parse({
    id: "abc123",
    kind: "lesson",
    clusterKey: "lesson:trouble:shell",
    trigger: "when the shell tool is used",
    action: "review usage",
    createdAt: 1,
    ...over,
  });
}

describe("EvolveStore", () => {
  it("defaults to a disabled, daily job and persists config changes", () => {
    const store = makeStore();
    const cfg = store.getConfig();
    expect(cfg.enabled).toBe(false);
    expect(cfg.schedule).toEqual({ kind: "every", minutes: 1440 });

    store.setConfig({ enabled: true, schedule: { kind: "every", minutes: 60 } });
    // A fresh store reads the persisted change back.
    const reloaded = makeStore();
    expect(reloaded.getConfig().enabled).toBe(true);
    expect(reloaded.getConfig().schedule).toEqual({ kind: "every", minutes: 60 });
  });

  it("exposes the one job to the scheduler, mirroring enabled/schedule", () => {
    const store = makeStore();
    expect(store.listJobs()).toHaveLength(1);
    expect(store.listJobs()[0]!.enabled).toBe(false);
    store.setConfig({ enabled: true });
    expect(store.listJobs()[0]!.enabled).toBe(true);
    expect(store.listJobs()[0]!.id).toBe(EVOLVE_JOB_ID);
  });

  it("keeps the scheduler's next-fire bookkeeping", () => {
    const store = makeStore();
    expect(store.getNextRun(EVOLVE_JOB_ID)).toBeUndefined();
    store.setNextRun(EVOLVE_JOB_ID, 5_000);
    expect(makeStore().getNextRun(EVOLVE_JOB_ID)).toBe(5_000);
    store.clearNextRun(EVOLVE_JOB_ID);
    expect(makeStore().getNextRun(EVOLVE_JOB_ID)).toBeUndefined();
  });

  it("stages, lists, reads and deletes proposals", () => {
    const store = makeStore();
    expect(store.listProposals()).toEqual([]);
    store.putProposal(proposal());
    store.putProposal(proposal({ id: "def456", clusterKey: "skill:playbook:fs_read", kind: "skill", createdAt: 2 }));
    expect(store.listProposals().map((p) => p.id)).toEqual(["abc123", "def456"]);
    expect(store.getProposal("abc123")?.clusterKey).toBe("lesson:trouble:shell");
    expect(store.deleteProposal("abc123")).toBe(true);
    expect(store.getProposal("abc123")).toBeUndefined();
    expect(store.listProposals().map((p) => p.id)).toEqual(["def456"]);
  });

  it("redacts secrets in a proposal before it reaches the staging file", () => {
    const store = makeStore();
    store.putProposal(proposal({ action: `never paste ${AWS_KEY} anywhere` }));
    const raw = fs.readFileSync(path.join(stagingDir, "abc123.json"), "utf8");
    expect(raw).not.toContain(AWS_KEY);
  });

  it("refuses an unsafe proposal id (no path traversal)", () => {
    const store = makeStore();
    expect(() => store.putProposal(proposal({ id: "../escape" }))).toThrow();
    expect(store.getProposal("../../etc/passwd")).toBeUndefined();
    expect(store.deleteProposal("../../etc/passwd")).toBe(false);
  });

  it("quarantines a corrupt evolve.json instead of losing it", () => {
    fs.writeFileSync(file, "{ not json");
    const store = makeStore();
    // Starts fresh with defaults...
    expect(store.getConfig().enabled).toBe(false);
    // ...and the corrupt original is preserved aside.
    const aside = fs.readdirSync(dir).filter((n) => n.includes("corrupt"));
    expect(aside.length).toBe(1);
  });
});
