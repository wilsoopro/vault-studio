/**
 * server/evolve/api.test.ts — the evolve HTTP surface over the built app:
 * config (created disabled), manual "Evolve now", the staging proposals, and
 * Accept (promote to a live lesson) / Reject (discard), plus auth.
 *
 * Observations are seeded by writing the observations JSONL directly (capture is
 * an in-loop hook, not a route), then an evolve run clusters them into staging.
 */
import { describe, it, expect, beforeEach, afterEach } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import type { Server } from "node:http";
import type { AddressInfo } from "node:net";
import { createApp } from "../index.js";
import { studioPaths } from "../config.js";
import { ConfigSchema, ObservationSchema, type EvolveConfig, type EvolveProposal, type Lesson, type Observation } from "../../shared/types.js";
import type { EvolveRunResult } from "./runner.js";

let home: string;
let server: Server;
let base: string;
let token: string;
let paths: ReturnType<typeof studioPaths>;

let seq = 0;
function seedObs(tool: string, outcome: Observation["outcome"], over: Partial<Observation> = {}): void {
  seq++;
  const obs = ObservationSchema.parse({ id: `o${seq}`, ts: 1_000 + seq, tool, outcome, ...over });
  fs.appendFileSync(paths.observationsJson, JSON.stringify(obs) + "\n");
}

beforeEach(async () => {
  seq = 0;
  home = fs.mkdtempSync(path.join(os.tmpdir(), "vs-evolve-home-"));
  paths = studioPaths(home);
  fs.mkdirSync(home, { recursive: true });
  const config = ConfigSchema.parse({ providers: { mock: { type: "mock" } }, defaultProvider: "mock" });
  const ctx = createApp({ config, paths, kiroAgentsDir: null });
  token = ctx.token;
  server = ctx.app.listen(0, "127.0.0.1");
  await new Promise<void>((resolve) => server.once("listening", () => resolve()));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});

afterEach(async () => {
  await new Promise<void>((resolve) => server.close(() => resolve()));
  fs.rmSync(home, { recursive: true, force: true });
});

const H = () => ({ "x-vault-token": token, "content-type": "application/json" });

async function api<T>(method: string, p: string, body?: unknown): Promise<{ status: number; body: T }> {
  const res = await fetch(`${base}${p}`, {
    method,
    headers: H(),
    ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
  });
  return { status: res.status, body: (await res.json().catch(() => ({}))) as T };
}

describe("evolve API", () => {
  it("requires auth on every route", async () => {
    const res = await fetch(`${base}/api/evolve`, { method: "GET" });
    expect(res.status).toBe(401);
  });

  it("exposes a config created DISABLED and can enable it + set a schedule", async () => {
    const got = await api<{ config: EvolveConfig }>("GET", "/api/evolve");
    expect(got.status).toBe(200);
    expect(got.body.config.enabled).toBe(false);

    const put = await api<{ config: EvolveConfig }>("PUT", "/api/evolve", {
      enabled: true,
      schedule: { kind: "every", minutes: 120 },
    });
    expect(put.body.config.enabled).toBe(true);
    expect(put.body.config.schedule).toEqual({ kind: "every", minutes: 120 });

    const bad = await api<{ error: string }>("PUT", "/api/evolve", { schedule: { kind: "cron", expr: "not a cron" } });
    expect(bad.status).toBe(400);
  });

  it("AT: a manual run stages proposals only; Accept promotes to a live lesson", async () => {
    seedObs("shell", "err");
    seedObs("shell", "err");
    seedObs("shell", "err");

    const run = await api<{ result: EvolveRunResult }>("POST", "/api/evolve/run");
    expect(run.status).toBe(200);
    expect(run.body.result.created).toBe(1);

    // The proposal is in staging; live lessons are still empty (staging-only).
    const proposals = await api<{ proposals: EvolveProposal[] }>("GET", "/api/evolve/proposals");
    expect(proposals.body.proposals).toHaveLength(1);
    const prop = proposals.body.proposals[0]!;
    expect(prop.kind).toBe("lesson");
    const before = await api<{ lessons: Lesson[] }>("GET", "/api/lessons");
    expect(before.body.lessons).toHaveLength(0);

    // Accept PROMOTES it into the live lesson store and removes it from staging.
    const accepted = await api<{ ok: boolean; kind: string; lesson: Lesson }>("POST", `/api/evolve/proposals/${prop.id}/accept`);
    expect(accepted.status).toBe(200);
    expect(accepted.body.kind).toBe("lesson");
    const after = await api<{ lessons: Lesson[] }>("GET", "/api/lessons");
    expect(after.body.lessons).toHaveLength(1);
    expect(after.body.lessons[0]!.trigger).toBe("when the shell tool is used");
    expect(after.body.lessons[0]!.source).toBe("observation");
    const left = await api<{ proposals: EvolveProposal[] }>("GET", "/api/evolve/proposals");
    expect(left.body.proposals).toHaveLength(0);
  });

  it("AT: Reject discards a proposal without promoting it", async () => {
    for (let i = 0; i < 5; i++) seedObs("fs_read", "ok");
    await api("POST", "/api/evolve/run");
    const proposals = await api<{ proposals: EvolveProposal[] }>("GET", "/api/evolve/proposals");
    expect(proposals.body.proposals).toHaveLength(1);
    const prop = proposals.body.proposals[0]!;
    expect(prop.kind).toBe("skill");

    const rejected = await api<{ ok: boolean }>("POST", `/api/evolve/proposals/${prop.id}/reject`);
    expect(rejected.body.ok).toBe(true);
    const left = await api<{ proposals: EvolveProposal[] }>("GET", "/api/evolve/proposals");
    expect(left.body.proposals).toHaveLength(0);
    // No skill file was ever written (Reject discards; it never promotes).
    expect(fs.existsSync(paths.skillsDir)).toBe(false);
  });

  it("404s accept/reject for an unknown proposal", async () => {
    expect((await api("POST", "/api/evolve/proposals/nope/accept")).status).toBe(404);
    expect((await api("POST", "/api/evolve/proposals/nope/reject")).status).toBe(404);
  });

  it("VS-M6 AT: a second Accept of a skill with the same name is a 409 and overwrites nothing", async () => {
    for (let i = 0; i < 5; i++) seedObs("fs_read", "ok");
    await api("POST", "/api/evolve/run");
    const first = (await api<{ proposals: EvolveProposal[] }>("GET", "/api/evolve/proposals")).body.proposals[0]!;
    const ok = await api<{ ok: boolean; kind: string; skill: string }>("POST", `/api/evolve/proposals/${first.id}/accept`);
    expect(ok.status).toBe(200);
    expect(ok.body.skill).toBe("fs_read-playbook.md");
    const file = path.join(paths.skillsDir, "fs_read-playbook.md");
    // The user edits the accepted skill; a later clash must not undo that.
    fs.writeFileSync(file, "# my edited playbook\n");

    // Without a rejection memory the next run re-stages the same cluster.
    await api("POST", "/api/evolve/run");
    const again = (await api<{ proposals: EvolveProposal[] }>("GET", "/api/evolve/proposals")).body.proposals[0]!;
    const clash = await api<{ error: string; skill: string }>("POST", `/api/evolve/proposals/${again.id}/accept`);
    expect(clash.status).toBe(409);
    expect(clash.body.skill).toBe("fs_read-playbook.md");
    expect(clash.body.error).toMatch(/already exists/i);
    expect(clash.body.error).toMatch(/Accepted skills/);
    expect(fs.readFileSync(file, "utf8")).toBe("# my edited playbook\n");
    // The proposal stays in staging so the user can reject it.
    expect((await api<{ proposals: EvolveProposal[] }>("GET", "/api/evolve/proposals")).body.proposals.map((p) => p.id)).toContain(again.id);
    // No temp files are left behind.
    expect(fs.readdirSync(paths.skillsDir)).toEqual(["fs_read-playbook.md"]);
  });

  it("review round 2: a tool name with a leading '.' or '_' still yields a valid, accepted, injectable skill name", async () => {
    for (const tool of [".foo", "_foo"]) {
      for (let i = 0; i < 5; i++) seedObs(tool, "ok");
      await api("POST", "/api/evolve/run");
      const props = (await api<{ proposals: EvolveProposal[] }>("GET", "/api/evolve/proposals")).body.proposals;
      const p = props.find((x) => x.clusterKey === `skill:playbook:${tool}`)!;
      const ok = await api<{ skill: string }>("POST", `/api/evolve/proposals/${p.id}/accept`);
      expect(ok.status, tool).toBe(200);
      expect(ok.body.skill).toMatch(/^[A-Za-z0-9][A-Za-z0-9 ._-]{0,199}\.md$/);
      const listed = (await api<{ skills: { name: string; status: string }[] }>("GET", "/api/skills")).body.skills;
      expect(listed, tool).toEqual([expect.objectContaining({ name: ok.body.skill.slice(0, -3), status: "accepted" })]);
      // Free the name again for the next tool (".foo" and "_foo" share a slug).
      expect((await api("DELETE", `/api/skills/${encodeURIComponent(ok.body.skill.slice(0, -3))}`)).status).toBe(200);
      fs.writeFileSync(paths.observationsJson, "");
    }
  });

  it("review round 2: an over-long skill name is cut to a valid length", async () => {
    const tool = "t".repeat(300);
    for (let i = 0; i < 5; i++) seedObs(tool, "ok");
    await api("POST", "/api/evolve/run");
    const p = (await api<{ proposals: EvolveProposal[] }>("GET", "/api/evolve/proposals")).body.proposals[0]!;
    const ok = await api<{ skill: string }>("POST", `/api/evolve/proposals/${p.id}/accept`);
    expect(ok.status).toBe(200);
    expect(ok.body.skill.length).toBeLessThanOrEqual(203);
    expect((await api<{ skills: { status: string }[] }>("GET", "/api/skills")).body.skills[0]!.status).toBe("accepted");
  });

  it("review round 2: a failed accept leaves no orphan skill file", async () => {
    for (let i = 0; i < 5; i++) seedObs("fs_read", "ok");
    await api("POST", "/api/evolve/run");
    const p = (await api<{ proposals: EvolveProposal[] }>("GET", "/api/evolve/proposals")).body.proposals[0]!;
    // The manifest cannot be written: its path is a directory.
    fs.mkdirSync(paths.skillsManifestJson, { recursive: true });
    const res = await api<{ error: string }>("POST", `/api/evolve/proposals/${p.id}/accept`);
    expect(res.status).toBe(500);
    expect(fs.existsSync(path.join(paths.skillsDir, "fs_read-playbook.md"))).toBe(false);
    expect((fs.existsSync(paths.skillsDir) ? fs.readdirSync(paths.skillsDir) : [])).toEqual([]);
    // The proposal is still staged, so the user can try again.
    expect((await api<{ proposals: EvolveProposal[] }>("GET", "/api/evolve/proposals")).body.proposals.map((x) => x.id)).toContain(p.id);
  });
});
