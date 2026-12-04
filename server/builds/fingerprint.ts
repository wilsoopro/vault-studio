/**
 * server/builds/fingerprint.ts — a content fingerprint for one path, shared by
 * the build tamper guard (guard.ts) and the server-write log (server-writes.ts).
 *
 * Moved out of guard.ts unchanged in review round 2 so both modules can use it
 * without importing each other.
 */
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";

/** Bounded walk so a huge or looping tree cannot stall a build. */
const MAX_DIR_ENTRIES = 2000;

/** A fingerprint of one path: file content hash, symlink target, or a dir's recursive listing. */
export function fingerprintPath(p: string, budget = { left: MAX_DIR_ENTRIES }): string {
  let st: fs.Stats;
  try {
    st = fs.lstatSync(p);
  } catch {
    return "absent";
  }
  if (st.isSymbolicLink()) {
    try {
      return `link:${fs.readlinkSync(p)}`;
    } catch {
      return "link:?";
    }
  }
  if (st.isDirectory()) {
    const parts: string[] = [];
    let names: string[] = [];
    try {
      names = fs.readdirSync(p).sort();
    } catch {
      return "dir:unreadable";
    }
    for (const n of names) {
      if (budget.left-- <= 0) {
        parts.push("…truncated");
        break;
      }
      parts.push(`${n}=${fingerprintPath(path.join(p, n), budget)}`);
    }
    return `dir(${st.mode & 0o777}):${crypto.createHash("sha256").update(parts.join("\n")).digest("hex")}`;
  }
  if (!st.isFile()) return `other:${st.mode}`;
  try {
    const h = crypto.createHash("sha256").update(fs.readFileSync(p)).digest("hex");
    // The exec bit matters for hooks; content alone would miss a chmod +x.
    return `file(${st.mode & 0o777}):${h}`;
  } catch {
    return "file:unreadable";
  }
}
