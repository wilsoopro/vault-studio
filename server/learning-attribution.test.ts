/**
 * server/learning-attribution.test.ts — VS-M5 end to end over the real app.
 *
 * A user correction in turn N is about the PREVIOUS assistant turn (the
 * mistake), not the tool rounds run in reply to it (the fix). Through
 * /api/chat/send with the mock provider:
 *  - turn 1 runs `shell`; turn 2 says "no, don't do that" and runs `read_file`
 *    -> one turn-level correction row naming turn 1, `shell` and the lessons
 *    applied in turn 1; no tool row is flagged as a correction;
 *  - lesson health marks only the turn-1 application as hurt;
 *  - ending the session writes no negative lesson about `read_file`;
 *  - a correction answered with no tool is still recorded;
 *  - "no problem" is not a correction.
 */
import { describe, it, expect, beforeEach, afterEach } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import type { Server } from "node:http";
import type { AddressInfo } from "node:net";
import { createApp } from "./index.js";
import { studioPaths } from "./config.js";
import { ConfigSchema, type Lesson, type LessonHealth, type Observation } from "../shared/types.js";

let home: string;
let root: string;
let server: Server;
let base: string;
let token: string;

beforeEach(async () => {
  home = fs.mkdtempSync(path.join(os.tmpdir(), "vs-attr-home-"));
  root = fs.mkdtempSync(path.join(os.tmpdir(), "vs-attr-root-"));
  fs.writeFileSync(path.join(root, "notes.txt"), "hello\n");
  const config = ConfigSchema.parse({
    providers: { mock: { type: "mock" } },
    defaultProvider: "mock",
    workspaceRoots: [root],
  });
  const ctx = createApp({ config, paths: studioPaths(home), kiroAgentsDir: null });
  token = ctx.token;
  server = ctx.app.listen(0, "127.0.0.1");
  await new Promise<void>((resolve) => server.once("listening", () => resolve()));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});

afterEach(async () => {
  await new Promise<void>((resolve) => server.close(() => resolve()));
  fs.rmSync(home, { recursive: true, force: true });
  fs.rmSync(root, { recursive: true, force: true });
});

const H = () => ({ "x-vault-token": token, "content-type": "application/json" });

async function api<T>(method: string, p: string, body?: unknown): Promise<T> {
  const res = await fetch(`${base}${p}`, { method, headers: H(), ...(body !== undefined ? { body: JSON.stringify(body) } : {}) });
  return (await res.json()) as T;
}

/** Send one user message and wait for the run's `done` on the session stream. */
async function send(session: string, content: string): Promise<void> {
  const stream = `s-${session}-${Math.random().toString(36).slice(2)}`;
  const sse = await fetch(`${base}/api/chat/stream?stream=${stream}&token=${token}`);
  await api("POST", "/api/chat/subscribe", { stream, session });
  await api("POST", "/api/chat/send", {
    session,
    content,
    agent: "general",
    provider: "mock",
    model: "mock-small",
    approvalMode: "yolo",
  });
  const reader = sse.body!.getReader();
  const decoder = new TextDecoder();
  let buffer = "";
  const deadline = Date.now() + 8000;
  while (Date.now() < deadline) {
    const { value, done } = await reader.read();
    if (done) break;
    buffer += decoder.decode(value, { stream: true });
    if (buffer.includes('"type":"done"')) break;
  }
  await reader.cancel();
}

async function newSession(): Promise<string> {
  return (await api<{ id: string }>("POST", "/api/sessions", { title: "attr" })).id;
}

const observationsOf = async (session: string) =>
  (await api<{ observations: Observation[] }>("GET", "/api/observations")).observations.filter((o) => o.session === session);

// Each test drives two full chat turns over HTTP + SSE; give it headroom over
// the 10 s default so a loaded machine does not flake it.
describe("VS-M5: correction attribution through the chat loop", { timeout: 30_000 }, () => {
  it("AT: turn 1 shell, turn 2 'no, don't do that' with read_file -> blame shell and turn-1 lessons only", async () => {
    // Always-on lesson (applied in both turns) and a lesson whose trigger only
    // turn 2 matches (applied in turn 2 only).
    const always = (await api<{ lesson: Lesson }>("POST", "/api/lessons", {
      trigger: "anything at all",
      action: "check before acting",
      confidence: 0.9,
    })).lesson;
    const turn2Only = (await api<{ lesson: Lesson }>("POST", "/api/lessons", {
      trigger: "read the notes file",
      action: "prefer the notes file",
      confidence: 0.5,
    })).lesson;

    const session = await newSession();
    await send(session, 'CALL:shell:{"cmd":"echo hi"}');
    await send(
      session,
      `no, don't do that, read the notes file\nCALL:read_file:${JSON.stringify({ path: path.join(root, "notes.txt") })}`,
    );

    const rows = await observationsOf(session);
    const tools = rows.filter((o) => o.kind === "tool");
    expect(tools.map((o) => [o.tool, o.turn]).sort()).toEqual([
      ["read_file", 2],
      ["shell", 1],
    ]);
    expect(tools.every((o) => !o.correction)).toBe(true);

    const corrections = rows.filter((o) => o.kind === "correction");
    expect(corrections).toHaveLength(1);
    const c = corrections[0]!;
    expect(c.turn).toBe(2);
    expect(c.correctedTurn).toBe(1);
    expect(c.correctedTools).toEqual(["shell"]);
    expect(c.correctedLessonIds).toEqual([always.id]);
    // The user's text is never stored in the observation.
    expect(JSON.stringify(c)).not.toContain("notes file");

    const health = (await api<{ health: LessonHealth[] }>("GET", "/api/lessons/health")).health;
    const hAlways = health.find((h) => h.lessonId === always.id)!;
    const hTurn2 = health.find((h) => h.lessonId === turn2Only.id)!;
    expect(hAlways.hurt).toBe(1); // its turn-1 application
    expect(hAlways.helped).toBe(1); // its turn-2 application
    expect(hTurn2.appliedCount).toBe(1);
    expect(hTurn2.hurt).toBe(0);

    await api("POST", `/api/sessions/${session}/end`);
    const lessons = (await api<{ lessons: Lesson[] }>("GET", "/api/lessons")).lessons;
    expect(lessons.some((l) => l.trigger.includes("read_file"))).toBe(false);
  });

  it("a correction answered with no tool is still recorded, at the turn level", async () => {
    const session = await newSession();
    await send(session, "hello there");
    await send(session, "that's wrong");
    const corrections = (await observationsOf(session)).filter((o) => o.kind === "correction");
    expect(corrections).toHaveLength(1);
    expect(corrections[0]!.correctedTurn).toBe(1);
    expect(corrections[0]!.correctedTools).toEqual([]);
  });

  it("'no problem' and a first-turn 'no' record no correction", async () => {
    const session = await newSession();
    await send(session, "no, start with the parser");
    await send(session, "no problem, thanks");
    expect((await observationsOf(session)).filter((o) => o.kind === "correction")).toEqual([]);
  });
});
