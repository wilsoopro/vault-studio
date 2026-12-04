/**
 * server/lessons/reinject.test.ts — the runtime half of item 3: runChat appends
 * the lesson block to the system prompt and emits one `lessons_applied` event,
 * and consumeChatRun persists the applied ids on the assistant turn so the UI
 * chip survives a reload.
 *
 * These exercise the SAME code path every provider and the automation runner go
 * through (runChat composes one `system` value for all of them), so the
 * provider used here is a tiny capturing fake — proving the suffix reaches
 * `provider.stream({ system })` proves it for mock and bedrock alike.
 */
import { describe, it, expect, beforeEach, afterEach } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import type { Model, SseEvent } from "../../shared/types.js";
import type { Provider, StreamRequest } from "../providers/base.js";
import { runChat } from "../sse.js";
import { consumeChatRun } from "../chat-run.js";
import { createDefaultRegistry } from "../tools/builtins/index.js";
import { Sandbox } from "../tools/sandbox.js";
import { ApprovalEngine, YoloController } from "../approval/engine.js";
import { BUILTIN_AGENTS } from "../agents/loader.js";
import { SessionStore } from "../session/store.js";
import type { ToolContext } from "../tools/registry.js";

/** A provider that records the `system` it was handed, then answers plainly. */
class CapturingProvider implements Provider {
  readonly name = "capturing";
  systems: string[] = [];
  async listModels(): Promise<Model[]> {
    return [{ id: "cap", provider: "capturing" }];
  }
  async *stream(req: StreamRequest): AsyncIterable<SseEvent> {
    this.systems.push(req.system ?? "");
    yield { type: "text", delta: "ok" };
  }
}

const general = BUILTIN_AGENTS.find((a) => a.name === "general")!;

let root: string;
let home: string;
let ctx: ToolContext;

beforeEach(() => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), "vs-reinject-"));
  home = fs.mkdtempSync(path.join(os.tmpdir(), "vs-reinject-home-"));
  ctx = { sandbox: new Sandbox([root]), memoryDir: path.join(home, "memory"), todos: { items: [] } };
});
afterEach(() => {
  fs.rmSync(root, { recursive: true, force: true });
  fs.rmSync(home, { recursive: true, force: true });
});

function run(provider: CapturingProvider, extra: Partial<Parameters<typeof runChat>[0]>): Promise<SseEvent[]> {
  const engine = new ApprovalEngine({ auditLogPath: path.join(home, "audit.log"), yolo: new YoloController() });
  return (async () => {
    const events: SseEvent[] = [];
    for await (const ev of runChat({
      provider,
      registry: createDefaultRegistry(),
      engine,
      toolCtx: ctx,
      agent: general,
      model: "cap",
      messages: [{ role: "user", content: "hello" }],
      approvalMode: "trust-reads",
      ...extra,
    })) {
      events.push(ev);
    }
    return events;
  })();
}

describe("runChat — systemSuffix (item 3 prompt assembly)", () => {
  it("appends the suffix to the agent's system prompt, reaching the provider", async () => {
    const provider = new CapturingProvider();
    await run(provider, { systemSuffix: "<<LEARNED_LESSONS>>\n- [confidence 0.90] read before writing" });
    expect(provider.systems[0]).toContain(general.systemPrompt);
    expect(provider.systems[0]).toContain("read before writing");
    // The suffix is clearly separated from the base prompt (comes after it).
    expect(provider.systems[0]!.indexOf("read before writing")).toBeGreaterThan(
      provider.systems[0]!.indexOf(general.systemPrompt),
    );
  });

  it("leaves the system prompt unchanged when no suffix is given", async () => {
    const provider = new CapturingProvider();
    await run(provider, {});
    expect(provider.systems[0]).toBe(general.systemPrompt);
  });

  it("emits one lessons_applied event (with the ids) before any text", async () => {
    const provider = new CapturingProvider();
    const events = await run(provider, { systemSuffix: "x", appliedLessonIds: ["L1", "L2"] });
    const applied = events.filter((e) => e.type === "lessons_applied");
    expect(applied).toHaveLength(1);
    expect((applied[0] as Extract<SseEvent, { type: "lessons_applied" }>).ids).toEqual(["L1", "L2"]);
    // It precedes the first text delta.
    expect(events.findIndex((e) => e.type === "lessons_applied")).toBeLessThan(
      events.findIndex((e) => e.type === "text"),
    );
  });

  it("emits no lessons_applied event when no ids are applied", async () => {
    const provider = new CapturingProvider();
    const events = await run(provider, {});
    expect(events.some((e) => e.type === "lessons_applied")).toBe(false);
  });
});

describe("consumeChatRun — persisting applied lessons (item 3)", () => {
  async function* streamWithLessons(ids: string[]): AsyncIterable<SseEvent> {
    yield { type: "lessons_applied", ids };
    yield { type: "text", delta: "the answer" };
    yield { type: "done" };
  }
  async function* streamNoLessons(): AsyncIterable<SseEvent> {
    yield { type: "text", delta: "the answer" };
    yield { type: "done" };
  }

  it("AT: applied lesson ids are persisted on the assistant turn and survive a reload", async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "vs-reinject-sess-"));
    try {
      const sessions = new SessionStore(path.join(dir, "sessions"));
      sessions.create({ id: "s1" });
      await consumeChatRun({ session: "s1", sessions, broadcast: () => undefined, events: streamWithLessons(["L1", "L2"]) });

      // Read back with a FRESH store (the reload path).
      const turns = new SessionStore(path.join(dir, "sessions")).load("s1").turns;
      const assistant = turns.find((t) => t.message.role === "assistant");
      expect(assistant?.message.content).toBe("the answer");
      expect(assistant?.message.lessonsApplied).toEqual(["L1", "L2"]);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it("does not add lessonsApplied when no lessons were applied", async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "vs-reinject-sess-"));
    try {
      const sessions = new SessionStore(path.join(dir, "sessions"));
      sessions.create({ id: "s2" });
      await consumeChatRun({ session: "s2", sessions, broadcast: () => undefined, events: streamNoLessons() });
      const assistant = sessions.load("s2").turns.find((t) => t.message.role === "assistant");
      expect(assistant?.message.lessonsApplied).toBeUndefined();
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
});
