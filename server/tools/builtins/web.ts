/**
 * server/tools/builtins/web.ts — fetch a URL (http/https only), with a response
 * size cap and SSRF guards. The fetch implementation is injectable
 * (ctx.fetchImpl) so tests run with a fake and never hit the network.
 *
 * SSRF: `web_fetch` is readOnly, so it AUTO-APPROVES under trust-reads/trust/
 * yolo — a bad model or injected content could otherwise point it at the cloud
 * metadata endpoint (169.254.169.254) or a loopback/RFC1918 service and exfil
 * the AWS creds the default Bedrock provider uses, with no human in the loop.
 * By default the tool therefore refuses loopback, link-local (incl. IMDS) and
 * private/unique-local hosts, and it re-validates EVERY redirect hop (redirects
 * are followed manually). An operator who genuinely needs a private target sets
 * ctx.allowPrivateFetch — a deliberate opt-in, never the default.
 */
import { BlockList, isIP, type LookupFunction } from "node:net";
import dns from "node:dns";
import http from "node:http";
import https from "node:https";
import { Readable } from "node:stream";
import type { Tool, ToolOutput } from "../registry.js";

const MAX_BYTES = 1024 * 1024;
const MAX_REDIRECTS = 5;

const blockedIPv4 = new BlockList();
for (const [network, prefix] of [
  ["0.0.0.0", 8], ["127.0.0.0", 8], ["10.0.0.0", 8],
  ["169.254.0.0", 16], ["172.16.0.0", 12], ["192.168.0.0", 16], ["100.64.0.0", 10],
  ["192.0.0.0", 24], ["198.18.0.0", 15], ["224.0.0.0", 4], ["240.0.0.0", 4],
] as const) blockedIPv4.addSubnet(network, prefix, "ipv4");

const blockedIPv6 = new BlockList();
for (const [network, prefix] of [
  ["::", 96], ["64:ff9b::", 96], ["64:ff9b:1::", 48], ["2002::", 16],
  ["2001::", 32], ["fc00::", 7], ["fe80::", 10], ["fec0::", 10], ["ff00::", 8],
] as const) blockedIPv6.addSubnet(network, prefix, "ipv6");

function isBlockedIPv4(ip: string): boolean {
  return blockedIPv4.check(ip, "ipv4");
}

/** IPv6 literal -> true when loopback/link-local/unique-local or a blocked mapped v4. */
function isBlockedIPv6(literal: string): boolean {
  let h = literal.toLowerCase();
  if (h.startsWith("[") && h.endsWith("]")) h = h.slice(1, -1);
  const pct = h.indexOf("%"); // strip a zone id (fe80::1%eth0)
  if (pct !== -1) h = h.slice(0, pct);
  if (!h.includes(":")) return false; // not IPv6
  // URL normalises mapped IPv4 to hex; BlockList matches it against the IPv4 ranges.
  if (blockedIPv4.check(h, "ipv6") || blockedIPv6.check(h, "ipv6")) return true;
  if (h === "::1" || h === "::") return true; // loopback / unspecified
  // IPv4-mapped/-compatible: ::ffff:a.b.c.d or ::a.b.c.d
  const mapped = h.match(/(\d{1,3}\.\d{1,3}\.\d{1,3}\.\d{1,3})$/);
  if (mapped && isBlockedIPv4(mapped[1]!)) return true;
  const first = h.split(":")[0] ?? "";
  if (/^fe[89ab]/.test(first)) return true; // fe80::/10 link-local
  if (/^f[cd]/.test(first)) return true; // fc00::/7 unique-local
  return false;
}

/** True when a URL host must not be fetched (SSRF guard). Exported for tests. */
export function isBlockedFetchHost(hostname: string): boolean {
  const host = hostname.toLowerCase().replace(/\.$/, "");
  if (host === "") return true;
  if (host === "localhost" || host.endsWith(".localhost")) return true;
  if (host === "metadata" || host === "metadata.google.internal") return true;
  if (host.includes(":")) return isBlockedIPv6(host); // IPv6 literal (URL keeps brackets)
  if (/^\d{1,3}(\.\d{1,3}){3}$/.test(host)) return isBlockedIPv4(host); // bare IPv4 literal
  return false;
}

export function createFetchLookup(allowPrivate: boolean, resolver: typeof dns.lookup = dns.lookup): LookupFunction {
  return (hostname, options, callback) => {
    resolver(hostname, { ...options, all: true }, (error, addresses) => {
      if (error) return callback(error, []);
      if (addresses.length === 0 || addresses.some(({ address, family }) => isIP(address) !== family)) {
        return callback(new Error("DNS returned no valid addresses"), []);
      }
      if (!allowPrivate && addresses.some(({ address }) => isBlockedFetchHost(address))) {
        return callback(new Error("refusing to fetch a hostname resolving to a private/loopback/link-local host"), []);
      }
      if (options.all) callback(null, addresses);
      else callback(null, addresses[0]!.address, addresses[0]!.family);
    });
  };
}

function requestBody(url: URL, signal: AbortSignal | undefined, allowPrivate: boolean): Promise<Response> {
  return new Promise((resolve, reject) => {
    const request = url.protocol === "https:" ? https.request : http.request;
    const req = request(url, {
      agent: false,
      lookup: createFetchLookup(allowPrivate),
      signal,
      headers: { "accept-encoding": "identity", accept: "*/*", "user-agent": "Vault-Studio", connection: "close" },
    }, (res) => {
      try {
        const encoding = res.headers["content-encoding"];
        if (encoding && encoding.toLowerCase() !== "identity") {
          throw new Error("server returned compressed content despite identity encoding request");
        }
        const headers = new Headers();
        for (let i = 0; i < res.rawHeaders.length; i += 2) headers.append(res.rawHeaders[i]!, res.rawHeaders[i + 1]!);
        const status = res.statusCode ?? 502;
        const bodyless = status === 204 || status === 205 || status === 304;
        const body = bodyless ? null : Readable.toWeb(res) as ReadableStream<Uint8Array>;
        if (bodyless) res.destroy();
        resolve(new Response(body, { status, headers }));
      } catch (error) {
        res.destroy();
        reject(error);
      }
    });
    req.on("error", reject);
    req.once("upgrade", (_res, socket) => {
      socket.destroy();
      reject(new Error("protocol upgrades are not supported"));
    });
    req.end();
  });
}

async function readBody(res: Response, signal?: AbortSignal): Promise<ToolOutput> {
  if (!res.body) {
    signal?.throwIfAborted();
    return { result: `[${res.status}]\n`, isError: !res.ok };
  }
  const reader = res.body.getReader();
  const decoder = new TextDecoder();
  let bytes = 0;
  let text = "";
  const cancel = () => reader.cancel().catch(() => {
    // A network abort may already have errored the stream; preserve the original error.
  });
  const onAbort = () => { void cancel(); };
  signal?.addEventListener("abort", onAbort, { once: true });
  try {
    while (bytes < MAX_BYTES) {
      signal?.throwIfAborted();
      const { done, value } = await reader.read();
      signal?.throwIfAborted();
      if (done) return { result: `[${res.status}]\n${text}${decoder.decode()}`, isError: !res.ok };
      const chunk = value.subarray(0, MAX_BYTES - bytes);
      bytes += chunk.byteLength;
      text += decoder.decode(chunk, { stream: true });
    }
    // Do not read another chunk or flush a code point split by the byte cap.
    return { result: `[${res.status}]\n${text}\n[truncated]`, isError: !res.ok };
  } finally {
    signal?.removeEventListener("abort", onAbort);
    await cancel();
    reader.releaseLock();
  }
}

export const webFetchTool: Tool = {
  name: "web_fetch",
  description: "Fetch an http(s) URL and return its text body (size-capped).",
  readOnly: true,
  inputSchema: {
    type: "object",
    properties: { url: { type: "string" } },
    required: ["url"],
  },
  async run(args, ctx) {
    ctx.signal?.throwIfAborted();
    const url = String(args["url"] ?? "");
    let current: URL;
    try {
      current = new URL(url);
    } catch {
      return { result: `invalid url: ${url}`, isError: true };
    }
    const allowPrivate = ctx.allowPrivateFetch === true;
    const signal = AbortSignal.any([...(ctx.signal ? [ctx.signal] : []), AbortSignal.timeout(30_000)]);

    for (let hop = 0; hop <= MAX_REDIRECTS; hop++) {
      if (current.protocol !== "http:" && current.protocol !== "https:") {
        return { result: `only http/https are allowed (got ${current.protocol})`, isError: true };
      }
      if (current.username || current.password) return { result: "credential-bearing URLs are not allowed", isError: true };
      if (!allowPrivate && isBlockedFetchHost(current.hostname)) {
        return {
          result: `refusing to fetch a private/loopback/link-local host: ${current.hostname} (set allowPrivateFetch to override)`,
          isError: true,
        };
      }
      // Follow redirects manually so each hop's host is re-validated before we
      // connect to it (a 30x to 169.254.169.254 must not slip past the guard).
      signal.throwIfAborted();
      const res = ctx.fetchImpl
        ? await ctx.fetchImpl(current.toString(), { redirect: "manual", signal })
        : await requestBody(current, signal, allowPrivate);
      if (res.status >= 300 && res.status < 400) {
        const loc = res.headers?.get?.("location");
        if (!loc) return readBody(res, signal);
        await res.body?.cancel();
        signal.throwIfAborted();
        if (hop === MAX_REDIRECTS) {
          return { result: `too many redirects (> ${MAX_REDIRECTS})`, isError: true };
        }
        try {
          current = new URL(loc, current);
        } catch {
          return { result: `invalid redirect location: ${loc}`, isError: true };
        }
        continue;
      }
      return readBody(res, signal);
    }
    return { result: `too many redirects (> ${MAX_REDIRECTS})`, isError: true };
  },
};
