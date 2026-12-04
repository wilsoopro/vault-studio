/**
 * server/devices.ts — paired devices (S5, gap 3).
 *
 * A phone that spends a pairing code (GET /pair) no longer receives the
 * master token. It gets its OWN random 256-bit device token, and this store
 * keeps one record per device in <home>/devices.json:
 *
 *   { id, name, userAgent, createdAt, lastSeen, digest }
 *
 * - `digest` is HMAC-SHA256(key = master token, device token), hex. The device
 *   token itself is never stored, logged or returned after issue(). Keying by
 *   the master token means rotating `token` (edit + restart) revokes every
 *   paired device at once: the file also holds `keyCheck`, an HMAC of a fixed
 *   label, and a file whose keyCheck does not match the master in force is
 *   discarded on load.
 * - match() hashes the presented value to the same 32 bytes and compares it
 *   with timingSafeEqual against EVERY record with no early exit, so neither
 *   the length nor the position of a match leaks through timing.
 * - revoke() removes the record and rewrites the file before it returns, so
 *   the device's next request is a 401.
 * - lastSeen is updated on use, written at most once per LAST_SEEN_WRITE_MS
 *   per device (a busy phone does not rewrite the file on every request).
 * - The file is 0600 and replaced atomically. An unreadable or malformed file
 *   is treated as "no devices" (fail closed: phones pair again), never as an
 *   error that stops the server.
 * - At most MAX_DEVICES records; pairing one more drops the least recently
 *   seen.
 */
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { z } from "zod/v3";
import { writeFileAtomic } from "./fs-guard.js";

/** Most paired devices kept; one more evicts the least recently seen. */
export const MAX_DEVICES = 50;
/** lastSeen is persisted at most this often per device (ms). */
export const LAST_SEEN_WRITE_MS = 60_000;
/** Longest user agent kept (characters). */
const UA_MAX = 200;
const KEY_CHECK_LABEL = "vault-studio devices v1";

const DeviceRecordSchema = z.object({
  id: z.string().regex(/^[0-9a-f]{16}$/),
  name: z.string().max(60),
  userAgent: z.string().max(UA_MAX),
  createdAt: z.number().int().nonnegative(),
  lastSeen: z.number().int().nonnegative(),
  digest: z.string().regex(/^[0-9a-f]{64}$/),
});
type DeviceRecord = z.infer<typeof DeviceRecordSchema>;
const DevicesFileSchema = z.object({
  version: z.literal(1),
  keyCheck: z.string(),
  devices: z.array(DeviceRecordSchema).max(MAX_DEVICES),
});

/** What the API returns for a device: everything but the digest. */
export type DeviceView = Omit<DeviceRecord, "digest">;

export interface DeviceStore {
  /** Pair a new device; returns its id and its own token (set it as the cookie, never log it). */
  issue(info: { userAgent?: string | undefined }): { id: string; token: string };
  /** The id of the device whose token `presented` is (and records the use), or undefined. */
  match(presented: string): string | undefined;
  list(): DeviceView[];
  /**
   * Remove a device; true when it existed. Its token is refused from the next request on.
   * Fix2 (review W1 NIT 1): when devices.json cannot be rewritten the device stays revoked
   * in memory and DeviceSaveError is thrown, so the caller can say "revoked until restart".
   */
  revoke(id: string): boolean;
}

/** Fix2 (review W1 NIT 1): revoke() removed the device in memory but could not rewrite devices.json. */
export class DeviceSaveError extends Error {
  constructor() {
    super("the device is signed out until the server restarts, but devices.json could not be saved: fix the data home's permissions and revoke it again");
    this.name = "DeviceSaveError";
  }
}

export interface DeviceStoreOptions {
  file: string;
  /** The master token: the HMAC key for every digest. */
  masterToken: string;
  now?: () => number;
  randomBytes?: (n: number) => Buffer;
  log?: (msg: string) => void;
}

/** A short, human label for a user agent ("iPhone", "Android phone", ...). */
export function deviceNameOf(userAgent: string): string {
  if (/iPhone/i.test(userAgent)) return "iPhone";
  if (/iPad/i.test(userAgent)) return "iPad";
  if (/Android/i.test(userAgent)) return /Mobile/i.test(userAgent) ? "Android phone" : "Android tablet";
  if (/Macintosh|Mac OS X/i.test(userAgent)) return "Mac";
  if (/Windows/i.test(userAgent)) return "Windows PC";
  if (/Linux/i.test(userAgent)) return "Linux PC";
  return "Browser";
}

export function createDeviceStore(opts: DeviceStoreOptions): DeviceStore {
  const now = opts.now ?? Date.now;
  const randomBytes = opts.randomBytes ?? ((n: number) => crypto.randomBytes(n));
  const log = opts.log ?? ((m: string) => console.warn(m));
  const hmac = (s: string): Buffer => crypto.createHmac("sha256", opts.masterToken).update(s, "utf8").digest();
  const keyCheck = hmac(KEY_CHECK_LABEL).toString("hex");
  /** Last time each device's lastSeen was written (memory only). */
  const written = new Map<string, number>();

  const load = (): DeviceRecord[] => {
    let raw: string;
    try {
      raw = fs.readFileSync(opts.file, "utf8");
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code !== "ENOENT") log(`[vault-studio] devices.json unreadable; treating as no paired devices`);
      return [];
    }
    let parsed: z.infer<typeof DevicesFileSchema>;
    try {
      parsed = DevicesFileSchema.parse(JSON.parse(raw));
    } catch {
      log(`[vault-studio] devices.json is not valid; treating as no paired devices`);
      return [];
    }
    if (parsed.keyCheck !== keyCheck) {
      log(`[vault-studio] the access token changed since devices were paired; every paired device must pair again`);
      return [];
    }
    return parsed.devices;
  };
  let devices = load();

  const save = (): void => {
    const body = JSON.stringify({ version: 1, keyCheck, devices }, null, 2) + "\n";
    fs.mkdirSync(path.dirname(opts.file), { recursive: true });
    writeFileAtomic(path.dirname(opts.file), path.basename(opts.file), body, 0o600);
  };

  const view = (d: DeviceRecord): DeviceView => ({ id: d.id, name: d.name, userAgent: d.userAgent, createdAt: d.createdAt, lastSeen: d.lastSeen });

  return {
    issue(info) {
      // Control characters never reach the file or the Settings list.
      const userAgent = (info.userAgent ?? "").replace(/[\u0000-\u001f\u007f]/g, "").slice(0, UA_MAX);
      const token = randomBytes(32).toString("hex");
      const t = now();
      const id = randomBytes(8).toString("hex");
      let next = devices;
      while (next.length >= MAX_DEVICES) {
        const oldest = next.reduce((a, b) => (b.lastSeen < a.lastSeen ? b : a));
        next = next.filter((d) => d !== oldest);
      }
      const rec: DeviceRecord = { id, name: deviceNameOf(userAgent), userAgent, createdAt: t, lastSeen: t, digest: hmac(token).toString("hex") };
      const kept = devices;
      devices = [...next, rec];
      try {
        save();
      } catch (err) {
        // Not persisted = not paired: the caller sets no cookie.
        devices = kept;
        throw err;
      }
      written.set(id, t);
      return { id, token };
    },
    match(presented) {
      if (devices.length === 0) return undefined;
      const d = hmac(presented);
      // Constant-time: compare against every record, no early exit.
      let hit: DeviceRecord | undefined;
      for (const rec of devices) {
        if (crypto.timingSafeEqual(d, Buffer.from(rec.digest, "hex")) && hit === undefined) hit = rec;
      }
      if (!hit) return undefined;
      const t = now();
      hit.lastSeen = t;
      if (t - (written.get(hit.id) ?? 0) >= LAST_SEEN_WRITE_MS) {
        written.set(hit.id, t);
        try {
          save();
        } catch {
          log(`[vault-studio] could not record a paired device's last use`);
        }
      }
      return hit.id;
    },
    list() {
      return devices.map(view).sort((a, b) => b.lastSeen - a.lastSeen);
    },
    revoke(id) {
      const before = devices.length;
      devices = devices.filter((d) => d.id !== id);
      if (devices.length === before) return false;
      written.delete(id);
      try {
        save();
      } catch {
        log(`[vault-studio] a revoked device could not be saved to devices.json (revoked until restart)`);
        throw new DeviceSaveError();
      }
      return true;
    },
  };
}
