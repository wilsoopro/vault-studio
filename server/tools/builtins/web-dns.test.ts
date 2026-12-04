import { afterEach, describe, expect, it, vi } from "vitest";
import dns from "node:dns";
import http from "node:http";
import { once } from "node:events";
import { webFetchTool, createFetchLookup } from "./web.js";
import { Sandbox } from "../sandbox.js";
import type { ToolContext } from "../registry.js";

const ctx = (signal?: AbortSignal): ToolContext => ({ sandbox: new Sandbox([process.cwd()]), memoryDir: "", todos: { items: [] }, signal });
const servers: http.Server[] = [];
afterEach(async () => {
  vi.restoreAllMocks();
  for (const server of servers.splice(0)) {
    server.closeAllConnections();
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
});
async function serve(handler: http.RequestListener) {
  const server = http.createServer(handler);
  servers.push(server);
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  return { server, port: (server.address() as { port: number }).port };
}
function resolveTo(address: string, family = 4) {
  return vi.spyOn(dns, "lookup").mockImplementation(((_host: string, options: dns.LookupOptions, callback: (...args: unknown[]) => void) => {
    queueMicrotask(() => options.all ? callback(null, [{ address, family }]) : callback(null, address, family));
  }) as typeof dns.lookup);
}

describe("web_fetch connection-time DNS boundary", () => {
  it("refuses hostname-to-loopback before our local server receives a request", async () => {
    let requests = 0;
    const { port } = await serve((_req, res) => { requests++; res.end("private fixture"); });
    const lookup = resolveTo("127.0.0.1");
    const result = await webFetchTool.run({ url: `http://dns-boundary.test:${port}/` }, ctx()).catch((error: Error) => ({ result: error.message, isError: true }));
    expect(result.isError).toBe(true);
    expect(result.result).toContain("refusing to fetch");
    expect(requests).toBe(0);
    expect(lookup).toHaveBeenCalledOnce();
  });

  it("keeps explicit private opt-in and the original Host header", async () => {
    let host: string | undefined;
    const { port } = await serve((req, res) => { host = req.headers.host; res.end("local control"); });
    const lookup = resolveTo("127.0.0.1");
    const result = await webFetchTool.run({ url: `http://dns-control.test:${port}/` }, { ...ctx(), allowPrivateFetch: true });
    expect(result).toEqual({ result: "[200]\nlocal control", isError: false });
    expect(host).toBe(`dns-control.test:${port}`);
    expect(lookup).toHaveBeenCalledOnce();
  });

  it("cancels a pending response and closes the socket", async () => {
    let started!: () => void;
    const ready = new Promise<void>((resolve) => { started = resolve; });
    let closed!: () => void;
    const disconnected = new Promise<void>((resolve) => { closed = resolve; });
    const { port } = await serve((req, res) => { req.socket.once("close", closed); res.writeHead(200); res.write("pending"); started(); });
    const controller = new AbortController();
    const pending = webFetchTool.run({ url: `http://127.0.0.1:${port}/` }, { ...ctx(controller.signal), allowPrivateFetch: true });
    const rejected = expect(pending).rejects.toThrow();
    await ready;
    controller.abort(new Error("cancel fixture"));
    await rejected;
    await disconnected;
  });

  it("destroys a truncated response instead of retaining the socket", async () => {
    let closed!: () => void;
    const disconnected = new Promise<void>((resolve) => { closed = resolve; });
    const { port } = await serve((req, res) => { req.socket.once("close", closed); res.writeHead(200); res.write(Buffer.alloc(1024 * 1024 + 1, 65)); });
    const result = await webFetchTool.run({ url: `http://127.0.0.1:${port}/` }, { ...ctx(), allowPrivateFetch: true });
    expect(result.result).toContain("[truncated]");
    await disconnected;
  });

  it.each([204, 205, 304])("handles bodyless HTTP %s", async (status) => {
    const { port } = await serve((_req, res) => { res.writeHead(status); res.end(); });
    const result = await webFetchTool.run({ url: `http://127.0.0.1:${port}/` }, { ...ctx(), allowPrivateFetch: true });
    expect(result).toEqual({ result: `[${status}]\n`, isError: status === 304 });
  });
});

describe("connection-time resolver policy", () => {
  const addresses = [{ address: "8.8.8.8", family: 4 }, { address: "2606:4700:4700::1111", family: 6 }];
  function resolver(rows: dns.LookupAddress[], error: NodeJS.ErrnoException | null = null) {
    return vi.fn((_host: string, _options: dns.LookupOptions, callback: (error: NodeJS.ErrnoException | null, rows: dns.LookupAddress[]) => void) => callback(error, rows));
  }
  it("supplies exactly the checked addresses to the socket without another DNS lookup", () => {
    const resolve = resolver(addresses);
    const callback = vi.fn();
    createFetchLookup(false, resolve as unknown as typeof dns.lookup)("public.test", { all: true }, callback);
    expect(resolve).toHaveBeenCalledOnce();
    expect(callback).toHaveBeenCalledWith(null, addresses);
  });
  it("supports single-address callbacks without losing family", () => {
    const callback = vi.fn();
    createFetchLookup(false, resolver(addresses) as unknown as typeof dns.lookup)("public.test", {}, callback);
    expect(callback).toHaveBeenCalledWith(null, "8.8.8.8", 4);
  });
  it.each([
    [{ address: "127.0.0.1", family: 4 }],
    [{ address: "::ffff:7f00:1", family: 6 }],
    [{ address: "64:ff9b::a9fe:a9fe", family: 6 }],
    [{ address: "2002:7f00:1::", family: 6 }],
    [addresses[0]!, { address: "169.254.169.254", family: 4 }],
  ].map(rows => ({ rows })))("refuses private, translated and mixed DNS answers $rows", ({ rows }) => {
    const callback = vi.fn();
    createFetchLookup(false, resolver(rows) as unknown as typeof dns.lookup)("private.test", { all: true }, callback);
    expect(callback).toHaveBeenCalledWith(expect.objectContaining({ message: expect.stringContaining("refusing to fetch") }), []);
  });
  it.each([[], [{ address: "not-an-ip", family: 4 }], [{ address: "8.8.8.8", family: 6 }]].map(rows => ({ rows })))("refuses invalid answer $rows", ({ rows }) => {
    const callback = vi.fn();
    createFetchLookup(false, resolver(rows) as unknown as typeof dns.lookup)("invalid.test", { all: true }, callback);
    expect(callback).toHaveBeenCalledWith(expect.objectContaining({ message: "DNS returned no valid addresses" }), []);
  });
  it("preserves DNS failure rather than falling back to unchecked fetch", () => {
    const callback = vi.fn();
    const error = Object.assign(new Error("fixture DNS failure"), { code: "ENOTFOUND" });
    createFetchLookup(false, resolver([], error) as unknown as typeof dns.lookup)("absent.test", {}, callback);
    expect(callback).toHaveBeenCalledWith(error, []);
  });
  it("revalidates a changed DNS answer on the next connection", () => {
    const resolve = resolver(addresses);
    const lookup = createFetchLookup(false, resolve as unknown as typeof dns.lookup);
    const callback = vi.fn();
    lookup("changing.test", { all: true }, callback);
    resolve.mockImplementationOnce((_host, _opts, cb) => cb(null, [{ address: "127.0.0.1", family: 4 }]));
    lookup("changing.test", { all: true }, callback);
    expect(callback.mock.calls[0]).toEqual([null, addresses]);
    expect(callback.mock.calls[1]).toEqual([expect.any(Error), []]);
    expect(resolve).toHaveBeenCalledTimes(2);
  });
});

describe("native fetch transport contracts", () => {
  it("requests identity encoding and rejects unexpected compressed bytes", async () => {
    let encoding: string | undefined;
    const { port } = await serve((req, res) => { encoding = req.headers["accept-encoding"]; res.writeHead(200, { "content-encoding": "gzip" }); res.end("not decoded"); });
    await expect(webFetchTool.run({ url: `http://127.0.0.1:${port}/` }, { ...ctx(), allowPrivateFetch: true })).rejects.toThrow("compressed content");
    expect(encoding).toBe("identity");
  });
  it("rejects credentials before invoking even an injected fetch", async () => {
    const fetchImpl = vi.fn<typeof fetch>();
    const result = await webFetchTool.run({ url: "https://name:password@public.test/" }, { ...ctx(), fetchImpl });
    expect(result.isError).toBe(true);
    expect(fetchImpl).not.toHaveBeenCalled();
  });
  it("cancels while lookup is pending, without connecting on a late DNS answer", async () => {
    let requests = 0;
    const { port } = await serve((_req, res) => { requests++; res.end("must not connect"); });
    let resolve!: (...args: unknown[]) => void;
    let options!: dns.LookupOptions;
    let started!: () => void;
    const ready = new Promise<void>(r => { started = r; });
    vi.spyOn(dns, "lookup").mockImplementation(((_host: string, opts: dns.LookupOptions, callback: (...args: unknown[]) => void) => { options = opts; resolve = callback; started(); }) as typeof dns.lookup);
    const controller = new AbortController();
    const pending = webFetchTool.run({ url: `http://pending.test:${port}/` }, { ...ctx(controller.signal), allowPrivateFetch: true });
    const rejected = expect(pending).rejects.toThrow();
    await ready;
    controller.abort();
    await rejected;
    if (options.all) resolve(null, [{ address: "127.0.0.1", family: 4 }]); else resolve(null, "127.0.0.1", 4);
    await new Promise<void>(resolve => setImmediate(resolve));
    expect(requests).toBe(0);
  });
});
