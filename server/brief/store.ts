/**
 * server/brief/store.ts — stored Morning briefs, one file per day:
 * `<home>/briefs/<YYYY-MM-DD>.json` (wave 2, #3).
 *
 * The date is validated as a real calendar date before it becomes a file
 * name. Writes are atomic (unique temp name + rename). A file that does not
 * parse is ignored (and logged), never trusted. Only the newest KEEP_DAYS
 * files are kept, so mail text does not pile up in the data home forever.
 */
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { BriefRecordSchema, type BriefRecord, type BriefSendResult } from "../../shared/types.js";
import { isIsoDate } from "../notes.js";
import { serverWrite } from "../builds/server-writes.js";

export const KEEP_DAYS = 30;

export class BriefStore {
  private readonly dir: string;
  private readonly log: (msg: string) => void;

  constructor(dir: string, log: (msg: string) => void = (m) => console.warn(m)) {
    this.dir = dir;
    this.log = log;
  }

  private file(date: string): string {
    if (!isIsoDate(date)) throw new Error("date must be YYYY-MM-DD");
    return path.join(this.dir, `${date}.json`);
  }

  /** Dates with a stored brief, newest first. */
  dates(): string[] {
    let names: string[];
    try {
      names = fs.readdirSync(this.dir);
    } catch {
      return [];
    }
    return names
      .filter((n) => /^\d{4}-\d{2}-\d{2}\.json$/.test(n) && isIsoDate(n.slice(0, 10)))
      .map((n) => n.slice(0, 10))
      .sort()
      .reverse();
  }

  get(date: string): BriefRecord | undefined {
    let raw: string;
    try {
      raw = fs.readFileSync(this.file(date), "utf8");
    } catch {
      return undefined;
    }
    try {
      return BriefRecordSchema.parse(JSON.parse(raw));
    } catch (err) {
      this.log(`[brief] ignoring unreadable brief ${date}.json: ${(err as Error).message}`);
      return undefined;
    }
  }

  latest(): BriefRecord | undefined {
    for (const d of this.dates()) {
      const r = this.get(d);
      if (r) return r;
    }
    return undefined;
  }

  put(record: BriefRecord): BriefRecord {
    const parsed = BriefRecordSchema.parse(record);
    const target = this.file(parsed.date);
    // briefs/ is a guarded data-home path (review MINOR 7: it feeds send
    // cards). The whole write — mkdir, temp file, rename, prune — happens
    // inside ONE recorded server write, so a build running meanwhile does
    // not trip on it, while any other change to the folder still does.
    serverWrite(this.dir, () => {
      fs.mkdirSync(this.dir, { recursive: true, mode: 0o700 });
      const tmp = `${target}.${process.pid}.${crypto.randomBytes(6).toString("hex")}.tmp`;
      // 0600: a brief holds other people's mail.
      fs.writeFileSync(tmp, JSON.stringify(parsed, null, 2) + "\n", { encoding: "utf8", mode: 0o600 });
      fs.renameSync(tmp, target);
      this.prune();
    });
    return parsed;
  }

  /** Record a send result on one item (a human approved it). */
  markSent(date: string, itemId: string, sent: BriefSendResult): BriefRecord | undefined {
    const r = this.get(date);
    if (!r) return undefined;
    const item = r.items.find((i) => i.id === itemId);
    if (!item) return undefined;
    item.sent = sent;
    return this.put(r);
  }

  private prune(): void {
    for (const d of this.dates().slice(KEEP_DAYS)) {
      try {
        fs.rmSync(path.join(this.dir, `${d}.json`), { force: true });
      } catch {
        /* best effort */
      }
    }
  }
}
