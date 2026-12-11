/**
 * server/capture/install-links.ts — short-lived links that install the
 * capture sensor in ANY browser on this computer.
 *
 * Why: the sensor download (GET /api/userscripts/vault-capture.user.js) is
 * token-gated, so it only works in a browser that is signed in to Studio.
 * The desktop app's own window is a private browser profile that no sensor
 * can work in (the sensor never records Studio's own pages), so a user
 * following "Install" there ended up with a sensor that could never send.
 * A link lets the browser the user actually works in fetch the sensor
 * without being signed in to Studio.
 *
 * Security decisions:
 *  - A link is created only by a signed-in user (POST
 *    /api/capture/install-links, token-gated). Its code is 24 random bytes
 *    (base64url, 32 characters), lives in this process's memory only, is
 *    never logged, and works for INSTALL_LINK_TTL_MS.
 *  - The code is the credential for exactly one thing: fetching the sensor
 *    script, which carries a capture secret. That secret can only add
 *    capture events and read the recording rules (secrets.ts), never use
 *    the rest of the API. A link does NOT sign the browser in to Studio.
 *  - The capture install is minted on the first script fetch (an unused link
 *    adds nothing to the install list), and every later fetch of the same
 *    link returns the same install, because userscript managers fetch a
 *    script more than once while installing it. Its clear secret is kept in
 *    memory with the link until the link expires, and never written.
 *  - At most INSTALL_LINK_MAX_FETCHES script fetches per link and
 *    MAX_LIVE_LINKS live links; past the cap the oldest link stops working.
 *  - The script is served as text/plain with nosniff, so a web page that
 *    learned a link cannot run it with a <script> tag (it would otherwise
 *    receive the secret through its own GM_xmlhttpRequest stand-in).
 *    Userscript managers install by URL and read the text either way.
 *  - The page and its status read carry a strict CSP, no-store and no
 *    framing. The server still binds loopback only, and in the desktop app
 *    the exact-Host rule still applies to these routes (server/desktop.ts).
 */
import crypto from "node:crypto";

/** How long a link works. */
export const INSTALL_LINK_TTL_MS = 60 * 60 * 1000;
/** Script fetches one link allows (a manager fetches more than once while installing). */
export const INSTALL_LINK_MAX_FETCHES = 10;
/** Links alive at once. */
export const MAX_LIVE_LINKS = 20;
/** A link code: 24 random bytes, base64url. */
export const INSTALL_CODE_RE = /^[A-Za-z0-9_-]{32}$/;
/** The path every install-link route lives under (the desktop gate admits GETs here from any Origin). */
export const INSTALL_LINK_PREFIX = "/api/capture/install/";

interface LinkRecord {
  createdAt: number;
  expiresAt: number;
  fetches: number;
  /** Minted on the first script fetch, then reused by every fetch of this link. */
  install?: { id: string; secret: string };
}

export type InstallLinkState = "waiting" | "downloaded" | "connected" | "receiving" | "revoked" | "expired";

export class InstallLinks {
  private readonly links = new Map<string, LinkRecord>();

  constructor(private readonly now: () => number = () => Date.now()) {}

  private sweep(): void {
    const t = this.now();
    for (const [code, r] of this.links) if (r.expiresAt <= t) this.links.delete(code);
  }

  /** A new link code. Past MAX_LIVE_LINKS the oldest link stops working. */
  create(): { code: string; expiresAt: number } {
    this.sweep();
    // A Map keeps insertion order, so the first key is the oldest link.
    while (this.links.size >= MAX_LIVE_LINKS) {
      const oldest = this.links.keys().next();
      if (oldest.done) break;
      this.links.delete(oldest.value);
    }
    const code = crypto.randomBytes(24).toString("base64url");
    const t = this.now();
    const rec: LinkRecord = { createdAt: t, expiresAt: t + INSTALL_LINK_TTL_MS, fetches: 0 };
    this.links.set(code, rec);
    return { code, expiresAt: rec.expiresAt };
  }

  /** The live link for a code, or undefined (malformed, unknown or expired). */
  private live(code: string): LinkRecord | undefined {
    if (!INSTALL_CODE_RE.test(code)) return undefined;
    this.sweep();
    return this.links.get(code);
  }

  /** When the link stops working, or undefined when it is not live. */
  expiresAt(code: string): number | undefined {
    return this.live(code)?.expiresAt;
  }

  /**
   * One fetch of the sensor through a link: the install it carries (minted
   * with `mint` on the first fetch, the same one afterwards), "used-up"
   * once INSTALL_LINK_MAX_FETCHES fetches were made, or undefined when the
   * link is not live.
   */
  fetchScript(code: string, mint: () => { id: string; secret: string }): { id: string; secret: string } | "used-up" | undefined {
    const rec = this.live(code);
    if (!rec) return undefined;
    if (rec.fetches >= INSTALL_LINK_MAX_FETCHES) return "used-up";
    rec.fetches++;
    rec.install ??= mint();
    return rec.install;
  }

  /**
   * Where the install behind a link has got to. `installInfo` reads the
   * install record (undefined = revoked since it was minted).
   */
  state(code: string, installInfo: (id: string) => { lastUsedAt: number | null; lastEventAt: number | null } | undefined): InstallLinkState {
    const rec = this.live(code);
    if (!rec) return "expired";
    if (!rec.install) return "waiting";
    const info = installInfo(rec.install.id);
    if (!info) return "revoked";
    if (info.lastEventAt !== null) return "receiving";
    if (info.lastUsedAt !== null) return "connected";
    return "downloaded";
  }
}

export type BrowserFamily = "chromium" | "firefox" | "safari" | "other";

/** A browser's name and family from its User-Agent (display only; a User-Agent can say anything). */
export function browserInfo(ua: string | undefined): { name: string; family: BrowserFamily; extensionsPage: string | null; label: string } {
  const u = String(ua ?? "").slice(0, 512);
  const os = /Windows/.test(u) ? "Windows" : /iPhone|iPad/.test(u) ? "iOS" : /Mac OS X|Macintosh/.test(u) ? "macOS" : /Android/.test(u) ? "Android" : /Linux|X11/.test(u) ? "Linux" : "";
  let name = "Browser";
  let family: BrowserFamily = "other";
  let extensionsPage: string | null = null;
  if (/Edg(?:e|A|iOS)?\//.test(u)) [name, family, extensionsPage] = ["Edge", "chromium", "edge://extensions"];
  else if (/OPR\//.test(u)) [name, family, extensionsPage] = ["Opera", "chromium", "opera://extensions"];
  else if (/Vivaldi\//.test(u)) [name, family, extensionsPage] = ["Vivaldi", "chromium", "vivaldi://extensions"];
  else if (/Brave\//.test(u)) [name, family, extensionsPage] = ["Brave", "chromium", "brave://extensions"];
  else if (/Firefox\/|FxiOS\//.test(u)) [name, family] = ["Firefox", "firefox"];
  else if (/Chrome\/|CriOS\/|Chromium\//.test(u)) [name, family, extensionsPage] = ["Chrome", "chromium", "chrome://extensions"];
  else if (/Safari\//.test(u)) [name, family] = ["Safari", "safari"];
  return { name, family, extensionsPage, label: os ? `${name} on ${os}` : name };
}

function escapeHtml(s: string): string {
  return s.replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]!);
}

/** Headers for the install page; `nonce` admits its one style and one script block. */
export function installPageHeaders(set: (name: string, value: string) => void, nonce: string): void {
  set("Content-Security-Policy", `default-src 'none'; script-src 'nonce-${nonce}'; style-src 'nonce-${nonce}'; connect-src 'self'; img-src 'self'; form-action 'none'; frame-ancestors 'none'; base-uri 'none'`);
  set("Cache-Control", "no-store");
  set("X-Content-Type-Options", "nosniff");
  set("X-Frame-Options", "DENY");
  set("Referrer-Policy", "no-referrer");
}

const STYLE = `
  :root { color-scheme: light dark; --bg: #f6f7f9; --card: #ffffff; --text: #1d2330; --dim: #566074; --border: #d5d9e0; --accent: #2f5bd3; --ok: #1a7f37; --warn: #9a6700; --danger: #b42318; }
  @media (prefers-color-scheme: dark) { :root { --bg: #0f1218; --card: #171b24; --text: #e6e9ef; --dim: #a2abbd; --border: #2c3342; --accent: #7ea2ff; --ok: #56d364; --warn: #e3b341; --danger: #ff8a80; } }
  * { box-sizing: border-box; }
  body { margin: 0; min-height: 100vh; display: flex; align-items: flex-start; justify-content: center; padding: 24px 16px;
         background: var(--bg); color: var(--text); font: 16px/1.55 system-ui, -apple-system, "Segoe UI", sans-serif; }
  main { width: 100%; max-width: 560px; background: var(--card); border: 1px solid var(--border); border-radius: 12px; padding: 24px; }
  h1 { font-size: 21px; margin: 0 0 8px; }
  p { margin: 0 0 12px; }
  .dim { color: var(--dim); }
  .small { font-size: 14px; }
  ol { padding-left: 22px; margin: 16px 0; }
  li { margin-bottom: 16px; }
  a { color: var(--accent); }
  .btn { display: inline-block; margin: 8px 8px 4px 0; font: inherit; font-weight: 600; padding: 9px 14px; border-radius: 8px; border: 1px solid var(--accent);
         background: var(--accent); color: #fff; text-decoration: none; cursor: pointer; }
  .ghost { background: transparent; color: var(--accent); }
  @media (prefers-color-scheme: dark) { .btn:not(.ghost) { color: #0f1218; } }
  .btn:focus-visible { outline: 2px solid var(--accent); outline-offset: 2px; }
  .status { padding: 12px 14px; border-radius: 8px; border: 1px solid var(--border); font-weight: 600; }
  .status.receiving, .status.connected { border-color: var(--ok); color: var(--ok); }
  .status.expired, .status.revoked { border-color: var(--danger); color: var(--danger); }
  .status.downloaded { border-color: var(--warn); }
  code { font-size: 14px; }
`;

/** The page an install link opens: the steps for this browser, the install button and a live status line. */
export function installPage(opts: { code: string; nonce: string; userAgent: string | undefined; expiresAt: number }): string {
  const b = browserInfo(opts.userAgent);
  const base = `${INSTALL_LINK_PREFIX}${opts.code}`;
  const until = new Date(opts.expiresAt).toLocaleTimeString("en-GB", { hour: "2-digit", minute: "2-digit" });
  const managers =
    b.family === "safari"
      ? `<a href="https://www.tampermonkey.net/" target="_blank" rel="noopener noreferrer">Tampermonkey</a> or the Userscripts app from the App Store`
      : `<a href="https://www.tampermonkey.net/" target="_blank" rel="noopener noreferrer">Tampermonkey</a> or <a href="https://violentmonkey.github.io/" target="_blank" rel="noopener noreferrer">Violentmonkey</a>${b.family === "firefox" ? " (Greasemonkey works too)" : ""}`;
  const chromiumNote =
    b.family === "chromium"
      ? `<p class="dim small">${escapeHtml(b.name)}: if the manager says user scripts are blocked, open <code>${escapeHtml(b.extensionsPage ?? "the extensions page")}</code>, choose Details on the manager and switch on <strong>Allow User Scripts</strong>.</p>`
      : "";
  const texts = {
    waiting: "Waiting for the install. Use the Install button above.",
    downloaded: "The sensor was downloaded. Finish the install in your userscript manager, then open any website and choose Turn on.",
    connected: "Connected: Vault Capture is on in this browser. Events arrive about 10 seconds after you use a page.",
    receiving: "Working: events are arriving in Vault Studio from this browser. You can close this tab.",
    revoked: "This browser's sensor was revoked in Vault Studio.",
    expired: "This link has expired. In Vault Studio, open CI Engine and choose Install in your browser again.",
  };
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="color-scheme" content="light dark">
<title>Install Vault Capture - Vault Studio</title>
<style nonce="${opts.nonce}">${STYLE}</style>
</head>
<body><main>
<h1>Install Vault Capture in ${escapeHtml(b.name)}</h1>
<p class="dim">Vault Capture notes which pages and buttons you use, never page text or what you type, and sends it to Vault Studio on this computer so it can suggest what to automate. Banking, password and sign-in sites are skipped.</p>
<ol>
  <li><strong>Add a userscript manager</strong> to this browser if it has none: ${managers}.
    ${chromiumNote}
  </li>
  <li><strong>Install the sensor.</strong> Your userscript manager opens its own install screen; choose Install there.<br>
    <a class="btn" id="vs-install" href="${base}/vault-capture.user.js">Install Vault Capture</a><button class="btn ghost" id="vs-copy" type="button">Copy the script instead</button>
    <span id="vs-copied" class="dim small" role="status"></span>
    <p class="dim small">If no install screen opens: copy the script, open the manager, create a new script, replace its text with the copy and save.</p>
  </li>
  <li><strong>Turn it on.</strong> Open any website you work in. A box asks <em>Vault Capture: help find work worth automating?</em> Choose Turn on.</li>
</ol>
<p id="vs-status" class="status waiting" role="status" aria-live="polite">${escapeHtml(texts.waiting)}</p>
<p class="dim small">This link works until ${escapeHtml(until)}. It installs only the sensor; it does not sign this browser in to Vault Studio.</p>
</main>
<script nonce="${opts.nonce}">
(function () {
  "use strict";
  var base = ${JSON.stringify(base)};
  var texts = ${JSON.stringify(texts)};
  var statusEl = document.getElementById("vs-status");
  var done = false;
  var timer = null;
  function show(state) {
    var key = Object.prototype.hasOwnProperty.call(texts, state) ? state : "waiting";
    statusEl.textContent = texts[key];
    statusEl.className = "status " + key;
    if (key === "receiving" || key === "expired" || key === "revoked") { done = true; if (timer) clearInterval(timer); }
  }
  function poll() {
    if (done) return;
    fetch(base + "/status", { cache: "no-store", credentials: "omit" })
      .then(function (r) { return r.json(); })
      .then(function (s) { show(s && s.state); })
      .catch(function () { /* Studio may be restarting; try again on the next tick */ });
  }
  poll();
  timer = setInterval(poll, 3000);
  document.getElementById("vs-copy").addEventListener("click", function () {
    var out = document.getElementById("vs-copied");
    fetch(base + "/vault-capture.user.js", { cache: "no-store", credentials: "omit" })
      .then(function (r) { if (!r.ok) throw new Error(String(r.status)); return r.text(); })
      .then(function (t) { return navigator.clipboard.writeText(t); })
      .then(function () { out.textContent = "Copied. Paste it into a new script in your userscript manager."; })
      .catch(function () { out.textContent = "Could not copy here. Use the Install button instead."; });
  });
})();
</script>
</body>
</html>
`;
}

/** The page for a link that is unknown, expired or used up. */
export function expiredPage(nonce: string): string {
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="color-scheme" content="light dark">
<title>Link expired - Vault Studio</title>
<style nonce="${nonce}">${STYLE}</style>
</head>
<body><main>
<h1>This install link has expired</h1>
<p class="dim">Install links work for an hour. In Vault Studio, open CI Engine and choose <strong>Install in your browser</strong> to get a new one.</p>
</main></body>
</html>
`;
}
