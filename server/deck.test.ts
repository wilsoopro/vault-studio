/**
 * server/deck.test.ts — wave 4 (#7): the Command Deck gaps.
 *
 *  - preset chips from <home>/presets.json (global + per-agent);
 *  - a per-session artifacts panel (files the session's tools wrote);
 *  - POST /api/sessions/:id/export writes markdown inside vault.root
 *    (PARITY: the file exists under vault.root and holds the first user
 *    message; a path outside workspaceRoots is a 400), with a realpath check
 *    and no overwrite without confirm;
 *  - the runs ledger (one row per chat send) and its prune.
 */
import { describe, it, expect, afterEach } from "vitest";
import fs from "node:fs";
import path from "node:path";
import { startHarness, waitFor, type Harness } from "./wave4-testing.js";
import type { DeckPreset, RunRecord, SessionArtifact, SessionMeta } from "../shared/types.js";

let h: Harness | undefined;
afterEach(async () => {
  await h?.close();
  h = undefined;
});

/** Send one chat message and wait for the runs ledger to show it finished. */
async function sendAndWait(hh: Harness, session: string, content: string, approvalMode = "trust", agent = "general"): Promise<RunRecord> {
  const before = (await hh.api<{ runs: RunRecord[] }>("GET", `/runs?session=${session}`)).body.runs.length;
  const sent = await hh.api("POST", "/chat/send", { session, content, approvalMode, agent });
  expect(sent.status).toBe(200);
  return waitFor(async () => {
    // Newest first: the send just made is runs[0] once the ledger has one more row.
    const runs = (await hh.api<{ runs: RunRecord[] }>("GET", `/runs?session=${session}`)).body.runs;
    return runs.length > before && runs[0]!.status !== "running" ? runs[0] : undefined;
  });
}

describe("preset chips", () => {
  it("lists global presets and the ones for the asked agent; malformed entries are dropped", async () => {
    h = await startHarness("vs-deck-presets-", {
      homeFiles: {
        "presets.json": JSON.stringify([
          { id: "summarise", label: "Summarise", prompt: "Summarise this thread." },
          { id: "review", label: "Review", prompt: "Review the diff.", agent: "reviewer" },
          { id: "bad", label: "", prompt: "x" },
          { label: "no id", prompt: "x" },
        ]),
      },
    });
    const all = await h.api<{ presets: DeckPreset[]; problems: string[] }>("GET", "/presets");
    expect(all.status).toBe(200);
    expect(all.body.presets.map((p) => p.id)).toEqual(["summarise", "review"]);
    expect(all.body.problems.length).toBe(2);
    const forGeneral = await h.api<{ presets: DeckPreset[] }>("GET", "/presets?agent=general");
    expect(forGeneral.body.presets.map((p) => p.id)).toEqual(["summarise"]);
    const forReviewer = await h.api<{ presets: DeckPreset[] }>("GET", "/presets?agent=reviewer");
    expect(forReviewer.body.presets.map((p) => p.id)).toEqual(["summarise", "review"]);
  });

  it("no presets.json is an empty list, not an error", async () => {
    h = await startHarness("vs-deck-nopresets-");
    expect((await h.api<{ presets: DeckPreset[] }>("GET", "/presets")).body.presets).toEqual([]);
  });
});

describe("artifacts + runs ledger", () => {
  it("a general-agent write stays denied and produces neither file nor artifact", async () => {
    h = await startHarness("vs-deck-denied-");
    const s = (await h.api<SessionMeta>("POST", "/sessions", { title: "denied" })).body;
    const target = path.join(h.fx.root, "denied.md");
    const run = await sendAndWait(h, s.id, `CALL:write_file:${JSON.stringify({ path: target, content: "blocked" })}`);
    expect(run.status).toBe("denied-tools");
    expect(run.artifacts).toEqual([]);
    expect(fs.existsSync(target)).toBe(false);
    expect((await h.api<{ artifacts: SessionArtifact[] }>("GET", `/sessions/${s.id}/artifacts`)).body.artifacts).toEqual([]);
  });

  it("records each send in the ledger with the files its tools wrote, and lists them as session artifacts", async () => {
    h = await startHarness("vs-deck-art-");
    const s = (await h.api<SessionMeta>("POST", "/sessions", { title: "art" })).body;
    const target = path.join(h.fx.root, "out", "report.md");
    const run = await sendAndWait(h, s.id, `write it\nCALL:write_file:${JSON.stringify({ path: target, content: "# Report\n" })}`, "trust", "coder");
    expect(run).toMatchObject({ session: s.id, status: "ok", provider: "mock" });
    expect(run.artifacts).toEqual([target]);
    expect(fs.readFileSync(target, "utf8")).toBe("# Report\n");

    const arts = await h.api<{ artifacts: SessionArtifact[] }>("GET", `/sessions/${s.id}/artifacts`);
    expect(arts.status).toBe(200);
    expect(arts.body.artifacts).toEqual([expect.objectContaining({ path: target, exists: true, bytes: 9 })]);
    const file = await h.api<{ content: string }>("GET", `/sessions/${s.id}/artifacts/file?path=${encodeURIComponent(target)}`);
    expect(file.status).toBe(200);
    expect(file.body.content).toBe("# Report\n");
    // Only a path this session wrote can be opened through the panel.
    const other = path.join(h.fx.root, "notes.txt");
    fs.writeFileSync(other, "not an artifact\n");
    expect((await h.api("GET", `/sessions/${s.id}/artifacts/file?path=${encodeURIComponent(other)}`)).status).toBe(404);
    expect((await h.api("GET", `/sessions/nope/artifacts`)).status).toBe(404);
  });

  it("a failed write is not an artifact; the ledger keeps the run's error status", async () => {
    h = await startHarness("vs-deck-fail-");
    const s = (await h.api<SessionMeta>("POST", "/sessions", { title: "fail" })).body;
    const outside = path.join(path.dirname(h.fx.root), `vs-deck-outside-${process.pid}.md`);
    const blocked = await sendAndWait(h, s.id, `CALL:write_file:${JSON.stringify({ path: outside, content: "x" })}`, "trust", "coder");
    // The coder holds write_file and trust mode approves it, so no approval is denied (that is what
    // "denied-tools" means). The sandbox refuses the out-of-root path inside the tool: a tool error.
    expect(blocked.status).toBe("ok");
    const turns = (await h.api<{ turns: { message: { role: string; toolName?: string; isError?: boolean; content: string } }[] }>("GET", `/sessions/${s.id}`)).body.turns;
    const toolTurn = turns.map((t) => t.message).find((m) => m.role === "tool" && m.toolName === "write_file");
    expect(toolTurn).toMatchObject({ isError: true });
    expect(toolTurn!.content).toContain("path escapes workspace roots");
    expect(blocked.artifacts).toEqual([]);
    expect(fs.existsSync(outside)).toBe(false);
    expect((await h.api<{ artifacts: SessionArtifact[] }>("GET", `/sessions/${s.id}/artifacts`)).body.artifacts).toEqual([]);
    const err = await sendAndWait(h, s.id, "MOCK_ERROR boom");
    expect(err.status).toBe("error");
  });

  it("prunes finished runs older than N days, or down to the newest N", async () => {
    h = await startHarness("vs-deck-prune-");
    const s = (await h.api<SessionMeta>("POST", "/sessions", { title: "prune" })).body;
    for (const n of [1, 2, 3]) await sendAndWait(h, s.id, `hello ${n}`);
    expect((await h.api<{ runs: RunRecord[] }>("GET", "/runs")).body.runs).toHaveLength(3);
    const keep = await h.api<{ removed: number; kept: number }>("POST", "/runs/prune", { keep: 1 });
    expect(keep.body).toEqual({ removed: 2, kept: 1 });
    const runs = (await h.api<{ runs: RunRecord[] }>("GET", "/runs")).body.runs;
    expect(runs.map((r) => r.prompt)).toEqual(["hello 3"]);
    expect((await h.api<{ removed: number }>("POST", "/runs/prune", { olderThanDays: 0 })).body.removed).toBe(1);
    expect((await h.api("POST", "/runs/prune", {})).status).toBe(400);
    expect((await h.api("POST", "/runs/prune", { keep: -1 })).status).toBe(400);
  });

  it("the ledger redacts the login token from the prompt preview", async () => {
    h = await startHarness("vs-deck-redact-");
    const s = (await h.api<SessionMeta>("POST", "/sessions", { title: "redact" })).body;
    await sendAndWait(h, s.id, `token ${h.token} here`);
    const raw = fs.readFileSync(path.join(h.home, "runs.jsonl"), "utf8");
    expect(raw).not.toContain(h.token);
  });
});

describe("session export to the vault", () => {
  async function seeded(prefix: string): Promise<{ hh: Harness; id: string; vault: string }> {
    const hh = await startHarness(prefix);
    const vault = path.join(hh.fx.root, "vault");
    fs.mkdirSync(vault);
    expect((await hh.api("POST", "/config/home", { vault: { root: vault } })).status).toBe(200);
    const s = (await hh.api<SessionMeta>("POST", "/sessions", { title: "Planning chat" })).body;
    await sendAndWait(hh, s.id, "First question about the rollout plan");
    return { hh, id: s.id, vault };
  }

  it("writes markdown under vault.root holding the first user message (PARITY)", async () => {
    const { hh, id, vault } = await seeded("vs-deck-export-");
    h = hh;
    const r = await hh.api<{ ok: boolean; file: string; path: string }>("POST", `/sessions/${id}/export`, {});
    expect(r.status).toBe(200);
    expect(r.body.path.startsWith(vault + path.sep)).toBe(true);
    expect(r.body.file.startsWith("Sessions/")).toBe(true);
    const md = fs.readFileSync(r.body.path, "utf8");
    expect(md).toContain("First question about the rollout plan");
    expect(md).toContain("# Planning chat");
    // The same name again is a 409 unless the caller confirms the overwrite.
    const again = await hh.api<{ exists?: boolean }>("POST", `/sessions/${id}/export`, {});
    expect(again.status).toBe(409);
    expect(again.body.exists).toBe(true);
    expect((await hh.api("POST", `/sessions/${id}/export`, { overwrite: true })).status).toBe(200);
  });

  it("a chosen relative path lands inside vault.root; outside workspaceRoots (or vault.root) is a 400", async () => {
    const { hh, id, vault } = await seeded("vs-deck-export-path-");
    h = hh;
    const ok = await hh.api<{ path: string }>("POST", `/sessions/${id}/export`, { path: "Notes/chat.md" });
    expect(ok.status).toBe(200);
    expect(ok.body.path).toBe(path.join(vault, "Notes", "chat.md"));
    const outsideRoots = path.join(path.dirname(hh.fx.root), `vs-export-${process.pid}.md`);
    expect((await hh.api("POST", `/sessions/${id}/export`, { path: outsideRoots })).status).toBe(400);
    expect(fs.existsSync(outsideRoots)).toBe(false);
    expect((await hh.api("POST", `/sessions/${id}/export`, { path: "../escape.md" })).status).toBe(400);
    expect((await hh.api("POST", `/sessions/${id}/export`, { path: "Notes/chat.txt" })).status).toBe(400);
    // A symlinked folder inside the vault that points out of it is refused (realpath check).
    fs.symlinkSync(path.dirname(hh.fx.root), path.join(vault, "link"), process.platform === "win32" ? "junction" : "dir");
    expect((await hh.api("POST", `/sessions/${id}/export`, { path: "link/x.md" })).status).toBe(400);
    // Never into the data home, even though it sits inside a workspace root here.
    expect((await hh.api("POST", `/sessions/${id}/export`, { path: path.join(hh.home, "agents", "x.md") })).status).toBe(400);
  });

  it("with no vault.root set the export is refused with a 400 that says so", async () => {
    h = await startHarness("vs-deck-export-novault-");
    const s = (await h.api<SessionMeta>("POST", "/sessions", { title: "x" })).body;
    const r = await h.api<{ error: string }>("POST", `/sessions/${s.id}/export`, {});
    expect(r.status).toBe(400);
    expect(r.body.error).toMatch(/vault\.root/);
    expect((await h.api("POST", `/sessions/nope/export`, {})).status).toBe(404);
  });
});
