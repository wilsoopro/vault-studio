/**
 * lib/local-only.mjs — "this computer only", the same four checks Studio's Desktop apps use
 * (server/desktop-apps.ts notFromThisComputer): the connection is loopback, the sign-in is this
 * computer's own token (not a paired phone's), and the Host and Origin name this computer.
 */
const LOOPBACK_V4_RE = /^127(\.\d{1,3}){3}$/;

export function isLoopbackAddress(addr) {
  if (!addr) return false;
  const a = String(addr).toLowerCase();
  if (a === "::1") return true;
  return LOOPBACK_V4_RE.test(a.startsWith("::ffff:") ? a.slice("::ffff:".length) : a);
}

export function isLoopbackHostname(hostname) {
  const h = String(hostname).trim().toLowerCase().replace(/^\[(.*)\]$/, "$1");
  return h === "localhost" || h === "::1" || LOOPBACK_V4_RE.test(h);
}

export function isLoopbackHostHeader(host) {
  if (!host) return false;
  const h = String(host).trim();
  if (h.startsWith("[")) {
    const end = h.indexOf("]");
    return end > 0 && isLoopbackHostname(h.slice(1, end)) && /^(:\d{1,5})?$/.test(h.slice(end + 1));
  }
  const m = /^([^:]+)(:\d{1,5})?$/.exec(h);
  return m !== null && isLoopbackHostname(m[1]);
}

export function isLoopbackOrigin(origin) {
  try {
    const u = new URL(origin);
    return (u.protocol === "http:" || u.protocol === "https:") && isLoopbackHostname(u.hostname);
  } catch {
    return false;
  }
}

/** Why a request did not come from this computer, or undefined when it did. */
export function notFromThisComputer(req, auth) {
  if (!isLoopbackAddress(req.socket?.remoteAddress)) return "it came from another device on the network";
  if (auth?.kind === "device") return "it came from a paired phone";
  const host = req.headers?.host;
  if (!isLoopbackHostHeader(typeof host === "string" ? host : undefined)) return "it was sent to an address that publishes Studio beyond this computer";
  const origin = req.headers?.origin;
  if (typeof origin === "string" && origin.length > 0 && !isLoopbackOrigin(origin)) return "it came from a page that is not this computer's own Studio";
  return undefined;
}
