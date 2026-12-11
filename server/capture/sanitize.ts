/**
 * server/capture/sanitize.ts — the server's OWN privacy pass over every
 * captured event (wave 3, #10a; tightened in review M3).
 *
 * The browser sensor already reduces a URL to a route pattern, but the server
 * never trusts that: a hand-written client, an older sensor or a bug in the
 * page could send anything. So on arrival every event is rebuilt from an
 * allow-list of fields, and:
 *
 * Route (sanitizeRoute):
 *  - the query string and the fragment are dropped (search terms never land);
 *  - percent-encoding is decoded first, so an encoded "@" or digit is caught;
 *  - a segment with an "@" becomes {email}; a segment with ANY digit, a
 *    UUID, or one longer than 40 characters becomes {id} (numbers are never
 *    kept, even when that over-strips a "v2");
 *  - review M3, NO NAMES OR SLUGS:
 *     - after a profile prefix (in, u, user, users, profile, people, …) or
 *       an "@handle" segment, the rest of the path is dropped and one {slug}
 *       stands for it ("/in/jane-doe/details" -> "/in/{slug}");
 *     - on a code host (github.com, gitlab.com, …) the first two segments
 *       are the owner and the repository: both become {slug};
 *     - any other segment is kept ONLY when it is a word from a short
 *       generic allowlist of app vocabulary ("orders", "settings", …);
 *       everything else (hyphenated words, mixed slugs, names) is {slug};
 *  - at most 4 segments are kept, lower-cased.
 *
 * Site (siteKey): host[:port], lower-cased, "www." dropped, then reduced to
 * the registrable domain when the subdomain could name a tenant or a person
 * ("acme-corp.slack.com" -> "slack.com"). A generic subdomain ("app.",
 * "docs.", "wiki.", …) is kept. The deny list is checked on the FULL host
 * first, so "login.acme.example.com" is still denied.
 *
 * Detail sites (capture.detailHosts, none by default): for a host the user
 * listed, or a subdomain of one, the full host is the site key and plain
 * page words are kept ("/team/{id}/weekly-summary" instead of
 * "/{slug}/{id}/{slug}"). Without that, every tool on one company domain is
 * the same site and no candidate can say which tool it is about. The id,
 * email, number, profile and code-host rules above still apply.
 *
 * Control: only an id from the fixed CONTROL_VOCABULARY (and [a-z-]{1,24})
 * is kept; anything a page made up is dropped to null.
 *
 * Unknown fields (page text, user names, anything) are dropped by
 * construction, because the stored event is built field by field.
 *
 * Desktop apps (sanitizeAppEvent): the desktop sensor reports which KIND of
 * program has focus, as "app:<program name>". The server keeps far less than
 * it is sent: the program name is mapped to a coarse bucket from a fixed
 * list ("app:spreadsheet", "app:mail", ...); unknown programs become
 * "app:other" by default or their program name when explicitly configured,
 * the route is always "/", and a window title, a file name or a control is
 * never stored, whatever the sender put in the event. Only focus (pageview)
 * and time in the app (page_hide) are kept. Lock screens, sign-in prompts
 * and password managers are dropped.
 */
import { APP_BUCKET_NAMES, CaptureActionSchema, type CaptureConfig, type CaptureEvent, type CaptureRules, type DENY_CATEGORY_IDS } from "../../shared/types.js";
import { TWO_LABEL_SUFFIXES, sharedPlatformOf } from "../public-suffixes.js";

/**
 * Host substrings whose events are dropped on arrival, whatever the sensor
 * did. Same idea as the sensor's own list (banking, payments, password
 * managers, government and health sites, sign-in pages). The user adds more
 * in capture.denyHosts.
 */
export const BUILT_IN_DENY_HOSTS: readonly string[] = [
  "bank",
  "paypal",
  "stripe.com",
  "wise.com",
  "lastpass",
  "1password",
  "bitwarden",
  "dashlane",
  "keeper",
  "accounts.google.com",
  "login",
  "signin",
  "auth",
  "sso",
  "gov",
  "health",
  "medicare",
];

export const DENY_CATEGORIES: Record<typeof DENY_CATEGORY_IDS[number], { label: string; hosts: string[] }> = {
  social: { label: "Social media", hosts: ["facebook", "instagram", "tiktok", "x.com", "twitter", "reddit", "snapchat", "linkedin"] },
  shopping: { label: "Shopping", hosts: ["amazon.", "ebay", "etsy", "aliexpress", "temu"] },
  "personal-mail": { label: "Personal mail", hosts: ["mail.google", "outlook.live", "mail.yahoo", "proton"] },
  streaming: { label: "Streaming", hosts: ["youtube", "netflix", "twitch", "spotify", "disneyplus", "primevideo"] },
  messaging: { label: "Messaging", hosts: ["whatsapp", "messenger", "telegram", "discord", "signal"] },
  "dating-adult": { label: "Dating and adult sites", hosts: ["tinder", "bumble", "hinge.co", "match.com", "okcupid", "pornhub", "xvideos", "onlyfans"] },
  jobs: { label: "Job searches", hosts: ["seek", "indeed", "glassdoor"] },
};

/**
 * Built-in words matched on a word boundary of the host (its start, or after
 * a ".", "-" or "_") instead of as letters anywhere in it. As plain
 * substrings they also hit ordinary tools: "sso" is inside "associate" and
 * "professor", "auth" inside "author", "gov" inside "governance". Each
 * pattern still catches the sign-in hosts its word was listed for. Every
 * other built-in entry stays a substring, because over-blocking a bank or a
 * password manager is the safe direction. The browser sensor carries the same
 * table (userscripts/vault-capture.user.js, DENY_BOUNDARY); a test keeps the
 * two equal.
 */
export const BUILT_IN_DENY_BOUNDARY: Readonly<Record<string, string>> = {
  // A part of the name that starts or ends with log-in / log-on.
  login: "(^|[._-])log-?[io]n|log-?[io]n($|[._:-])",
  signin: "(^|[._-])sign-?[io]n|sign-?[io]n($|[._:-])",
  // A part that ends in "auth" (oauth2, secureauth, corp-auth), or starts
  // with it followed by n, z, enticat... or ori[sz]... (never "author").
  auth: "(^|[._-])auth(\\d*|n|z|enticat[a-z]*|ori[sz][a-z]*)($|[._:-])|auth\\d*($|[._:-])",
  sso: "(^|[._-])sso|sso\\d*($|[._:-])",
  // A part that ends in gov or govt: gov.uk, my.gov.au, mygov.au, govt.nz (never "governance").
  gov: "govt?($|[._:-])",
  // The password manager (keeper.io, keepersecurity.com), never "timekeeper".
  keeper: "(^|[._-])keeper(security)?($|[._:-])",
};
const DENY_BOUNDARY_RES: ReadonlyMap<string, RegExp> = new Map(Object.entries(BUILT_IN_DENY_BOUNDARY).map(([word, source]) => [word, new RegExp(source)]));

/** True when a host[:port] hits the built-in list (boundary words by pattern, the rest as substrings). */
export function isBuiltInDenied(tool: string): boolean {
  const host = tool.toLowerCase();
  return BUILT_IN_DENY_HOSTS.some((word) => {
    const re = DENY_BOUNDARY_RES.get(word);
    return re ? re.test(host) : host.includes(word);
  });
}

export function captureRules(cfg: CaptureConfig): CaptureRules {
  const { enabled, siteMode, allowHosts, denyHosts, denyCategories, desktopApps, appDetail, skipAppKinds, denyApps, detailHosts } = cfg;
  return { enabled, siteMode, allowHosts, denyHosts, denyCategories, desktopApps, appDetail, skipAppKinds, denyApps, detailHosts };
}

/**
 * True when `host` (host[:port]) is covered by one of `detailHosts`:
 * "example.com" covers the host itself and every subdomain
 * ("tools.example.com", never "badexample.com"); ".example.com" covers only
 * its subdomains, for a domain whose bare name is a shop or a personal site.
 * For such a site the full host and its page words are kept (see
 * CaptureConfigSchema.detailHosts); the port never decides the match.
 */
export function isDetailHost(host: string, detailHosts: readonly string[] | undefined): boolean {
  if (!detailHosts || detailHosts.length === 0) return false;
  const h = host.toLowerCase().replace(/:\d{1,5}$/, "");
  return detailHosts.some((entry) => {
    const raw = entry.toLowerCase().replace(/:\d{1,5}$/, "");
    const subdomainsOnly = raw.startsWith(".");
    const e = raw.replace(/^\.+/, "");
    return e.length > 0 && ((!subdomainsOnly && h === e) || h.endsWith(`.${e}`));
  });
}

/**
 * A path word kept on a detail host: letters with "-" or "_" inside, at most
 * 40 characters. Digits never pass (a segment with a digit is {id} before
 * this is consulted), nor do dots (a "first.last" segment can be a name).
 */
const DETAIL_WORD_RE = /^[a-z][a-z_-]{0,39}$/;

export function categoryHosts(rules: CaptureRules): string[] {
  return rules.denyCategories.flatMap((id) => DENY_CATEGORIES[id].hosts);
}

/** The longest dwell the server records (30 minutes); a longer value is clamped. */
export const DWELL_CAP_MS = 30 * 60 * 1000;
/** An event may be at most this far in the future (clock skew), else it is stale. */
const FUTURE_SLACK_MS = 24 * 60 * 60 * 1000;
const MAX_SEGMENTS = 4;
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
/** Segments the sensor (or this function) already replaced; kept as they are so re-stripping is idempotent. */
const PLACEHOLDERS: ReadonlySet<string> = new Set(["{id}", "{email}", "{x}", "{slug}"]);

/** Path words after which the rest of the path names a person or an account. */
const PROFILE_PREFIXES: ReadonlySet<string> = new Set(["in", "u", "user", "users", "profile", "profiles", "people", "person", "member", "members", "author", "authors", "employee", "employees", "staff"]);

/** Hosts whose first two path segments are an owner and a repository name. */
const CODE_HOSTS: ReadonlySet<string> = new Set(["github.com", "gitlab.com", "bitbucket.org", "codeberg.org", "gitea.com", "sr.ht"]);

/**
 * The only path words kept as they are: generic app vocabulary that names a
 * KIND of page, never a person, team or project. Kept short on purpose; a
 * missing word costs only a less specific pattern ({slug}).
 */
const GENERIC_SEGMENTS: ReadonlySet<string> = new Set(
  (
    "about account accounts activity add admin alerts all analytics api app apps approvals archive assets audit backlog billing blog board boards " +
    "bookings browse build builds calendar campaigns cart catalog categories changelog changes channels chat checkout clients comments commits " +
    "compare config contacts content create customers dashboard dashboards data debug delete deployments details discover docs documents download " +
    "drafts drive edit editor events explore export feed feedback files filter folders form forms guide guides help history home import inbox " +
    "insights install integrations inventory invoices issues items jobs kanban labels library list lists logs mail manage media members " +
    "merge messages metrics milestones more new news notes notifications open orders overview page pages payments people pipelines plan " +
    "planning plans policies posts preferences preview pricing print products projects pull pulls queue queues read recent reconcile records " +
    "release releases reply reports report requests results returns review reviews roadmap roster rules run runs schedule search security send " +
    "settings setup share sheet sheets shifts shipments shop sprint sprints start stats status store summary support table tables tasks team " +
    "teams templates tickets timeline tools trash tree upload usage view views weekly daily monthly wiki widgets workflows"
  ).split(" "),
);

/** Subdomain labels that name a part of a product, not a tenant. Kept in the site key. */
const GENERIC_SUBDOMAINS: ReadonlySet<string> = new Set(
  "app apps api docs doc wiki mail webmail admin portal dashboard console my account help support status blog news shop store cdn static dev staging beta test m mobile web cloud studio reports calendar drive meet chat jira confluence intranet".split(" "),
);

/**
 * Platforms where every subdomain is a customer or a person, and two-label
 * public suffixes: the shared list in server/public-suffixes.ts (review 2,
 * MINOR 2), also used by the userscripts guard.
 */

/**
 * The fixed vocabulary of control ids the server keeps (review M3). A page
 * can put any text in data-vs-control; only these generic action names
 * survive, everything else is stored as null.
 */
export const CONTROL_VOCABULARY: ReadonlySet<string> = new Set(
  (
    "submit form download upload export export-csv import save cancel delete edit new create add remove search filter sort refresh reload open close " +
    "next prev previous back copy print share assign approve reject send reply apply reset confirm select expand collapse more menu nav-tab tab " +
    "login logout run start stop retry undo redo archive move rename"
  ).split(" "),
);

/** True when `id` is a control id the server keeps. */
export function isAllowedControl(id: unknown): id is string {
  return typeof id === "string" && /^[a-z-]{1,24}$/.test(id) && CONTROL_VOCABULARY.has(id);
}

/**
 * Reduce any path or URL to the stored route pattern ("/a/{id}/b"). `site`
 * (a site key) turns on the code-host rule. `detail` (the site is one of the
 * user's detailHosts) also keeps plain page words that are not on the generic
 * list ("weekly-summary", "rollup"); ids, emails, numbers, names after a
 * profile prefix and code-host owners are replaced exactly as without it.
 * Never throws.
 */
export function sanitizeRoute(raw: string, site?: string, detail = false): string {
  let p = String(raw ?? "");
  // A full URL: keep only its path. (URL parsing also normalises dot segments.)
  if (/^[a-z][a-z0-9+.-]*:\/\//i.test(p)) {
    try {
      p = new URL(p).pathname;
    } catch {
      p = "/";
    }
  }
  // Drop the query string and the fragment: search terms are never stored.
  p = p.split(/[?#]/)[0] ?? "";
  const codeHost = site !== undefined && CODE_HOSTS.has(site.replace(/:\d+$/, ""));
  const raws = p.split("/").filter((s) => s.length > 0).slice(0, MAX_SEGMENTS);
  const out: string[] = [];
  for (let i = 0; i < raws.length; i++) {
    const seg = raws[i]!;
    // The sensor's own placeholders pass through unchanged (they carry no data).
    if (PLACEHOLDERS.has(seg)) {
      out.push(seg);
      continue;
    }
    let s: string;
    try {
      s = decodeURIComponent(seg);
    } catch {
      // Malformed percent-encoding: never guess what it hides.
      out.push("{x}");
      continue;
    }
    if (s === "." || s === "..") {
      out.push("{x}");
      continue;
    }
    // "@handle": a person. It and everything after it become one {slug}.
    if (s.startsWith("@")) {
      out.push("{slug}");
      break;
    }
    if (s.includes("@")) {
      out.push("{email}");
      continue;
    }
    if (UUID_RE.test(s) || /\d/.test(s) || s.length > 40) {
      out.push("{id}");
      continue;
    }
    s = s.toLowerCase();
    // Owner and repository on a code host name people and projects.
    if (codeHost && i < 2) {
      out.push("{slug}");
      continue;
    }
    // A profile prefix: what follows names a person, so it is dropped.
    if (PROFILE_PREFIXES.has(s)) {
      out.push(s);
      if (i < raws.length - 1) out.push("{slug}");
      break;
    }
    out.push(GENERIC_SEGMENTS.has(s) || (detail && DETAIL_WORD_RE.test(s)) ? s : "{slug}");
  }
  return "/" + out.join("/");
}

/** A normalised host: host[:port], lower-cased, "www." dropped. Null for anything that is not a bare host. */
export function sanitizeTool(raw: unknown): string | null {
  if (typeof raw !== "string") return null;
  const t = raw.trim().toLowerCase().replace(/^www\./, "");
  if (t.length < 1 || t.length > 100) return null;
  if (!/^[a-z0-9.-]+(:\d{1,5})?$/.test(t)) return null;
  return t;
}

/**
 * The stored site key (review M3): the registrable domain when the subdomain
 * could name a tenant or a person, else the host as it is. Expects a host
 * already normalised by sanitizeTool.
 */
export function siteKey(tool: string): string {
  const m = /^(.*?)(:\d{1,5})?$/.exec(tool)!;
  const host = m[1]!;
  const port = m[2] ?? "";
  // localhost, a bare name or an IPv4 address: nothing to reduce.
  if (!host.includes(".") || /^\d{1,3}(\.\d{1,3}){3}$/.test(host)) return tool;
  const labels = host.split(".");
  // A shared platform (any depth: "b.s3.amazonaws.com" -> "amazonaws.com").
  const shared = sharedPlatformOf(host);
  if (shared && shared !== host) return shared + port;
  const suffixLen = labels.length >= 3 && TWO_LABEL_SUFFIXES.has(labels.slice(-2).join(".")) ? 2 : 1;
  const regLen = Math.min(labels.length, suffixLen + 1);
  const registrable = labels.slice(-regLen).join(".");
  if (registrable === host) return tool;
  const sub = labels.slice(0, labels.length - regLen);
  return sub.every((l) => GENERIC_SUBDOMAINS.has(l)) ? tool : registrable + port;
}

/**
 * True when the host hits the built-in list (isBuiltInDenied) or contains one
 * of the user's own entries. A user entry is a plain substring: it is the
 * user's explicit choice, and that is how the rules card describes it.
 */
export function isDeniedTool(tool: string, extra: readonly string[]): boolean {
  const host = tool.toLowerCase();
  return isBuiltInDenied(host) || extra.some((s) => s.length > 0 && host.includes(s.toLowerCase()));
}

/** The prefix of a desktop-app tool id (a host can never contain a colon followed by letters). */
export const APP_PREFIX = "app:";

/** True when a stored tool id names a desktop-app bucket rather than a site. */
export function isAppTool(tool: string): boolean {
  return tool.startsWith(APP_PREFIX);
}

/**
 * Program name -> the coarse bucket the server stores. Deliberately short: a
 * bucket says what KIND of program it is, never which document or person.
 * Anything not listed is "other".
 */
const APP_BUCKETS: Readonly<Record<string, string>> = {
  // spreadsheets
  excel: "spreadsheet", numbers: "spreadsheet", scalc: "spreadsheet", localc: "spreadsheet",
  // documents
  winword: "documents", word: "documents", pages: "documents", swriter: "documents", lowriter: "documents",
  // slides
  powerpnt: "slides", powerpoint: "slides", keynote: "slides", simpress: "slides",
  // mail and calendar
  outlook: "mail", olk: "mail", thunderbird: "mail", mail: "mail",
  // notes
  onenote: "notes", notepad: "notes", obsidian: "notes", notes: "notes", textedit: "notes",
  // chat and meetings
  slack: "chat", teams: "chat", "ms-teams": "chat", discord: "chat", zoom: "meeting", webex: "meeting",
  // code editors and terminals
  code: "editor", cursor: "editor", idea64: "editor", pycharm64: "editor", devenv: "editor", sublime_text: "editor",
  windowsterminal: "terminal", powershell: "terminal", pwsh: "terminal", cmd: "terminal", terminal: "terminal", iterm2: "terminal",
  // files and pdf
  explorer: "files", finder: "files", nautilus: "files", acrobat: "pdf", acrord32: "pdf", preview: "pdf",
  // browsers: one bucket; the browser sensor records the detail
  chrome: "browser", msedge: "browser", firefox: "browser", brave: "browser", opera: "browser", safari: "browser", vivaldi: "browser",
};

/** Program-name substrings that are never recorded (lock screen, sign-in prompts, password managers). */
const DENY_APPS: readonly string[] = ["lockapp", "logonui", "consent", "credential", "keepass", "1password", "bitwarden", "lastpass", "dashlane", "keychain", "loginwindow"];

/** The bucket names the server can store, for the miner and the UI. */
export { APP_BUCKET_NAMES };

/**
 * "app:<program>" -> the stored bucket id ("app:spreadsheet"), "denied" for a
 * program that is never recorded, or null when it is not an app id at all.
 * An already-stored bucket id maps to itself, so an export re-imports cleanly.
 */
export function appBucket(raw: unknown, extraDeny: readonly string[] = [], detail: CaptureRules["appDetail"] = "kind", denyApps: readonly string[] = []): string | "denied" | null {
  if (typeof raw !== "string") return null;
  const m = /^app:([a-z0-9][a-z0-9._-]{0,39})$/.exec(raw.trim().toLowerCase());
  if (!m) return null;
  const name = m[1]!.replace(/\.exe$/, "");
  if ([...DENY_APPS, ...extraDeny].some((s) => s.length > 0 && name.includes(s.toLowerCase()))) return "denied";
  if (denyApps.some((s) => s.length === 1 ? name === s.toLowerCase() : s.length > 1 && name.includes(s.toLowerCase()))) return "denied";
  if ((APP_BUCKET_NAMES as readonly string[]).includes(name)) return APP_PREFIX + name;
  return APP_PREFIX + (Object.hasOwn(APP_BUCKETS, name) ? APP_BUCKETS[name] : (detail === "program" ? name : "other"));
}

export interface SanitizeOptions {
  now: number;
  retentionDays: number;
  denyHosts: readonly string[];
  rules?: CaptureRules;
}

export function isToolRefused(tool: string, rules: CaptureRules): boolean {
  if (isAppTool(tool)) {
    const bucket = appBucket(tool, rules.denyHosts, "kind", rules.denyApps);
    return !rules.desktopApps || bucket === "denied" || bucket === null || rules.skipAppKinds.some((kind) => bucket === APP_PREFIX + kind);
  }
  if (isDeniedTool(tool, [...rules.denyHosts, ...categoryHosts(rules)])) return true;
  return rules.siteMode === "only" && !rules.allowHosts.some((host) => tool.toLowerCase().includes(host));
}

export type DropReason = "invalid" | "denied" | "stale";

/** Rebuild one incoming event from the allow-listed fields, or say why it was dropped. */
export function sanitizeEvent(raw: unknown, opts: SanitizeOptions): { event: CaptureEvent } | { drop: DropReason } {
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) return { drop: "invalid" };
  const r = raw as Record<string, unknown>;
  const ts = typeof r["ts"] === "number" && Number.isFinite(r["ts"]) ? Math.round(r["ts"]) : NaN;
  // A desktop-app event takes its own, stricter path: bucket + focus + dwell only.
  const app = appBucket(r["tool"], opts.denyHosts, opts.rules?.appDetail, opts.rules?.denyApps);
  if (app !== null) {
    const act = r["action"];
    if (!Number.isFinite(ts) || (act !== "pageview" && act !== "page_hide")) return { drop: "invalid" };
    if (ts < opts.now - opts.retentionDays * 86_400_000 || ts > opts.now + FUTURE_SLACK_MS) return { drop: "stale" };
    if (app === "denied" || (opts.rules && isToolRefused(String(r["tool"]).trim().toLowerCase(), opts.rules))) return { drop: "denied" };
    const d = r["dwellMs"];
    const appDwell = act === "page_hide" && typeof d === "number" && Number.isFinite(d) && d >= 0 ? Math.min(Math.round(d), DWELL_CAP_MS) : null;
    const appSession = typeof r["session"] === "string" && /^s_[a-z0-9]{1,24}$/.test(r["session"]) ? r["session"] : "s_unknown";
    // The route is ALWAYS "/": a window title or file name is never stored.
    return { event: { ts, tool: app, route: "/", action: act, control: null, dwellMs: appDwell, session: appSession } };
  }
  const host = sanitizeTool(r["tool"]);
  const action = CaptureActionSchema.safeParse(r["action"]);
  if (!Number.isFinite(ts) || !host || !action.success || typeof r["route"] !== "string") return { drop: "invalid" };
  // Outside the retention window (or implausibly in the future): never stored.
  if (ts < opts.now - opts.retentionDays * 86_400_000 || ts > opts.now + FUTURE_SLACK_MS) return { drop: "stale" };
  // The deny list sees the FULL host, before any reduction.
  if (isDeniedTool(host, opts.denyHosts) || (opts.rules && isToolRefused(host, opts.rules))) return { drop: "denied" };
  // A site on the user's detail list keeps its full host and page words;
  // every other site is reduced to its registrable domain.
  const detail = isDetailHost(host, opts.rules?.detailHosts);
  const tool = detail ? host : siteKey(host);
  // Review M3: a control id survives only from the fixed vocabulary.
  const control = isAllowedControl(r["control"]) ? r["control"] : null;
  // Only a page_hide carries a dwell time.
  const dwellRaw = r["dwellMs"];
  const dwellMs =
    action.data === "page_hide" && typeof dwellRaw === "number" && Number.isFinite(dwellRaw) && dwellRaw >= 0 ? Math.min(Math.round(dwellRaw), DWELL_CAP_MS) : null;
  // A session id is the sensor's random "s_<base36>"; anything else is not trusted.
  const session = typeof r["session"] === "string" && /^s_[a-z0-9]{1,24}$/.test(r["session"]) ? r["session"] : "s_unknown";
  return { event: { ts, tool, route: sanitizeRoute(r["route"], tool, detail), action: action.data, control, dwellMs, session } };
}
