/**
 * server/pairing.ts — one-time phone pairing codes (qr-pair).
 *
 * A signed-in PC asks POST /api/pair for a code and shows it as a QR; the
 * phone opens GET /pair?code=… and is given the normal auth cookie. The code is
 * a stand-in for the master token that is safe to put on a screen:
 *
 * - 128 bits from crypto.randomBytes, base64url (22 chars) — unguessable, and
 *   GET /pair failures are rate-limited on top (createFailureLimiter).
 * - Single use and short-lived (PAIR_TTL_MS): a photographed or shoulder-surfed
 *   QR is worthless after one scan or two minutes.
 * - At most PAIR_MAX_LIVE live codes; issuing one more evicts the oldest, so a
 *   stuck "New code" button cannot grow memory.
 * - Memory only. Nothing here is written to disk or logged, and the store keeps
 *   only a SHA-256 DIGEST of each code, never the code itself — so a heap dump
 *   or an accidental `console.log(store)` does not hand out a live code.
 * - Lookup is constant-time with respect to the presented value: it is hashed
 *   to a fixed 32 bytes and compared with timingSafeEqual against EVERY live
 *   digest without an early exit, so neither the length nor the position of a
 *   match leaks through timing.
 *
 * A restart drops every code (by design: a code never outlives the process
 * that issued it).
 */
import crypto from "node:crypto";

/** How long a pairing code lives (ms). */
export const PAIR_TTL_MS = 120_000;
/** The most pairing codes that may be live at once. */
export const PAIR_MAX_LIVE = 5;
/** Random bytes per code (128 bits). */
const CODE_BYTES = 16;

export interface PairingStoreOptions {
  /** Clock (ms). Injected by tests. */
  now?: () => number;
  /** Random source. Injected by tests; defaults to crypto.randomBytes. */
  randomBytes?: (n: number) => Buffer;
  /** Equal-length buffer comparator. Injected by tests; defaults to crypto.timingSafeEqual. */
  compare?: (a: Buffer, b: Buffer) => boolean;
  ttlMs?: number;
  maxLive?: number;
}

export interface PairingStore {
  /** Mint a new code. The caller hands it to the browser and must not log it. */
  issue(): { code: string; expiresAt: number };
  /** True (and the code is used up) when `presented` is a live code; false otherwise. */
  consume(presented: string): boolean;
  /** Live (unexpired) codes. */
  liveCount(): number;
}

/** Fixed-length digest of any presented string, so every comparison is 32 bytes. */
function digest(s: string): Buffer {
  return crypto.createHash("sha256").update(s, "utf8").digest();
}

export function createPairingStore(opts: PairingStoreOptions = {}): PairingStore {
  const now = opts.now ?? Date.now;
  const randomBytes = opts.randomBytes ?? ((n: number) => crypto.randomBytes(n));
  const compare = opts.compare ?? ((a: Buffer, b: Buffer) => crypto.timingSafeEqual(a, b));
  const ttlMs = opts.ttlMs ?? PAIR_TTL_MS;
  const maxLive = opts.maxLive ?? PAIR_MAX_LIVE;
  // Insertion-ordered, oldest first. Digests only — see the file header.
  let live: { digest: Buffer; expiresAt: number }[] = [];

  /** Drop expired entries. A code is valid while now < expiresAt. */
  const prune = (): void => {
    const t = now();
    live = live.filter((e) => t < e.expiresAt);
  };

  return {
    issue() {
      prune();
      const code = randomBytes(CODE_BYTES).toString("base64url");
      const expiresAt = now() + ttlMs;
      // Cap: evict the oldest so the newest code always works.
      while (live.length >= maxLive) live.shift();
      live.push({ digest: digest(code), expiresAt });
      return { code, expiresAt };
    },
    consume(presented) {
      prune();
      const d = digest(presented);
      // Constant-time: compare against every live digest, no early exit.
      let hit = -1;
      for (let i = 0; i < live.length; i++) {
        if (compare(d, live[i]!.digest) && hit === -1) hit = i;
      }
      if (hit === -1) return false;
      // Single use: the matched code is gone before the caller sets a cookie.
      live.splice(hit, 1);
      return true;
    },
    liveCount() {
      prune();
      return live.length;
    },
  };
}

export interface FailureLimiterOptions {
  /** Failures allowed per window before the key is blocked (default 10). */
  max?: number;
  /** Window length in ms (default 60 s). */
  windowMs?: number;
  /** Most keys tracked at once (default 1000), so a flood of addresses cannot grow memory. */
  maxKeys?: number;
  now?: () => number;
}

export interface FailureLimiter {
  /** True while `key` has used up its failures for the current window. */
  blocked(key: string): boolean;
  recordFailure(key: string): void;
  /** Keys currently tracked. */
  size(): number;
}

/**
 * A fixed-window failure counter for GET /pair (default 10 failures per
 * minute per client address). Only FAILURES count, so a phone that scans a
 * good code is never slowed down. A blocked request is refused before the code
 * is looked at, so it can neither succeed nor burn a live code.
 *
 * Behind a local tunnel every phone shares the tunnel's loopback address, so
 * the limit is in effect global there — the conservative direction.
 * X-Forwarded-For is deliberately NOT trusted (the app sets no `trust proxy`):
 * it is client-supplied and would let a caller pick a fresh key per request.
 */
export function createFailureLimiter(opts: FailureLimiterOptions = {}): FailureLimiter {
  const max = opts.max ?? 10;
  const windowMs = opts.windowMs ?? 60_000;
  const maxKeys = opts.maxKeys ?? 1000;
  const now = opts.now ?? Date.now;
  const windows = new Map<string, { start: number; count: number }>();

  const current = (key: string): { start: number; count: number } | undefined => {
    const w = windows.get(key);
    if (w && now() - w.start >= windowMs) {
      windows.delete(key);
      return undefined;
    }
    return w;
  };

  return {
    blocked(key) {
      return (current(key)?.count ?? 0) >= max;
    },
    recordFailure(key) {
      const w = current(key);
      if (w) {
        w.count++;
        return;
      }
      if (windows.size >= maxKeys) {
        // Forget expired windows first, then the oldest tracked key.
        const t = now();
        for (const [k, v] of windows) if (t - v.start >= windowMs) windows.delete(k);
        while (windows.size >= maxKeys) {
          const oldest = windows.keys().next().value;
          if (oldest === undefined) break;
          windows.delete(oldest);
        }
      }
      windows.set(key, { start: now(), count: 1 });
    },
    size() {
      return windows.size;
    },
  };
}
