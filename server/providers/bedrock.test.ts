import { describe, it, expect } from "vitest";
import { BedrockProvider, type BedrockDeps } from "./bedrock.js";
import type { SseEvent } from "../../shared/types.js";

async function collect(it: AsyncIterable<SseEvent>): Promise<SseEvent[]> {
  const out: SseEvent[] = [];
  for await (const e of it) out.push(e);
  return out;
}

/** Build a scripted Converse stream + list responses as a fake deps bundle. */
function fakeDeps(streamEvents: unknown[]): BedrockDeps {
  const runtime = {
    async send() {
      return {
        stream: (async function* () {
          for (const e of streamEvents) yield e;
        })(),
      };
    },
  };
  const control = {
    async send(cmd: { constructor: { name: string } }) {
      if (cmd.constructor.name === "ListInferenceProfilesCommand") {
        return {
          inferenceProfileSummaries: [{ inferenceProfileId: "us.profile.x", inferenceProfileName: "Profile X" }],
        };
      }
      return { modelSummaries: [{ modelId: "vendor.model-1", modelName: "Model 1" }] };
    },
  };
  return {
    runtime: runtime as unknown as BedrockDeps["runtime"],
    control: control as unknown as BedrockDeps["control"],
  };
}

describe("BedrockProvider", () => {
  it("lists inference profiles and foundation models", async () => {
    const p = new BedrockProvider({ type: "bedrock" }, fakeDeps([]));
    const models = await p.listModels();
    expect(models.map((m) => m.id)).toEqual(["us.profile.x", "vendor.model-1"]);
  });

  it("maps Converse text deltas and usage to SSE events", async () => {
    const p = new BedrockProvider(
      { type: "bedrock" },
      fakeDeps([
        { contentBlockDelta: { delta: { text: "Hel" } } },
        { contentBlockDelta: { delta: { text: "lo" } } },
        { metadata: { usage: { inputTokens: 3, outputTokens: 2 } } },
      ]),
    );
    const events = await collect(p.stream({ model: "m", messages: [{ role: "user", content: "hi" }] }));
    const text = events
      .filter((e): e is Extract<SseEvent, { type: "text" }> => e.type === "text")
      .map((e) => e.delta)
      .join("");
    expect(text).toBe("Hello");
    const usage = events.find((e): e is Extract<SseEvent, { type: "token_usage" }> => e.type === "token_usage");
    expect(usage).toMatchObject({ in: 3, out: 2 });
  });

  it("assembles a streamed tool_use block into a tool_call", async () => {
    const p = new BedrockProvider(
      { type: "bedrock" },
      fakeDeps([
        { contentBlockStart: { start: { toolUse: { toolUseId: "t1", name: "read_file" } } } },
        { contentBlockDelta: { delta: { toolUse: { input: '{"path":' } } } },
        { contentBlockDelta: { delta: { toolUse: { input: '"a.txt"}' } } } },
        { contentBlockStop: {} },
      ]),
    );
    const events = await collect(p.stream({ model: "m", messages: [{ role: "user", content: "x" }] }));
    const call = events.find((e): e is Extract<SseEvent, { type: "tool_call" }> => e.type === "tool_call");
    expect(call).toMatchObject({ id: "t1", name: "read_file", args: { path: "a.txt" } });
  });

  // C1 regression: a multi-turn tool loop must serialize the assistant turn as a
  // toolUse block (never a blank-text ContentBlock, which Converse rejects) and
  // the tool result as a toolResult block keyed by toolUseId.
  it("serializes an assistant tool-call turn and tool result into Converse blocks", async () => {
    let captured: { messages?: unknown[] } = {};
    const runtime = {
      async send(cmd: { input?: { messages?: unknown[] } }) {
        captured = cmd.input ?? {};
        return { stream: (async function* () {})() };
      },
    };
    const control = { async send() { return {}; } };
    const p = new BedrockProvider(
      { type: "bedrock" },
      {
        runtime: runtime as unknown as BedrockDeps["runtime"],
        control: control as unknown as BedrockDeps["control"],
      },
    );
    await collect(
      p.stream({
        model: "m",
        messages: [
          { role: "user", content: "read a.txt" },
          {
            role: "assistant",
            content: "",
            toolCalls: [{ id: "t1", name: "read_file", args: { path: "a.txt" } }],
          },
          { role: "tool", content: "file contents", toolCallId: "t1" },
        ],
      }),
    );
    const turns = (captured.messages ?? []) as { role: string; content: Record<string, unknown>[] }[];
    const assistant = turns.find((t) => t.role === "assistant")!;
    expect(assistant.content).toEqual([
      { toolUse: { toolUseId: "t1", name: "read_file", input: { path: "a.txt" } } },
    ]);
    const toolResultTurn = turns.find((t) => t.content.some((b) => "toolResult" in b))!;
    expect(toolResultTurn.role).toBe("user");
    expect(toolResultTurn.content).toEqual([
      { toolResult: { toolUseId: "t1", content: [{ text: "file contents" }], status: "success" } },
    ]);
    // No turn may carry a blank-text ContentBlock.
    for (const t of turns) {
      for (const b of t.content) {
        if ("text" in b) expect(String(b["text"]).length).toBeGreaterThan(0);
      }
    }
  });

  // D3: a realistic Converse stream delivers the usage metadata AFTER messageStop.
  // The chip data (token_usage) must still be emitted with the right counts.
  it("emits token_usage when metadata follows messageStop (D3)", async () => {
    const p = new BedrockProvider(
      { type: "bedrock" },
      fakeDeps([
        { messageStart: { role: "assistant" } },
        { contentBlockDelta: { delta: { text: "pong" } } },
        { contentBlockStop: {} },
        { messageStop: { stopReason: "end_turn" } },
        { metadata: { usage: { inputTokens: 1016, outputTokens: 5, totalTokens: 1021 }, metrics: { latencyMs: 621 } } },
      ]),
    );
    const events = await collect(p.stream({ model: "m", messages: [{ role: "user", content: "ping" }] }));
    const usage = events.find((e): e is Extract<SseEvent, { type: "token_usage" }> => e.type === "token_usage");
    expect(usage).toMatchObject({ in: 1016, out: 5 });
  });
});

/** A clients factory whose builds are counted and scripted per build (D1). */
function countingFactory(perBuild: (buildNo: number) => BedrockDeps): {
  factory: (cfg: unknown) => BedrockDeps;
  builds: () => number;
} {
  let builds = 0;
  return {
    factory: () => {
      builds += 1;
      return perBuild(builds);
    },
    builds: () => builds,
  };
}

/** Wrap a runtime.send implementation into a BedrockDeps bundle. */
function runtimeDeps(send: () => Promise<{ stream?: AsyncIterable<unknown> }>): BedrockDeps {
  return {
    runtime: { send } as unknown as BedrockDeps["runtime"],
    control: { async send() { return {}; } } as unknown as BedrockDeps["control"],
  };
}

/** An expired-session error shaped like the SDK's typed exception. */
function expiredTokenError(): Error {
  const e = new Error("The security token included in the request is expired");
  (e as { name: string }).name = "ExpiredTokenException";
  return e;
}

describe("BedrockProvider credential refresh + retry (D1)", () => {
  it("drops cached credentials and retries once on an expired-token error", async () => {
    // Build #1 fails auth before any output; build #2 (fresh creds) streams.
    const { factory, builds } = countingFactory((n) =>
      runtimeDeps(async () => {
        if (n === 1) throw expiredTokenError();
        return {
          stream: (async function* () {
            yield { contentBlockDelta: { delta: { text: "pong" } } };
            yield { metadata: { usage: { inputTokens: 1016, outputTokens: 5 } } };
          })(),
        };
      }),
    );
    const p = new BedrockProvider({ type: "bedrock", profile: "example" }, undefined, {
      factory,
      credsMtime: () => 0,
      now: () => 0,
    });
    const events = await collect(p.stream({ model: "m", messages: [{ role: "user", content: "ping" }] }));
    const text = events
      .filter((e): e is Extract<SseEvent, { type: "text" }> => e.type === "text")
      .map((e) => e.delta)
      .join("");
    expect(text).toBe("pong"); // retry succeeded without a restart
    const usage = events.find((e): e is Extract<SseEvent, { type: "token_usage" }> => e.type === "token_usage");
    expect(usage).toMatchObject({ in: 1016, out: 5 });
    expect(builds()).toBe(2); // credentials were re-resolved exactly once
  });

  it("does NOT retry once output has already been streamed", async () => {
    const { factory, builds } = countingFactory(() =>
      runtimeDeps(async () => ({
        stream: (async function* () {
          yield { contentBlockDelta: { delta: { text: "He" } } };
          throw expiredTokenError(); // auth error AFTER a token was streamed
        })(),
      })),
    );
    const p = new BedrockProvider({ type: "bedrock", profile: "example" }, undefined, {
      factory,
      credsMtime: () => 0,
      now: () => 0,
    });
    const seen: string[] = [];
    await expect(
      (async () => {
        for await (const e of p.stream({ model: "m", messages: [{ role: "user", content: "x" }] })) {
          if (e.type === "text") seen.push(e.delta);
        }
      })(),
    ).rejects.toThrow();
    expect(seen.join("")).toBe("He");
    expect(builds()).toBe(1); // never re-resolved — would have duplicated output
  });

  it("re-resolves credentials when the credentials-file mtime changes", async () => {
    let mtime = 1000;
    const { factory, builds } = countingFactory(() => ({
      runtime: { async send() { return { stream: (async function* () {})() }; } } as unknown as BedrockDeps["runtime"],
      control: {
        async send(cmd: { constructor: { name: string } }) {
          if (cmd.constructor.name === "ListInferenceProfilesCommand") return { inferenceProfileSummaries: [] };
          return { modelSummaries: [{ modelId: "vendor.model-1", modelName: "Model 1" }] };
        },
      } as unknown as BedrockDeps["control"],
    }));
    const p = new BedrockProvider({ type: "bedrock", profile: "example" }, undefined, {
      factory,
      credsMtime: () => mtime,
      now: () => 0,
      ttlMs: Number.POSITIVE_INFINITY, // isolate the mtime trigger from the TTL
    });
    await p.listModels();
    await p.listModels();
    expect(builds()).toBe(1); // unchanged file -> cached client reused
    mtime = 2000; // credentials file re-vended
    await p.listModels();
    expect(builds()).toBe(2);
  });

  it("re-resolves credentials after the TTL elapses", async () => {
    let now = 0;
    const { factory, builds } = countingFactory(() => ({
      runtime: { async send() { return { stream: (async function* () {})() }; } } as unknown as BedrockDeps["runtime"],
      control: {
        async send(cmd: { constructor: { name: string } }) {
          if (cmd.constructor.name === "ListInferenceProfilesCommand") return { inferenceProfileSummaries: [] };
          return { modelSummaries: [] };
        },
      } as unknown as BedrockDeps["control"],
    }));
    const p = new BedrockProvider({ type: "bedrock", profile: "example" }, undefined, {
      factory,
      credsMtime: () => 0,
      now: () => now,
      ttlMs: 1000,
    });
    await p.listModels();
    now = 500;
    await p.listModels();
    expect(builds()).toBe(1); // within TTL
    now = 1500;
    await p.listModels();
    expect(builds()).toBe(2); // TTL elapsed
  });

  it("surfaces a clear error when the retry also fails with an auth error", async () => {
    const { factory } = countingFactory(() => runtimeDeps(async () => { throw expiredTokenError(); }));
    const p = new BedrockProvider({ type: "bedrock", profile: "example" }, undefined, {
      factory,
      credsMtime: () => 0,
      now: () => 0,
    });
    await expect(
      (async () => {
        for await (const _ of p.stream({ model: "m", messages: [{ role: "user", content: "x" }] })) {
          /* drain */
        }
      })(),
    ).rejects.toThrow(/refreshed but the request still failed/i);
  });
});
