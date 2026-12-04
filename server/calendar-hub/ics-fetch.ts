/**
 * server/calendar-hub/ics-fetch.ts — check and fetch an ICS feed address
 * (decision D12). The address is a CREDENTIAL (a Google "secret address"
 * gives read access to the whole calendar), so:
 *  - only https: is accepted (webcal:/webcals: are rewritten to https:);
 *    refused: credentials in the URL, IP-literal hosts, localhost,
 *    .localhost/.local/.internal, a host with no dot, control characters or
 *    whitespace, and more than 2048 characters;
 *  - plain http://127.0.0.1 is allowed ONLY when the caller passes
 *    allowLoopbackHttp (createApp({ icsAllowLoopbackHttp: true }): tests and
 *    the e2e server). No environment variable turns it on;
 *  - redirects are followed by hand (at most 3) and every target is checked
 *    again with the same rules;
 *  - a 20 s time limit, and the body is capped at 5 MiB while it streams;
 *  - a conditional GET (If-None-Match / If-Modified-Since) when the last
 *    fetch gave an ETag / Last-Modified;
 *  - no error message ever contains the address (only its host at most).
 */
import { ICS_MAX_CHARS } from "./ics.js";

export const ICS_URL_MAX = 2048;
export const ICS_FETCH_TIMEOUT_MS = 20_000;
export const ICS_MAX_BYTES = ICS_MAX_CHARS;
const MAX_REDIRECTS = 3;

export type IcsUrlCheck = { url: string; host: string } | { error: string };

/** Whether `raw` is an acceptable feed address; the normalised URL and its host. */
export function checkIcsUrl(raw: unknown, opts: { allowLoopbackHttp?: boolean } = {}): IcsUrlCheck {
  if (typeof raw !== "string") return { error: "the feed address must be text" };
  let s = raw.trim();
  if (s.length === 0) return { error: "the feed address is empty" };
  if (s.length > ICS_URL_MAX) return { error: `the feed address is longer than ${ICS_URL_MAX} characters` };
  // eslint-disable-next-line no-control-regex
  if (/[\s\u0000-\u001F\u007F-\u009F\u200B-\u200F\u202A-\u202E\u2066-\u2069\uFEFF<>"'`\\]/.test(s)) return { error: "the feed address has spaces or characters an address cannot have" };
  if (/^webcals?:\/\//i.test(s)) s = s.replace(/^webcals?:/i, "https:");
  let u: URL;
  try {
    u = new URL(s);
  } catch {
    return { error: "the feed address is not a valid URL" };
  }
  if (u.username || u.password) return { error: "the feed address must not contain a user name or password" };
  const host = u.hostname.toLowerCase();
  const loopbackHttp = opts.allowLoopbackHttp === true && u.protocol === "http:" && host === "127.0.0.1";
  if (u.protocol !== "https:" && !loopbackHttp) return { error: "the feed address must start with https:// (or webcal://)" };
  if (!loopbackHttp) {
    if (/^[\d.]+$/.test(host) || host.includes(":") || host.startsWith("[")) return { error: "the feed address must use a host name, not an IP address" };
    if (host === "localhost" || host.endsWith(".localhost") || host.endsWith(".local") || host.endsWith(".internal")) return { error: "the feed address must not point at this machine or a local network name" };
    if (!host.includes(".") || /[^a-z0-9.-]/.test(host) || host.startsWith(".") || host.endsWith(".")) return { error: "the feed address has an unusual host name" };
  }
  u.hash = "";
  return { url: u.href, host };
}

export type IcsFetchResult = { status: 200; text: string; etag?: string; lastModified?: string } | { status: 304 } | { error: string };

export interface IcsFetchOpts {
  etag?: string;
  lastModified?: string;
  allowLoopbackHttp?: boolean;
  fetchImpl?: typeof fetch;
  timeoutMs?: number;
}

const HEADER_MAX = 200;
const headerValue = (v: string | null): string | undefined => {
  const t = v?.trim();
  return t && t.length <= HEADER_MAX && !/[\r\n]/.test(t) ? t : undefined;
};

/** Read the body with a running byte cap. */
async function readCapped(res: Response, max: number): Promise<string | { error: string }> {
  const len = Number(res.headers.get("content-length") ?? "");
  if (Number.isFinite(len) && len > max) return { error: `the feed is larger than ${max / (1024 * 1024)} MiB` };
  if (!res.body) return "";
  const reader = res.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.byteLength;
    if (total > max) {
      await reader.cancel().catch(() => undefined);
      return { error: `the feed is larger than ${max / (1024 * 1024)} MiB` };
    }
    chunks.push(value);
  }
  return new TextDecoder("utf-8").decode(Buffer.concat(chunks));
}

/**
 * Fetch a checked feed address. Never throws; an error message names the
 * host at most, never the address.
 */
export async function fetchIcs(url: string, opts: IcsFetchOpts = {}): Promise<IcsFetchResult> {
  const doFetch = opts.fetchImpl ?? fetch;
  const timeoutMs = opts.timeoutMs ?? ICS_FETCH_TIMEOUT_MS;
  const ac = new AbortController();
  const timer = setTimeout(() => ac.abort(), timeoutMs);
  timer.unref?.();
  const first = checkIcsUrl(url, { allowLoopbackHttp: opts.allowLoopbackHttp === true });
  if ("error" in first) {
    clearTimeout(timer);
    return { error: first.error };
  }
  let current: { url: string; host: string } = first;
  try {
    for (let hop = 0; ; hop++) {
      const headers: Record<string, string> = { accept: "text/calendar, text/plain;q=0.8, */*;q=0.1", "user-agent": "VaultStudio-CalendarHub/1" };
      // Conditional headers only on the address the last fetch used.
      if (hop === 0 && opts.etag) headers["if-none-match"] = opts.etag;
      if (hop === 0 && opts.lastModified) headers["if-modified-since"] = opts.lastModified;
      let res: Response;
      try {
        res = await doFetch(current.url, { method: "GET", redirect: "manual", headers, signal: ac.signal });
      } catch (err) {
        if (ac.signal.aborted) return { error: `the calendar host ${current.host} did not answer within ${timeoutMs / 1000} s` };
        const code = (err as { cause?: { code?: unknown } }).cause?.code;
        return { error: `could not reach the calendar host ${current.host}${typeof code === "string" && /^[A-Z_]{2,32}$/.test(code) ? ` (${code})` : ""}` };
      }
      if (res.status >= 300 && res.status < 400 && res.status !== 304) {
        await res.body?.cancel().catch(() => undefined);
        if (hop >= MAX_REDIRECTS) return { error: `the calendar host redirected more than ${MAX_REDIRECTS} times` };
        const loc = res.headers.get("location");
        if (!loc) return { error: `the calendar host ${current.host} redirected without a target` };
        let next: string;
        try {
          next = new URL(loc, current.url).href;
        } catch {
          return { error: `the calendar host ${current.host} redirected to an invalid address` };
        }
        const checked = checkIcsUrl(next, { allowLoopbackHttp: opts.allowLoopbackHttp === true });
        if ("error" in checked) return { error: `the calendar host ${current.host} redirected to an address that is refused: ${checked.error.replace(/^the feed address /, "it ")}` };
        current = checked;
        continue;
      }
      if (res.status === 304) {
        await res.body?.cancel().catch(() => undefined);
        return { status: 304 };
      }
      if (!res.ok) {
        await res.body?.cancel().catch(() => undefined);
        const hint = res.status === 401 || res.status === 403 || res.status === 404 ? " (the address may have been reset or removed)" : "";
        return { error: `the calendar host ${current.host} answered HTTP ${res.status}${hint}` };
      }
      const body = await readCapped(res, ICS_MAX_BYTES);
      if (typeof body !== "string") return body;
      const etag = headerValue(res.headers.get("etag"));
      const lastModified = headerValue(res.headers.get("last-modified"));
      return { status: 200, text: body, ...(etag ? { etag } : {}), ...(lastModified ? { lastModified } : {}) };
    }
  } catch (err) {
    if (ac.signal.aborted) return { error: `the calendar host ${current.host} did not answer within ${timeoutMs / 1000} s` };
    return { error: `the feed could not be read from ${current.host} (${(err as Error).name})` };
  } finally {
    clearTimeout(timer);
  }
}
