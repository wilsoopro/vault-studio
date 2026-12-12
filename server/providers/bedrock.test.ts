import { describe, it, expect } from "vitest";
import { BedrockProvider, bedrockChatModels, type BedrockDeps } from "./bedrock.js";
import type { SseEvent } from "../../shared/types.js";
import { bedrockErrorCode } from "../../shared/bedrock.js";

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

  it("offers only models chat can use, each once, grouped by vendor", () => {
    const arn = (id: string, region = "us-east-1") => `arn:aws:bedrock:${region}::foundation-model/${id}`;
    const foundation = [
      // Needs a profile: reached through us.anthropic.sonnet, never offered directly.
      { modelArn: arn("anthropic.sonnet-v1:0"), modelId: "anthropic.sonnet-v1:0", modelName: "Sonnet", providerName: "Anthropic", outputModalities: ["TEXT" as const], responseStreamingSupported: true, inferenceTypesSupported: ["PROVISIONED" as const], modelLifecycle: { status: "ACTIVE" as const } },
      // On demand and behind a profile too: offered once, as the profile.
      { modelArn: arn("anthropic.haiku-v1:0"), modelId: "anthropic.haiku-v1:0", modelName: "Haiku", providerName: "Anthropic", outputModalities: ["TEXT" as const], responseStreamingSupported: true, inferenceTypesSupported: ["ON_DEMAND" as const], modelLifecycle: { status: "ACTIVE" as const } },
      // On demand, no profile: offered directly.
      { modelArn: arn("meta.llama-v1:0"), modelId: "meta.llama-v1:0", modelName: "Llama", providerName: "Meta", outputModalities: ["TEXT" as const], responseStreamingSupported: true, inferenceTypesSupported: ["ON_DEMAND" as const] },
      // Cannot chat: embeddings, images, no streaming, legacy.
      { modelArn: arn("amazon.embed-v2:0"), modelId: "amazon.embed-v2:0", modelName: "Embed", providerName: "Amazon", outputModalities: ["EMBEDDING" as const], inferenceTypesSupported: ["ON_DEMAND" as const] },
      { modelArn: arn("stability.image-v1:0"), modelId: "stability.image-v1:0", modelName: "Image", providerName: "Stability AI", outputModalities: ["IMAGE" as const], inferenceTypesSupported: ["ON_DEMAND" as const] },
      { modelArn: arn("vendor.nostream-v1"), modelId: "vendor.nostream-v1", modelName: "No stream", providerName: "Vendor", outputModalities: ["TEXT" as const], responseStreamingSupported: false },
      { modelArn: arn("vendor.old-v1"), modelId: "vendor.old-v1", modelName: "Old", providerName: "Vendor", outputModalities: ["TEXT" as const], modelLifecycle: { status: "LEGACY" as const } },
    ];
    const profiles = [
      { inferenceProfileId: "us.anthropic.sonnet-v1:0", inferenceProfileName: "US Sonnet", description: "Routes to Sonnet in two US regions", status: "ACTIVE" as const, inferenceProfileArn: "x", type: "SYSTEM_DEFINED" as const, models: [{ modelArn: arn("anthropic.sonnet-v1:0") }, { modelArn: arn("anthropic.sonnet-v1:0", "us-west-2") }] },
      { inferenceProfileId: "us.anthropic.haiku-v1:0", inferenceProfileName: "US Haiku", status: "ACTIVE" as const, inferenceProfileArn: "x", type: "SYSTEM_DEFINED" as const, models: [{ modelArn: arn("anthropic.haiku-v1:0") }] },
      // Behind it only an embedding model: dropped.
      { inferenceProfileId: "us.amazon.embed-v2:0", inferenceProfileName: "US Embed", status: "ACTIVE" as const, inferenceProfileArn: "x", type: "SYSTEM_DEFINED" as const, models: [{ modelArn: arn("amazon.embed-v2:0") }] },
      // Its model is not described in this region: kept, vendor read from its id.
      { inferenceProfileId: "eu.anthropic.opus-v1:0", inferenceProfileName: "EU Opus", status: "ACTIVE" as const, inferenceProfileArn: "x", type: "SYSTEM_DEFINED" as const, models: [{ modelArn: arn("anthropic.opus-v1:0", "eu-west-1") }] },
      // A duplicate id is offered once.
      { inferenceProfileId: "us.anthropic.haiku-v1:0", inferenceProfileName: "US Haiku again", status: "ACTIVE" as const, inferenceProfileArn: "x", type: "SYSTEM_DEFINED" as const, models: [] },
    ];
    const models = bedrockChatModels(profiles, foundation);
    expect(models).toEqual([
      { id: "us.anthropic.sonnet-v1:0", label: "US Sonnet", provider: "bedrock", description: "Routes to Sonnet in two US regions", family: "Anthropic" },
      { id: "us.anthropic.haiku-v1:0", label: "US Haiku", provider: "bedrock", family: "Anthropic" },
      { id: "eu.anthropic.opus-v1:0", label: "EU Opus", provider: "bedrock", family: "Anthropic" },
      { id: "meta.llama-v1:0", label: "Llama", provider: "bedrock", family: "Meta" },
    ]);
  });

  it("reads every page of inference profiles", async () => {
    const pages = [
      { inferenceProfileSummaries: [{ inferenceProfileId: "us.a.one", inferenceProfileName: "One" }], nextToken: "t2" },
      { inferenceProfileSummaries: [{ inferenceProfileId: "us.a.two", inferenceProfileName: "Two" }] },
    ];
    const tokens: (string | undefined)[] = [];
    const control = {
      async send(cmd: { constructor: { name: string }; input?: { nextToken?: string } }) {
        if (cmd.constructor.name === "ListInferenceProfilesCommand") {
          tokens.push(cmd.input?.nextToken);
          return pages[tokens.length - 1];
        }
        return { modelSummaries: [] };
      },
    };
    const p = new BedrockProvider({ type: "bedrock" }, { runtime: fakeDeps([]).runtime, control: control as unknown as BedrockDeps["control"] });
    expect((await p.listModels()).map((m) => m.id)).toEqual(["us.a.one", "us.a.two"]);
    expect(tokens).toEqual([undefined, "t2"]);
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

  it("keeps the service error as the cause of the clear error, so its code can be read", async () => {
    const expired = Object.assign(new Error("The security token included in the request is invalid."), { name: "UnrecognizedClientException" });
    const control = {
      async send() {
        throw expired;
      },
    };
    const deps = { runtime: {}, control } as unknown as BedrockDeps;
    const p = new BedrockProvider({ type: "bedrock" }, undefined, { factory: () => deps, credsMtime: () => 0 });
    const err = await p.listModels().then(
      () => undefined,
      (e: unknown) => e as Error,
    );
    expect(err?.cause).toBe(expired);
    expect(bedrockErrorCode(err)).toBe("unrecognized");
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
