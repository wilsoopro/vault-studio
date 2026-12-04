/**
 * web/src/lib/plugin-bridge.ts — the postMessage bridge between the Panels
 * view and a plugin panel (wave 1, F1).
 *
 * A panel runs in <iframe sandbox="allow-scripts"> with NO allow-same-origin,
 * served with CSP connect-src 'none', so it cannot call the API (it has an
 * opaque origin and no cookie). It may ask the host:
 *   panel -> host  { vsPlugin: 1, type: "fetch", reqId, path, method? }
 *   host -> panel  { vsPlugin: 1, type: "response", reqId, status, body }
 *   host -> panel  { vsPlugin: 1, type: "theme", theme, vars }
 *
 * Security: the host answers ONLY messages whose `source` is that panel's
 * own iframe window (checked in the component), only GET (the default) or
 * POST, and only for `/api/plugins/<that plugin's id><path>`. `path` must be
 * a plain absolute path: no `..` (raw or percent-encoded), no `//` (protocol-
 * relative), no backslash, and never `/panel` (the panel cannot re-fetch
 * itself). A POST may carry the panel's own `body`: a plain JSON object of at
 * most MAX_BRIDGE_BODY_BYTES once serialised (anything else, or a body on a
 * GET, and the message is not relayed at all); without one it sends `{}`. The
 * body and the path's query string (`?a=b`, from the allowed character set)
 * are both chosen by the panel, so a plugin's routes must treat them as
 * untrusted input (overhaul review n4). That is no SSRF: the host only ever
 * fetches its own origin's `/api/plugins/<that plugin's id>`, so a panel can
 * only send data to, and trigger actions on, its own plugin's server code;
 * it can never reach another plugin's routes or the rest of the API.
 */
export type BridgeMethod = "GET" | "POST";

/** The largest POST body a panel may send, in UTF-8 bytes of JSON (under the server's 8 MB parser). */
export const MAX_BRIDGE_BODY_BYTES = 6 * 1024 * 1024;

export interface BridgeRequest {
  reqId: string;
  path: string;
  method: BridgeMethod;
  /** POST only: the panel's body, serialised. Absent means the default `{}`. */
  body?: string;
}

/** A panel's POST body as JSON text, or null when it is not a plain object or is too big. */
export function bridgeBody(raw: unknown): string | null {
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) return null;
  const proto: unknown = Object.getPrototypeOf(raw);
  if (proto !== Object.prototype && proto !== null) return null;
  let text: string;
  try {
    text = JSON.stringify(raw);
  } catch {
    return null; // a cycle or a BigInt
  }
  if (typeof text !== "string" || text.length > MAX_BRIDGE_BODY_BYTES) return null;
  if (text.length * 3 > MAX_BRIDGE_BODY_BYTES && new TextEncoder().encode(text).length > MAX_BRIDGE_BODY_BYTES) return null;
  return text;
}

/** True for a path the bridge may append to /api/plugins/<id>. */
export function isSafePluginPath(p: string): boolean {
  if (p.length > 512 || !p.startsWith("/") || p.startsWith("//")) return false;
  if (!/^\/[A-Za-z0-9._~\-/?=&%+,:]*$/.test(p)) return false;
  const pathname = p.split("?")[0]!;
  let decoded: string;
  try {
    decoded = decodeURIComponent(pathname);
  } catch {
    return false;
  }
  if (decoded.includes("\\") || decoded.split("/").some((seg) => seg === ".." || seg === ".")) return false;
  if (decoded === "/panel" || decoded.startsWith("/panel/")) return false;
  return true;
}

/** Parse an incoming message into a relayable request, or null to ignore it. */
export function bridgeRequest(data: unknown): BridgeRequest | null {
  if (typeof data !== "object" || data === null) return null;
  const m = data as Record<string, unknown>;
  if (m["vsPlugin"] !== 1 || m["type"] !== "fetch") return null;
  const reqId = m["reqId"];
  const path = m["path"];
  if (typeof reqId !== "string" || reqId.length === 0 || reqId.length > 64) return null;
  if (typeof path !== "string" || !isSafePluginPath(path)) return null;
  // `method` is optional: absent means GET. Anything but the two allowed
  // verbs (including null) is refused.
  const method = m["method"] === undefined ? "GET" : m["method"];
  if (method !== "GET" && method !== "POST") return null;
  if (m["body"] === undefined) return { reqId, path, method };
  // A body travels only with a POST, and only as a plain object within the cap.
  if (method !== "POST") return null;
  const body = bridgeBody(m["body"]);
  if (body === null) return null;
  return { reqId, path, method, body };
}

/** The fetch options the host uses for a relayed request (cookie auth only). */
export function bridgeInit(method: BridgeMethod, body?: string): RequestInit {
  if (method === "POST") return { method: "POST", credentials: "include", headers: { "content-type": "application/json" }, body: body ?? "{}" };
  return { credentials: "include" };
}

/** The API URL the host fetches for a plugin's bridged request. */
export function bridgeUrl(pluginId: string, path: string): string {
  return `/api/plugins/${encodeURIComponent(pluginId)}${path}`;
}

/** The theme tokens handed to a panel so it can match the app. */
export const PANEL_THEME_VARS = ["--bg", "--bg-elevated", "--bg-inset", "--border", "--text", "--text-dim", "--text-faint", "--accent", "--accent-contrast", "--ok", "--warn", "--danger"] as const;
