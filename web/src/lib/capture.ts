/**
 * web/src/lib/capture.ts — pure helpers for the CI Engine and Userscripts
 * views (wave 3). No DOM, no fetch.
 */
import type { CaptureCandidateKind } from "@shared/types";

const KIND_LABELS: Record<CaptureCandidateKind, string> = {
  sequence: "Repeated steps",
  hotspot: "Hotspot",
  dwell: "Slow page",
  loop: "Tool switching",
};

export function kindLabel(k: CaptureCandidateKind): string {
  return KIND_LABELS[k];
}

/** "16 min", "1 h 35 min", "<1 min". */
export function formatMinutes(m: number): string {
  if (m <= 0) return "0 min";
  if (m < 1) return "<1 min";
  const total = Math.round(m);
  if (total < 60) return `${total} min`;
  const h = Math.floor(total / 60);
  const rest = total % 60;
  return rest ? `${h} h ${rest} min` : `${h} h`;
}

/** A step token "site route action [control]" split for display. */
export function splitStep(step: string): { tool: string; route: string; action: string; control: string | null } {
  const [tool = "", route = "", action = "", control] = step.split(" ");
  return { tool, route, action, control: control ?? null };
}

/** A short chip label for an @match pattern. */
export function matchLabel(m: string): string {
  if (/^\*:\/\/\*\/\*$/.test(m)) return "every site";
  const x = /^[a-z*]+:\/\/([^/]*)(\/.*)?$/.exec(m);
  if (!x) return m;
  const path = (x[2] ?? "").replace(/\/?\*$/, "");
  return `${x[1]}${path}`;
}

/**
 * The server refuses a request body over 8 MB, and a month of capture from
 * an older dashboard is larger than that. A capture export with an `events`
 * array is cut into pieces whose JSON stays under `maxBytes`, each with the
 * same envelope fields (schema, version, kind, ...), so every piece imports
 * like the whole file would. Anything else (not an object, no events array,
 * already small) comes back as the one piece it is.
 */
export function splitCaptureImport(doc: unknown, maxBytes = 6 * 1024 * 1024): unknown[] {
  if (typeof doc !== "object" || doc === null || Array.isArray(doc)) return [doc];
  const envelope = doc as Record<string, unknown>;
  const events = envelope["events"];
  if (!Array.isArray(events)) return [doc];
  const rest = { ...envelope };
  delete rest["events"];
  const enc = new TextEncoder();
  const base = enc.encode(JSON.stringify({ ...rest, events: [] })).length;
  if (base + enc.encode(JSON.stringify(events)).length <= maxBytes) return [doc];
  const pieces: unknown[] = [];
  let cur: unknown[] = [];
  let size = base;
  for (const e of events) {
    const n = enc.encode(JSON.stringify(e)).length + 1;
    if (cur.length > 0 && size + n > maxBytes) {
      pieces.push({ ...rest, events: cur });
      cur = [];
      size = base;
    }
    cur.push(e);
    size += n;
  }
  if (cur.length > 0) pieces.push({ ...rest, events: cur });
  return pieces;
}

/** Totals of several import results (one per piece of a split import). */
export function sumImportResults<R extends { accepted: number; dropped: Record<string, number> }>(results: readonly R[]): { accepted: number; dropped: Record<string, number> } {
  const dropped: Record<string, number> = {};
  let accepted = 0;
  for (const r of results) {
    accepted += r.accepted;
    for (const [k, n] of Object.entries(r.dropped)) dropped[k] = (dropped[k] ?? 0) + n;
  }
  return { accepted, dropped };
}

/** Where one sensor install has got to, in words, from its two timestamps. */
export function installState(i: { lastUsedAt: number | null; lastEventAt?: number | null }, now: number = Date.now()): { tone: "ok" | "warn" | "idle"; text: string } {
  const DAY = 86_400_000;
  if (typeof i.lastEventAt === "number") {
    const when = new Date(i.lastEventAt).toLocaleString();
    return now - i.lastEventAt > DAY ? { tone: "warn", text: `last sent ${when}; nothing since` } : { tone: "ok", text: `last sent ${when}` };
  }
  if (i.lastUsedAt !== null) return { tone: "warn", text: "connected, but has not sent any events yet" };
  return { tone: "idle", text: "never connected: not installed in a browser that records, or not turned on" };
}
