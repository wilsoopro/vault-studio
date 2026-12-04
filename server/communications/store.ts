/**
 * server/communications/store.ts — guarded JSON lists under the app home
 * (sources, rules, dry-run previews, local drafts): regular single-link file
 * only (no symlink, no hard link), size capped, 0600, written atomically
 * through serverWrite. Only a MISSING file is empty. A corrupt or unsafe file
 * throws StoreCorruptError and is never overwritten (fail closed): the user
 * fixes or moves it by hand.
 */
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { serverWrite } from "../builds/server-writes.js";

const MAX_BYTES = 8 * 1024 * 1024;

/** The file exists but cannot be trusted. Its bytes are left untouched. */
export class StoreCorruptError extends Error {
  constructor(readonly file: string, why: string) {
    super(`${path.basename(file)} is unreadable (${why}); it was left as it is. Fix or move it, then try again`);
    this.name = "StoreCorruptError";
  }
}

export class JsonListStore<T extends { id: string }> {
  constructor(
    private readonly file: string,
    private readonly key: string,
    private readonly max: number,
    private readonly valid: (v: unknown) => v is T,
  ) {}

  /** Missing file: []. Anything else wrong (symlink, hardlink, too big, bad JSON, bad entry): StoreCorruptError. */
  all(): T[] {
    let st: fs.Stats;
    try {
      st = fs.lstatSync(this.file);
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code === "ENOENT") return [];
      throw new StoreCorruptError(this.file, (err as Error).message);
    }
    if (!st.isFile()) throw new StoreCorruptError(this.file, "not a regular file");
    if (st.nlink > 1) throw new StoreCorruptError(this.file, "has more than one hard link");
    if (st.size > MAX_BYTES) throw new StoreCorruptError(this.file, "too large");
    let parsed: Record<string, unknown>;
    try {
      parsed = JSON.parse(fs.readFileSync(this.file, "utf8")) as Record<string, unknown>;
    } catch {
      throw new StoreCorruptError(this.file, "not valid JSON");
    }
    const list = parsed?.[this.key];
    if (!Array.isArray(list)) throw new StoreCorruptError(this.file, `no "${this.key}" list`);
    if (!list.every(this.valid)) throw new StoreCorruptError(this.file, "an entry is invalid");
    return list as T[];
  }

  get(id: string): T | undefined {
    return this.all().find((x) => x.id === id);
  }

  /** Replace the whole list (the caller has validated it). Fails closed: a corrupt existing file is never overwritten. */
  replace(list: T[]): void {
    this.all();
    this.write(list.slice(0, this.max));
  }

  put(v: T): void {
    this.write([v, ...this.all().filter((x) => x.id !== v.id)].slice(0, this.max));
  }

  remove(id: string): boolean {
    const all = this.all();
    const next = all.filter((x) => x.id !== id);
    if (next.length === all.length) return false;
    this.write(next);
    return true;
  }

  private write(list: T[]): void {
    try {
      const st = fs.lstatSync(this.file);
      if (!st.isFile() || st.nlink > 1) throw new StoreCorruptError(this.file, "not a regular single-link file");
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code !== "ENOENT") throw err;
    }
    fs.mkdirSync(path.dirname(this.file), { recursive: true });
    const tmp = `${this.file}.${process.pid}.${crypto.randomBytes(4).toString("hex")}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify({ [this.key]: list }), { mode: 0o600 });
    try {
      serverWrite(this.file, () => fs.renameSync(tmp, this.file), { fromFile: tmp });
    } finally {
      fs.rmSync(tmp, { force: true });
    }
  }
}

/** Read a hand-edited file (never written by the server): regular file, <= 64 KB, else undefined. */
export function readSmallFile(file: string): string | undefined {
  try {
    const st = fs.lstatSync(file);
    if (!st.isFile() || st.size > 64 * 1024) return undefined;
    return fs.readFileSync(file, "utf8");
  } catch {
    return undefined;
  }
}
