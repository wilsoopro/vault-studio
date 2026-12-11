// ==UserScript==
// @name         Vault Capture
// @namespace    vault-studio.capture
// @version      1.4.0
// @description  Opt-in workflow sensor for the Vault Studio CI Engine. Records WHICH pages and known controls you use (route patterns, timestamps, dwell) and sends them to YOUR OWN Vault Studio on this machine. Never page content, search terms, ids or keystrokes.
// @match        *://*/*
// @grant        GM_setValue
// @grant        GM_getValue
// @grant        GM_xmlhttpRequest
// @grant        GM_registerMenuCommand
// @grant        GM.getValue
// @grant        GM.setValue
// @grant        GM.xmlHttpRequest
// @grant        GM.registerMenuCommand
// @connect      127.0.0.1
// @connect      localhost
// @run-at       document-idle
// @noframes
// @updateURL    none
// @downloadURL  none
// ==/UserScript==

/*
 * PRIVACY CONTRACT (enforced in code here AND again by the server on arrival):
 *   - Captured per event: timestamp, site (host[:port]), route PATTERN (ids,
 *     emails and numbers replaced, query string and fragment dropped), action
 *     type (pageview, page_hide, click, form_submit), a known-control id, the
 *     visible time on the page, and a random session id.
 *   - NEVER captured: page text, form values, keystrokes, query strings (so
 *     search terms are never recorded), names, ids, screenshots.
 *   - Opt-in: nothing is recorded until you click "Turn on" in the consent box.
 *     "No thanks" keeps it silent on every site; "Turn Vault Capture on" in
 *     your userscript manager's menu asks again.
 *   - Sensitive sites (banking, payments, password managers, sign-in pages,
 *     government and health sites) are denied below before anything runs.
 *   - Events go ONLY to the Vault Studio that served this script (on this
 *     machine, see INGEST_URL), with this install's own capture secret. That
 *     secret can only add capture events and read your recording rules (a
 *     read-only policy: sites to skip, sites whose page names are kept). It
 *     cannot read anything else.
 *   - Your rules (Vault Studio > CI Engine > What gets recorded) are fetched
 *     from the same address at most every 5 minutes and cached here. If they
 *     cannot be fetched, only the built-in list applies (the server still
 *     enforces your rules on arrival). "Never record this site" in the dot
 *     menu is a local list in this script's storage; make it permanent in Studio.
 *   - Page names: on a site you list under "Keep page names" in Studio, words
 *     in the address (/team/{id}/weekly-summary) are kept instead of being
 *     replaced by {slug}. Ids, numbers, emails and everything after a profile
 *     prefix (/user/, /people/, ...) are still replaced.
 *   - Offline, events wait in this script's own storage (at most MAX_QUEUE)
 *     and are sent on a later page. "Purge queued events" deletes them.
 *
 * Works in Tampermonkey and Violentmonkey (the synchronous GM_* functions)
 * and in Greasemonkey 4 and Safari's Userscripts (only the asynchronous GM.*
 * ones). Install it from Vault Studio > CI Engine > "Install in your
 * browser" (a link for any browser on this computer) or from Userscripts.
 * Downloading it again in the same browser replaces this copy's secret (the
 * old copy stops sending); revoking installs in the CI Engine view stops a
 * copy at once. It makes no update checks (@updateURL/@downloadURL none):
 * reinstall to update.
 *
 * The bundled sensor is the ONE every-site script Vault Studio serves; no
 * build-made script may match every site.
 */
(function () {
  "use strict";

  // Filled in by the server when it serves this file (server/userscripts.ts).
  const INGEST_URL = "__VS_INGEST_URL__";
  const CAPTURE_SECRET = "__VS_CAPTURE_SECRET__";

  const MAX_QUEUE = 2000;
  const BATCH = 200;
  const FLUSH_MS = 10000;
  const SESSION_GAP_MS = 30 * 60 * 1000;
  const DWELL_CAP_MS = 30 * 60 * 1000;

  // Sensitive hosts: a page whose host matches one of these produces zero
  // events and zero UI. The server applies the same list (plus your own) again.
  const DENY_HOSTS = [
    "bank", "paypal", "stripe.com", "wise.com", "lastpass", "1password", "bitwarden", "dashlane", "keeper",
    "accounts.google.com", "login", "signin", "auth", "sso", "gov", "health", "medicare",
  ];
  // These words are matched where a part of the host name starts or ends
  // (after a ".", "-" or "_"), not as letters anywhere: as plain letters
  // "sso" is inside "associate" and "professor", "auth" inside "author" and
  // "gov" inside "governance", which skipped ordinary tools. Every other entry
  // above is matched anywhere. The server has the same table
  // (server/capture/sanitize.ts, BUILT_IN_DENY_BOUNDARY); a test keeps them equal.
  const DENY_BOUNDARY = {
    login: "(^|[._-])log-?[io]n|log-?[io]n($|[._:-])",
    signin: "(^|[._-])sign-?[io]n|sign-?[io]n($|[._:-])",
    auth: "(^|[._-])auth(\\d*|n|z|enticat[a-z]*|ori[sz][a-z]*)($|[._:-])|auth\\d*($|[._:-])",
    sso: "(^|[._-])sso|sso\\d*($|[._:-])",
    gov: "govt?($|[._:-])",
    keeper: "(^|[._-])keeper(security)?($|[._:-])",
  };
  function builtInDenied(host) {
    return DENY_HOSTS.some(function (s) {
      return Object.prototype.hasOwnProperty.call(DENY_BOUNDARY, s) ? new RegExp(DENY_BOUNDARY[s]).test(host) : host.indexOf(s) !== -1;
    });
  }
  const HOST = location.host.toLowerCase().replace(/^www\./, "");
  if (builtInDenied(HOST)) return;
  // Never capture the Vault Studio ingest itself.
  try { if (new URL(INGEST_URL).host === location.host) return; } catch (e) { return; }

  // ---------------------------------------------------------------------
  // Storage and requests in every userscript manager. Tampermonkey and
  // Violentmonkey offer synchronous GM_getValue / GM_setValue. Greasemonkey
  // 4 and Safari's Userscripts offer only the asynchronous GM.getValue /
  // GM.setValue: there every value is read once at start-up into `cache`,
  // which the rest of the script reads synchronously; writes update the
  // cache and are saved in the background (as JSON text, which every manager
  // can store).
  // ---------------------------------------------------------------------
  const KEYS = ["vs_consent", "vs_paused", "vs_queue", "vs_policy", "vs_policy_try", "vs_local_deny", "vs_session", "vs_last_activity", "vs_rejected"];
  const SYNC = typeof GM_getValue === "function" && typeof GM_setValue === "function";
  const ASYNC = !SYNC && typeof GM !== "undefined" && GM !== null && typeof GM.getValue === "function" && typeof GM.setValue === "function";
  var cache = null;

  function gmGet(k, d) {
    if (cache) return Object.prototype.hasOwnProperty.call(cache, k) ? cache[k] : d;
    if (!SYNC) return d;
    try { return GM_getValue(k, d); } catch (e) { return d; }
  }
  function gmSet(k, v) {
    if (cache) {
      cache[k] = v;
      try { GM.setValue(k, JSON.stringify(v)); } catch (e) { /* storage unavailable */ }
      return;
    }
    if (!SYNC) return;
    try { GM_setValue(k, v); } catch (e) { /* storage unavailable */ }
  }
  function gmRequest(o) {
    if (typeof GM_xmlhttpRequest === "function") return GM_xmlhttpRequest(o);
    if (typeof GM !== "undefined" && GM !== null && typeof GM.xmlHttpRequest === "function") return GM.xmlHttpRequest(o);
    throw new Error("this userscript manager cannot send requests");
  }
  function gmMenu(label, fn) {
    try {
      if (typeof GM_registerMenuCommand === "function") return GM_registerMenuCommand(label, fn);
      if (typeof GM !== "undefined" && GM !== null && typeof GM.registerMenuCommand === "function") return GM.registerMenuCommand(label, fn);
    } catch (e) { /* no menu in this manager */ }
    return undefined;
  }
  /** Asynchronous managers: another tab may have changed the queue since this page loaded. */
  function refreshQueue(then) {
    if (!cache) return then();
    var done = false;
    function go() { if (!done) { done = true; then(); } }
    try {
      GM.getValue("vs_queue").then(function (v) {
        if (typeof v === "string") { try { cache.vs_queue = JSON.parse(v); } catch (e) { /* keep the cached copy */ } }
        go();
      }, go);
    } catch (e) { go(); }
  }

  // ---------------------------------------------------------------------
  // Your recording rules. Policy shape (read-only, from /api/capture/policy):
  //   { enabled, siteMode: "all"|"only", allowHosts[], deny[], desktopApps,
  //     denyApps[], skipAppKinds[], detailHosts[] }. Skipping is by host
  //   substring, like the server. "blocked" = record nothing on this page;
  //   the dot turns grey.
  // ---------------------------------------------------------------------
  var POLICY_URL = INGEST_URL.replace(/\/events(\?.*)?$/, "/policy");
  var POLICY_TTL_MS = 5 * 60 * 1000;
  var blocked = false;
  var blockedWhy = "";

  function hostList(v) {
    var out = [];
    if (Array.isArray(v)) for (var i = 0; i < v.length && i < 500; i++) if (typeof v[i] === "string" && v[i]) out.push(v[i].toLowerCase());
    return out;
  }
  function hasAny(list, host) { return list.some(function (s) { return host.indexOf(s) !== -1; }); }
  function localDeny() { return hostList(gmGet("vs_local_deny", [])); }
  function cachedPolicy() { var c = gmGet("vs_policy", null); return c && typeof c === "object" && c.policy && typeof c.policy === "object" ? c.policy : null; }
  // Why a host is not recorded under the current rules ("" = recorded).
  function evaluateHost(host, p) {
    if (builtInDenied(host)) return "builtin";
    if (hasAny(localDeny(), host)) return "local";
    if (!p || typeof p !== "object") return "";
    if (p.enabled === false) return "off";
    if (hasAny(hostList(p.deny), host)) return "rule";
    if (p.siteMode === "only" && !hasAny(hostList(p.allowHosts), host)) return "rule";
    return "";
  }
  function evaluate(p) { return evaluateHost(HOST, p); }
  function applyRules(p) {
    var why = evaluate(p);
    var was = blocked;
    blocked = why !== "";
    blockedWhy = why;
    if (blocked) { pending = []; if (flushTimer) { clearTimeout(flushTimer); flushTimer = null; } }
    if (was !== blocked) paintDot();
  }
  function fetchPolicy(force) {
    var cached = gmGet("vs_policy", null);
    applyRules(cachedPolicy());
    // At most one request per TTL across every page, failed or not: the
    // attempt time is stored before asking, so a down Studio is not retried
    // on every navigation (only the built-in list and local list apply).
    var tried = gmGet("vs_policy_try", 0);
    var lastTry = Math.max(typeof tried === "number" ? tried : 0, cached && typeof cached.at === "number" ? cached.at : 0);
    if (!force && Date.now() - lastTry < POLICY_TTL_MS && Date.now() >= lastTry) return;
    gmSet("vs_policy_try", Date.now());
    try {
      gmRequest({
        method: "GET",
        url: POLICY_URL,
        headers: { Authorization: "Bearer " + CAPTURE_SECRET },
        timeout: 8000,
        onload: function (r) {
          if (r.status < 200 || r.status >= 300) return; // keep the old cache; server still enforces
          var p = null;
          try { p = JSON.parse(r.responseText); } catch (e) { return; }
          if (!p || typeof p !== "object" || Array.isArray(p)) return;
          gmSet("vs_policy", { at: Date.now(), policy: p });
          applyRules(p);
          send(); // drop anything the new rules refuse before it can leave
        },
        onerror: function () {},
        ontimeout: function () {},
      });
    } catch (e) { /* fall back to the built-in list */ }
  }

  // Sites whose page words are kept: the policy's detailHosts. "example.com"
  // covers the host and its subdomains, ".example.com" only its subdomains
  // (the server applies the same list again on arrival).
  function detailSite(host) {
    var p = cachedPolicy();
    var list = p ? hostList(p.detailHosts) : [];
    var h = host.replace(/:\d{1,5}$/, "");
    return list.some(function (entry) {
      var raw = entry.replace(/:\d{1,5}$/, "");
      var subOnly = raw.charAt(0) === ".";
      var e = raw.replace(/^\.+/, "");
      return e.length > 0 && ((!subOnly && h === e) || h.slice(-(e.length + 1)) === "." + e);
    });
  }

  // ---------------------------------------------------------------------
  // Route pattern, reduced BEFORE anything leaves the page. The server
  // (server/capture/sanitize.ts) re-strips with stricter rules (a generic
  // word allowlist, code hosts, tenant subdomains). Here: query and
  // fragment dropped; emails, ids and numbers replaced; after a profile
  // prefix (in, u, user, people, …) or an @handle the rest is one {slug};
  // anything but a plain lower-case word becomes {slug} (on a site whose page
  // names are kept, a word may also contain "-" or "_").
  // ---------------------------------------------------------------------
  var PROFILE_PREFIXES = ["in", "u", "user", "users", "profile", "profiles", "people", "person", "member", "members", "author", "authors", "employee", "employees", "staff"];
  function routePattern(href) {
    var p = "";
    try { p = new URL(href).pathname; } catch (e) { p = String(href).split(/[?#]/)[0]; }
    var detail = detailSite(HOST);
    var raws = p.split("/").filter(Boolean).slice(0, 4);
    var out = [];
    for (var i = 0; i < raws.length; i++) {
      var s;
      try { s = decodeURIComponent(raws[i]); } catch (e) { out.push("{x}"); continue; }
      if (s.charAt(0) === "@") { out.push("{slug}"); break; }
      if (s.indexOf("@") !== -1) { out.push("{email}"); continue; }
      if (/\d/.test(s) || s.length > 40) { out.push("{id}"); continue; }
      s = s.toLowerCase();
      if (PROFILE_PREFIXES.indexOf(s) !== -1) {
        out.push(s);
        if (i < raws.length - 1) out.push("{slug}");
        break;
      }
      out.push(/^[a-z]{1,24}$/.test(s) || (detail && /^[a-z][a-z_-]{0,39}$/.test(s)) ? s : "{slug}");
    }
    return "/" + out.join("/");
  }

  // Control ids: only names from this fixed vocabulary are sent (the server
  // keeps the same list); a page's own text in data-vs-control is dropped.
  var CONTROL_VOCABULARY = (
    "submit form download upload export export-csv import save cancel delete edit new create add remove search filter sort refresh reload open close " +
    "next prev previous back copy print share assign approve reject send reply apply reset confirm select expand collapse more menu nav-tab tab " +
    "login logout run start stop retry undo redo archive move rename"
  ).split(" ");
  function knownControl(v) {
    return typeof v === "string" && /^[a-z-]{1,24}$/.test(v) && CONTROL_VOCABULARY.indexOf(v) !== -1 ? v : null;
  }

  // consent: null = not asked, true = on, false = declined
  function consent() { return gmGet("vs_consent", null); }
  function paused() { return gmGet("vs_paused", false) === true; }

  function sessionId() {
    var now = Date.now();
    var last = gmGet("vs_last_activity", 0);
    var sid = gmGet("vs_session", null);
    if (!sid || now - last > SESSION_GAP_MS) {
      sid = "s_" + now.toString(36) + Math.floor(Math.random() * 1e6).toString(36);
      gmSet("vs_session", sid);
    }
    gmSet("vs_last_activity", now);
    return sid;
  }

  // ---------------------------------------------------------------------
  // Queue + sync. The queue lives in this script's storage (shared by every
  // site), capped at MAX_QUEUE; the oldest events go first when it is full.
  // The server drops an event it already holds, so a batch whose reply was
  // lost (the tab closed, the computer slept) can be sent again safely.
  // ---------------------------------------------------------------------
  var pending = [];
  var flushTimer = null;
  var sending = false;

  function record(action, extra, route) {
    if (consent() !== true || paused() || blocked) return;
    var e = { ts: Date.now(), tool: HOST, route: route || routePattern(location.href), action: action, session: sessionId() };
    if (extra) for (var k in extra) e[k] = extra[k];
    pending.push(e);
    if (!flushTimer) flushTimer = setTimeout(flush, FLUSH_MS);
  }

  function queue() { var q = gmGet("vs_queue", []); return Array.isArray(q) ? q : []; }

  function flush() {
    if (flushTimer) { clearTimeout(flushTimer); flushTimer = null; }
    if (pending.length) {
      var take = pending.splice(0, pending.length);
      refreshQueue(function () {
        gmSet("vs_queue", queue().concat(take).slice(-MAX_QUEUE));
        send();
      });
      return;
    }
    send();
  }

  function send() {
    if (sending || consent() !== true) return;
    // Rules first: queued events from a host that is now refused (policy,
    // local list, built-in) are deleted, never sent; capture off sends nothing.
    var pol = cachedPolicy();
    if (pol && pol.enabled === false) return;
    var all = queue();
    var q = all.filter(function (ev) { return ev && typeof ev.tool === "string" && evaluateHost(ev.tool.toLowerCase(), pol) === ""; });
    if (q.length !== all.length) gmSet("vs_queue", q);
    if (!q.length) return;
    var batch = q.slice(0, BATCH);
    sending = true;
    try {
      gmRequest({
        method: "POST",
        url: INGEST_URL,
        headers: { "Content-Type": "application/json", Authorization: "Bearer " + CAPTURE_SECRET },
        data: JSON.stringify({ events: batch }),
        timeout: 8000,
        onload: function (r) {
          sending = false;
          // 2xx: sent. 400/413: this batch can never be accepted, so drop it
          // rather than retry forever. 401/403/429/5xx: keep it for later.
          if ((r.status >= 200 && r.status < 300) || r.status === 400 || r.status === 413) {
            gmSet("vs_queue", queue().slice(batch.length));
            if (r.status >= 200 && r.status < 300 && queue().length) setTimeout(send, 1000);
          }
          if (r.status >= 200 && r.status < 300 && gmGet("vs_rejected", false) === true) gmSet("vs_rejected", false);
          if (r.status === 401) gmSet("vs_rejected", true);
        },
        onerror: function () { sending = false; },
        ontimeout: function () { sending = false; },
      });
    } catch (e) {
      sending = false;
    }
  }

  // ---------------------------------------------------------------------
  // Dwell: visible time on the current route, sent as page_hide when the
  // route changes, the tab is hidden or the page goes away.
  // ---------------------------------------------------------------------
  var visibleMs = 0;
  var visibleSince = document.hidden ? null : Date.now();
  var currentRoute = "/";
  var hideSent = false;

  function dwell() {
    var d = visibleMs;
    if (visibleSince !== null) d += Date.now() - visibleSince;
    return Math.min(d, DWELL_CAP_MS);
  }
  function pageHide() {
    if (hideSent) return;
    hideSent = true;
    var d = dwell();
    // page_hide belongs to the route that was being viewed (on a single-page
    // app, location has already moved on when this runs).
    if (d > 500) record("page_hide", { dwellMs: d }, currentRoute);
  }
  function enterPage() {
    currentRoute = routePattern(location.href);
    visibleMs = 0;
    visibleSince = document.hidden ? null : Date.now();
    hideSent = false;
    lastEnter = Date.now();
    record("pageview");
  }
  // Coming BACK to a page that was already open (another tab, or another
  // program, had focus) is a visit too. Without this, bouncing between two
  // open tabs, or between a page and a desktop app, was invisible: only the
  // first load of each page was ever recorded. At most one per RETURN_GAP_MS,
  // because a tab switch fires both "visible" and "focus".
  var RETURN_GAP_MS = 1500;
  var lastEnter = Date.now();
  var blurredAt = null;
  function returnToPage() {
    var now = Date.now();
    if (document.hidden || now - lastEnter < RETURN_GAP_MS) return;
    lastEnter = now;
    record("pageview", null, currentRoute);
  }

  // ---------------------------------------------------------------------
  // Clicks: a known control gets an id, other buttons/links are recorded
  // with no id. No text, value or attribute content is ever read except a
  // data-vs-control slug a page sets on purpose.
  // ---------------------------------------------------------------------
  function controlId(el) {
    var node = el;
    for (var i = 0; i < 5 && node && node.nodeType === 1; i++) {
      var tag = node.getAttribute && knownControl(node.getAttribute("data-vs-control"));
      if (tag) return tag;
      if (node.matches && node.matches("button[type=submit],input[type=submit]")) return "submit";
      if (node.matches && node.matches("a[download]")) return "download";
      node = node.parentElement;
    }
    return null;
  }
  function structural(el) {
    var node = el;
    for (var i = 0; i < 5 && node && node.nodeType === 1; i++) {
      var t = node.tagName;
      if (t === "BUTTON" || t === "A") return true;
      if (t === "INPUT" && (node.type === "submit" || node.type === "button")) return true;
      node = node.parentElement;
    }
    return false;
  }

  var started = false;
  function start() {
    if (started) return;
    started = true;
    // Apply the cached rules (and your local list) BEFORE the first event.
    applyRules(cachedPolicy());
    fetchPolicy(false);
    // Re-check on a long-lived page (single-page apps stay open for days).
    setInterval(function () { fetchPolicy(false); }, POLICY_TTL_MS);
    document.addEventListener("click", function (ev) {
      var target = ev.composedPath ? ev.composedPath()[0] : ev.target;
      if (!target || target.nodeType !== 1) return;
      if (target.closest && target.closest("#vs-cap-dot, #vs-cap-menu, #vs-cap-consent")) return;
      var c = controlId(target);
      if (c || structural(target)) record("click", c ? { control: c } : {});
    }, true);
    document.addEventListener("submit", function () { record("form_submit", { control: "form" }); }, true);
    document.addEventListener("visibilitychange", function () {
      if (document.hidden) {
        if (visibleSince !== null) { visibleMs += Date.now() - visibleSince; visibleSince = null; }
        pageHide();
        flush();
      } else {
        visibleSince = Date.now();
        visibleMs = 0;
        hideSent = false;
        returnToPage();
      }
    });
    // The window lost focus to another program and got it back (the tab
    // stays "visible" the whole time, so visibilitychange never fires).
    window.addEventListener("blur", function () { blurredAt = Date.now(); });
    window.addEventListener("focus", function () {
      if (blurredAt !== null && Date.now() - blurredAt >= RETURN_GAP_MS) returnToPage();
      blurredAt = null;
    });
    window.addEventListener("pagehide", function () { pageHide(); flush(); });
    // Single-page apps: watch route changes (debounced).
    var t = null;
    function changed() {
      if (t) clearTimeout(t);
      t = setTimeout(function () {
        if (routePattern(location.href) !== currentRoute) { pageHide(); enterPage(); }
      }, 300);
    }
    var push = history.pushState;
    var replace = history.replaceState;
    history.pushState = function () { push.apply(this, arguments); changed(); };
    history.replaceState = function () { replace.apply(this, arguments); changed(); };
    window.addEventListener("popstate", changed);
    enterPage();
    buildDot();
    send();
  }

  // ---------------------------------------------------------------------
  // UI: a consent box (once), then a small dot with a menu. Styles are
  // id-scoped and set inline so a page's CSS cannot hide the consent text.
  // ---------------------------------------------------------------------
  function el(tag, attrs, text) {
    var n = document.createElement(tag);
    for (var k in attrs) n.setAttribute(k, attrs[k]);
    if (text) n.textContent = text;
    return n;
  }

  function showConsent() {
    if (document.getElementById("vs-cap-consent")) return;
    var wrap = el("div", { id: "vs-cap-consent", role: "dialog", "aria-modal": "true", "aria-labelledby": "vs-cap-title",
      style: "position:fixed;inset:0;background:rgba(0,0,0,.55);z-index:2147483647;display:flex;align-items:center;justify-content:center;font:15px/1.55 system-ui,-apple-system,'Segoe UI',sans-serif" });
    var box = el("div", { style: "background:#fff;color:#111827;border-radius:12px;padding:22px 26px;max-width:460px;margin:16px;box-shadow:0 12px 40px rgba(0,0,0,.35)" });
    box.appendChild(el("h3", { id: "vs-cap-title", style: "margin:0 0 8px;font-size:18px" }, "Vault Capture: help find work worth automating?"));
    box.appendChild(el("p", { style: "margin:0 0 8px" }, "Records which pages and buttons you use, so Vault Studio's CI Engine can spot repeated steps and suggest tools that save you time."));
    var ul = el("ul", { style: "margin:8px 0;padding-left:20px;font-size:14px" });
    [
      "Route patterns, times and time-on-page only",
      "Never page text, search terms, ids, names or keystrokes",
      "Banking, password and sign-in sites are skipped",
      "Sent only to your own Vault Studio on this machine",
      "Pause, purge or turn it off any time from the dot",
    ].forEach(function (t) { ul.appendChild(el("li", {}, t)); });
    box.appendChild(ul);
    var row = el("div", { style: "display:flex;gap:10px;justify-content:flex-end;margin-top:14px" });
    var no = el("button", { type: "button", id: "vs-cap-no", style: "padding:9px 16px;border-radius:8px;border:1px solid #9ca3af;background:#f9fafb;color:#111827;cursor:pointer;font:inherit" }, "No thanks");
    var yes = el("button", { type: "button", id: "vs-cap-yes", style: "padding:9px 16px;border-radius:8px;border:1px solid #1d4ed8;background:#1d4ed8;color:#fff;cursor:pointer;font:inherit" }, "Turn on");
    row.appendChild(no);
    row.appendChild(yes);
    box.appendChild(row);
    wrap.appendChild(box);
    document.documentElement.appendChild(wrap);
    yes.focus();
    // Review m7: only a REAL user action counts. A page can call .click() on
    // these buttons (an untrusted event); consent is stored for every site,
    // so a page must never be able to give it.
    yes.addEventListener("click", function (e) { if (!e.isTrusted) return; gmSet("vs_consent", true); wrap.remove(); start(); });
    no.addEventListener("click", function (e) { if (!e.isTrusted) return; gmSet("vs_consent", false); wrap.remove(); offerTurnOn(); });
    wrap.addEventListener("keydown", function (e) { if (e.isTrusted && e.key === "Escape") { wrap.remove(); } });
  }

  // Off ("No thanks" or "Turn capture off"): silent on every site, with one
  // way back, a command in the userscript manager's own menu (a page cannot
  // reach that menu). It asks again with the consent box.
  var offered = false;
  function offerTurnOn() {
    if (offered) return;
    offered = true;
    gmMenu("Turn Vault Capture on", function () {
      gmSet("vs_consent", null);
      showConsent();
    });
  }

  function dotColor() { return blocked || paused() ? "#6b7280" : "#16a34a"; }
  function paintDot() {
    var d = document.getElementById("vs-cap-dot");
    if (d) d.style.background = dotColor();
  }

  function buildDot() {
    if (document.getElementById("vs-cap-dot")) return;
    var dot = el("button", { type: "button", id: "vs-cap-dot", "aria-label": "Vault Capture options", title: "Vault Capture",
      style: "position:fixed;bottom:14px;right:14px;width:14px;height:14px;padding:0;border-radius:50%;border:2px solid #fff;background:" + dotColor() + ";box-shadow:0 0 4px rgba(0,0,0,.5);cursor:pointer;z-index:2147483646" });
    document.documentElement.appendChild(dot);
    dot.addEventListener("click", function (ev) {
      ev.stopPropagation();
      if (!ev.isTrusted) return; // review m7: the page cannot drive the menu
      var open = document.getElementById("vs-cap-menu");
      if (open) { open.remove(); return; }
      var menu = el("div", { id: "vs-cap-menu", role: "menu",
        style: "position:fixed;bottom:36px;right:14px;background:#111827;color:#f9fafb;border:1px solid #374151;border-radius:8px;font:13px/1.5 system-ui,sans-serif;z-index:2147483647;min-width:220px;overflow:hidden" });
      var headText = blocked
        ? "Not recorded on this site (your rules)"
        : "Vault Capture · " + queue().length + " waiting" + (gmGet("vs_rejected", false) ? " · re-install needed" : "");
      var head = el("div", { style: "padding:8px 12px;color:#d1d5db;border-bottom:1px solid #374151" }, headText);
      menu.appendChild(head);
      var items = [
        ["pause", paused() ? "Resume capture" : "Pause capture"],
        ["sync", "Send now"],
        ["purge", "Purge queued events"],
      ];
      if (blockedWhy !== "local") items.push(["never", "Never record this site"]);
      items.push(["off", "Turn capture off"]);
      items.forEach(function (it) {
        var b = el("button", { type: "button", role: "menuitem", "data-a": it[0], style: "display:block;width:100%;text-align:left;padding:8px 12px;background:none;border:0;color:inherit;cursor:pointer;font:inherit" }, it[1]);
        menu.appendChild(b);
      });
      document.documentElement.appendChild(menu);
      menu.addEventListener("click", function (e2) {
        if (!e2.isTrusted) return;
        var a = e2.target && e2.target.getAttribute && e2.target.getAttribute("data-a");
        menu.remove();
        if (a === "pause") { gmSet("vs_paused", !paused()); paintDot(); }
        else if (a === "never") {
          var list = localDeny();
          if (list.indexOf(HOST) === -1) list.push(HOST);
          gmSet("vs_local_deny", list);
          applyRules(cachedPolicy());
          gmSet("vs_queue", queue().filter(function (ev) { return !(ev && ev.tool === HOST); }));
          try { alert("Vault Capture will not record " + HOST + " any more in this browser.\n\nTo make it permanent for every sensor, add it under Never record in Vault Studio > CI Engine > What gets recorded."); } catch (e3) { /* no dialogs */ }
        }
        else if (a === "sync") flush();
        else if (a === "purge") { pending = []; gmSet("vs_queue", []); }
        else if (a === "off") { gmSet("vs_consent", false); gmSet("vs_queue", []); pending = []; dot.remove(); offerTurnOn(); }
      });
    });
  }

  function boot() {
    var c = consent();
    if (c === true) start();
    else if (c === null) showConsent();
    else offerTurnOn(); // declined: silent everywhere, "Turn Vault Capture on" in the manager's menu asks again
  }

  if (ASYNC) {
    // Read every value once, then run (asynchronous managers only).
    Promise.all(KEYS.map(function (k) {
      return Promise.resolve()
        .then(function () { return GM.getValue(k); })
        .then(function (v) { return [k, v]; }, function () { return [k, undefined]; });
    })).then(function (pairs) {
      cache = {};
      pairs.forEach(function (p) {
        if (typeof p[1] !== "string") return;
        try { cache[p[0]] = JSON.parse(p[1]); } catch (e) { /* unreadable value: treated as unset */ }
      });
      boot();
    });
  } else if (SYNC) {
    boot();
  }
  // Neither: this manager offers no storage the sensor can use, so it stays off.
})();
