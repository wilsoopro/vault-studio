/**
 * server/auth.ts — local-first auth for a network-exposed server.
 *
 * - A random 32-byte hex token is generated on first run to
 *   $VAULT_STUDIO_HOME/token (chmod 600) and required on every request.
 * - The token may arrive as a cookie (set by GET /login?token=), the
 *   `x-vault-token` header, or (for SSE, which cannot set headers) a `token`
 *   query param.
 * - S5: the cookie is named per port (`vault_token_<port>`; the old
 *   `vault_token` is still read for one release), and a paired device carries
 *   its OWN token (server/devices.ts), accepted alongside the master token
 *   until it is revoked.
 * - An Origin allowlist pins requests to the server's own host:port, plus any
 *   exact origins listed in VAULT_STUDIO_EXTRA_ORIGINS (round S1).
 * - A non-loopback bind is refused unless config.allowRemote is true.
 */
import crypto from "node:crypto";
import fs from "node:fs";
import type { Request, Response, NextFunction, RequestHandler } from "express";
import type { Config } from "../shared/types.js";
import { resolvePort } from "./config.js";

/** Read the token from disk, generating + persisting one (0600) if absent. */
export function ensureToken(tokenPath: string): string {
  try {
    const existing = fs.readFileSync(tokenPath, "utf8").trim();
    if (existing.length > 0) return existing;
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code !== "ENOENT") throw err;
  }
  const token = crypto.randomBytes(32).toString("hex");
  // mode 0600: owner read/write only. Written atomically enough for first-run.
  fs.writeFileSync(tokenPath, token + "\n", { mode: 0o600 });
  // Re-assert mode in case a prior umask/existing file left it looser.
  fs.chmodSync(tokenPath, 0o600);
  return token;
}

/** Loopback hosts that are always allowed to bind without allowRemote. */
const LOOPBACK_HOSTS = new Set(["127.0.0.1", "::1", "localhost"]);

export function isLoopbackHost(host: string): boolean {
  return LOOPBACK_HOSTS.has(host);
}

/**
 * Validate a requested bind host against the remote policy. Returns the host to
 * bind, or throws if a non-loopback bind was requested without allowRemote.
 * The caller logs the warning when allowRemote opens a non-loopback bind.
 */
export function resolveBindHost(cfg: Pick<Config, "bindHost" | "allowRemote">): {
  host: string;
  remote: boolean;
} {
  const host = cfg.bindHost;
  if (isLoopbackHost(host)) return { host, remote: false };
  if (!cfg.allowRemote) {
    throw new Error(
      `Refusing to bind to non-loopback host "${host}" without allowRemote:true in config. ` +
        `Set allowRemote:true to opt in, or reach the server over an SSH tunnel.`,
    );
  }
  return { host, remote: true };
}

/** Extract a presented token from cookie, header, or query (in that order). */
export function extractToken(req: Request): string | undefined {
  return presentedTokens(req)[0];
}

/** S5: the pre-S5 cookie name. Still READ (one release) so a signed-in browser stays signed in. */
export const LEGACY_COOKIE_NAME = "vault_token";

/**
 * S5 (gap 5): the sign-in cookie's name, scoped to the server's port. Browsers
 * keep cookies per host, not per port, so two instances on one host (5480 and
 * 5481, or localhost vs a forwarded port) used to overwrite each other's
 * `vault_token`; a per-port name keeps them apart.
 */
export function authCookieName(port: number | undefined): string {
  return `${LEGACY_COOKIE_NAME}_${port ?? 0}`;
}

/** The port this request reached the server on (the listening socket's local port). */
export function serverPortOf(req: Request): number | undefined {
  return req.socket?.localPort;
}

/** The value of cookie `name` in the request, or undefined. */
export function cookieValue(req: Request, name: string): string | undefined {
  const cookieHeader = req.headers["cookie"];
  if (typeof cookieHeader !== "string") return undefined;
  for (const part of cookieHeader.split(";")) {
    const [k, ...rest] = part.trim().split("=");
    if (k !== name) continue;
    try {
      return decodeURIComponent(rest.join("="));
    } catch {
      return undefined;
    }
  }
  return undefined;
}

/**
 * S5: every credential the request presents, in order — this port's cookie,
 * the legacy `vault_token` cookie, the `x-vault-token` header, the `token`
 * query (SSE). requireAuth accepts the request when ANY of them is valid, so a
 * stale cookie no longer hides a valid header.
 */
export function presentedTokens(req: Request): string[] {
  const out: string[] = [];
  for (const name of [authCookieName(serverPortOf(req)), LEGACY_COOKIE_NAME]) {
    const v = cookieValue(req, name);
    if (v) out.push(v);
  }
  const header = req.headers["x-vault-token"];
  if (typeof header === "string" && header.length > 0) out.push(header);
  const q = req.query?.["token"];
  if (typeof q === "string" && q.length > 0) out.push(q);
  return out;
}

/** S5: who a credential belongs to — the master token, or one paired device. */
export type AuthSubject = { kind: "master" } | { kind: "device"; deviceId: string };

/** Paired-device lookup (server/devices.ts); kept as a small interface so auth.ts does not import the store. */
export interface DeviceMatcher {
  match(presented: string): string | undefined;
}

/** Who `presented` authenticates as, or undefined when it is neither the master token nor a live device token. */
export function authenticate(presented: string, token: string, devices?: DeviceMatcher): AuthSubject | undefined {
  if (tokensMatch(presented, token)) return { kind: "master" };
  const deviceId = devices?.match(presented);
  return deviceId ? { kind: "device", deviceId } : undefined;
}

/** The first valid credential on the request (see presentedTokens), or undefined. */
export function authenticateRequest(req: Request, token: string, devices?: DeviceMatcher): AuthSubject | undefined {
  for (const presented of presentedTokens(req)) {
    const subject = authenticate(presented, token, devices);
    if (subject) return subject;
  }
  return undefined;
}

/** Constant-time token comparison to avoid leaking match length via timing. */
export function tokensMatch(a: string, b: string): boolean {
  const ab = Buffer.from(a);
  const bb = Buffer.from(b);
  if (ab.length !== bb.length) return false;
  return crypto.timingSafeEqual(ab, bb);
}

export interface AuthOptions {
  token: string;
  /** Allowed Origin values; a request Origin not in this set is rejected. */
  allowedOrigins: Set<string>;
  /** S5: paired devices; a live device token is accepted alongside the master token. */
  devices?: DeviceMatcher;
}

/**
 * Build the set of Origins that match the server's own host:port. Covers the
 * loopback aliases so a browser pointed at localhost or 127.0.0.1 both work.
 */
export function buildAllowedOrigins(host: string, port: number, remote: boolean): Set<string> {
  const origins = new Set<string>();
  const hosts = remote ? [host] : ["127.0.0.1", "localhost", "[::1]"];
  for (const h of hosts) {
    origins.add(`http://${h}:${port}`);
    origins.add(`https://${h}:${port}`);
  }
  return origins;
}

/**
 * Parse VAULT_STUDIO_EXTRA_ORIGINS (round S1, B2): a comma-separated list of
 * EXACT browser origins (`scheme://host[:port]`, http or https only) that the
 * Origin check accepts in addition to the server's own host:port — for a
 * browser that reaches the server through a forwarded port or a proxy, e.g.
 * `ssh -L 13033:localhost:3033` (origin http://localhost:13033).
 *
 * Empty / unset = none (the default). Each entry must already be in the exact
 * form a browser sends — lower case, no path, query, fragment, credentials or
 * trailing slash, no wildcard — because the check is an exact string match; a
 * malformed entry throws (naming it) so a typo fails the start instead of
 * silently not matching. The token is still required on every request: an
 * extra origin only widens WHICH page may call the API, never who may.
 */
export function parseExtraOrigins(raw: string | undefined): string[] {
  if (raw === undefined) return [];
  const out: string[] = [];
  for (const part of raw.split(",")) {
    const entry = part.trim();
    if (entry === "") continue;
    const origin = exactOrigin(entry, "VAULT_STUDIO_EXTRA_ORIGINS");
    if (!out.includes(origin)) out.push(origin);
  }
  return out;
}

/**
 * Return `entry` if it is an EXACT http(s) browser origin, else throw naming
 * `envName`. Shared by VAULT_STUDIO_EXTRA_ORIGINS and VAULT_STUDIO_PUBLIC_URL
 * so both refuse the same malformed input with the same message.
 */
function exactOrigin(entry: string, envName: string): string {
  let url: URL | undefined;
  try {
    url = new URL(entry);
  } catch {
    url = undefined;
  }
  // url.origin is the canonical form; requiring equality refuses paths,
  // trailing slashes, query/fragment, userinfo and upper-case input in one go.
  if (!url || (url.protocol !== "http:" && url.protocol !== "https:") || url.origin !== entry) {
    throw new Error(
      `${envName}: "${entry}" is not an exact http(s) origin ` +
        `(expected scheme://host[:port], lower case, no path or trailing slash).`,
    );
  }
  return entry;
}

/**
 * Parse VAULT_STUDIO_PUBLIC_URL (qr-pair): the ONE exact origin a phone uses
 * to reach this server (e.g. the HTTPS tunnel), validated exactly like an
 * EXTRA_ORIGINS entry, and required to be https unless its host is loopback.
 * Phone-pairing links are built on it; unset/blank means
 * "use the origin of the PC page that asked for the code". A malformed value
 * throws so a typo fails the start instead of minting links nobody can open.
 */
export function parsePublicUrl(raw: string | undefined): string | undefined {
  const entry = raw?.trim() ?? "";
  if (entry === "") return undefined;
  // URL parsing lets a literal "*" through as a host; a link host must be real.
  if (entry.includes("*")) throw new Error(`VAULT_STUDIO_PUBLIC_URL: "${entry}" contains a wildcard; give the one exact origin phones use.`);
  const origin = exactOrigin(entry, "VAULT_STUDIO_PUBLIC_URL");
  // Security (review MINOR 2): a phone that follows a pairing link receives the
  // master sign-in cookie, and every later request carries it. Over plain http
  // to a non-loopback host that cookie would cross the network in clear, so
  // the public URL must be https unless it never leaves this machine.
  const url = new URL(origin);
  if (url.protocol !== "https:" && !PUBLIC_URL_LOOPBACK_HOSTS.has(url.hostname)) {
    throw new Error(
      `VAULT_STUDIO_PUBLIC_URL: "${entry}" must use https:// (plain http is only allowed for ` +
        `127.0.0.1, localhost or [::1]); the sign-in cookie would otherwise travel unencrypted.`,
    );
  }
  return origin;
}

/** Hosts (as URL.hostname reports them) for which a plain-http public URL is allowed. */
const PUBLIC_URL_LOOPBACK_HOSTS = new Set(["127.0.0.1", "localhost", "[::1]"]);

/** S6: the Vite dev server's origins (vite.config.ts `server.port`). */
export const DEV_ORIGINS: readonly string[] = ["http://localhost:5173", "http://127.0.0.1:5173"];

/**
 * S6: whether the Vite dev-server origins join the allowlist. Only when
 * NODE_ENV is not "production" AND the operator asked for it with
 * VAULT_STUDIO_DEV_ORIGINS=1 or the `--dev-origins` flag (`npm run dev`
 * passes the flag). Off otherwise, so a normal start never trusts :5173.
 */
export function devOriginsWanted(env: NodeJS.ProcessEnv, argv: readonly string[]): boolean {
  if (env.NODE_ENV === "production") return false;
  return env.VAULT_STUDIO_DEV_ORIGINS === "1" || argv.includes("--dev-origins");
}

/**
 * Everything main() needs to listen (round S1, B1 + B2): the bind host (same
 * policy as resolveBindHost: a non-loopback host needs allowRemote), the port
 * (VAULT_STUDIO_PORT over config `port`), the Origin allowlist (the
 * server's own origins for that port plus VAULT_STUDIO_EXTRA_ORIGINS and
 * VAULT_STUDIO_PUBLIC_URL, plus the Vite dev origins when devOriginsWanted)
 * and the public URL phone-pairing links use. Throws
 * on an invalid env value. Pure: it reads `env`, never mutates `cfg`, so a
 * later Settings save cannot persist an env override into config.json.
 */
export function resolveListen(
  cfg: Pick<Config, "bindHost" | "allowRemote" | "port">,
  env: NodeJS.ProcessEnv = process.env,
  argv: readonly string[] = process.argv,
): { host: string; remote: boolean; port: number; allowedOrigins: Set<string>; publicUrl: string | undefined; devOrigins: boolean } {
  const { host, remote } = resolveBindHost(cfg);
  const port = resolvePort(cfg, env);
  const allowedOrigins = buildAllowedOrigins(host, port, remote);
  for (const o of parseExtraOrigins(env.VAULT_STUDIO_EXTRA_ORIGINS)) allowedOrigins.add(o);
  // qr-pair: the public origin is where a paired phone loads the SPA from, so
  // its /api calls carry that Origin. Declaring it is an explicit statement
  // that browsers reach the server there, so it joins the allowlist (exactly
  // as if it were also in EXTRA_ORIGINS). The token is still required.
  const publicUrl = parsePublicUrl(env.VAULT_STUDIO_PUBLIC_URL);
  if (publicUrl) allowedOrigins.add(publicUrl);
  const devOrigins = devOriginsWanted(env, argv);
  if (devOrigins) for (const o of DEV_ORIGINS) allowedOrigins.add(o);
  return { host, remote, port, allowedOrigins, publicUrl, devOrigins };
}

/**
 * requireAuth middleware. Rejects:
 *  - any request whose Origin header is present but not in the allowlist
 *    (defends against cross-site requests from a browser), and
 *  - any request without a valid token.
 * A request with NO Origin header (e.g. curl, same-process) is allowed through
 * the Origin check and still gated by the token.
 * S5: the token may be the master token or a paired device's own token; who
 * it was is left in `res.locals.auth` (AuthSubject).
 */
export function requireAuth(opts: AuthOptions): RequestHandler {
  return (req: Request, res: Response, next: NextFunction) => {
    const origin = req.headers["origin"];
    if (typeof origin === "string" && origin.length > 0 && !opts.allowedOrigins.has(origin)) {
      res.status(403).json({ error: "origin not allowed" });
      return;
    }
    const subject = authenticateRequest(req, opts.token, opts.devices);
    if (!subject) {
      res.status(401).json({ error: "unauthorized" });
      return;
    }
    (res.locals ??= {})["auth"] = subject;
    next();
  };
}
