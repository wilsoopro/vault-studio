import { describe, it, expect, vi } from "vitest";
import { webFetchTool } from "./web.js";
import { Sandbox } from "../sandbox.js";
import type { ToolContext } from "../registry.js";

const LIMIT = 1024 * 1024;
function context(fetchImpl: typeof fetch, signal?: AbortSignal): ToolContext {
  return { sandbox: new Sandbox([process.cwd()]), memoryDir: "", todos: { items: [] }, fetchImpl, signal };
}
const run = (ctx: ToolContext) => webFetchTool.run({ url: "https://example.test/body" }, ctx);

function bodyStream(chunks: Uint8Array[]) {
  let reads = 0;
  const cancelled = vi.fn();
  const body = new ReadableStream<Uint8Array>({
    pull(controller) {
      const chunk = chunks[reads++];
      if (chunk) controller.enqueue(chunk);
      else controller.close();
    },
    cancel: cancelled,
  }, { highWaterMark: 0 });
  return { body, cancelled, reads: () => reads };
}

describe("web_fetch bounded reads and cancellation", () => {
  it("does not issue a request when the run is already cancelled", async () => {
    const fetchImpl = vi.fn<typeof fetch>(async () => new Response("must not run"));
    await expect(run(context(fetchImpl, AbortSignal.abort(new Error("stopped"))))).rejects.toThrow("stopped");
    expect(fetchImpl).not.toHaveBeenCalled();
  });

  it("passes active cancellation to fetch, not only to the caller waiting for it", async () => {
    const controller = new AbortController();
    const fetchImpl = vi.fn<typeof fetch>(async (_url, init) => {
      if (!init?.signal) return new Response("not cancelled");
      return new Promise<Response>((_resolve, reject) => {
        init.signal!.addEventListener("abort", () => reject(init.signal!.reason), { once: true });
      });
    });
    const pending = run(context(fetchImpl, controller.signal));
    const rejected = expect(pending).rejects.toThrow("stopped");
    controller.abort(new Error("stopped"));
    await rejected;
    expect(fetchImpl.mock.calls[0]![1]?.signal?.aborted).toBe(true);
    expect(fetchImpl.mock.calls[0]![1]?.signal?.reason).toBe(controller.signal.reason);
  });

  it("does not follow a redirect after cancellation, and discards its body", async () => {
    const controller = new AbortController();
    const redirect = bodyStream([new Uint8Array([65])]);
    const fetchImpl = vi.fn<typeof fetch>(async () => {
      controller.abort(new Error("stopped"));
      return new Response(redirect.body, { status: 302, headers: { location: "/next" } });
    });
    await expect(run(context(fetchImpl, controller.signal))).rejects.toThrow("stopped");
    expect(fetchImpl).toHaveBeenCalledTimes(1);
    expect(redirect.cancelled).toHaveBeenCalledOnce();
  });

  it("discards redirect bodies before fetching the next validated URL", async () => {
    const redirect = bodyStream([new Uint8Array([65])]);
    const fetchImpl = vi.fn<typeof fetch>()
      .mockResolvedValueOnce(new Response(redirect.body, { status: 302, headers: { location: "/next" } }))
      .mockImplementationOnce(async () => {
        expect(redirect.cancelled).toHaveBeenCalledOnce();
        return new Response("destination");
      });
    expect(await run(context(fetchImpl))).toEqual({ result: "[200]\ndestination", isError: false });
    expect(fetchImpl.mock.calls[1]![0]).toBe("https://example.test/next");
  });

  it("bounds consumed bytes and cancels the unread stream instead of buffering it all", async () => {
    const stream = bodyStream(Array.from({ length: 32 }, () => new Uint8Array(64 * 1024).fill(65)));
    const result = await run(context(async () => new Response(stream.body)));
    expect(stream.reads()).toBe(16);
    expect(stream.cancelled).toHaveBeenCalledOnce();
    expect(result).toEqual({ result: `[200]\n${"A".repeat(LIMIT)}\n[truncated]`, isError: false });
  });

  it("caps UTF-8 bytes rather than characters and drops an incomplete final code point", async () => {
    const stream = bodyStream([new TextEncoder().encode("€".repeat(LIMIT))]);
    const result = await run(context(async () => new Response(stream.body)));
    expect(result.result).toBe(`[200]\n${"€".repeat(Math.floor(LIMIT / 3))}\n[truncated]`);
    expect(stream.cancelled).toHaveBeenCalledOnce();
  });

  it("decodes multibyte characters split across chunks and retains HTTP errors", async () => {
    const bytes = new TextEncoder().encode("a€b");
    const stream = bodyStream([bytes.slice(0, 2), bytes.slice(2, 3), bytes.slice(3)]);
    expect(await run(context(async () => new Response(stream.body, { status: 404 })))).toEqual({
      result: "[404]\na€b", isError: true,
    });
  });

  it("cancels a pending body read when the run stops, even for an injected stream", async () => {
    const controller = new AbortController();
    const cancelled = vi.fn();
    let reading!: () => void;
    const started = new Promise<void>((resolve) => { reading = resolve; });
    const body = new ReadableStream<Uint8Array>({ pull() { reading(); }, cancel: cancelled });
    const pending = run(context(async () => new Response(body), controller.signal));
    const rejected = expect(pending).rejects.toThrow("stopped during body");
    await started;
    controller.abort(new Error("stopped during body"));
    await rejected;
    expect(cancelled).toHaveBeenCalledOnce();
    expect(body.locked).toBe(false);
  });

  it("preserves a body error and releases its reader", async () => {
    const body = new ReadableStream<Uint8Array>({
      pull(controller) { controller.error(new Error("broken stream")); },
    });
    await expect(run(context(async () => new Response(body)))).rejects.toThrow("broken stream");
    expect(body.locked).toBe(false);
  });

  it("handles a response without a body", async () => {
    expect(await run(context(async () => new Response(null, { status: 204 })))).toEqual({
      result: "[204]\n", isError: false,
    });
  });

  it("bounds a redirect without a Location header rather than draining its body", async () => {
    const stream = bodyStream([new Uint8Array(LIMIT + 1).fill(65)]);
    const result = await run(context(async () => new Response(stream.body, { status: 302 })));
    expect(result).toEqual({ result: `[302]\n${"A".repeat(LIMIT)}\n[truncated]`, isError: true });
    expect(stream.cancelled).toHaveBeenCalledOnce();
  });
});


describe("web_fetch mapped IPv4 host boundaries", () => {
  const privateHosts = [
    "::ffff:0.0.0.1", "::ffff:127.0.0.1", "::ffff:10.0.0.1",
    "::ffff:169.254.169.254", "::ffff:172.16.0.1", "::ffff:172.31.255.255",
    "::ffff:192.168.1.1", "::ffff:100.64.0.1", "::ffff:100.127.255.255",
    "::ffff:7f00:1", "0:0:0:0:0:ffff:a9fe:a9fe",
  ];
  it.each(privateHosts)("refuses URL-normalised private address %s before fetch", async (host) => {
    const fetchImpl = vi.fn<typeof fetch>(async () => new Response("must not be read"));
    const result = await webFetchTool.run({ url: `http://[${host}]/` }, context(fetchImpl));
    expect(result.isError).toBe(true);
    expect(result.result).toContain("refusing to fetch");
    expect(fetchImpl).not.toHaveBeenCalled();
  });

  it.each(["::ffff:127.0.0.1", "::ffff:169.254.169.254"])("refuses redirect to %s before the second fetch", async (host) => {
    const fetchImpl = vi.fn<typeof fetch>(async () => new Response(null, {
      status: 302, headers: { location: `http://[${host}]/` },
    }));
    const result = await run(context(fetchImpl));
    expect(result.isError).toBe(true);
    expect(result.result).toContain("refusing to fetch");
    expect(fetchImpl).toHaveBeenCalledOnce();
  });

  it.each(["::ffff:8.8.8.8", "::ffff:172.32.0.1", "::ffff:100.128.0.1", "2606:4700:4700::1111"])("keeps public-address control %s usable", async (host) => {
    const fetchImpl = vi.fn<typeof fetch>(async () => new Response("public control"));
    const result = await webFetchTool.run({ url: `http://[${host}]/` }, context(fetchImpl));
    expect(result.isError).toBe(false);
    expect(result.result).toContain("public control");
    expect(fetchImpl).toHaveBeenCalledOnce();
  });

  it("retains the explicit private-fetch opt-in", async () => {
    const fetchImpl = vi.fn<typeof fetch>(async () => new Response("explicit opt-in"));
    const result = await webFetchTool.run({ url: "http://[::ffff:127.0.0.1]/" }, {
      ...context(fetchImpl), allowPrivateFetch: true,
    });
    expect(result.isError).toBe(false);
    expect(fetchImpl).toHaveBeenCalledOnce();
  });
});
