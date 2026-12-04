/**
 * server/tool-persist.test.ts — tool-call cards must survive a reload (BUG 1).
 *
 * Live, a tool card shows its tool NAME, its ARGS, the approval DECISION and the
 * RESULT. Before the fix the persisted `role:"tool"` turn carried only the
 * result text + toolCallId, so a reloaded card rendered with a blank name and
 * empty args. This test pins the enriched persisted shape: the tool turn must
 * carry toolName, toolArgs, isError and the approval decision so a reload
 * reconstructs the card identically to the live one.
 */
import { describe, it, expect, beforeEach, afterEach } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import type { Server } from "node:http";
import type { AddressInfo } from "node:net";
import { createApp } from "./index.js";
import { studioPaths } from "./config.js";
import { ConfigSchema } from "../shared/types.js";

let home: string;
let root: string;
let server: Server;
let base: string;
let token: string;

beforeEach(async () => {
  home = fs.mkdtempSync(path.join(os.tmpdir(), "vs-toolp-home-"));
  root = fs.mkdtempSync(path.join(os.tmpdir(), "vs-toolp-root-"));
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

/** Drain an SSE body until the (un-enveloped, single-session) `done`. */
async function drainLegacy(res: Response, timeoutMs = 5000): Promise<void> {
  const reader = res.body!.getReader();
  const decoder = new TextDecoder();
  let buffer = "";
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    if (Date.now() > deadline) break;
    const { value, done } = await reader.read();
    if (done) break;
    buffer += decoder.decode(value, { stream: true });
    const frames = buffer.split("\n\n");
    buffer = frames.pop() ?? "";
    for (const frame of frames) {
      const dataLine = frame.split("\n").find((l) => l.startsWith("data: "));
      if (!dataLine) continue;
      const parsed = JSON.parse(dataLine.slice("data: ".length)) as { session?: string; event?: { type?: string }; type?: string };
      // Tolerate either the enveloped ({session,event}) or legacy ({type}) shape
      // so this test is agnostic to the transport the fix lands.
      const type = parsed.event?.type ?? parsed.type;
      if (type === "done") {
        await reader.cancel();
        return;
      }
    }
  }
  await reader.cancel();
}

interface Turn {
  message: {
    role: string;
    content: string;
    toolCallId?: string;
    toolName?: string;
    toolArgs?: Record<string, unknown>;
    isError?: boolean;
    decision?: { decision: string; auto: boolean; reason?: string };
  };
}

describe("tool-call persistence (reload fidelity)", () => {
  it("persists tool name, args, decision and result on the tool turn", async () => {
    const created = (await (
      await fetch(`${base}/api/sessions`, {
        method: "POST",
        headers: { "x-vault-token": token, "content-type": "application/json" },
        body: JSON.stringify({ title: "Tool" }),
      })
    ).json()) as { id: string };
    const session = created.id;

    // Subscribe first (either transport exposes a per-session subscription path;
    // the legacy single-session query is still accepted here just to receive the
    // stream to end-of-turn). We only care about the PERSISTED turns afterwards.
    const sse = await fetch(`${base}/api/chat/stream?session=${session}&stream=toolp&token=${token}`);
    if (sse.status === 200) {
      await fetch(`${base}/api/chat/subscribe`, {
        method: "POST",
        headers: { "x-vault-token": token, "content-type": "application/json" },
        body: JSON.stringify({ stream: "toolp", session }),
      }).catch(() => undefined);
    }

    // `trust` auto-approves the (non-shell) todo tool, so there is an
    // approval decision and a real tool result to persist.
    await fetch(`${base}/api/chat/send`, {
      method: "POST",
      headers: { "x-vault-token": token, "content-type": "application/json" },
      body: JSON.stringify({
        session,
        content: 'CALL:todo:{"action":"add","text":"ship it"}',
        agent: "general",
        provider: "mock",
        model: "mock-small",
        approvalMode: "trust",
      }),
    });
    await drainLegacy(sse);

    const rec = (await (
      await fetch(`${base}/api/sessions/${session}`, { headers: { "x-vault-token": token } })
    ).json()) as { turns: Turn[] };

    const toolTurn = rec.turns.find((t) => t.message.role === "tool");
    expect(toolTurn).toBeDefined();
    // The persisted tool turn carries everything the live card renders.
    expect(toolTurn!.message.toolName).toBe("todo");
    expect(toolTurn!.message.toolArgs).toMatchObject({ action: "add", text: "ship it" });
    expect(toolTurn!.message.isError).toBe(false);
    expect(toolTurn!.message.decision?.decision).toBe("approve");
    expect(toolTurn!.message.content).toContain("added (#1)");
  });

  it("still loads (and continues) a session saved in the OLD tool-turn format", async () => {
    // A session file written before the enrichment: the tool turn carries only
    // role/content/toolCallId — no toolName, toolArgs, isError or decision.
    const id = "old-format-session";
    const sessionsDir = studioPaths(home).sessionsDir;
    fs.mkdirSync(sessionsDir, { recursive: true });
    const now = Date.now();
    const lines = [
      { t: "meta", meta: { id, title: "Old", createdAt: now, updatedAt: now, pinned: false } },
      { t: "turn", turn: { ts: now, message: { role: "user", content: 'CALL:todo:{"action":"list"}' } } },
      {
        t: "turn",
        turn: {
          ts: now + 1,
          message: { role: "assistant", content: "", toolCalls: [{ id: "c1", name: "todo", args: { action: "list" } }] },
        },
      },
      { t: "turn", turn: { ts: now + 2, message: { role: "tool", content: "no todos", toolCallId: "c1" } } },
      { t: "turn", turn: { ts: now + 3, message: { role: "assistant", content: "nothing to do" } } },
    ];
    fs.writeFileSync(path.join(sessionsDir, `${id}.jsonl`), lines.map((l) => JSON.stringify(l)).join("\n") + "\n");

    const res = await fetch(`${base}/api/sessions/${id}`, { headers: { "x-vault-token": token } });
    expect(res.status).toBe(200);
    const rec = (await res.json()) as { turns: Turn[] };
    const toolTurn = rec.turns.find((t) => t.message.role === "tool")!;
    expect(toolTurn.message.content).toBe("no todos");
    expect(toolTurn.message.toolCallId).toBe("c1");
    // The enrichment fields are simply absent (the UI falls back to placeholders).
    expect(toolTurn.message.toolName).toBeUndefined();
    expect(toolTurn.message.toolArgs).toBeUndefined();
    expect(toolTurn.message.decision).toBeUndefined();

    // The old history is valid input for a follow-up turn: send and confirm the
    // new reply is persisted after the old turns.
    const sse = await fetch(`${base}/api/chat/stream?stream=oldfmt&token=${token}`);
    await fetch(`${base}/api/chat/subscribe`, {
      method: "POST",
      headers: { "x-vault-token": token, "content-type": "application/json" },
      body: JSON.stringify({ stream: "oldfmt", session: id }),
    });
    await fetch(`${base}/api/chat/send`, {
      method: "POST",
      headers: { "x-vault-token": token, "content-type": "application/json" },
      body: JSON.stringify({ session: id, content: "carry on", agent: "general", provider: "mock", model: "mock-small" }),
    });
    await drainLegacy(sse);
    const after = (await (
      await fetch(`${base}/api/sessions/${id}`, { headers: { "x-vault-token": token } })
    ).json()) as { turns: Turn[] };
    expect(after.turns.length).toBe(lines.length - 1 + 2); // + user "carry on" + assistant echo
    expect(after.turns[after.turns.length - 1]!.message.content).toContain("echo: carry on");
  });
});
