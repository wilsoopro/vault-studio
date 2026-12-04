/**
 * server/builds/server-writes.ts — review round 2: tell the SERVER's own writes
 * to guarded learning files apart from a build's.
 *
 * The build tamper guard (guard.ts) fails a build when a guarded data-home
 * file changes while it runs. lessons.json, skills/ and the skills manifest
 * are guarded, but the server itself writes them during normal use — a chat
 * turn that applies a lesson rewrites lessons.json, a session end can add a
 * lesson, Accept/Remove change skills/ and the manifest. Those must not fail a
 * self-build that happens to be running.
 *
 * Every such server write goes through `serverWrite(path, fn, result)`, which
 * records the path's fingerprint just BEFORE the write and the fingerprint of
 * what the server is writing (the temp file it renames or links into place,
 * or "absent" for a delete — review round 3: never re-read from disk after,
 * so a build writing the file in that gap is not credited to the server). The guard then
 * accepts a changed path only when there is an unbroken CHAIN of server writes
 * from the fingerprint it saw at build start to the fingerprint it sees now.
 * A write by anyone else breaks the chain (the next server write's "before"
 * no longer matches), so a build-made change still trips the guard even if
 * the server writes the same file again afterwards. Only writes recorded after
 * the guard's snapshot count (sequence numbers), so replaying an older
 * server-written version is not accepted either.
 *
 * The last few writes per path keep their bytes, so a quarantine can restore
 * the newest server-written content rather than the pre-build one.
 */
import fs from "node:fs";
import path from "node:path";
import { fingerprintPath } from "./fingerprint.js";

/** One recorded server write. */
interface ServerWrite {
  seq: number;
  before: string;
  after: string;
  /** The bytes written (null = the path is now absent); only kept for recent writes. */
  bytes?: Buffer | null;
}

/** Writes kept per path (fingerprints only); a long build with more falls back to a trip. */
const MAX_WRITES_PER_PATH = 512;
/** How many of the newest writes per path keep their bytes. */
const MAX_WRITES_WITH_BYTES = 4;
/** Files larger than this are not kept in memory (restore falls back to the snapshot). */
const MAX_KEPT_BYTES = 2 * 1024 * 1024;

const writes = new Map<string, ServerWrite[]>();
let seq = 0;

/** The current sequence number; a guard snapshot stores it. */
export function serverWriteSeq(): number {
  return seq;
}

function readKept(p: string): Buffer | null | undefined {
  try {
    const st = fs.lstatSync(p);
    if (!st.isFile() || st.size > MAX_KEPT_BYTES) return undefined;
    return fs.readFileSync(p);
  } catch (err) {
    return (err as NodeJS.ErrnoException).code === "ENOENT" ? null : undefined;
  }
}

/**
 * What the server's write leaves at the path (review round 3), known BEFORE
 * the write runs so nothing written to the path afterwards can be mistaken for
 * the server's:
 *  - `fromFile`: the temp file about to be renamed or linked into place — its
 *    fingerprint and bytes are what the target will hold;
 *  - `absent`: the write removes the path.
 * Omitted only for a write whose result cannot be precomputed (creating a
 * directory); then the path is re-read after `fn`, as before.
 */
export type ServerWriteResult = { fromFile: string } | { absent: true };

/**
 * Run `fn` (a write, rename, link or delete of `p` made by the server) and
 * record it. Returns `fn`'s result. With `result`, the recorded "after" is
 * computed from what the server is writing, not re-read from disk, so a build
 * writing the same file in the gap is still caught. If `fn` throws, nothing
 * is recorded for a precomputed result (the write did not happen as planned,
 * so any change at the path is not vouched for).
 */
export function serverWrite<T>(p: string, fn: () => T, result?: ServerWriteResult): T {
  const key = path.resolve(p);
  const before = fingerprintPath(key);
  if (result) {
    const after = "absent" in result ? "absent" : fingerprintPath(result.fromFile);
    const bytes = "absent" in result ? null : readKept(result.fromFile);
    const out = fn();
    record(key, before, after, bytes);
    return out;
  }
  try {
    return fn();
  } finally {
    record(key, before, fingerprintPath(key), readKept(key));
  }
}

function record(key: string, before: string, after: string, bytes: Buffer | null | undefined): void {
  if (after === before) return;
  const list = writes.get(key) ?? [];
  list.push({ seq: ++seq, before, after, ...(bytes !== undefined ? { bytes } : {}) });
  if (list.length > MAX_WRITES_PER_PATH) list.splice(0, list.length - MAX_WRITES_PER_PATH);
  for (let i = 0; i < list.length - MAX_WRITES_WITH_BYTES; i++) delete list[i]!.bytes;
  writes.set(key, list);
}

/** The result of following the server's writes on one path. */
export interface ServerChain {
  /** The fingerprint the chain ends at (== `from` when the server wrote nothing). */
  end: string;
  /** The bytes at the end of the chain, when known (null = absent). */
  bytes?: Buffer | null;
  /** Whether the chain reached at least one server write. */
  advanced: boolean;
}

/**
 * Follow the server's writes to `p` recorded after `sinceSeq`, starting from
 * fingerprint `from`. Each write is followed only when its "before" matches
 * where the chain is, so anything written in between by someone else stops it.
 */
export function serverChain(p: string, from: string, sinceSeq: number): ServerChain {
  let end = from;
  let bytes: Buffer | null | undefined;
  let advanced = false;
  for (const w of writes.get(path.resolve(p)) ?? []) {
    if (w.seq <= sinceSeq || w.before !== end) continue;
    end = w.after;
    bytes = w.bytes;
    advanced = true;
  }
  return { end, advanced, ...(bytes !== undefined ? { bytes } : {}) };
}
