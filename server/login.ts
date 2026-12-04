/**
 * server/login.ts — the browser-facing sign-in routes (qr-pair).
 *
 * GET /login?token=   The original token-for-cookie exchange. A browser
 *                     (Accept prefers text/html) is now redirected 303 to / on
 *                     success and shown a small sign-in page otherwise; every
 *                     other caller (fetch, curl, scripts, the SPA's own
 *                     login()) keeps the JSON {ok:true} / 401 contract.
 * POST /login         The sign-in page's "paste your token" form: the token
 *                     travels in the body, not the URL (so it stays out of
 *                     history, logs and Referer). Same-origin only (CSRF).
 * POST /api/pair      (token-gated, normal Origin check) mints a one-time
 *                     pairing code + the link the phone opens.
 * GET /pair?code=     Spends a pairing code for the normal auth cookie.
 *                     S5: the cookie carries that device's OWN token
 *                     (server/devices.ts), not the master token.
 * POST|GET /logout    S5: expires the sign-in cookie; a paired device that
 *                     signs out is revoked.
 * GET|DELETE /api/auth/devices[/:id]   S5: list / revoke paired devices.
 *
 * None of these routes logs a token or a code. The pages carry a strict CSP
 * (no script at all, forms may only post to this origin, never framed) and
 * Cache-Control: no-store.
 */
import express, { type Express, type Request, type Response, type Router } from "express";
import { z } from "zod/v3";
import { authCookieName, authenticate, LEGACY_COOKIE_NAME, presentedTokens, serverPortOf, tokensMatch, type AuthSubject } from "./auth.js";
import { DeviceSaveError, type DeviceStore } from "./devices.js";
import { PAIR_TTL_MS, type FailureLimiter, type PairingStore } from "./pairing.js";

export interface LoginRouteOptions {
  /** The master token (never sent to the browser except as the HttpOnly cookie). */
  token: string;
  /** The same Origin allowlist requireAuth uses; POST /login must come from one of them. */
  allowedOrigins: Set<string>;
  pairing: PairingStore;
  /** Failure limiter for GET /pair. */
  pairLimiter: FailureLimiter;
  /** VAULT_STUDIO_PUBLIC_URL (exact origin) or undefined to use the requesting page's origin. */
  publicUrl?: string | undefined;
  /** S5: paired devices. GET /pair issues each phone its own token here; /logout revokes it. */
  devices: DeviceStore;
  /** S5: config `auth.cookieDays`, read per sign-in (0 = session cookie). */
  cookieDays: () => number;
}

/** The one message every failed pairing shows — deliberately silent on WHY. */
export const PAIR_EXPIRED_MESSAGE = "This code has expired - make a new one on your PC";

/**
 * Set the auth cookie. HttpOnly (page JS never reads it) + SameSite=Strict (no
 * cross-site request carries it). Secure whenever the browser's request was
 * HTTPS (review MINOR 2), so a cookie issued over the tunnel is never sent back
 * over plain http; left off for plain-http loopback (the default bind and an
 * ssh-forwarded http://localhost:13033), where a Secure cookie would be dropped.
 *
 * S5: named per port (`vault_token_<port>`, authCookieName) so two instances
 * on one host no longer overwrite each other, and kept for `cookieDays` days
 * (Max-Age) instead of only until the browser closes; 0 days = the old
 * session cookie. SameSite stays Strict (stricter than Lax: not even a
 * top-level cross-site link carries it).
 */
function setAuthCookie(req: Request, res: Response, token: string, cookieDays: number): void {
  const secure = requestIsHttps(req) ? "; Secure" : "";
  const maxAge = cookieDays > 0 ? `; Max-Age=${Math.round(cookieDays * 86_400)}` : "";
  res.setHeader("Set-Cookie", `${authCookieName(serverPortOf(req))}=${encodeURIComponent(token)}; HttpOnly; SameSite=Strict; Path=/${maxAge}${secure}`);
}

/** S5: expire this port's sign-in cookie AND the legacy `vault_token` one (logout). */
function clearAuthCookies(req: Request, res: Response): void {
  const secure = requestIsHttps(req) ? "; Secure" : "";
  res.setHeader(
    "Set-Cookie",
    [authCookieName(serverPortOf(req)), LEGACY_COOKIE_NAME].map((name) => `${name}=; HttpOnly; SameSite=Strict; Path=/; Max-Age=0${secure}`),
  );
}

/** True for an IPv4/IPv6 loopback socket peer (incl. IPv4-mapped ::ffff:127.x). */
function isLoopbackPeer(addr: string | undefined): boolean {
  if (!addr) return false;
  const v4 = addr.startsWith("::ffff:") ? addr.slice("::ffff:".length) : addr;
  return v4 === "::1" || /^127\.\d{1,3}\.\d{1,3}\.\d{1,3}$/.test(v4);
}

/**
 * Was the browser's request HTTPS? True for a TLS socket (req.secure), or for
 * `X-Forwarded-Proto: https` (first hop) — but ONLY when the socket peer is
 * loopback, i.e. a local proxy such as the HTTPS tunnel that terminates TLS
 * and forwards to us. From any other peer the header is client-supplied and
 * ignored (the app sets no `trust proxy`).
 */
export function requestIsHttps(req: Request): boolean {
  if (req.secure) return true;
  if (!isLoopbackPeer(req.socket?.remoteAddress)) return false;
  const xfp = req.headers["x-forwarded-proto"];
  if (typeof xfp !== "string") return false;
  return xfp.split(",")[0]!.trim().toLowerCase() === "https";
}

/**
 * Is this a speculative load (prefetch / prerender / link preview) rather than
 * the user actually opening the link? Chromium sends `Sec-Purpose: prefetch`
 * or `prefetch;prerender`, older browsers `Purpose: prefetch`, Firefox
 * `X-Moz: prefetch`. Such a load must never spend a one-time code: the real
 * tap that follows would then find it used.
 */
function isSpeculativeLoad(req: Request): boolean {
  for (const name of ["sec-purpose", "purpose", "x-moz"]) {
    const v = req.headers[name];
    if (typeof v === "string" && /prefetch|prerender/i.test(v)) return true;
  }
  return false;
}

/** True when the caller prefers HTML (a browser navigation) over JSON. */
function wantsHtml(req: Request): boolean {
  // fetch()/curl send */* -> "json" (first listed) -> unchanged JSON contract.
  return req.accepts(["json", "html"]) === "html";
}

function escapeHtml(s: string): string {
  return s.replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]!);
}

/** Headers for every page these routes render. */
function pageHeaders(res: Response): void {
  // No script, no external anything; the form may post only to this origin;
  // never framed (clickjacking a token form).
  res.setHeader(
    "Content-Security-Policy",
    "default-src 'none'; style-src 'unsafe-inline'; form-action 'self'; frame-ancestors 'none'; base-uri 'none'",
  );
  res.setHeader("Cache-Control", "no-store");
  res.setHeader("X-Content-Type-Options", "nosniff");
  res.setHeader("X-Frame-Options", "DENY");
}

/** A minimal, self-contained, phone-friendly page that follows the OS light/dark setting. */
function page(title: string, body: string): string {
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="color-scheme" content="light dark">
<title>${escapeHtml(title)} - Vault Studio</title>
<style>
  :root { color-scheme: light dark; --bg: #f6f7f9; --card: #ffffff; --text: #1d2330; --dim: #566074; --border: #d5d9e0; --accent: #2f5bd3; --danger: #b42318; }
  @media (prefers-color-scheme: dark) { :root { --bg: #0f1218; --card: #171b24; --text: #e6e9ef; --dim: #a2abbd; --border: #2c3342; --accent: #7ea2ff; --danger: #ff8a80; } }
  * { box-sizing: border-box; }
  body { margin: 0; min-height: 100vh; display: flex; align-items: center; justify-content: center; padding: 16px;
         background: var(--bg); color: var(--text); font: 16px/1.5 system-ui, -apple-system, "Segoe UI", sans-serif; }
  main { width: 100%; max-width: 420px; background: var(--card); border: 1px solid var(--border); border-radius: 12px; padding: 24px; }
  h1 { font-size: 20px; margin: 0 0 8px; }
  p { margin: 0 0 12px; color: var(--dim); }
  .err { color: var(--danger); font-weight: 600; }
  label { display: block; font-size: 14px; margin-bottom: 6px; }
  input { width: 100%; font: inherit; padding: 10px 12px; border-radius: 8px; border: 1px solid var(--border); background: var(--bg); color: var(--text); }
  input:focus-visible, button:focus-visible { outline: 2px solid var(--accent); outline-offset: 2px; }
  button { margin-top: 12px; width: 100%; font: inherit; font-weight: 600; padding: 10px 12px; border-radius: 8px; border: 0; background: var(--accent); color: #fff; cursor: pointer; }
  @media (prefers-color-scheme: dark) { button { color: #0f1218; } }
  code { font-size: 13px; }
</style>
</head>
<body><main>${body}</main></body>
</html>
`;
}

/** The sign-in page: a POST form so the token never lands in the URL. */
function signInPage(failed: boolean): string {
  return page(
    "Sign in",
    `<h1>Sign in to Vault Studio</h1>
${failed ? '<p class="err" role="alert">That token didn\'t work. Check it and try again.</p>' : ""}
<p>Paste the access token from <code>$VAULT_STUDIO_HOME/token</code> on the machine running Vault Studio.
To sign in a phone, open Settings on a signed-in computer and choose <strong>Log in my phone</strong>.</p>
<form method="post" action="/login" autocomplete="off">
  <label for="token">Access token</label>
  <input id="token" type="password" name="token" required autofocus spellcheck="false" autocapitalize="off">
  <button type="submit">Sign in</button>
</form>`,
  );
}

/** Shown to a prefetch / preview: says nothing about the code, only how to use it. */
function speculativePage(): string {
  return page(
    "Open the link",
    `<h1>Sign in to Vault Studio</h1>
<p>Open this link normally (tap it, or scan the QR code with your camera) to sign in.</p>`,
  );
}

function expiredPage(): string {
  return page(
    "Code expired",
    `<h1>Pairing code not accepted</h1>
<p class="err" role="alert" data-testid="pair-expired-page">${escapeHtml(PAIR_EXPIRED_MESSAGE)}</p>
<p>On your computer: Settings &rarr; Log in my phone &rarr; New code, then scan it again.</p>`,
  );
}

/**
 * The origin a request claims to come from: Origin, else the Referer's origin.
 * Undefined when neither is present or parsable.
 */
function requestOrigin(req: Request): string | undefined {
  const origin = req.headers["origin"];
  if (typeof origin === "string" && origin.length > 0) return origin;
  const referer = req.headers["referer"];
  if (typeof referer === "string" && referer.length > 0) {
    try {
      return new URL(referer).origin;
    } catch {
      return undefined;
    }
  }
  return undefined;
}

/** Answer a login attempt for the token `presented` (GET query or POST body). */
function answerLogin(req: Request, res: Response, token: string, presented: string, cookieDays: number): void {
  const ok = presented.length > 0 && tokensMatch(presented, token);
  if (ok) setAuthCookie(req, res, token, cookieDays);
  if (wantsHtml(req)) {
    if (ok) {
      res.setHeader("Cache-Control", "no-store");
      res.redirect(303, "/");
      return;
    }
    pageHeaders(res);
    // No token at all is the normal "show me the sign-in page" visit (200);
    // a wrong one is a failed attempt (401). The presented value is never echoed.
    res.status(presented.length > 0 ? 401 : 200).type("html").send(signInPage(presented.length > 0));
    return;
  }
  if (!ok) {
    res.status(401).json({ error: "invalid token" });
    return;
  }
  res.json({ ok: true });
}

/**
 * Mount the public sign-in + pairing routes on `app`. Call BEFORE the SPA
 * static/fallback handlers (they would otherwise answer GET /pair and /login).
 */
export function registerLoginRoutes(app: Express, opts: LoginRouteOptions): void {
  // Public: exchange a valid token for a cookie.
  app.get("/login", (req: Request, res: Response) => {
    const presented = typeof req.query["token"] === "string" ? req.query["token"] : "";
    answerLogin(req, res, opts.token, presented, opts.cookieDays());
  });

  // The paste-your-token form. A small urlencoded parser for this route only
  // (the app-wide JSON parser already covers JSON bodies).
  app.post("/login", express.urlencoded({ extended: false, limit: "4kb" }), (req: Request, res: Response) => {
    // CSRF: a cross-site page could otherwise post a token of ITS choosing
    // (login CSRF) or probe ours. Require the post to come from an allowed
    // origin — Origin, or the Referer's origin when a browser omits Origin.
    // A post with neither is refused too: every browser form post sends one,
    // so only a forged or stripped request lacks both.
    const from = requestOrigin(req);
    if (!from || !opts.allowedOrigins.has(from)) {
      if (wantsHtml(req)) {
        pageHeaders(res);
        res.status(403).type("html").send(page("Refused", "<h1>Sign-in refused</h1><p>This form can only be used from Vault Studio's own page. Open /login directly and try again.</p>"));
      } else {
        res.status(403).json({ error: "origin not allowed" });
      }
      return;
    }
    const body: unknown = req.body;
    const raw = body && typeof body === "object" ? (body as Record<string, unknown>)["token"] : undefined;
    answerLogin(req, res, opts.token, typeof raw === "string" ? raw.trim() : "", opts.cookieDays());
  });

  // Public: spend a one-time pairing code (from the QR) for the auth cookie.
  app.get("/pair", (req: Request, res: Response) => {
    pageHeaders(res);
    // The code is in this URL: never send it on as a Referer.
    res.setHeader("Referrer-Policy", "no-referrer");
    // Express routes HEAD to GET handlers. A link previewer or prefetcher may
    // HEAD the URL first; that must neither spend the code nor set a cookie,
    // and it reveals nothing about whether the code is valid.
    if (req.method === "HEAD") {
      res.status(200).end();
      return;
    }
    // Review MINOR 1: a prefetch / prerender / link preview is a GET too. It
    // gets a neutral page and is NOT a lookup: no consume(), no cookie, and no
    // rate-limit failure (it says nothing about whether the code is valid, so
    // it cannot be used to probe codes either).
    if (isSpeculativeLoad(req)) {
      res.status(200).type("html").send(speculativePage());
      return;
    }
    // Key on the socket address; X-Forwarded-For is client-supplied (see pairing.ts).
    const key = req.socket.remoteAddress ?? "unknown";
    // Checked BEFORE the lookup, so a blocked client can neither succeed nor burn a live code.
    if (opts.pairLimiter.blocked(key)) {
      res.status(429).type("html").send(expiredPage());
      return;
    }
    const code = req.query["code"];
    // A missing, repeated (array) or unknown code all get the same answer.
    if (typeof code !== "string" || code.length === 0 || !opts.pairing.consume(code)) {
      opts.pairLimiter.recordFailure(key);
      res.status(410).type("html").send(expiredPage());
      return;
    }
    // S5 (gap 3): the phone gets its OWN device token, never the master
    // token, so it can be listed and revoked on its own (server/devices.ts).
    let deviceToken: string;
    try {
      deviceToken = opts.devices.issue({ userAgent: req.get("user-agent") }).token;
    } catch {
      res.status(500).type("html").send(page("Pairing failed", "<h1>Pairing failed</h1><p>Vault Studio could not save this device. Check the server log, then make a new code on your PC.</p>"));
      return;
    }
    setAuthCookie(req, res, deviceToken, opts.cookieDays());
    res.redirect(303, "/");
  });

  /**
   * S5: sign out. Expires this port's cookie and the legacy one, and when the
   * request carries a paired device's token, revokes that device (its token
   * is refused from the next request on). The master token is never changed:
   * signing a PC out only removes its cookie.
   *
   * POST is what the SPA's "Log out" calls; a foreign Origin/Referer is
   * refused (403) like POST /login. GET exists for a plain link and the Vite
   * dev proxy; it is safe against cross-site use because the Strict cookie is
   * not sent on a cross-site navigation, so such a request can at most clear
   * cookies, never revoke a device.
   */
  const logout = (req: Request, res: Response): void => {
    if (req.method === "POST") {
      const from = requestOrigin(req);
      if (from !== undefined && !opts.allowedOrigins.has(from)) {
        res.status(403).json({ error: "origin not allowed" });
        return;
      }
    }
    let revoked = 0;
    for (const presented of presentedTokens(req)) {
      const subject: AuthSubject | undefined = authenticate(presented, opts.token, opts.devices);
      try {
        if (subject?.kind === "device" && opts.devices.revoke(subject.deviceId)) revoked++;
      } catch (err) {
        // Fix2 (NIT 1): revoked in memory; the cookies are still cleared below.
        if (!(err instanceof DeviceSaveError)) throw err;
        revoked++;
      }
    }
    clearAuthCookies(req, res);
    res.setHeader("Cache-Control", "no-store");
    if (wantsHtml(req)) {
      res.redirect(303, "/login");
      return;
    }
    res.json({ ok: true, revokedDevices: revoked });
  };
  app.post("/logout", logout);
  app.get("/logout", logout);
}

/**
 * The origin a pairing link should use: VAULT_STUDIO_PUBLIC_URL when set, else
 * the origin of the page that asked (its Origin header, which requireAuth has
 * already checked against the allowlist), else this request's own scheme+Host.
 */
function pairBase(req: Request, publicUrl: string | undefined): string {
  if (publicUrl) return publicUrl;
  const origin = req.headers["origin"];
  if (typeof origin === "string" && origin.length > 0 && origin !== "null") return origin;
  // The caller is authenticated, so a spoofed Host only misdirects their own link;
  // URL parsing still normalises it to a bare origin.
  try {
    return new URL(`${req.protocol}://${req.get("host") ?? "localhost"}`).origin;
  } catch {
    return `${req.protocol}://localhost`;
  }
}

/** Mount POST /pair on the token-gated /api router. */
export function registerPairApi(api: Router, opts: Pick<LoginRouteOptions, "pairing" | "publicUrl">): void {
  api.post("/pair", (req: Request, res: Response) => {
    // Fix2 (review W1 MAJOR 3): only the master token may pair a device, so a
    // stolen phone cannot mint itself a backup token before it is revoked.
    if ((res.locals["auth"] as AuthSubject | undefined)?.kind !== "master") {
      res.status(403).json({ error: "only the master token can pair a device (sign in with the login link on the computer)" });
      return;
    }
    const { code, expiresAt } = opts.pairing.issue();
    // The link carries ONLY the one-time code — never the master token.
    const url = `${pairBase(req, opts.publicUrl)}/pair?code=${encodeURIComponent(code)}`;
    res.setHeader("Cache-Control", "no-store");
    res.json({ code, url, expiresAt, expiresInMs: PAIR_TTL_MS });
  });
}

/** S5: a device id as devices.ts mints it (16 hex). */
const DeviceIdParamSchema = z.string().regex(/^[0-9a-f]{16}$/, "id must be a device id from /api/auth/devices");

/**
 * S5 (gap 3): the paired-device list on the token-gated /api router.
 *   GET    /api/auth/devices      -> {devices: DeviceView[], current: id | null}
 *                                    (`current` = the device making the call)
 *   DELETE /api/auth/devices/:id  -> {ok:true}; 404 when unknown. The device's
 *                                    next request is a 401.
 *                                    Fix2 (review W1 MAJOR 3): the master token
 *                                    may revoke any device; a device only itself
 *                                    (403 for another one).
 * Never returns a token or a digest.
 */
export function registerDevicesApi(api: Router, opts: Pick<LoginRouteOptions, "devices">): void {
  api.get("/auth/devices", (_req: Request, res: Response) => {
    const subject = res.locals["auth"] as AuthSubject | undefined;
    res.setHeader("Cache-Control", "no-store");
    res.json({ devices: opts.devices.list(), current: subject?.kind === "device" ? subject.deviceId : null });
  });
  api.delete("/auth/devices/:id", (req: Request, res: Response) => {
    const id = DeviceIdParamSchema.safeParse(req.params["id"]);
    if (!id.success) {
      res.status(400).json({ error: id.error.issues[0]?.message ?? "invalid device id" });
      return;
    }
    const subject = res.locals["auth"] as AuthSubject | undefined;
    if (subject?.kind !== "master" && !(subject?.kind === "device" && subject.deviceId === id.data)) {
      res.status(403).json({ error: "a paired device can only revoke itself (use the master token to revoke another)" });
      return;
    }
    let existed: boolean;
    try {
      existed = opts.devices.revoke(id.data);
    } catch (err) {
      if (!(err instanceof DeviceSaveError)) throw err;
      res.status(500).json({ error: err.message });
      return;
    }
    if (!existed) {
      res.status(404).json({ error: "no such device" });
      return;
    }
    res.json({ ok: true });
  });
}
