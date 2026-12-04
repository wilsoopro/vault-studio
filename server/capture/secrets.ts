/**
 * server/capture/secrets.ts — the per-install CAPTURE SECRET (wave 3, #10a).
 *
 * The capture ingest cannot use the UI token: the sensor runs inside
 * Tampermonkey on other sites, and the UI token there would be a full-control
 * credential for the whole app. So every sensor install gets its OWN random
 * secret that can POST events to /api/capture/events and GET the read-only
 * recording policy from /api/capture/policy. It cannot manage recording rules.
 *
 * Security decisions:
 *  - The secret is generated with 32 random bytes and returned exactly once
 *    (baked into the served userscript, or shown by POST /api/capture/installs).
 *  - Only a salted HMAC-SHA256 (`salt:digest`, same scheme as webhook secrets)
 *    is stored, in a 0600 file; the clear secret is never written or logged.
 *  - verify() computes the digest against EVERY stored install and compares
 *    with crypto.timingSafeEqual (server/automations/webhook.ts verifySecret),
 *    so neither the comparison nor the loop exits early on a match.
 *  - At most MAX_INSTALLS live at once; minting past the cap drops the oldest,
 *    so a forgotten install does not stay valid forever. "Revoke all" clears
 *    the file, after which every issued secret is dead.
 */
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { generateSecret, hashSecret, verifySecret } from "../automations/webhook.js";

export const MAX_INSTALLS = 20;
/** lastUsedAt is written at most this often per install (an ingest burst is not a write burst). */
const TOUCH_EVERY_MS = 60_000;

interface InstallRecord {
  id: string;
  hash: string;
  createdAt: number;
  lastUsedAt: number | null;
}

export class CaptureInstalls {
  constructor(
    private readonly file: string,
    private readonly now: () => number = () => Date.now(),
    private readonly log: (msg: string) => void = (m) => console.warn(m),
  ) {}

  private read(): InstallRecord[] {
    let raw: string;
    try {
      raw = fs.readFileSync(this.file, "utf8");
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code === "ENOENT") return [];
      throw err;
    }
    try {
      const parsed: unknown = JSON.parse(raw);
      if (!Array.isArray(parsed)) throw new Error("not a list");
      return parsed.filter(
        (r): r is InstallRecord =>
          typeof r === "object" && r !== null && typeof (r as InstallRecord).id === "string" && typeof (r as InstallRecord).hash === "string" && typeof (r as InstallRecord).createdAt === "number",
      );
    } catch (err) {
      // A corrupt file can only mean "no valid installs": fail closed (every
      // secret stops working) and keep the file aside for the user to inspect.
      const aside = `${this.file}.corrupt-${this.now()}`;
      try {
        fs.renameSync(this.file, aside);
      } catch {
        /* nothing to keep */
      }
      this.log(`[capture] ${path.basename(this.file)} could not be read (${(err as Error).message}); every capture install must be re-installed.`);
      return [];
    }
  }

  private write(records: InstallRecord[]): void {
    fs.mkdirSync(path.dirname(this.file), { recursive: true, mode: 0o700 });
    const tmp = `${this.file}.${process.pid}.${crypto.randomBytes(6).toString("hex")}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(records, null, 2) + "\n", { mode: 0o600 });
    fs.renameSync(tmp, this.file);
    // Re-assert the mode in case an older file had a looser one.
    fs.chmodSync(this.file, 0o600);
  }

  /** Create an install. The clear secret is returned here and nowhere else. */
  mint(): { id: string; secret: string } {
    const secret = generateSecret();
    const id = `ci_${crypto.randomBytes(6).toString("hex")}`;
    const records = this.read();
    records.push({ id, hash: hashSecret(secret), createdAt: this.now(), lastUsedAt: null });
    // Oldest first; keep only the newest MAX_INSTALLS.
    records.sort((a, b) => a.createdAt - b.createdAt);
    this.write(records.slice(-MAX_INSTALLS));
    return { id, secret };
  }

  /**
   * The install id a presented secret belongs to, or undefined. Every stored
   * hash is checked (no early exit), each with a constant-time compare.
   */
  verify(presented: string): string | undefined {
    if (!presented || presented.length > 200) return undefined;
    const records = this.read();
    let match: InstallRecord | undefined;
    for (const r of records) {
      if (verifySecret(presented, r.hash) && !match) match = r;
    }
    if (!match) return undefined;
    const now = this.now();
    if (match.lastUsedAt === null || now - match.lastUsedAt > TOUCH_EVERY_MS) {
      match.lastUsedAt = now;
      try {
        this.write(records);
      } catch {
        /* the "last used" stamp is informational; never fail an ingest over it */
      }
    }
    return match.id;
  }

  /** Public view: ids and times only, never a hash. */
  list(): { id: string; createdAt: number; lastUsedAt: number | null }[] {
    return this.read().map(({ id, createdAt, lastUsedAt }) => ({ id, createdAt, lastUsedAt: lastUsedAt ?? null }));
  }

  /** Revoke every install; returns how many there were. */
  revokeAll(): number {
    const n = this.read().length;
    this.write([]);
    return n;
  }

  /** Review m6: revoke one install. False when the id is unknown. */
  revoke(id: string): boolean {
    const records = this.read();
    const kept = records.filter((r) => r.id !== id);
    if (kept.length === records.length) return false;
    this.write(kept);
    return true;
  }

  /**
   * Review m6: give an EXISTING install a new secret (the same browser
   * downloading the sensor again). The old secret stops working at once;
   * the install keeps its id and place, so re-downloads never push another
   * browser's install out of the cap. Undefined when the id is unknown.
   */
  rotate(id: string): { id: string; secret: string } | undefined {
    const records = this.read();
    const r = records.find((x) => x.id === id);
    if (!r) return undefined;
    const secret = generateSecret();
    r.hash = hashSecret(secret);
    r.lastUsedAt = null;
    this.write(records);
    return { id, secret };
  }
}
