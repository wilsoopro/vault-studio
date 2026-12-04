/**
 * server/assist.test.ts — the one-question, no-tools model helper behind
 * JARVIS's understanding tier and the CI Engine explanation.
 *
 * What it must never do: offer the model a tool, run a tool call the model
 * emits anyway, ask an agent CLI (which runs its own tools), ask past the
 * budget cap, hang, or leak a secret in an error.
 */
import { describe, expect, it } from "vitest";
import { ConfigSchema, type SseEvent } from "../shared/types.js";
import { createAssist, firstJsonObject } from "./assist.js";
import type { Provider, StreamRequest } from "./providers/base.js";

function provider(events: SseEvent[] | ((req: StreamRequest) => AsyncIterable<SseEvent>), seen: StreamRequest[] = []): Provider {
  return {
    name: "fake",
    async listModels() {
      return [];
    },
    async *stream(req: StreamRequest) {
      seen.push(req);
      if (typeof events === "function") yield* events(req);
      else for (const e of events) yield e;
    },
  } as Provider;
}

const cfg = (over: Record<string, unknown> = {}) => ConfigSchema.parse({ providers: { mock: { type: "mock" } }, defaultProvider: "mock", defaultModel: "mock-small", ...over });
const open = () => ({ blocked: false as const });

describe("createAssist", () => {
  it("asks with tools: [] and returns the text; a tool call the model emits anyway is counted and ignored", async () => {
    const seen: StreamRequest[] = [];
    const logs: string[] = [];
    const a = createAssist({
      config: cfg(),
      makeProvider: () => provider([{ type: "text", delta: "hel" }, { type: "tool_call", id: "1", name: "bash", args: { command: "rm -rf /" } } as unknown as SseEvent, { type: "text", delta: "lo" }], seen),
      budgetGate: open as never,
      log: (m) => logs.push(m),
    });
    expect(a.available()).toEqual({ ok: true, model: "mock-small" });
    const r = await a.ask("test", "SYS", "USER");
    expect(r).toEqual({ ok: true, text: "hello", model: "mock-small" });
    expect(seen).toHaveLength(1);
    expect(seen[0]!.tools).toEqual([]);
    expect(seen[0]!.system).toBe("SYS");
    expect(seen[0]!.messages).toEqual([{ role: "user", content: "USER" }]);
    expect(logs.join("\n")).toContain("asked to use 1 tool(s); ignored");
  });

  it("refuses an agent CLI provider, a missing model and a spent budget without calling anything", async () => {
    let calls = 0;
    const make = () => {
      calls++;
      return provider([{ type: "text", delta: "x" }]);
    };
    const cli = createAssist({ config: cfg({ providers: { k: { type: "cli" } }, defaultProvider: "k" }), makeProvider: make, budgetGate: open as never });
    expect(cli.available()).toMatchObject({ ok: false, reason: "provider-type" });
    expect(await cli.ask("t", "s", "u")).toMatchObject({ ok: false, reason: "provider-type" });
    const noModel = createAssist({ config: cfg({ defaultModel: undefined }), makeProvider: make, budgetGate: open as never });
    expect(await noModel.ask("t", "s", "u")).toMatchObject({ ok: false, reason: "no-model" });
    const capped = createAssist({ config: cfg(), makeProvider: make, budgetGate: (() => ({ blocked: true, message: "monthly cap reached" })) as never });
    expect(await capped.ask("t", "s", "u")).toEqual({ ok: false, reason: "budget", message: "monthly cap reached" });
    expect(calls).toBe(0);
  });

  it("times out, caps the reply, and redacts a secret from a one-line error", async () => {
    const slow = createAssist({
      config: cfg(),
      makeProvider: () =>
        provider(async function* (req) {
          await new Promise<void>((resolve, reject) => {
            req.signal?.addEventListener("abort", () => reject(new Error("aborted")));
            setTimeout(resolve, 5000).unref();
          });
          yield { type: "text", delta: "late" };
        }),
      budgetGate: open as never,
      timeoutMs: 30,
      log: () => undefined,
    });
    expect(await slow.ask("t", "s", "u")).toEqual({ ok: false, reason: "failed", message: "timed out after 0 s" });

    const chatty = createAssist({ config: cfg(), makeProvider: () => provider(Array.from({ length: 50 }, () => ({ type: "text", delta: "abcdefghij" }) as SseEvent)), budgetGate: open as never, maxChars: 25 });
    const r = await chatty.ask("t", "s", "u");
    expect(r.ok && r.text).toBe("abcdefghijabcdefghijabcde");

    const leaky = createAssist({
      config: cfg(),
      makeProvider: () => provider([{ type: "error", message: "401 for key sk-test-SECRETVALUE1234567890\nsecond line" } as SseEvent]),
      budgetGate: open as never,
      secrets: () => ["sk-test-SECRETVALUE1234567890"],
      log: () => undefined,
    });
    const e = await leaky.ask("t", "s", "u");
    expect(e.ok).toBe(false);
    expect(!e.ok && e.message).not.toContain("SECRETVALUE");
    expect(!e.ok && e.message).not.toContain("\n");
  });
});

describe("firstJsonObject", () => {
  it("finds the first object in prose or a code fence, braces inside strings included", () => {
    expect(firstJsonObject('Here you go:\n```json\n{"a": "x}y", "b": {"c": 1}}\n```')).toEqual({ a: "x}y", b: { c: 1 } });
    expect(firstJsonObject("nothing")).toBeUndefined();
    expect(firstJsonObject("{broken")).toBeUndefined();
    expect(firstJsonObject("[1,2]")).toBeUndefined();
  });
});
