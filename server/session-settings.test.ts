/**
 * server/session-settings.test.ts — round S1.
 *
 * A1: the provider / model / agent a chat runs on belong to the SESSION, not to
 * whichever pane shows it. They are stored on the session record (at creation
 * and on POST /api/sessions/:id/settings) and /api/chat/send falls back to them
 * when the client omits a field. A session saved before S1 (no fields) keeps
 * the old behaviour: the request (pane) or the agent/config default decides.
 *
 * A2: a run error is persisted in the session history as a `role: "error"`
 * turn, redacted with the app's live secret list, and is never sent back to the
 * model as conversation history.
 *
 * Round S2 (#5): a provider / agent is checked as an OWN key of the config (a
 * name like "constructor" is not a provider), and POST /api/sessions refuses
 * an unknown one too, so a record never names an unconfigured provider. The
 * read-time guard in /chat/send stays for records written before that (or by
 * an older config): those tests write the stale record straight to the store.
 * (#6): the two errors /chat/send reports before a run starts ("No provider is
 * configured", "no model selected") are saved like every other run error.
 */
import { describe, it, expect, beforeEach, afterEach } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import type { Server } from "node:http";
import type { AddressInfo } from "node:net";
import { createApp } from "./index.js";
import { studioPaths } from "./config.js";
import { SessionStore } from "./session/store.js";
import { ConfigSchema, SESSION_FOLDER_MAX, type ProviderMessage, type SessionRecord, type SseEvent } from "../shared/types.js";
import type { Provider, StreamRequest } from "./providers/base.js";

let home: string;
let root: string;
let server: Server;
let base: string;
let token: string;
/** A fake AWS key id, split so the repo leak scan does not flag the literal. */
const AWS_KEY = "AKIA" + "ABCDEFGHIJKLMNOP";
/** Every stream() call any fake provider received, tagged with its name. */
let calls: { provider: string; model: string; messages: ProviderMessage[] }[];

/**
 * A fake provider that replies with its own name, so a test can see WHICH
 * provider a send reached. A user message starting `FAIL ` makes it emit an
 * `error` event carrying the rest of the text (the run-error path), and
 * `THROW ` makes stream() throw (the consumer's catch path).
 */
function fakeProvider(name: string): Provider {
  return {
    name,
    async listModels() {
      return [{ id: `${name}-model`, provider: name }];
    },
    async *stream(req: StreamRequest): AsyncIterable<SseEvent> {
      calls.push({ provider: name, model: req.model, messages: [...req.messages] });
      const last = req.messages[req.messages.length - 1]?.content ?? "";
      if (last.startsWith("FAIL ")) {
        yield { type: "error", message: last.slice("FAIL ".length) };
        return;
      }
      if (last.startsWith("THROW ")) throw new Error(last.slice("THROW ".length));
      yield { type: "text", delta: `${name} says hi` };
    },
  };
}

beforeEach(async () => {
  calls = [];
  home = fs.mkdtempSync(path.join(os.tmpdir(), "vs-s1-home-"));
  root = fs.mkdtempSync(path.join(os.tmpdir(), "vs-s1-root-"));
  const config = ConfigSchema.parse({
    providers: { alpha: { type: "mock" }, beta: { type: "mock" } },
    defaultProvider: "alpha",
    defaultModel: "default-model",
    workspaceRoots: [root],
  });
  const ctx = createApp({
    config,
    paths: studioPaths(home),
    kiroAgentsDir: null,
    providerFactory: (_pc, name) => fakeProvider(name),
  });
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

async function post(p: string, body: unknown): Promise<Response> {
  return fetch(`${base}/api${p}`, {
    method: "POST",
    headers: { "x-vault-token": token, "content-type": "application/json" },
    body: JSON.stringify(body),
  });
}

async function load(id: string): Promise<SessionRecord> {
  const r = await fetch(`${base}/api/sessions/${id}`, { headers: { "x-vault-token": token } });
  return (await r.json()) as SessionRecord;
}

/** Send, then poll the session file until the run has persisted `turns` turns. */
async function sendAndWait(body: Record<string, unknown>, turns: number): Promise<SessionRecord> {
  const r = await post("/chat/send", body);
  expect(r.status).toBe(200);
  const deadline = Date.now() + 5000;
  for (;;) {
    const rec = await load(String(body["session"]));
    if (rec.turns.length >= turns || Date.now() > deadline) return rec;
    await new Promise((res) => setTimeout(res, 20));
  }
}

describe("S1 A1: provider / model / agent are stored on the session", () => {
  it("POST /sessions stores the pane's provider, model and agent on the new session", async () => {
    const meta = (await (await post("/sessions", { title: "B", provider: "beta", model: "m-b", agent: "reviewer" })).json()) as {
      id: string;
    };
    const rec = await load(meta.id);
    expect(rec.meta).toMatchObject({ provider: "beta", model: "m-b", agent: "reviewer" });
  });

  it("POST /sessions/:id/settings persists a dropdown change (last write wins, omitted fields kept)", async () => {
    const meta = (await (await post("/sessions", { title: "S", provider: "alpha", model: "m-a", agent: "general" })).json()) as {
      id: string;
    };
    const r1 = await post(`/sessions/${meta.id}/settings`, { provider: "beta", model: "m-b" });
    expect(r1.status).toBe(200);
    const r2 = await post(`/sessions/${meta.id}/settings`, { agent: "reviewer" });
    expect(r2.status).toBe(200);
    const rec = await load(meta.id);
    expect(rec.meta).toMatchObject({ provider: "beta", model: "m-b", agent: "reviewer" });
  });

  it("POST /sessions/:id/settings with model null clears the stored model (a provider switch before its models load)", async () => {
    const meta = (await (await post("/sessions", { title: "S", provider: "alpha", model: "m-a" })).json()) as { id: string };
    expect((await post(`/sessions/${meta.id}/settings`, { provider: "beta", model: null })).status).toBe(200);
    const rec = await load(meta.id);
    expect(rec.meta.provider).toBe("beta");
    expect(rec.meta.model).toBeUndefined();
    // provider / agent cannot be cleared this way.
    expect((await post(`/sessions/${meta.id}/settings`, { provider: null })).status).toBe(400);
  });

  it("POST /sessions/:id/settings refuses an unknown provider or agent and an unknown session", async () => {
    const meta = (await (await post("/sessions", { title: "S" })).json()) as { id: string };
    expect((await post(`/sessions/${meta.id}/settings`, { provider: "nope" })).status).toBe(400);
    expect((await post(`/sessions/${meta.id}/settings`, { agent: "nope" })).status).toBe(400);
    expect((await post(`/sessions/${meta.id}/settings`, { model: 42 })).status).toBe(400);
    expect((await post(`/sessions/not-a-session/settings`, { provider: "beta" })).status).toBe(404);
    // Nothing was written by the refused calls.
    expect((await load(meta.id)).meta.provider).toBeUndefined();
  });

  it("/chat/send with no provider/model uses the SESSION's stored ones, not the default", async () => {
    const meta = (await (await post("/sessions", { title: "B", provider: "beta", model: "m-b" })).json()) as { id: string };
    const rec = await sendAndWait({ session: meta.id, content: "hello" }, 2);
    expect(calls.map((c) => [c.provider, c.model])).toEqual([["beta", "m-b"]]);
    expect(rec.turns[1]!.message.content).toBe("beta says hi");
  });

  it("an explicit provider in the request still wins, and the session's model is not carried to another provider", async () => {
    const meta = (await (await post("/sessions", { title: "B", provider: "beta", model: "m-b" })).json()) as { id: string };
    await sendAndWait({ session: meta.id, content: "hello", provider: "alpha" }, 2);
    expect(calls.map((c) => [c.provider, c.model])).toEqual([["alpha", "default-model"]]);
  });

  it("a session saved before S1 (no stored fields) keeps today's behaviour: the default provider", async () => {
    const meta = (await (await post("/sessions", { title: "Old" })).json()) as { id: string };
    await sendAndWait({ session: meta.id, content: "hello" }, 2);
    expect(calls.map((c) => c.provider)).toEqual(["alpha"]);
  });

  it("a stored provider that is no longer configured falls back to the default instead of failing", async () => {
    // Written straight into the store (as an older config might have left it):
    // POST /sessions now refuses an unknown provider (S2), so it cannot make one.
    const meta = new SessionStore(studioPaths(home).sessionsDir).create({ title: "Gone", provider: "removed-provider" });
    await sendAndWait({ session: meta.id, content: "hello" }, 2);
    expect(calls.map((c) => c.provider)).toEqual(["alpha"]);
  });

  it("a stored provider named after an Object.prototype key is ignored too (S2)", async () => {
    const meta = new SessionStore(studioPaths(home).sessionsDir).create({ title: "Proto", provider: "constructor" });
    await sendAndWait({ session: meta.id, content: "hello" }, 2);
    expect(calls.map((c) => c.provider)).toEqual(["alpha"]);
  });
});

async function sessionCount(): Promise<number> {
  const r = await fetch(`${base}/api/sessions`, { headers: { "x-vault-token": token } });
  return ((await r.json()) as { sessions: unknown[] }).sessions.length;
}

describe("S2 #5: provider / agent are validated as own keys, on create as well", () => {
  const PROTO_NAMES = ["constructor", "toString", "__proto__", "hasOwnProperty"];

  it("POST /sessions/:id/settings refuses a provider name inherited from Object.prototype", async () => {
    const meta = (await (await post("/sessions", { title: "S" })).json()) as { id: string };
    for (const name of PROTO_NAMES) {
      const r = await post(`/sessions/${meta.id}/settings`, { provider: name });
      expect(r.status, name).toBe(400);
      expect(((await r.json()) as { error: string }).error, name).toContain("unknown provider");
    }
    expect((await load(meta.id)).meta.provider).toBeUndefined();
  });

  it("POST /sessions refuses an unknown provider or agent (400) and creates nothing", async () => {
    const before = await sessionCount();
    for (const body of [
      { title: "X", provider: "removed-provider" },
      ...PROTO_NAMES.map((provider) => ({ title: "X", provider })),
      { title: "X", agent: "nope" },
      { title: "X", provider: 42 },
      { title: "X", provider: "" },
      { title: "X", agent: 7 },
      { title: "X", model: 3 },
    ]) {
      const r = await post("/sessions", body);
      expect(r.status, JSON.stringify(body)).toBe(400);
      expect(((await r.json()) as { error: string }).error, JSON.stringify(body)).toBeTruthy();
    }
    expect(await sessionCount()).toBe(before);
  });

  it("POST /sessions still accepts a configured provider, a known agent, any model, and no fields at all", async () => {
    const ok = await post("/sessions", { title: "OK", provider: "beta", agent: "reviewer", model: "anything" });
    expect(ok.status).toBe(200);
    expect(((await ok.json()) as { provider: string }).provider).toBe("beta");
    expect((await post("/sessions", {})).status).toBe(200);
    expect((await post("/sessions", { title: "T" })).status).toBe(200);
  });
});

describe("the chat's folder (its project key) is capped on the way in", () => {
  it("POST /sessions stores a folder up to the cap and refuses a longer or non-text one (400, nothing created)", async () => {
    const atCap = `/${"p".repeat(SESSION_FOLDER_MAX - 1)}`;
    const ok = await post("/sessions", { title: "In a project", folder: atCap });
    expect(ok.status).toBe(200);
    expect(((await ok.json()) as { folder: string }).folder).toBe(atCap);
    const before = await sessionCount();
    for (const folder of [`${atCap}x`, "x".repeat(5000), 42, null, ["/work"], { path: "/work" }]) {
      const r = await post("/sessions", { title: "X", folder });
      expect(r.status, JSON.stringify(folder).slice(0, 40)).toBe(400);
      expect(((await r.json()) as { error: string }).error).toBe(`folder must be text of ${SESSION_FOLDER_MAX} characters at most`);
    }
    expect(await sessionCount()).toBe(before);
  });

  it("a session written before the cap, with a longer folder, still loads, lists and forks", async () => {
    const long = `/${"old".repeat(SESSION_FOLDER_MAX)}`;
    const meta = new SessionStore(studioPaths(home).sessionsDir).create({ title: "Old", folder: long });
    expect((await load(meta.id)).meta.folder).toBe(long);
    const fork = await post(`/sessions/${meta.id}/fork`, {});
    expect(fork.status).toBe(200);
    expect(((await fork.json()) as { folder: string }).folder).toBe(long);
  });
});

describe("S1 A2: a run error is saved in the session history", () => {
  it("persists an error event as a role 'error' turn that survives a reload", async () => {
    const meta = (await (await post("/sessions", { title: "E" })).json()) as { id: string };
    const rec = await sendAndWait({ session: meta.id, content: "FAIL the model refused" }, 2);
    expect(rec.turns.map((t) => t.message.role)).toEqual(["user", "error"]);
    expect(rec.turns[1]!.message.content).toBe("the model refused");
  });

  it("persists a thrown provider error too", async () => {
    const meta = (await (await post("/sessions", { title: "E" })).json()) as { id: string };
    const rec = await sendAndWait({ session: meta.id, content: "THROW socket hang up" }, 2);
    expect(rec.turns.map((t) => t.message.role)).toEqual(["user", "error"]);
    expect(rec.turns[1]!.message.content).toContain("socket hang up");
  });

  it("redacts the persisted error with the live secret list (the login token never reaches disk)", async () => {
    const meta = (await (await post("/sessions", { title: "E" })).json()) as { id: string };
    const rec = await sendAndWait({ session: meta.id, content: `FAIL bad credential ${token} ${AWS_KEY}` }, 2);
    const err = rec.turns[1]!.message;
    expect(err.role).toBe("error");
    expect(err.content).not.toContain(token);
    expect(err.content).not.toContain(AWS_KEY);
    expect(err.content).toContain("[redacted]");
    // The saved error LINE on disk carries no secret either. (The user's own
    // turn is stored as typed; scrubbing user input is not part of S1.)
    const raw = fs.readFileSync(path.join(studioPaths(home).sessionsDir, `${meta.id}.jsonl`), "utf8");
    const errLine = raw.split("\n").find((l) => l.includes('"role":"error"'));
    expect(errLine).toBeDefined();
    expect(errLine).not.toContain(token);
    expect(errLine).not.toContain(AWS_KEY);
  });

  it("never sends a saved error back to the model as history", async () => {
    const meta = (await (await post("/sessions", { title: "E" })).json()) as { id: string };
    await sendAndWait({ session: meta.id, content: "FAIL first try broke" }, 2);
    await sendAndWait({ session: meta.id, content: "again" }, 4);
    const second = calls[1]!;
    expect(second.messages.map((m) => m.role)).toEqual(["user", "user"]);
    expect(second.messages.map((m) => m.content)).toEqual(["FAIL first try broke", "again"]);
  });
});

describe("S2 #6: the errors /chat/send reports before a run are saved too", () => {
  it("saves 'No provider is configured' as an error turn that survives a reload", async () => {
    const meta = (await (await post("/sessions", { title: "E" })).json()) as { id: string };
    const r = await post("/chat/send", { session: meta.id, content: "hello", provider: "nope" });
    expect(r.status).toBe(400);
    const rec = await load(meta.id);
    expect(rec.turns.map((t) => t.message.role)).toEqual(["error"]);
    expect(rec.turns[0]!.message.content).toMatch(/no provider is configured/i);
    expect(calls).toEqual([]);
  });

  it("saves 'no model selected' as an error turn that survives a reload", async () => {
    const meta = (await (await post("/sessions", { title: "E" })).json()) as { id: string };
    const r = await post("/chat/send", { session: meta.id, content: "hello", model: "" });
    expect(r.status).toBe(400);
    const rec = await load(meta.id);
    expect(rec.turns.map((t) => t.message.role)).toEqual(["error"]);
    expect(rec.turns[0]!.message.content).toBe("no model selected");
  });

  it("a saved pre-run error is never sent to the model as history", async () => {
    const meta = (await (await post("/sessions", { title: "E" })).json()) as { id: string };
    await post("/chat/send", { session: meta.id, content: "hello", provider: "nope" });
    await sendAndWait({ session: meta.id, content: "again" }, 3);
    expect(calls).toHaveLength(1);
    expect(calls[0]!.messages.map((m) => m.role)).toEqual(["user"]);
  });

  it("an unknown session gets the error but no file is created for it", async () => {
    const r = await post("/chat/send", { session: "no-such-session", content: "hello", provider: "nope" });
    expect(r.status).toBe(400);
    expect(fs.existsSync(path.join(studioPaths(home).sessionsDir, "no-such-session.jsonl"))).toBe(false);
  });
});
