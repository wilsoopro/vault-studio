/**
 * server/userscripts.ts — the userscripts hub (wave 3, #9).
 *
 *   GET /api/userscripts              every installable script: the bundled Vault Capture sensor,
 *                                     the user's own <home>/userscripts/registry.json, and the
 *                                     scripts accepted builds added
 *   GET /api/userscripts/<id>.user.js the raw script. The .user.js suffix is what makes
 *                                     Tampermonkey offer to install it.
 *   GET /api/userscripts/<id>.meta.js the header only (never mints a capture install)
 *   GET /api/builds/:id/userscripts   review M1: every *.user.js a build adds, with its
 *                                     @match/@connect/@grant/@require, shown before Accept
 *   GET /api/userscripts/pack         package E: your registry + build scripts as one
 *                                     shareable JSON pack (never the bundled sensor)
 *   POST /api/userscripts/pack/import package E: add a pack's scripts to your registry
 *                                     (?dryRun=1 writes nothing, ?replace=1 overwrites)
 *
 * All are on the token-gated /api router: a script is only served to the
 * signed-in user. The auth cookie is SameSite=Strict, so another site cannot
 * make the browser fetch (and so mint) one either.
 *
 * Three origins:
 *  - bundled: userscripts/vault-capture.user.js in the repo, the ONE
 *    every-site script (a built-in exception no build can claim: not its id,
 *    not its namespace). Served with this server's ingest URL and a capture
 *    secret filled in. Review m6: a browser that downloads it again (it
 *    carries the `vs_capture_install` cookie, the install id only) gets that
 *    SAME install with a rotated secret, never a new one that pushes another
 *    browser out of the install cap. It declares `@updateURL none` and
 *    `@downloadURL none` (Tampermonkey: no update checks), and the .meta.js
 *    route never mints, so an update check cannot create installs either.
 *  - registry: the user's own list, `[{id, name, description?, file}]`. `file`
 *    is relative to <home>/userscripts, or absolute inside a workspace root;
 *    it must end in .user.js, and its REAL path (symlinks resolved) is
 *    re-checked on every list and every serve. Nothing is ever shipped in it.
 *  - build: registerAcceptedBuild() runs after a human Accepts a build. Every
 *    *.user.js the build added or changed is read FROM THE ACCEPTED COMMIT
 *    (git show <headSha>:<path>, not the working tree), must pass
 *    checkInstallReady, and is copied to <home>/userscripts/auto/<id>.user.js
 *    with its sha256 recorded. So what is served is exactly what the human
 *    accepted. A script that fails the guard is skipped and the reason logged.
 *
 * Review M1: checkInstallReady validates EVERY metadata line (indented ones,
 * `//@key`, any number of them): narrow @match hosts only (no wildcard host,
 * no bare TLD or public suffix), @require/@resource only over https from a
 * matched host, @updateURL/@downloadURL only `none` or this Vault Studio,
 * no `@connect *`, no `@grant unsafeWindow` / GM_cookie, no placeholder marker.
 *
 * Review M2: <home>/userscripts is guarded (builds/guard.ts DATA_HOME_FILES,
 * the kiro engine's sensitivePaths, agent file tools). The server's own writes
 * go through serverWrite, so they never trip a running build. And serve()
 * re-checks: a registry or build script is served only if it passes
 * checkInstallReady now, and a build script only if its bytes still match the
 * sha256 recorded at Accept.
 */
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import type { Express, Request, Response, Router } from "express";
import type { Build, BuildProject, Config, UserscriptInfo, UserscriptPack, UserscriptPackImportResult, UserscriptPackScript } from "../shared/types.js";
import { USERSCRIPT_PACK_LIMITS, USERSCRIPT_PACK_SCHEMA } from "../shared/types.js";
import { git } from "./builds/worktree.js";
import { serverWrite } from "./builds/server-writes.js";
import { browserInfo, expiredPage, INSTALL_LINK_PREFIX, installPage, installPageHeaders, InstallLinks } from "./capture/install-links.js";
import { lexists } from "./fs-guard.js";
import { requestIsHttps } from "./login.js";
import { isSharedWildcardBase } from "./public-suffixes.js";

const BUNDLED_FILE = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "userscripts", "vault-capture.user.js");
export const BUNDLED_ID = "vault-capture";
const ID_RE = /^[a-z0-9][a-z0-9-]{0,63}$/;
/** Largest userscript the hub will serve or register. */
const MAX_SCRIPT_BYTES = 512 * 1024;
const MAX_REGISTRY_ENTRIES = 200;
/** Review m6: the cookie that remembers which capture install this browser has (an id, never a secret). */
const INSTALL_COOKIE = "vs_capture_install";
const INSTALL_ID_RE = /^ci_[0-9a-f]{12}$/;

export interface UserscriptHeader {
  name: string | null;
  version: string | null;
  description: string | null;
  matches: string[];
}

/** The ==UserScript== block, or null when the text has none. Review M1: the
 * markers may be indented, like any metadata line; the whole text (at most
 * MAX_SCRIPT_BYTES) is searched, so a header is never cut short.
 */
function headerBlock(text: string): string | null {
  return headerSpan(text)?.inner ?? null;
}

/** Where the header sits: its full text (markers included) and the lines between the markers. */
function headerSpan(text: string): { full: string; inner: string } | null {
  // Review 2 (MINOR 3): any whitespace but a line break counts (NBSP included).
  const start = /^[^\S\r\n]*\/\/[^\S\r\n]*==UserScript==[^\S\r\n]*$/m.exec(text);
  if (!start) return null;
  const restAt = start.index + start[0].length;
  const rest = text.slice(restAt);
  const end = /^[^\S\r\n]*\/\/[^\S\r\n]*==\/UserScript==[^\S\r\n]*$/m.exec(rest);
  if (!end) return null;
  return { inner: rest.slice(0, end.index), full: text.slice(start.index, restAt + end.index + end[0].length) };
}

/**
 * Every metadata line of the header, in order (review M1: indented lines and
 * `//@key` too, no count limit; review 2: NBSP and other Unicode spaces count
 * as whitespace, and values get a full Unicode trim).
 */
function metaLines(text: string): { key: string; value: string }[] {
  const block = headerBlock(text);
  if (block === null) return [];
  const out: { key: string; value: string }[] = [];
  for (const line of block.split(/\r?\n/)) {
    const m = /^[^\S\r\n]*\/\/[^\S\r\n]*@([A-Za-z][\w:.-]*)(?:[^\S\r\n]+(.*?))?[^\S\r\n]*$/.exec(line);
    if (m) out.push({ key: m[1]!.toLowerCase(), value: (m[2] ?? "").trim() });
  }
  return out;
}

/** Parse @name, @version, @description and @match/@include (for display; at most 20 matches shown). */
export function parseUserscriptHeader(text: string): UserscriptHeader {
  const lines = metaLines(text);
  const one = (k: string): string | null => lines.find((l) => l.key === k)?.value || null;
  const matches = lines.filter((l) => l.key === "match" || l.key === "include").map((l) => l.value).slice(0, 20);
  return { name: one("name"), version: one("version"), description: one("description"), matches };
}

/**
 * Markers that mean a script is not install-ready (the old hub's guard,
 * tightened): an UPPER-CASE placeholder token anywhere, or a "replace with
 * the actual ..." / "to be calibrated" phrase. Lower-case "placeholder" is
 * NOT a marker: input[placeholder] is ordinary userscript code.
 */
const PLACEHOLDER_RES: readonly RegExp[] = [
  /\b(?:REPLACE[_ ]?ME|CHANGE[_ ]?ME|PLACEHOLDER|FIXME)\b/,
  /\bTODO:/,
  /\breplace with (?:the )?(?:actual|real|your)\b/i,
  /\bto be calibrated\b/i,
];

/** The bundled sensor's namespace: no other script may claim it (it would replace the sensor on install). */
const BUNDLED_NAMESPACE = "vault-studio.capture";
/** The bundled sensor's @name: claimed by no other script either (review 2, MINOR 3). */
const BUNDLED_NAME = "vault capture";

/**
 * Review 2 (MINOR 3): an identity value as a person reads it. Unicode
 * normalised (NFKC), invisible characters removed (zero-width spaces and
 * joiners, word joiner, BOM, soft hyphen), every kind of whitespace (NBSP
 * included) collapsed, lower-cased.
 */
function identity(v: string): string {
  return v
    .normalize("NFKC")
    .replace(/[\u200B-\u200D\u2060\uFEFF\u00AD]/g, "")
    .replace(/\s+/g, " ")
    .trim()
    .toLowerCase();
}
/** The letters and digits of an identity value only, so "Vault-Capture" and "vault capture" compare equal. */
const alnum = (v: string): string => identity(v).replace(/[^\p{L}\p{N}]/gu, "");

/**
 * Wildcard-DNS services that answer any name with the address written in it
 * ("127.0.0.1.nip.io") or always with loopback ("localtest.me").
 */
const LOOPBACK_DNS: readonly string[] = ["nip.io", "sslip.io", "xip.io", "localtest.me", "lvh.me", "vcap.me", "lacolhost.com", "fbi.com"];

/**
 * Review 2 (MAJOR 1): why `host` points at Vault Studio or the local
 * network, or null. A script that runs on (or may @connect to) Vault Studio's
 * own page could use the whole API with the page's cookie, so every way of
 * naming this machine or a private network is refused:
 *  - any IP literal (IPv4 dotted, hex or plain-integer forms, IPv6 in
 *    brackets): covers 127/8, 0.0.0.0, 10/8, 172.16/12, 192.168/16,
 *    169.254/16 and ::1 without listing them, and a public IP is no
 *    narrower than a name anyway;
 *  - localhost and *.localhost;
 *  - wildcard-DNS loopback names (LOOPBACK_DNS), and any name with a
 *    dotted-quad inside it;
 *  - this server's own hosts (`selfHosts`: bind host, allowed origins,
 *    VAULT_STUDIO_PUBLIC_URL and VAULT_STUDIO_EXTRA_ORIGINS).
 */
function selfOrPrivateHost(rawHost: string, selfHosts: readonly string[]): string | null {
  let host = rawHost.toLowerCase().trim();
  if (host.startsWith("[")) return "is an IP address (loopback / private network)";
  host = host.replace(/:\d{1,5}$/, "").replace(/\.$/, "");
  if (host.includes(":")) return "is an IP address (loopback / private network)";
  const labels = host.split(".");
  if (labels.length > 0 && labels.every((l) => /^(?:0x[0-9a-f]+|\d+)$/i.test(l))) return "is an IP address (loopback / private network)";
  if (/(?:^|[.-])\d{1,3}[.-]\d{1,3}[.-]\d{1,3}[.-]\d{1,3}(?:[.-]|$)/.test(host)) return "names an IP address (loopback / private network)";
  if (host === "localhost" || host.endsWith(".localhost")) return "is this machine (loopback)";
  if (LOOPBACK_DNS.some((d) => host === d || host.endsWith(`.${d}`))) return "resolves to this machine (loopback)";
  if (selfHosts.some((s) => s && (host === s || host.endsWith(`.${s}`)))) return "is Vault Studio itself";
  return null;
}

/**
 * The host part of a match pattern, or the reason it is not a narrow one
 * (review M1). Refused: a wildcard or empty host, "*" anywhere but a leading
 * "*.", a "*." on a bare TLD, a public suffix or a shared platform
 * (public-suffixes.ts, review 2 MINOR 2), a bare TLD, file:, a
 * regular-expression @include, and (review 2 MAJOR 1) Vault Studio itself,
 * loopback, private networks and IP literals.
 */
function matchHost(pattern: string, selfHosts: readonly string[]): { host: string; wildcard: boolean } | { problem: string } {
  if (/^\/.*\/[a-z]*$/i.test(pattern)) return { problem: `@include "${pattern.slice(0, 80)}" is a regular expression; use @match with a narrow host` };
  const m = /^(\*|https?):\/\/([^/]*)(\/.*)$/.exec(pattern);
  if (!m) return { problem: `@match "${pattern.slice(0, 80)}" is not a narrow match pattern (scheme://host/path, http or https)` };
  const raw = m[2]!.toLowerCase();
  const why = (r: string) => ({ problem: `@match "${pattern.slice(0, 80)}" ${r}; only the bundled sensor may run on every site, so name the sites it needs` });
  const selfWhy = (r: string) => ({ problem: `@match "${pattern.slice(0, 80)}" ${r}; a userscript may never run on Vault Studio or the local network` });
  let host = raw.startsWith("[") ? raw : raw.replace(/:\d{1,5}$/, "");
  let wildcard = false;
  if (host.startsWith("*.")) {
    wildcard = true;
    host = host.slice(2);
  }
  if (host === "" || (host.includes("*") && !host.startsWith("["))) return why("matches every site");
  const self = selfOrPrivateHost(host, selfHosts);
  if (self) return selfWhy(self);
  if (!/^[a-z0-9.-]+$/.test(host) || host.startsWith(".") || host.endsWith(".")) return why("has no real host");
  if (!host.includes(".")) return why("is a bare top-level domain");
  if (wildcard && isSharedWildcardBase(host)) return why("covers a whole public suffix or shared platform");
  return { host, wildcard };
}

export interface UserscriptInspection {
  name: string | null;
  version: string | null;
  namespace: string | null;
  matches: string[];
  connects: string[];
  grants: string[];
  requires: string[];
  updateURL: string | null;
  downloadURL: string | null;
  /** Null when install-ready, else the first reason it is not. */
  problem: string | null;
}

export interface InstallReadyOptions {
  /** Origins that are THIS Vault Studio (an @updateURL/@downloadURL may point here). */
  selfOrigins?: readonly string[];
  /**
   * Review 2 (MAJOR 1): host names that are THIS Vault Studio (bind host,
   * allowed origins, VAULT_STUDIO_PUBLIC_URL, VAULT_STUDIO_EXTRA_ORIGINS),
   * lower-case, no port. No script may @match, @include or @connect them.
   */
  selfHosts?: readonly string[];
}

/**
 * Every metadata line of a build-made (or listed) userscript, checked
 * (review M1). The bundled sensor is the one every-site script and never goes
 * through here; nothing a build writes can claim its id or namespace.
 */
export function inspectUserscript(text: string, opts: InstallReadyOptions = {}): UserscriptInspection {
  const lines = metaLines(text);
  const all = (...keys: string[]) => lines.filter((l) => keys.includes(l.key)).map((l) => l.value);
  const one = (k: string): string | null => lines.find((l) => l.key === k)?.value || null;
  const info: UserscriptInspection = {
    name: one("name"),
    version: one("version"),
    namespace: one("namespace"),
    matches: all("match", "include"),
    connects: all("connect"),
    grants: all("grant"),
    requires: all("require"),
    updateURL: one("updateurl"),
    downloadURL: one("downloadurl"),
    problem: null,
  };
  info.problem = installProblem(text, lines, info, opts);
  return info;
}

function installProblem(text: string, lines: { key: string; value: string }[], info: UserscriptInspection, opts: InstallReadyOptions): string | null {
  if (headerBlock(text) === null) return "no ==UserScript== header";
  for (const re of PLACEHOLDER_RES) {
    const m = re.exec(text);
    if (m) return `contains the placeholder marker "${m[0]}"; not install-ready`;
  }
  if (info.matches.length === 0) return "no @match line; Tampermonkey would never run it";
  // EVERY @match/@include, wherever it sits in the header.
  const selfHosts = (opts.selfHosts ?? []).map((h) => h.toLowerCase());
  const hosts: { host: string; wildcard: boolean }[] = [];
  for (const m of info.matches) {
    const h = matchHost(m, selfHosts);
    if ("problem" in h) return h.problem;
    hosts.push(h);
  }
  // Review 2 (MINOR 3): EVERY @namespace and @name line (localised @name:xx
  // too), compared as a person reads it, may not claim the bundled sensor.
  for (const l of lines) {
    if (l.key === "namespace" && alnum(l.value) === alnum(BUNDLED_NAMESPACE)) return `@namespace "${l.value.slice(0, 80)}" belongs to the bundled sensor`;
    if ((l.key === "name" || l.key.startsWith("name:")) && alnum(l.value) === alnum(BUNDLED_NAME)) return `@name "${l.value.slice(0, 80)}" belongs to the bundled sensor`;
  }
  // Remote code (@require) or data (@resource) only over https from a host the script runs on.
  const onMatchedHost = (u: URL) => hosts.some((h) => u.hostname === h.host || (h.wildcard && u.hostname.endsWith(`.${h.host}`)));
  for (const l of lines) {
    if (l.key !== "require" && l.key !== "resource") continue;
    const url = l.key === "resource" ? l.value.split(/\s+/)[1] ?? "" : l.value;
    let u: URL | undefined;
    try {
      u = new URL(url);
    } catch {
      u = undefined;
    }
    if (!u || u.protocol !== "https:" || !onMatchedHost(u)) {
      return `@${l.key} "${url.slice(0, 80)}" is not https on a host the script @matches; remote code is not allowed from elsewhere`;
    }
  }
  // Self-update only from this Vault Studio (or "none"): never from another host.
  const self = new Set((opts.selfOrigins ?? []).map((o) => o.toLowerCase()));
  for (const l of lines) {
    if (l.key !== "updateurl" && l.key !== "downloadurl" && l.key !== "installurl") continue;
    if (l.value.toLowerCase() === "none") continue;
    let ok = false;
    try {
      const u = new URL(l.value);
      ok = self.has(u.origin.toLowerCase()) && u.pathname.startsWith("/api/userscripts/");
    } catch {
      ok = false;
    }
    const key = l.key === "updateurl" ? "updateURL" : l.key === "downloadurl" ? "downloadURL" : "installURL";
    if (!ok) return `@${key} "${l.value.slice(0, 80)}" points outside this Vault Studio`;
  }
  for (const c of info.connects) {
    if (c === "*" || c === "<all_urls>" || c === "") return `@connect ${c || "(empty)"} would let it reach any site`;
    // "self" is the page the script runs on, which @match already vetted.
    if (c.toLowerCase() === "self") continue;
    // Review 2 (MAJOR 1): GM_xmlhttpRequest to Vault Studio or the local
    // network would reach the API (and anything else on this machine).
    const self = selfOrPrivateHost(c, selfHosts);
    if (self) return `@connect ${c.slice(0, 80)} ${self}; a userscript may never reach Vault Studio or the local network`;
  }
  for (const g of info.grants) {
    // unsafeWindow hands the page's own window to the script (and the script's powers to the page);
    // GM_cookie can read cookies, including HttpOnly ones.
    if (g === "unsafeWindow") return "@grant unsafeWindow is not allowed";
    if (g.startsWith("GM_cookie") || g.startsWith("GM.cookie")) return `@grant ${g} is not allowed (it reads cookies)`;
  }
  return null;
}

/** Null when the script can be offered for install, else the reason it cannot (review M1: every line checked). */
export function checkInstallReady(text: string, opts: InstallReadyOptions = {}): string | null {
  return inspectUserscript(text, opts).problem;
}

/**
 * Package E: whether a script claims the bundled sensor (its @namespace or
 * any @name / @name:xx, compared as installProblem compares them). Such a
 * script is never exported or imported: a served sensor carries a capture
 * secret, and a look-alike would replace the real one on install.
 */
function claimsBundled(text: string): boolean {
  return metaLines(text).some(
    (l) =>
      (l.key === "namespace" && alnum(l.value) === alnum(BUNDLED_NAMESPACE)) ||
      ((l.key === "name" || l.key.startsWith("name:")) && alnum(l.value) === alnum(BUNDLED_NAME)),
  );
}

/** Package E: code that builds code from strings. Imported with a warning, never refused (the hub does not judge what a script does). */
const DYNAMIC_CODE_RE = /\beval\s*\(|\bnew\s+Function\s*\(/;

interface RegistryEntry {
  id: string;
  name: string;
  description?: string;
  file: string;
}
interface AutoEntry {
  id: string;
  name: string;
  description?: string;
  buildId: string;
  projectId: string;
  sourcePath: string;
  /** Review M2: sha256 of the bytes accepted; serve() refuses anything else. */
  sha256?: string;
  registeredAt: number;
  lastServedAt: number | null;
}

export interface RegisterResult {
  registered: { id: string; file: string; matches: string[] }[];
  skipped: { file: string; reason: string }[];
}

export interface CreateUserscriptsDeps {
  config: Config;
  dir: string;
  dataHome: string;
  /** Mint a capture install for a served sensor (server/capture/secrets.ts). `label` names the browser. */
  mintCaptureSecret: (label?: string) => { id: string; secret: string };
  /** Review m6: rotate an existing install's secret (undefined = unknown id). */
  rotateCaptureSecret: (id: string, label?: string) => { id: string; secret: string } | undefined;
  /** An install's last check-in and last delivery, for an install link's status (undefined = revoked). */
  captureInstall?: (id: string) => { lastUsedAt: number | null; lastEventAt: number | null } | undefined;
  /**
   * The desktop app only: open a sensor install link in the user's default
   * browser (true = started). Absent everywhere else, where the page shows
   * the link instead.
   */
  openInBrowser?: (url: string) => boolean;
  /** True in the desktop app, whose window cannot run a sensor (the Userscripts view says so). */
  desktopApp?: boolean;
  /** Review M1: look up a build and its project for the Accept-screen list. */
  getBuild: (id: string) => Build | undefined;
  getProject: (id: string) => BuildProject | undefined;
  /**
   * Review 2 (MAJOR 1): this Vault Studio's own host names (bind host,
   * allowed origins incl. VAULT_STUDIO_EXTRA_ORIGINS, VAULT_STUDIO_PUBLIC_URL),
   * lower-case, no port. Loopback, private and IP-literal hosts are refused
   * whatever this returns.
   */
  selfHosts?: () => string[];
  log?: (msg: string) => void;
  now?: () => number;
}

/** One *.user.js in a build, as the Accept screen shows it. */
export interface BuildUserscript extends UserscriptInspection {
  file: string;
}

function isWithin(parent: string, child: string): boolean {
  const rel = path.relative(parent, child);
  return rel === "" || (!rel.startsWith("..") && !path.isAbsolute(rel));
}

function slug(s: string): string {
  return (
    s
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, "-")
      .replace(/^-+|-+$/g, "")
      .slice(0, 48)
      .replace(/-+$/, "") || "userscript"
  );
}

export function createUserscripts(deps: CreateUserscriptsDeps) {
  const log = deps.log ?? ((m: string) => console.warn(m));
  const now = deps.now ?? (() => Date.now());
  const registryFile = path.join(deps.dir, "registry.json");
  const autoFile = path.join(deps.dir, "auto.json");
  const autoDir = path.join(deps.dir, "auto");

  function readJsonArray(file: string): unknown[] {
    try {
      const v: unknown = JSON.parse(fs.readFileSync(file, "utf8"));
      return Array.isArray(v) ? v.slice(0, MAX_REGISTRY_ENTRIES) : [];
    } catch {
      return [];
    }
  }

  function readRegistry(): RegistryEntry[] {
    return readJsonArray(registryFile).filter(
      (e): e is RegistryEntry =>
        typeof e === "object" && e !== null && typeof (e as RegistryEntry).id === "string" && ID_RE.test((e as RegistryEntry).id) && typeof (e as RegistryEntry).file === "string" && typeof (e as RegistryEntry).name === "string",
    );
  }
  function readAuto(): AutoEntry[] {
    return readJsonArray(autoFile).filter((e): e is AutoEntry => typeof e === "object" && e !== null && typeof (e as AutoEntry).id === "string" && ID_RE.test((e as AutoEntry).id));
  }

  /**
   * Change the guarded hub folder (review M2; review 2 note). The whole
   * folder is copied to a staging folder next to it, `change` edits the
   * copy, and the copy then replaces the folder. The server-write record
   * gets the staging folder's fingerprint BEFORE the swap (serverWrite's
   * precomputed result), so a build writing into the real folder at any
   * point is never credited to the server: its change is either discarded
   * with the old folder or breaks the recorded fingerprint and trips the
   * guard. Only an Accept that registers scripts calls this (rare).
   */
  /**
   * Overhaul review m2: write one file into the staging copy. The copy keeps
   * links verbatim (cpSync verbatimSymlinks), so a link of that name — even a
   * dangling one, which existsSync does not see — is removed first and the
   * file is then created exclusively ("wx"), never written through a link.
   */
  function writeStaged(file: string, text: string): void {
    // unlink, not rmSync({ force }): rmSync follows a link to test existence,
    // so it silently leaves a dangling <id>.user.js link and the wx write fails.
    try {
      fs.unlinkSync(file);
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code !== "ENOENT") throw err;
    }
    fs.writeFileSync(file, text, { encoding: "utf8", flag: "wx" });
  }

  function commitHub(change: (staging: string) => void): void {
    const parent = path.dirname(deps.dir);
    fs.mkdirSync(parent, { recursive: true });
    const tag = `${process.pid}-${crypto.randomBytes(6).toString("hex")}`;
    const staging = path.join(parent, `.${path.basename(deps.dir)}.staging-${tag}`);
    const old = path.join(parent, `.${path.basename(deps.dir)}.old-${tag}`);
    const had = fs.existsSync(deps.dir);
    try {
      if (had) fs.cpSync(deps.dir, staging, { recursive: true, verbatimSymlinks: true, errorOnExist: true });
      else fs.mkdirSync(staging);
      change(staging);
      serverWrite(
        deps.dir,
        () => {
          if (had) fs.renameSync(deps.dir, old);
          try {
            fs.renameSync(staging, deps.dir);
          } catch (err) {
            if (had) fs.renameSync(old, deps.dir);
            throw err;
          }
        },
        { fromFile: staging },
      );
    } finally {
      fs.rmSync(staging, { recursive: true, force: true });
      fs.rmSync(old, { recursive: true, force: true });
    }
  }

  /**
   * "Last fetched" stamps (review 2 note): kept OUTSIDE the guarded folder,
   * in <home>/userscripts-served.json, so a serve never writes the hub (and
   * never needs a server-write record). Informational only.
   */
  const servedFile = path.join(path.dirname(deps.dir), "userscripts-served.json");
  function readServed(): Record<string, number> {
    try {
      const v: unknown = JSON.parse(fs.readFileSync(servedFile, "utf8"));
      return typeof v === "object" && v !== null && !Array.isArray(v) ? (v as Record<string, number>) : {};
    } catch {
      return {};
    }
  }
  function stampServed(id: string): void {
    try {
      const served = readServed();
      served[id] = now();
      const tmp = `${servedFile}.${process.pid}.${crypto.randomBytes(6).toString("hex")}.tmp`;
      fs.writeFileSync(tmp, JSON.stringify(served) + "\n", "utf8");
      fs.renameSync(tmp, servedFile);
    } catch {
      /* informational only */
    }
  }

  /**
   * This Vault Studio's own origins (the only place a listed script may
   * update from) and host names (no script may run on or reach them;
   * review 2 MAJOR 1).
   */
  const selfOpts = (): InstallReadyOptions => ({
    selfOrigins: [`http://127.0.0.1:${deps.config.port}`, `http://localhost:${deps.config.port}`],
    selfHosts: deps.selfHosts?.() ?? [],
  });
  const sha256 = (text: string): string => crypto.createHash("sha256").update(text, "utf8").digest("hex");

  /**
   * The servable text of a build-made script, or why not (review M2): its
   * bytes must still be the ones accepted, and must pass the guard now.
   */
  function autoText(e: AutoEntry): { text: string } | { problem: string } {
    const text = readScript(path.join(autoDir, `${e.id}.user.js`));
    if (text === null) return { problem: "the file is missing" };
    const problem = checkInstallReady(text, selfOpts());
    if (problem) return { problem };
    if (!e.sha256 || e.sha256 !== sha256(text)) return { problem: "the file is not the one accepted" };
    return { text };
  }

  /** The servable text of a registry script, or why not (review M2: re-checked on every serve). */
  function registryText(e: RegistryEntry): { text: string } | { problem: string } {
    const r = resolveRegistryFile(e.file);
    if ("problem" in r) return r;
    const text = readScript(r.abs);
    if (text === null) return { problem: "the file is not a readable file under 512 KB" };
    const problem = checkInstallReady(text, selfOpts());
    return problem ? { problem } : { text };
  }

  /**
   * Resolve a registry entry's file, or say why it is refused. Relative =
   * inside <home>/userscripts. Absolute = inside a workspace root. Either way
   * the REAL path must stay inside (a symlink cannot point out), must end in
   * .user.js, and must not be anywhere else in the data home.
   */
  function resolveRegistryFile(file: string): { abs: string } | { problem: string } {
    if (file.includes("\0") || !file.toLowerCase().endsWith(".user.js")) return { problem: "the file must be a .user.js file" };
    const userDir = path.resolve(deps.dir);
    const abs = path.isAbsolute(file) ? path.resolve(file) : path.resolve(userDir, file);
    const roots = deps.config.workspaceRoots.map((r) => path.resolve(r));
    let real: string;
    try {
      real = fs.realpathSync(abs);
    } catch {
      return { problem: "the file does not exist" };
    }
    let realUserDir = userDir;
    try {
      realUserDir = fs.realpathSync(userDir);
    } catch {
      /* not created yet */
    }
    const realRoots = roots.map((r) => {
      try {
        return fs.realpathSync(r);
      } catch {
        return r;
      }
    });
    const inUserDir = !path.isAbsolute(file) && isWithin(realUserDir, real);
    const inRoot = path.isAbsolute(file) && realRoots.some((r) => isWithin(r, real));
    if (!inUserDir && !inRoot) return { problem: "the file is outside <home>/userscripts and the workspace roots" };
    let realHome = deps.dataHome;
    try {
      realHome = fs.realpathSync(deps.dataHome);
    } catch {
      /* ignore */
    }
    if (isWithin(realHome, real) && !isWithin(realUserDir, real)) return { problem: "the file is inside the data home but outside userscripts/" };
    return { abs: real };
  }

  function readScript(abs: string): string | null {
    try {
      const st = fs.statSync(abs);
      if (!st.isFile() || st.size > MAX_SCRIPT_BYTES) return null;
      return fs.readFileSync(abs, "utf8");
    } catch {
      return null;
    }
  }

  function list(): UserscriptInfo[] {
    const out: UserscriptInfo[] = [];
    const taken = new Set<string>([BUNDLED_ID]);
    const bundled = readScript(BUNDLED_FILE);
    const bh = parseUserscriptHeader(bundled ?? "");
    out.push({
      id: BUNDLED_ID,
      name: bh.name ?? "Vault Capture",
      description: bh.description ?? "",
      origin: "bundled",
      version: bh.version,
      matches: bh.matches,
      href: `/api/userscripts/${BUNDLED_ID}.user.js`,
      exists: bundled !== null,
    });
    for (const e of readRegistry()) {
      if (taken.has(e.id)) continue;
      taken.add(e.id);
      const r = registryText(e);
      const text = "text" in r ? r.text : (() => {
        const f = resolveRegistryFile(e.file);
        return "abs" in f ? readScript(f.abs) : null;
      })();
      const h = parseUserscriptHeader(text ?? "");
      out.push({
        id: e.id,
        name: e.name,
        description: e.description ?? h.description ?? "",
        origin: "registry",
        version: h.version,
        matches: h.matches,
        href: `/api/userscripts/${e.id}.user.js`,
        exists: "text" in r,
        ...("problem" in r ? { problem: r.problem } : {}),
      });
    }
    const served = readServed();
    for (const e of readAuto()) {
      if (taken.has(e.id)) continue;
      taken.add(e.id);
      const r = autoText(e);
      const h = parseUserscriptHeader(readScript(path.join(autoDir, `${e.id}.user.js`)) ?? "");
      out.push({
        id: e.id,
        name: e.name,
        description: e.description ?? "",
        origin: "build",
        version: h.version,
        matches: h.matches,
        href: `/api/userscripts/${e.id}.user.js`,
        exists: "text" in r,
        ...("problem" in r ? { problem: r.problem } : {}),
        buildId: e.buildId,
        registeredAt: e.registeredAt,
        lastServedAt: served[e.id] ?? e.lastServedAt ?? null,
      });
    }
    return out;
  }

  /** This server's loopback base URL as the request reached it (only a loopback Host is trusted). */
  function loopbackBase(req: Request): string {
    const host = req.get("host") ?? "";
    // Only a loopback Host header is trusted for the URL; anything else
    // (a proxy name, a spoofed header) falls back to the configured port.
    const safe = /^(?:127\.0\.0\.1|localhost):\d{1,5}$/.test(host) ? host : `127.0.0.1:${deps.config.port}`;
    return `http://${safe}`;
  }

  /** The loopback origin the sensor should post to (it may only @connect 127.0.0.1 / localhost). */
  function ingestUrl(req: Request): string {
    return `${loopbackBase(req)}/api/capture/events`;
  }

  /** The bundled sensor with this server's ingest address and `secret` filled in, or null when the file is missing. */
  function sensorText(ingest: string, secret: string): string | null {
    const raw = readScript(BUNDLED_FILE);
    return raw === null ? null : raw.replace("__VS_INGEST_URL__", ingest).replace("__VS_CAPTURE_SECRET__", secret);
  }

  /** Install links (server/capture/install-links.ts): the sensor for a browser that is not signed in. */
  const installLinks = new InstallLinks(now);

  /** This browser's capture install id, from the m6 cookie (validated). */
  function installCookie(req: Request): string | undefined {
    const raw = req.headers["cookie"];
    if (typeof raw !== "string") return undefined;
    for (const part of raw.split(";")) {
      const [k, ...rest] = part.trim().split("=");
      if (k === INSTALL_COOKIE) {
        const v = rest.join("=");
        return INSTALL_ID_RE.test(v) ? v : undefined;
      }
    }
    return undefined;
  }

  function serve(req: Request, res: Response): void {
    const m = /^([a-z0-9][a-z0-9-]{0,63})\.(user|meta)\.js$/.exec(String(req.params["file"] ?? ""));
    if (!m) return void res.status(404).type("text/plain").send("// unknown userscript");
    const id = m[1]!;
    const metaOnly = m[2] === "meta";
    let text: string | null = null;
    if (id === BUNDLED_ID) {
      const raw = readScript(BUNDLED_FILE);
      if (raw === null) return void res.status(404).type("text/plain").send("// the bundled sensor is missing");
      if (metaOnly) {
        // Review m6: the header only. No install is minted or rotated here, so
        // an update check (if an extension makes one) never creates installs.
        text = headerSpan(raw)?.full ?? null;
      } else {
        // Review m6: the same browser re-downloading gets ITS install with a
        // new secret (the old copy stops working); another browser gets a new
        // install. The cookie holds only the install id, is HttpOnly and
        // SameSite=Strict, and is scoped to this route; knowing an id only
        // lets a signed-in user rotate it (this route is token-gated).
        const prior = installCookie(req);
        const label = browserInfo(req.get("user-agent")).label;
        const issued = (prior !== undefined ? deps.rotateCaptureSecret(prior, label) : undefined) ?? deps.mintCaptureSecret(label);
        const secure = requestIsHttps(req) ? "; Secure" : "";
        res.setHeader("Set-Cookie", `${INSTALL_COOKIE}=${issued.id}; HttpOnly; SameSite=Strict; Path=/api/userscripts; Max-Age=31536000${secure}`);
        text = raw.replace("__VS_INGEST_URL__", ingestUrl(req)).replace("__VS_CAPTURE_SECRET__", issued.secret);
      }
    } else {
      const reg = readRegistry().find((e) => e.id === id);
      if (reg) {
        // Review M2: re-checked on every serve.
        const r = registryText(reg);
        text = "text" in r ? r.text : null;
      } else {
        const auto = readAuto().find((e) => e.id === id);
        if (auto) {
          // Review M2: still the accepted bytes, and still install-ready.
          const r = autoText(auto);
          text = "text" in r ? r.text : null;
          // The closest thing to an install signal: Tampermonkey fetches on
          // Install. Stamped outside the guarded folder (review 2 note).
          if (text !== null && !metaOnly) stampServed(auto.id);
        }
      }
      if (text !== null && metaOnly) text = headerSpan(text)?.full ?? null;
    }
    if (text === null) return void res.status(404).type("text/plain").send("// unknown userscript");
    res.setHeader("Content-Type", "text/javascript; charset=utf-8");
    // Never cached: the bundled sensor carries a per-install secret.
    res.setHeader("Cache-Control", "no-store");
    res.setHeader("X-Content-Type-Options", "nosniff");
    res.send(text);
  }

  /** Every *.user.js a build added or changed, read from its commit (the build's own branch head). */
  async function buildScripts(build: Build, project: BuildProject): Promise<{ file: string; text: string | null }[]> {
    if (!build.baseSha || !build.headSha) return [];
    const { stdout } = await git(["diff", "--name-only", "--diff-filter=AM", "-z", `${build.baseSha}..${build.headSha}`], project.repoPath);
    const files = stdout
      .split("\0")
      .filter((f) => f && /\.user\.js$/i.test(f))
      .slice(0, 20);
    const out: { file: string; text: string | null }[] = [];
    for (const file of files) {
      try {
        const text = (await git(["show", `${build.headSha}:${file}`], project.repoPath)).stdout;
        out.push({ file, text: Buffer.byteLength(text) > MAX_SCRIPT_BYTES ? null : text });
      } catch {
        out.push({ file, text: null });
      }
    }
    return out;
  }

  /** Review M1: what the Accept screen shows for a build's userscripts. */
  async function inspectBuild(build: Build, project: BuildProject): Promise<BuildUserscript[]> {
    return (await buildScripts(build, project)).map(({ file, text }) =>
      text === null
        ? { file, name: null, version: null, namespace: null, matches: [], connects: [], grants: [], requires: [], updateURL: null, downloadURL: null, problem: "could not be read from the build's commit (or is over 512 KB)" }
        : { file, ...inspectUserscript(text, selfOpts()) },
    );
  }

  /**
   * After a human Accept: register every install-ready *.user.js the build
   * added or changed. Never throws (Accept already succeeded).
   */
  async function registerAcceptedBuild(build: Build, project: BuildProject | undefined): Promise<RegisterResult> {
    const out: RegisterResult = { registered: [], skipped: [] };
    if (!project || !build.baseSha || !build.headSha) return out;
    try {
      const scripts = await buildScripts(build, project);
      if (scripts.length === 0) return out;
      const entries = readAuto();
      const takenElsewhere = new Set<string>([BUNDLED_ID, ...readRegistry().map((e) => e.id)]);
      const writes: { id: string; text: string }[] = [];
      for (const { file, text } of scripts) {
        if (text === null) {
          out.skipped.push({ file, reason: "could not read it from the accepted commit, or it is larger than 512 KB" });
          continue;
        }
        const problem = checkInstallReady(text, selfOpts());
        if (problem) {
          out.skipped.push({ file, reason: problem });
          continue;
        }
        const h = parseUserscriptHeader(text);
        const prior = entries.find((e) => e.projectId === build.projectId && e.sourcePath === file);
        let id = prior?.id ?? slug(h.name ?? path.basename(file, ".user.js"));
        if (!prior) {
          const base = id;
          let n = 2;
          while (takenElsewhere.has(id) || entries.some((e) => e.id === id)) id = `${base}-${n++}`;
        }
        const entry: AutoEntry = {
          id,
          name: (h.name ?? id).slice(0, 120),
          ...(h.description ? { description: h.description.slice(0, 300) } : {}),
          buildId: build.id,
          projectId: build.projectId,
          sourcePath: file,
          sha256: sha256(text),
          registeredAt: now(),
          lastServedAt: null,
        };
        if (prior) entries[entries.indexOf(prior)] = entry;
        else entries.push(entry);
        writes.push({ id, text });
        out.registered.push({ id, file, matches: h.matches });
      }
      if (writes.length > 0) {
        // One recorded server write for the whole registration, with the
        // precomputed result (review M2; review 2 note): see commitHub.
        commitHub((staging) => {
          const stAuto = path.join(staging, "auto");
          fs.mkdirSync(stAuto, { recursive: true });
          for (const w of writes) writeStaged(path.join(stAuto, `${w.id}.user.js`), w.text);
          writeStaged(path.join(staging, "auto.json"), JSON.stringify(entries, null, 2) + "\n");
        });
      }
    } catch (err) {
      log(`[userscripts] build ${build.id}: registration failed: ${(err as Error).message}`);
    }
    for (const r of out.registered) log(`[userscripts] build ${build.id}: registered ${r.file} as ${r.id}.`);
    for (const s of out.skipped) log(`[userscripts] build ${build.id}: skipped ${s.file}: ${s.reason}.`);
    return out;
  }

  /**
   * Package E: every registry and build script as a pack, for sharing. The
   * bundled sensor is never in it (its served copy carries a capture
   * secret), nor anything claiming its identity. A registry entry's file is
   * resolved with the same containment rules as a serve; the text goes out
   * even when it is not install-ready, so the importer sees the same
   * problem. An unreadable file is left out and logged.
   */
  function exportPack(): UserscriptPack {
    const scripts: UserscriptPackScript[] = [];
    const taken = new Set<string>([BUNDLED_ID]);
    const leftOut: { id: string; reason: string }[] = [];
    // Self-review: the whole pack must stay importable (the app-wide JSON
    // parser refuses a body over maxPackBytes), so sources are budgeted with
    // headroom for the envelope and JSON escaping.
    let budget = Math.floor(USERSCRIPT_PACK_LIMITS.maxPackBytes * 0.9);
    const add = (id: string, name: string, description: string | undefined, text: string | null): void => {
      if (taken.has(id)) return;
      taken.add(id);
      if (text === null) return void leftOut.push({ id, reason: "the file is not a readable .user.js under 512 KB" });
      if (claimsBundled(text)) return void leftOut.push({ id, reason: "it claims the bundled sensor's identity" });
      if (scripts.length >= USERSCRIPT_PACK_LIMITS.maxScripts) return void leftOut.push({ id, reason: `a pack holds at most ${USERSCRIPT_PACK_LIMITS.maxScripts} scripts` });
      const size = Buffer.byteLength(JSON.stringify(text), "utf8");
      if (size > budget) return void leftOut.push({ id, reason: "the pack would be larger than 8 MB" });
      budget -= size;
      scripts.push({ id, name: name.slice(0, 120), ...(description ? { description: description.slice(0, 300) } : {}), source: text });
    };
    for (const e of readRegistry()) {
      const f = resolveRegistryFile(e.file);
      add(e.id, e.name, e.description, "abs" in f ? readScript(f.abs) : null);
    }
    for (const e of readAuto()) add(e.id, e.name, e.description, readScript(path.join(autoDir, `${e.id}.user.js`)));
    for (const l of leftOut) log(`[userscripts] pack export: left out ${l.id}: ${l.reason}.`);
    return { schema: USERSCRIPT_PACK_SCHEMA, version: 1, exportedAt: new Date(now()).toISOString(), scripts };
  }

  /**
   * registry.json exactly as stored (every entry kept, even ones list()
   * ignores), or null when the file exists but is not a JSON array: an
   * import then refuses rather than overwrite what the user wrote.
   */
  function rawRegistry(): unknown[] | null {
    let raw: string;
    try {
      raw = fs.readFileSync(registryFile, "utf8");
    } catch {
      return [];
    }
    try {
      const v: unknown = JSON.parse(raw);
      return Array.isArray(v) ? v : null;
    } catch {
      return null;
    }
  }

  /**
   * Package E: import a pack into <home>/userscripts. Each script must have a
   * ==UserScript== header, an @name and an @match/@include, must fit the
   * pack limits and may not be (or claim to be) the bundled sensor; anything
   * else is skipped with the reason. A script that passes those but not
   * checkInstallReady is imported with a warning: it is listed with the
   * problem and not served until fixed, the same as a registry script you
   * add by hand. An id already in the registry is skipped unless `replace`;
   * a build script's id is never replaced. One commitHub swap writes every
   * <id>.user.js and the new registry.json; `dryRun` writes nothing.
   */
  function importPack(body: unknown, opts: { dryRun: boolean; replace: boolean }): { status: number; error?: string; result?: UserscriptPackImportResult } {
    const b = body as Partial<UserscriptPack> | null;
    if (typeof b !== "object" || b === null || Array.isArray(b)) return { status: 400, error: "the body is not a userscript pack (a JSON object)" };
    if (b.schema !== USERSCRIPT_PACK_SCHEMA) return { status: 400, error: `not a userscript pack: schema must be "${USERSCRIPT_PACK_SCHEMA}"` };
    if (b.version !== 1) return { status: 400, error: "unsupported pack version (this Vault Studio reads version 1)" };
    if (!Array.isArray(b.scripts)) return { status: 400, error: "the pack has no scripts array" };
    if (b.scripts.length > USERSCRIPT_PACK_LIMITS.maxScripts) return { status: 400, error: `a pack holds at most ${USERSCRIPT_PACK_LIMITS.maxScripts} scripts (this one has ${b.scripts.length})` };
    const registry = rawRegistry();
    if (registry === null) return { status: 409, error: "userscripts/registry.json is not a JSON array; fix or remove it before importing" };

    const result: UserscriptPackImportResult = { dryRun: opts.dryRun, imported: [], replaced: [], skipped: [], warnings: [] };
    const regIds = new Set(readRegistry().map((e) => e.id));
    const autoIds = new Set(readAuto().map((e) => e.id));
    const seen = new Set<string>();
    const writes: { id: string; entry: RegistryEntry; text: string }[] = [];
    let entries = registry.length;
    for (const [i, raw] of b.scripts.entries()) {
      const s = raw as Partial<UserscriptPackScript> | null;
      const id = typeof s === "object" && s !== null && typeof s.id === "string" ? s.id : `#${i + 1}`;
      const skip = (reason: string): void => void result.skipped.push({ id: id.slice(0, 80), reason });
      if (typeof s !== "object" || s === null || typeof s.id !== "string" || !USERSCRIPT_PACK_LIMITS.idPattern.test(s.id)) {
        skip("the id must be 1-64 lower-case letters, digits and hyphens");
        continue;
      }
      if (typeof s.name !== "string" || s.name.trim() === "") { skip("no name"); continue; }
      if (s.description !== undefined && typeof s.description !== "string") { skip("the description is not text"); continue; }
      if (typeof s.source !== "string") { skip("no source"); continue; }
      if (s.id === BUNDLED_ID) { skip("the bundled sensor is never imported"); continue; }
      if (seen.has(s.id)) { skip("the id appears twice in the pack"); continue; }
      seen.add(s.id);
      if (Buffer.byteLength(s.source, "utf8") > USERSCRIPT_PACK_LIMITS.maxSourceBytes) { skip("the source is larger than 512 KB"); continue; }
      if (headerBlock(s.source) === null) { skip("no ==UserScript== header"); continue; }
      const h = parseUserscriptHeader(s.source);
      if (!h.name) { skip("the header has no @name"); continue; }
      if (h.matches.length === 0) { skip("the header has no @match or @include; Tampermonkey would never run it"); continue; }
      if (claimsBundled(s.source)) { skip("it claims the bundled sensor's @name or @namespace"); continue; }
      if (autoIds.has(s.id)) { skip("an accepted build's script already has this id"); continue; }
      const inRegistry = regIds.has(s.id);
      // Review m2: lstat, so a dangling <id>.user.js link counts as taken too.
      const fileTaken = lexists(path.join(deps.dir, `${s.id}.user.js`));
      if ((inRegistry || fileTaken) && !opts.replace) {
        skip(inRegistry ? "already in your scripts; import with replace to overwrite it" : `userscripts/${s.id}.user.js already exists; import with replace to overwrite it`);
        continue;
      }
      if (!inRegistry && entries >= MAX_REGISTRY_ENTRIES) { skip(`your registry is full (${MAX_REGISTRY_ENTRIES} scripts)`); continue; }
      if (!inRegistry) entries++;
      const problem = checkInstallReady(s.source, selfOpts());
      if (problem) result.warnings.push(`${s.id}: imported, but it will not be served until fixed: ${problem}`);
      if (DYNAMIC_CODE_RE.test(s.source)) result.warnings.push(`${s.id}: runs code built from text (eval or new Function); read it before installing`);
      const description = s.description?.trim();
      writes.push({
        id: s.id,
        text: s.source,
        entry: { id: s.id, name: s.name.trim().slice(0, 120), ...(description ? { description: description.slice(0, 300) } : {}), file: `${s.id}.user.js` },
      });
      result.imported.push(s.id);
      if (inRegistry || fileTaken) result.replaced.push(s.id);
    }
    if (!opts.dryRun && writes.length > 0) {
      const ids = new Set(writes.map((w) => w.id));
      // Every other entry is kept as stored; a replaced one is repointed at <id>.user.js.
      const next = [
        ...registry.filter((e) => !(typeof e === "object" && e !== null && ids.has(String((e as RegistryEntry).id)))),
        ...writes.map((w) => w.entry),
      ];
      try {
        // One recorded server write for the whole import (review M2): see commitHub.
        commitHub((staging) => {
          for (const w of writes) writeStaged(path.join(staging, `${w.id}.user.js`), w.text);
          writeStaged(path.join(staging, "registry.json"), JSON.stringify(next, null, 2) + "\n");
        });
      } catch (err) {
        log(`[userscripts] pack import failed: ${(err as Error).message}`);
        return { status: 500, error: "could not write the userscripts folder" };
      }
    }
    const verb = opts.dryRun ? "would import" : "imported";
    log(`[userscripts] pack import${opts.dryRun ? " (dry run)" : ""}: ${verb} ${result.imported.length}, skipped ${result.skipped.length}, ${result.warnings.length} warning(s).`);
    for (const s of result.skipped) log(`[userscripts] pack import: skipped ${s.id}: ${s.reason}.`);
    return { status: 200, result };
  }

  const flag = (v: unknown): boolean => v === "1" || v === "true";

  /**
   * The install-link routes. Mounted on the app BEFORE the token-gated /api
   * router, because the browser that opens a link is not signed in to Studio:
   * the link's code is the credential (see install-links.ts for what it can
   * and cannot do). Only GETs; nothing here reads or changes anything else.
   */
  function registerPublicRoutes(app: Express): void {
    const code = (req: Request): string => String(req.params["code"] ?? "");
    const nonce = (): string => crypto.randomBytes(16).toString("base64");

    app.get(`${INSTALL_LINK_PREFIX}:code`, (req, res) => {
      const n = nonce();
      installPageHeaders((k, v) => res.setHeader(k, v), n);
      const expiresAt = installLinks.expiresAt(code(req));
      if (expiresAt === undefined) return void res.status(404).type("text/html").send(expiredPage(n));
      res.type("text/html").send(installPage({ code: code(req), nonce: n, userAgent: req.get("user-agent"), expiresAt }));
    });

    app.get(`${INSTALL_LINK_PREFIX}:code/vault-capture.user.js`, (req, res) => {
      res.setHeader("Cache-Control", "no-store");
      res.setHeader("X-Content-Type-Options", "nosniff");
      const label = browserInfo(req.get("user-agent")).label;
      const issued = installLinks.fetchScript(code(req), () => {
        const minted = deps.mintCaptureSecret(label);
        log(`[userscripts] install link: new capture install ${minted.id} (${label}).`);
        return minted;
      });
      if (issued === undefined) return void res.status(404).type("text/plain").send("// this install link has expired; make a new one in Vault Studio");
      if (issued === "used-up") return void res.status(410).type("text/plain").send("// this install link has been used up; make a new one in Vault Studio");
      const text = sensorText(ingestUrl(req), issued.secret);
      if (text === null) return void res.status(404).type("text/plain").send("// the bundled sensor is missing");
      // text/plain + nosniff: a page cannot run it with a <script> tag (see install-links.ts).
      res.type("text/plain; charset=utf-8").send(text);
    });

    app.get(`${INSTALL_LINK_PREFIX}:code/status`, (req, res) => {
      res.setHeader("Cache-Control", "no-store");
      res.setHeader("X-Content-Type-Options", "nosniff");
      const state = installLinks.state(code(req), (id) => deps.captureInstall?.(id));
      res.status(state === "expired" ? 404 : 200).json({ state });
    });
  }

  function registerApiRoutes(api: Router): void {
    api.get("/userscripts", (_req, res) => res.json({ scripts: list(), desktopApp: deps.desktopApp === true }));
    // A link that installs the sensor in another browser on this computer.
    // POST: it creates a credential, so a prefetch or a reload never makes one.
    // {open: true} in the desktop app also opens it in the default browser.
    api.post("/capture/install-links", (req, res) => {
      const link = installLinks.create();
      const url = `${loopbackBase(req)}${INSTALL_LINK_PREFIX}${link.code}`;
      const wantOpen = (req.body as { open?: unknown } | undefined)?.open === true;
      let opened = false;
      if (wantOpen && deps.openInBrowser) {
        try {
          opened = deps.openInBrowser(url);
        } catch (err) {
          log(`[userscripts] could not open the install link in the default browser: ${(err as Error).message}`);
        }
      }
      res.setHeader("Cache-Control", "no-store");
      res.status(201).json({ url, expiresAt: link.expiresAt, opened });
    });
    // Package E: before /userscripts/:file, which would otherwise claim "pack".
    api.get("/userscripts/pack", (_req, res) => {
      const pack = exportPack();
      res.setHeader("Cache-Control", "no-store");
      res.setHeader("Content-Disposition", `attachment; filename="vault-studio-userscripts-${pack.exportedAt.slice(0, 10)}.pack.json"`);
      res.json(pack);
    });
    api.post("/userscripts/pack/import", (req, res) => {
      const out = importPack(req.body, { dryRun: flag(req.query["dryRun"]), replace: flag(req.query["replace"]) });
      if (out.error) return void res.status(out.status).json({ error: out.error });
      res.json(out.result);
    });
    api.get("/userscripts/:file", serve);
    api.get("/builds/:id/userscripts", async (req, res) => {
      const build = deps.getBuild(String(req.params["id"]));
      if (!build) return void res.status(404).json({ error: "build not found" });
      const project = deps.getProject(build.projectId);
      if (!project) return void res.json({ userscripts: [] });
      try {
        res.json({ userscripts: await inspectBuild(build, project) });
      } catch (err) {
        log(`[userscripts] build ${build.id}: could not list its userscripts: ${(err as Error).message}`);
        res.status(500).json({ error: "could not read the build's userscripts" });
      }
    });
  }

  return { list, registerAcceptedBuild, inspectBuild, exportPack, importPack, registerApiRoutes, registerPublicRoutes };
}
