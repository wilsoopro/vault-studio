/**
 * server/calendar-hub/store.ts — the hub's local event store (decision D2).
 *
 *   <data home>/calendar-hub/            0700
 *     sources/<sourceId>.json            0600, one file per source
 *
 * A source file: { version: 1, sourceId, kind, sync: {...}, components?, events }.
 * `components` (ICS only) are the sanitised, unexpanded VEVENTs, so a
 * 304 Not Modified can be re-expanded for a moved window.
 *
 *  - every write is a temp file + rename inside serverWrite on the guarded
 *    `calendar-hub` folder (DATA_HOME_FILES), so a build that tampers with
 *    it trips the guard and the server's own writes never do;
 *  - an unreadable file is moved aside to `<name>.unreadable-<ts>`, never
 *    silently replaced;
 *  - replaceEvents diffs by our event id and a content hash: added, changed
 *    (same id, different content) and removed counts;
 *  - all-day events keep `date` / `endDate`; their instants are recomputed in
 *    the configured zone on every read (D18).
 */
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import type { HubEvent } from "../../shared/calendar-hub.js";
import type { HubSourceKind } from "../../shared/types.js";
import { serverWrite } from "../builds/server-writes.js";
import { addDays, dayStart } from "../zone.js";
import type { IcsComponent } from "./ics.js";

export const HUB_SOURCE_ID_RE = /^[a-z0-9][a-z0-9-]{0,31}$/;
/** Largest source file read (bytes). */
const MAX_FILE_BYTES = 32 * 1024 * 1024;
/** Most events kept per source. */
export const MAX_EVENTS_PER_SOURCE = 5000;

export interface HubSyncInfo {
  lastAttemptAt: number;
  lastSuccessAt?: number;
  mode: "full" | "conditional" | "window";
  etag?: string;
  lastModified?: string;
  added: number;
  changed: number;
  removed: number;
  total: number;
  error?: string;
  warnings: string[];
}

export interface HubSourceDoc {
  version: 1;
  sourceId: string;
  kind: HubSourceKind;
  sync: HubSyncInfo;
  components?: IcsComponent[];
  events: HubEvent[];
}

export interface DiffCounts {
  added: number;
  changed: number;
  removed: number;
}

/** A stable content hash of one event (key order fixed by sorting). */
export function eventHash(ev: HubEvent): string {
  const keys = Object.keys(ev).sort() as (keyof HubEvent)[];
  const norm = keys.map((k) => [k, k === "start" || k === "end" ? (ev.allDay ? 0 : ev[k]) : ev[k]]);
  return crypto.createHash("sha256").update(JSON.stringify(norm)).digest("hex").slice(0, 24);
}

/** Added / changed / removed between two event lists (by id + content hash). */
export function diffEvents(prev: HubEvent[], next: HubEvent[]): DiffCounts {
  const before = new Map(prev.map((e) => [e.id, eventHash(e)]));
  let added = 0;
  let changed = 0;
  const seen = new Set<string>();
  for (const e of next) {
    seen.add(e.id);
    const h = before.get(e.id);
    if (h === undefined) added++;
    else if (h !== eventHash(e)) changed++;
  }
  let removed = 0;
  for (const id of before.keys()) if (!seen.has(id)) removed++;
  return { added, changed, removed };
}

function isDoc(v: unknown): v is HubSourceDoc {
  const d = v as Partial<HubSourceDoc> | null;
  return !!d && typeof d === "object" && d.version === 1 && typeof d.sourceId === "string" && Array.isArray(d.events) && typeof d.sync === "object" && d.sync !== null;
}

export class HubStore {
  readonly dir: string;
  private readonly sourcesDir: string;
  private readonly log: (m: string) => void;

  constructor(dir: string, log: (m: string) => void = (m) => console.warn(m)) {
    this.dir = dir;
    this.sourcesDir = path.join(dir, "sources");
    this.log = log;
  }

  private fileOf(id: string): string {
    if (!HUB_SOURCE_ID_RE.test(id)) throw new Error("not a hub source id");
    return path.join(this.sourcesDir, `${id}.json`);
  }

  readSource(id: string): HubSourceDoc | undefined {
    const file = this.fileOf(id);
    let raw: string;
    try {
      const st = fs.lstatSync(file);
      if (!st.isFile()) return undefined;
      if (st.size > MAX_FILE_BYTES) throw new Error("the file is too large");
      raw = fs.readFileSync(file, "utf8");
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code === "ENOENT") return undefined;
      return this.moveAside(file, err as Error);
    }
    try {
      const parsed = JSON.parse(raw) as unknown;
      if (!isDoc(parsed) || parsed.sourceId !== id) throw new Error("not a hub source file");
      return parsed;
    } catch (err) {
      return this.moveAside(file, err as Error);
    }
  }

  /** Never start over on top of the user's data: keep the bad file aside. */
  private moveAside(file: string, err: Error): undefined {
    const aside = `${file}.unreadable-${Date.now()}`;
    try {
      serverWrite(this.dir, () => fs.renameSync(file, aside));
    } catch {
      /* best effort */
    }
    this.log(`[calendar-hub] ${path.basename(file)} was unreadable (${err.message.slice(0, 120)}); moved aside to ${path.basename(aside)}`);
    return undefined;
  }

  writeSource(doc: HubSourceDoc): void {
    const file = this.fileOf(doc.sourceId);
    serverWrite(this.dir, () => {
      fs.mkdirSync(this.dir, { recursive: true, mode: 0o700 });
      fs.mkdirSync(this.sourcesDir, { recursive: true, mode: 0o700 });
      const tmp = `${file}.${process.pid}.${crypto.randomBytes(6).toString("hex")}.tmp`;
      try {
        fs.writeFileSync(tmp, JSON.stringify(doc) + "\n", { encoding: "utf8", mode: 0o600 });
        fs.renameSync(tmp, file);
      } finally {
        fs.rmSync(tmp, { force: true });
      }
    });
  }

  deleteSource(id: string): void {
    const file = this.fileOf(id);
    if (!fs.existsSync(file)) return;
    serverWrite(this.dir, () => fs.rmSync(file, { force: true }));
  }

  /** Source ids with a store file. */
  listSources(): string[] {
    try {
      return fs
        .readdirSync(this.sourcesDir)
        .filter((f) => f.endsWith(".json"))
        .map((f) => f.slice(0, -5))
        .filter((id) => HUB_SOURCE_ID_RE.test(id));
    } catch {
      return [];
    }
  }

  /**
   * Replace a source's events with `next` (pruned of anything that ended
   * before `pruneBefore`), record the sync and return the diff.
   */
  replaceEvents(
    id: string,
    kind: HubSourceKind,
    next: HubEvent[],
    sync: { at: number; mode: HubSyncInfo["mode"]; etag?: string; lastModified?: string; warnings?: string[]; components?: IcsComponent[]; pruneBefore?: number },
  ): DiffCounts & { total: number } {
    const prev = this.readSource(id);
    const byId = new Map<string, HubEvent>();
    for (const e of next) if (!byId.has(e.id)) byId.set(e.id, e);
    let events = [...byId.values()];
    const pruneBefore = sync.pruneBefore;
    if (pruneBefore !== undefined) events = events.filter((e) => e.end >= pruneBefore);
    events = events.sort((a, b) => a.start - b.start || a.id.localeCompare(b.id)).slice(0, MAX_EVENTS_PER_SOURCE);
    const counts = diffEvents(prev?.events ?? [], events);
    const components = sync.components ?? (sync.mode === "conditional" ? prev?.components : undefined);
    this.writeSource({
      version: 1,
      sourceId: id,
      kind,
      sync: {
        lastAttemptAt: sync.at,
        lastSuccessAt: sync.at,
        mode: sync.mode,
        ...(sync.etag ? { etag: sync.etag } : {}),
        ...(sync.lastModified ? { lastModified: sync.lastModified } : {}),
        ...counts,
        total: events.length,
        warnings: (sync.warnings ?? []).slice(0, 20),
      },
      ...(components ? { components } : {}),
      events,
    });
    return { ...counts, total: events.length };
  }

  /** Record a failed sync; the events already stored are kept. */
  recordError(id: string, kind: HubSourceKind, at: number, error: string, warnings: string[] = []): void {
    const prev = this.readSource(id);
    const base: HubSyncInfo = prev?.sync ?? { lastAttemptAt: at, mode: "full", added: 0, changed: 0, removed: 0, total: 0, warnings: [] };
    this.writeSource({
      version: 1,
      sourceId: id,
      kind,
      sync: { ...base, lastAttemptAt: at, added: 0, changed: 0, removed: 0, total: prev?.events.length ?? 0, error: error.slice(0, 400), warnings: warnings.slice(0, 20) },
      ...(prev?.components ? { components: prev.components } : {}),
      events: prev?.events ?? [],
    });
  }

  /**
   * Every stored event of `ids` overlapping [from, to), all-day instants
   * recomputed in `tz`, sorted by start.
   */
  allEvents(from: number, to: number, tz: string, ids: string[]): HubEvent[] {
    const out: HubEvent[] = [];
    for (const id of ids) {
      if (!HUB_SOURCE_ID_RE.test(id)) continue;
      const doc = this.readSource(id);
      if (!doc) continue;
      for (const e of doc.events) {
        const ev = e.allDay && e.date ? { ...e, start: dayStart(e.date, tz), end: dayStart(e.endDate ?? addDays(e.date, 1), tz) } : e;
        if (ev.start < to && (ev.end > from || (ev.end === ev.start && ev.start >= from))) out.push(ev);
      }
    }
    return out.sort((a, b) => a.start - b.start || a.id.localeCompare(b.id));
  }
}
