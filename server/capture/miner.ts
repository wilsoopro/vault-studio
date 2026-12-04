/**
 * server/capture/miner.ts — the friction miner (wave 3, #10b).
 *
 * Turns stored capture events into improvement CANDIDATES ranked by the
 * minutes a day they cost, and checks a candidate that went live against the
 * events before and after (the ROI note). Pure functions: no fs, no clock
 * unless one is passed in.
 *
 * Four miners, the ideas taken from the old CI Engine:
 *  - sequence: the same n steps (3..8) repeated within sessions, longest
 *    first; a shorter run already covered by a longer accepted one is not
 *    reported again. Cost = median step gap x (n-1) per run.
 *  - hotspot: one page (or one known control on a page) visited many times a
 *    day. Cost = median dwell per visit (or a quarter-minute per click).
 *  - dwell: a page where time on page is long AND uniform (low coefficient of
 *    variation): the signature of manual, repetitive work.
 *  - loop: ping-pong between exactly two sites within a session.
 *
 * Desktop-app events ("app:<bucket>", from the desktop sensor) are mined with
 * a focus-noise filter, because "you switch windows a lot" is not something a
 * tool can fix:
 *  - the browser and "other" buckets are ignored (the browser sensor records
 *    the detail; an unknown program is too vague to build for);
 *  - a sequence made only of app steps, a loop between two apps and a hotspot
 *    on an app are never reported;
 *  - what remains is the useful part: a site <-> app loop (copying between a
 *    web page and a spreadsheet), a routine that mixes pages and apps, and
 *    long uniform time in one app.
 * An app event joins the browser session that was active at the time, so a
 * page -> app -> page routine reads as one stream.
 *
 * Rates are per OBSERVED day (UTC days that have any event), so gaps and
 * weekends do not dilute them. A candidate's id is a hash of its kind + key,
 * so re-mining refreshes the same candidates instead of adding new ones.
 */
import type { CaptureCandidate, CaptureEvent, CaptureVerification } from "../../shared/types.js";
import { APP_PREFIX, isAppTool } from "./sanitize.js";

export interface MinerSettings {
  hotspotPerDay: number;
  clickMinutes: number;
  switchMinutes: number;
  ngram: { minN: number; maxN: number; minPerDay: number; minSessions: number };
  dwell: { minVisits: number; minMedianMs: number; maxCv: number };
  loop: { minBounces: number; maxGapMs: number; minRunsPerDay: number };
  verify: { preDays: number; postDays: number };
}

export const DEFAULT_MINER_SETTINGS: MinerSettings = {
  hotspotPerDay: 20,
  // Estimates, not measurements: minutes of handling per hot click and per tool switch.
  clickMinutes: 0.25,
  switchMinutes: 0.5,
  ngram: { minN: 3, maxN: 8, minPerDay: 5, minSessions: 3 },
  dwell: { minVisits: 10, minMedianMs: 30_000, maxCv: 0.35 },
  loop: { minBounces: 3, maxGapMs: 120_000, minRunsPerDay: 2 },
  verify: { preDays: 14, postDays: 28 },
};

/**
 * Looser thresholds for "early signals": patterns that are starting to show
 * but have not repeated enough to be a candidate. Shown for information
 * only; an early signal can never be queued or built.
 */
export const EARLY_MINER_SETTINGS: MinerSettings = {
  ...DEFAULT_MINER_SETTINGS,
  hotspotPerDay: 8,
  ngram: { minN: 3, maxN: 8, minPerDay: 2, minSessions: 2 },
  dwell: { minVisits: 5, minMedianMs: 20_000, maxCv: 0.5 },
  loop: { minBounces: 2, maxGapMs: 120_000, minRunsPerDay: 1 },
};
/** At most this many early signals are returned. */
export const MAX_EARLY_SIGNALS = 8;

/** App buckets that carry no usable signal (see the header). */
const IGNORED_APP_TOOLS: ReadonlySet<string> = new Set([`${APP_PREFIX}browser`, `${APP_PREFIX}other`]);

/** The events the miners look at: everything except the ignored app buckets. */
function minable(events: readonly CaptureEvent[]): CaptureEvent[] {
  return events.filter((e) => !IGNORED_APP_TOOLS.has(e.tool));
}

const DAY = 86_400_000;
const SESSION_GAP_MS = 30 * 60 * 1000;
const STEP_GAP_CAP_MS = 60_000;
/** At most this many candidates are returned (best first). */
const MAX_CANDIDATES = 50;

type Mined = Omit<CaptureCandidate, "id" | "status" | "title">;

function utcDay(ts: number): string {
  return new Date(ts).toISOString().slice(0, 10);
}

function median(xs: number[]): number {
  if (xs.length === 0) return 0;
  const s = [...xs].sort((a, b) => a - b);
  const m = Math.floor(s.length / 2);
  return s.length % 2 ? s[m]! : (s[m - 1]! + s[m]!) / 2;
}

const round1 = (n: number): number => Math.round(n * 10) / 10;
const round2 = (n: number): number => Math.round(n * 100) / 100;

/** 32-bit FNV-1a, hex. */
function fnv1a(s: string): string {
  let h = 0x811c9dc5;
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 0x01000193) >>> 0;
  }
  return h.toString(16).padStart(8, "0");
}

/** The id a candidate of this kind + key always gets. */
export function candidateId(kind: string, key: string): string {
  return `c_${fnv1a(`${kind}|${key}`)}`;
}

interface Session {
  key: string;
  events: CaptureEvent[];
}

/** Split events into sessions: the sensor's session id, AND a 30-minute idle gap. */
function sessionize(events: readonly CaptureEvent[]): { sessions: Session[]; days: number } {
  const sorted = [...events].sort((a, b) => a.ts - b.ts);
  const days = new Set<string>();
  const open = new Map<string, { s: Session; last: number }>();
  const sessions: Session[] = [];
  let seq = 0;
  // The session id of the latest SITE event: a desktop-app event joins it.
  let lastSiteSession: string | undefined;
  for (const e of sorted) {
    days.add(utcDay(e.ts));
    if (isAppTool(e.tool)) {
      const host = lastSiteSession !== undefined ? open.get(lastSiteSession) : undefined;
      if (host && e.ts - host.last <= SESSION_GAP_MS) {
        host.s.events.push(e);
        host.last = e.ts;
        continue;
      }
    } else {
      lastSiteSession = e.session;
    }
    const cur = open.get(e.session);
    if (cur && e.ts - cur.last <= SESSION_GAP_MS) {
      cur.s.events.push(e);
      cur.last = e.ts;
      continue;
    }
    const s: Session = { key: `${e.session}/${++seq}`, events: [e] };
    sessions.push(s);
    open.set(e.session, { s, last: e.ts });
  }
  return { sessions, days: Math.max(1, days.size) };
}

/** A step token: what happened where. page_hide carries dwell, not intent, so it is not a step. */
function token(e: CaptureEvent): string | null {
  if (e.action === "page_hide") return null;
  return `${e.tool} ${e.route} ${e.action}${e.control ? ` ${e.control}` : ""}`;
}

/** Session -> token stream, immediate repeats (refresh noise) collapsed. */
function tokenStream(events: readonly CaptureEvent[]): { t: string; ts: number }[] {
  const out: { t: string; ts: number }[] = [];
  for (const e of events) {
    const t = token(e);
    if (!t) continue;
    if (out.length && out[out.length - 1]!.t === t) continue;
    out.push({ t, ts: e.ts });
  }
  return out;
}

function mineSequences(sessions: Session[], days: number, s: MinerSettings): Mined[] {
  const streams = sessions.map((x) => ({ key: x.key, toks: tokenStream(x.events) }));
  const claimed = streams.map((x) => new Array<boolean>(x.toks.length).fill(false));
  const accepted: { n: number; key: string; count: number; sessions: Set<string>; gaps: number[] }[] = [];
  for (let n = s.ngram.maxN; n >= s.ngram.minN; n--) {
    const counts = new Map<string, { count: number; sessions: Set<string>; gaps: number[]; occ: { si: number; i: number }[] }>();
    streams.forEach((st, si) => {
      for (let i = 0; i + n <= st.toks.length; i++) {
        let allClaimed = true;
        for (let j = i; j < i + n; j++) {
          if (!claimed[si]![j]) {
            allClaimed = false;
            break;
          }
        }
        if (allClaimed) continue;
        const key = st.toks
          .slice(i, i + n)
          .map((x) => x.t)
          .join(">>");
        let rec = counts.get(key);
        if (!rec) {
          rec = { count: 0, sessions: new Set(), gaps: [], occ: [] };
          counts.set(key, rec);
        }
        rec.count++;
        rec.sessions.add(st.key);
        rec.occ.push({ si, i });
        for (let j = i; j < i + n - 1; j++) rec.gaps.push(Math.min(st.toks[j + 1]!.ts - st.toks[j]!.ts, STEP_GAP_CAP_MS));
      }
    });
    for (const [key, rec] of counts) {
      // Focus noise: a run made only of desktop-app steps is window switching.
      if (key.split(">>").every((t) => t.startsWith(APP_PREFIX))) continue;
      if (rec.count / days >= s.ngram.minPerDay && rec.sessions.size >= s.ngram.minSessions) {
        accepted.push({ n, key, count: rec.count, sessions: rec.sessions, gaps: rec.gaps });
        for (const o of rec.occ) for (let j = o.i; j < o.i + n; j++) claimed[o.si]![j] = true;
      }
    }
  }
  // A shorter sequence inside a longer accepted one, at a similar count, is the same habit.
  const final = accepted.filter((g) => !accepted.some((h) => h.n > g.n && `>>${h.key}>>`.includes(`>>${g.key}>>`) && g.count <= h.count * 1.5));
  return final.map((g) => {
    const minutesPerOccurrence = (median(g.gaps) * (g.n - 1)) / 60_000;
    const perDay = g.count / days;
    return {
      kind: "sequence",
      key: g.key,
      steps: g.key.split(">>"),
      occurrencesPerDay: round1(perDay),
      minutesPerDay: round1(perDay * minutesPerOccurrence),
      daysObserved: days,
      sessions: g.sessions.size,
      minutesPerOccurrence: round2(minutesPerOccurrence),
    };
  });
}

function mineHotspots(sessions: Session[], days: number, s: MinerSettings): Mined[] {
  const counts = new Map<string, { count: number; sessions: Set<string>; click: boolean }>();
  const dwells = new Map<string, number[]>();
  for (const ses of sessions) {
    for (const e of ses.events) {
      if (e.action === "page_hide" && e.dwellMs !== null) {
        const k = `${e.tool} ${e.route}`;
        const list = dwells.get(k);
        if (list) list.push(e.dwellMs);
        else dwells.set(k, [e.dwellMs]);
        continue;
      }
      let key: string | null = null;
      let click = false;
      if (e.action === "pageview") key = `${e.tool} ${e.route}`;
      else if (e.control) {
        key = `${e.tool} ${e.route} ${e.action} ${e.control}`;
        click = true;
      }
      if (!key) continue;
      const rec = counts.get(key) ?? { count: 0, sessions: new Set<string>(), click };
      rec.count++;
      rec.sessions.add(ses.key);
      counts.set(key, rec);
    }
  }
  const out: Mined[] = [];
  for (const [key, rec] of counts) {
    // Focus noise: "you open the spreadsheet app a lot" is not a candidate.
    if (key.startsWith(APP_PREFIX)) continue;
    const perDay = rec.count / days;
    if (perDay < s.hotspotPerDay) continue;
    const d = dwells.get(key);
    // A page with measured dwell costs its median dwell per visit; otherwise
    // (and for clicks) the fixed per-click estimate.
    const perVisit = !rec.click && d && d.length > 0 ? median(d) / 60_000 : s.clickMinutes;
    out.push({
      kind: "hotspot",
      key,
      steps: [key],
      occurrencesPerDay: round1(perDay),
      minutesPerDay: round1(perDay * perVisit),
      daysObserved: days,
      sessions: rec.sessions.size,
      minutesPerOccurrence: round2(perVisit),
    });
  }
  return out;
}

function mineDwell(sessions: Session[], days: number, s: MinerSettings): Mined[] {
  const groups = new Map<string, { dwells: number[]; sessions: Set<string> }>();
  for (const ses of sessions) {
    for (const e of ses.events) {
      if (e.action !== "page_hide" || e.dwellMs === null) continue;
      const key = `${e.tool} ${e.route}`;
      const rec = groups.get(key) ?? { dwells: [], sessions: new Set<string>() };
      rec.dwells.push(e.dwellMs);
      rec.sessions.add(ses.key);
      groups.set(key, rec);
    }
  }
  const out: Mined[] = [];
  for (const [key, rec] of groups) {
    if (rec.dwells.length < s.dwell.minVisits) continue;
    const med = median(rec.dwells);
    const mean = rec.dwells.reduce((a, b) => a + b, 0) / rec.dwells.length;
    const sd = Math.sqrt(rec.dwells.reduce((a, b) => a + (b - mean) ** 2, 0) / rec.dwells.length);
    const cv = mean > 0 ? sd / mean : 0;
    if (med < s.dwell.minMedianMs || cv > s.dwell.maxCv) continue;
    const perDay = rec.dwells.length / days;
    out.push({
      kind: "dwell",
      key,
      steps: [key],
      occurrencesPerDay: round1(perDay),
      minutesPerDay: round1(perDay * (med / 60_000)),
      daysObserved: days,
      sessions: rec.sessions.size,
      minutesPerOccurrence: round2(med / 60_000),
    });
  }
  return out;
}

/** Qualifying A-B-A-B runs between exactly two sites (gaps <= maxGapMs, >= 2*minBounces-1 switches). */
function toolRuns(events: readonly CaptureEvent[], cfg: MinerSettings["loop"]): { pair: string; bounces: number }[] {
  const stream: { tool: string; ts: number }[] = [];
  for (const e of events) {
    if (e.action === "page_hide") continue;
    if (stream.length && stream[stream.length - 1]!.tool === e.tool) continue;
    stream.push({ tool: e.tool, ts: e.ts });
  }
  const runs: { pair: string; bounces: number }[] = [];
  let i = 0;
  while (i < stream.length - 1) {
    const a = stream[i]!.tool;
    const b = stream[i + 1]!.tool;
    if (stream[i + 1]!.ts - stream[i]!.ts > cfg.maxGapMs) {
      i++;
      continue;
    }
    let j = i + 1;
    while (j + 1 < stream.length && stream[j + 1]!.tool === (stream[j]!.tool === a ? b : a) && stream[j + 1]!.ts - stream[j]!.ts <= cfg.maxGapMs) j++;
    const switches = j - i;
    if (switches >= 2 * cfg.minBounces - 1) runs.push({ pair: [a, b].sort().join(" <-> "), bounces: switches });
    i = j + 1;
  }
  return runs;
}

function mineLoops(sessions: Session[], days: number, s: MinerSettings): Mined[] {
  const groups = new Map<string, { runs: number; bounces: number; sessions: Set<string> }>();
  for (const ses of sessions) {
    for (const r of toolRuns(ses.events, s.loop)) {
      const rec = groups.get(r.pair) ?? { runs: 0, bounces: 0, sessions: new Set<string>() };
      rec.runs++;
      rec.bounces += r.bounces;
      rec.sessions.add(ses.key);
      groups.set(r.pair, rec);
    }
  }
  const out: Mined[] = [];
  for (const [pair, rec] of groups) {
    // Focus noise: a loop between two desktop apps is alt-tabbing.
    if (pair.split(" <-> ").every((t) => t.startsWith(APP_PREFIX))) continue;
    if (rec.runs / days < s.loop.minRunsPerDay) continue;
    const bouncesPerDay = rec.bounces / days;
    out.push({
      kind: "loop",
      key: pair,
      steps: pair.split(" <-> "),
      occurrencesPerDay: round1(bouncesPerDay),
      minutesPerDay: round1(bouncesPerDay * s.switchMinutes),
      daysObserved: days,
      sessions: rec.sessions.size,
      minutesPerOccurrence: s.switchMinutes,
    });
  }
  return out;
}

/** "app:spreadsheet" -> "the spreadsheet app"; a site is left as it is. */
export function toolLabel(tool: string): string {
  return isAppTool(tool) ? `the ${tool.slice(APP_PREFIX.length)} app` : tool;
}

/** A "<tool> <route>" key with an app tool named in plain English (an app's route is always "/"). */
function keyLabel(key: string): string {
  return key.startsWith(APP_PREFIX) ? toolLabel(key.split(" ")[0]!) : key;
}

/** A plain-English title for a candidate (the default backlog item title). */
export function describeCandidate(c: Pick<CaptureCandidate, "kind" | "key" | "steps" | "occurrencesPerDay" | "minutesPerOccurrence">): string {
  const per = `${c.occurrencesPerDay}×/day`;
  if (c.kind === "sequence") {
    // Name the routine after its first SITE step, so a title never leads with an app.
    const site = c.steps.map((s) => s.split(" ")[0] ?? "").find((t) => t && !isAppTool(t));
    return `Automate a ${c.steps.length}-step routine on ${site ?? "a site"} (${per})`;
  }
  if (c.kind === "hotspot") return `Cut trips to ${keyLabel(c.key)} (${per})`;
  if (c.kind === "dwell") return `Speed up manual work on ${keyLabel(c.key)} (~${Math.round(c.minutesPerOccurrence * 60)} s each, ${per})`;
  return `Join up ${c.steps.map(toolLabel).join(" and ")} (${c.occurrencesPerDay} switches/day)`;
}

/** Mine every candidate, best (most minutes a day) first. Status is "new"; the API merges stored state. */
export function mineCandidates(all_: readonly CaptureEvent[], settings: MinerSettings = DEFAULT_MINER_SETTINGS): CaptureCandidate[] {
  const events = minable(all_);
  if (events.length < 2) return [];
  const { sessions, days } = sessionize(events);
  const all = [...mineSequences(sessions, days, settings), ...mineHotspots(sessions, days, settings), ...mineDwell(sessions, days, settings), ...mineLoops(sessions, days, settings)];
  return all
    .map((m): CaptureCandidate => ({ ...m, id: candidateId(m.kind, m.key), title: describeCandidate(m), status: "new" }))
    .sort((a, b) => b.minutesPerDay - a.minutesPerDay || b.occurrencesPerDay - a.occurrencesPerDay || (a.id < b.id ? -1 : 1))
    .slice(0, MAX_CANDIDATES);
}

/**
 * Early signals: what the looser thresholds find that the real ones do not
 * (`exclude` = the ids already reported as candidates). Best first, capped.
 */
export function mineEarlySignals(events: readonly CaptureEvent[], exclude: ReadonlySet<string>): CaptureCandidate[] {
  return mineCandidates(events, EARLY_MINER_SETTINGS)
    .filter((c) => !exclude.has(c.id))
    .slice(0, MAX_EARLY_SIGNALS);
}

/** How often a candidate's pattern occurs in a slice of events (count + observed days). */
function countOccurrences(c: CaptureCandidate, all_: readonly CaptureEvent[], settings: MinerSettings): { count: number; days: number } {
  const events = minable(all_);
  const days = new Set(events.map((e) => utcDay(e.ts))).size;
  let count = 0;
  if (c.kind === "sequence") {
    for (const ses of sessionize(events).sessions) {
      const toks = tokenStream(ses.events);
      let i = 0;
      while (i + c.steps.length <= toks.length) {
        if (c.steps.every((st, j) => toks[i + j]!.t === st)) {
          count++;
          i += c.steps.length;
        } else i++;
      }
    }
  } else if (c.kind === "hotspot") {
    for (const e of events) {
      const key = e.action === "pageview" ? `${e.tool} ${e.route}` : e.control && e.action !== "page_hide" ? `${e.tool} ${e.route} ${e.action} ${e.control}` : null;
      if (key === c.key) count++;
    }
  } else if (c.kind === "dwell") {
    for (const e of events) if (e.action === "page_hide" && e.dwellMs !== null && `${e.tool} ${e.route}` === c.key) count++;
  } else {
    for (const ses of sessionize(events).sessions) for (const r of toolRuns(ses.events, settings.loop)) if (r.pair === c.key) count += r.bounces;
  }
  return { count, days };
}

export interface VerifyOptions {
  now: number;
  /** capture.hourlyRate: when set, the note adds a money figure. */
  hourlyRate?: number;
  settings?: MinerSettings;
}

/**
 * The receipts: the candidate's rate in the `preDays` before go-live versus
 * the `postDays` after (the go-live day itself is in neither). Rates are per
 * observed day. It refuses to score when either side has no data — absence of
 * observation is not evidence of improvement.
 */
export function verifyCandidate(c: CaptureCandidate, events: readonly CaptureEvent[], liveAt: number, opts: VerifyOptions): CaptureVerification {
  const s = opts.settings ?? DEFAULT_MINER_SETTINGS;
  const preFrom = liveAt - s.verify.preDays * DAY;
  const postFrom = liveAt + DAY;
  const postTo = Math.min(postFrom + s.verify.postDays * DAY, opts.now);
  const pre = countOccurrences(c, events.filter((e) => e.ts >= preFrom && e.ts < liveAt), s);
  const post = countOccurrences(c, events.filter((e) => e.ts >= postFrom && e.ts < postTo), s);
  const base = { verifiedAt: opts.now, liveAt };
  if (pre.days === 0 || pre.count === 0) {
    return { ok: false, ...base, error: `Not enough data before go-live: no matching activity in the ${s.verify.preDays} days before it.` };
  }
  if (post.days === 0) {
    return { ok: false, ...base, error: `No observation after go-live yet: capture needs activity in the days after go-live before this can be measured.` };
  }
  const preRate = pre.count / pre.days;
  const postRate = post.count / post.days;
  const pctChange = Math.round(((postRate - preRate) / preRate) * 1000) / 10;
  const confidence: "low" | "high" = pre.days < 7 || post.days < 7 || pre.count < 20 ? "low" : "high";
  const minutesSavedPerWeek = Math.max(0, preRate - postRate) * c.minutesPerOccurrence * 7;
  const hoursSavedPerWeek = round2(minutesSavedPerWeek / 60);
  const moneyPerWeek = opts.hourlyRate !== undefined ? round2(hoursSavedPerWeek * opts.hourlyRate) : undefined;
  const liveDate = utcDay(liveAt);
  const drop = -pctChange;
  const change = drop >= 0 ? `a ${drop}% reduction` : `a ${Math.abs(drop)}% increase`;
  const money = moneyPerWeek !== undefined ? `, worth about ${moneyPerWeek.toFixed(2)} a week at an hourly rate of ${opts.hourlyRate}` : "";
  const summary =
    `Before "${c.title}" went live on ${liveDate}, the pattern happened ${round2(preRate)} times a day over ${pre.days} observed day(s). ` +
    `In the ${post.days} observed day(s) after, it happened ${round2(postRate)} times a day: ${change}. ` +
    `Time saved: about ${hoursSavedPerWeek} hours a week${money}. Confidence: ${confidence} (${pre.count} before, ${post.count} after).`;
  return {
    ok: true,
    ...base,
    preRatePerDay: round2(preRate),
    postRatePerDay: round2(postRate),
    preDays: pre.days,
    postDays: post.days,
    pctChange,
    confidence,
    hoursSavedPerWeek,
    ...(moneyPerWeek !== undefined ? { moneyPerWeek } : {}),
    summary,
  };
}
