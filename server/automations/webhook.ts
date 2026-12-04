/**
 * server/automations/webhook.ts — webhook secret handling, rate limiting and
 * prompt-body templating.
 *
 * A webhook's secret is shown to the operator exactly once at creation; only a
 * salted SHA-256 hash is stored. A trigger presents the secret as a bearer
 * token, which is verified in constant time (the digest compare) so a timing
 * side-channel cannot reveal the stored hash.
 */
import crypto from "node:crypto";

/**
 * Max webhook JSON body size (bytes). Enforced on the raw request by the webhook
 * route's own body parser (413 above it) and, as a second guard, applied as a
 * per-value truncation when the body is templated into the prompt.
 */
export const WEBHOOK_BODY_CAP_BYTES = 64 * 1024;

/** Generate a fresh, URL-safe one-time secret (shown once, never stored raw). */
export function generateSecret(): string {
  return crypto.randomBytes(32).toString("base64url");
}

/**
 * Hash a secret with a random salt, returning a self-describing `salt:digest`
 * string. A per-secret salt means two webhooks with the same secret still get
 * distinct hashes, and the stored value alone cannot be reversed.
 */
export function hashSecret(secret: string): string {
  const salt = crypto.randomBytes(16).toString("hex");
  const digest = crypto.createHmac("sha256", salt).update(secret).digest("hex");
  return `${salt}:${digest}`;
}

/**
 * Verify a presented secret against a stored `salt:digest`. The HMAC is
 * recomputed with the stored salt and compared with crypto.timingSafeEqual, so
 * the comparison time does not depend on how many leading characters matched.
 */
export function verifySecret(presented: string, stored: string): boolean {
  const sep = stored.indexOf(":");
  if (sep < 0) return false;
  const salt = stored.slice(0, sep);
  const expectedHex = stored.slice(sep + 1);
  const actualHex = crypto.createHmac("sha256", salt).update(presented).digest("hex");
  const a = Buffer.from(actualHex, "hex");
  const b = Buffer.from(expectedHex, "hex");
  // Unequal lengths can't be compared by timingSafeEqual; treat as a mismatch.
  if (a.length !== b.length || a.length === 0) return false;
  return crypto.timingSafeEqual(a, b);
}

/**
 * A rolling-window-per-minute rate limiter, one counter per key (webhook id). A
 * list of recent hit timestamps is pruned to the last 60s on each check, so the
 * limit is "at most N triggers in any trailing 60-second window".
 */
export class RateLimiter {
  private hits = new Map<string, number[]>();
  private windowMs: number;

  constructor(windowMs = 60_000) {
    this.windowMs = windowMs;
  }

  /** Record an attempt for `key`; return true if it is within `limit`/window. */
  tryAcquire(key: string, limit: number, now: number = Date.now()): boolean {
    const cutoff = now - this.windowMs;
    const recent = (this.hits.get(key) ?? []).filter((t) => t > cutoff);
    if (recent.length >= limit) {
      // Keep the pruned list so repeated over-limit calls stay O(limit).
      this.hits.set(key, recent);
      return false;
    }
    recent.push(now);
    this.hits.set(key, recent);
    return true;
  }

  /**
   * Wave 3 review (m5): whether `key` is ALREADY at `limit` in the window,
   * without recording an attempt. Lets a caller refuse before doing costly
   * work (an HMAC per stored secret) and record only actual failures.
   */
  isLimited(key: string, limit: number, now: number = Date.now()): boolean {
    const cutoff = now - this.windowMs;
    const recent = (this.hits.get(key) ?? []).filter((t) => t > cutoff);
    this.hits.set(key, recent);
    return recent.length >= limit;
  }

  /** Forget a webhook's counter (on delete) so the map does not grow unbounded. */
  forget(key: string): void {
    this.hits.delete(key);
  }
}

/** Resolve a dotted path (e.g. "a.b.0") against a parsed JSON value. */
function lookupPath(root: unknown, dotted: string): unknown {
  let cur: unknown = root;
  for (const seg of dotted.split(".")) {
    if (cur === null || cur === undefined) return undefined;
    if (typeof cur !== "object") return undefined;
    cur = (cur as Record<string, unknown>)[seg];
  }
  return cur;
}

/** Stringify a looked-up value for insertion into the prompt. */
function renderValue(v: unknown): string {
  if (v === undefined) return "";
  if (typeof v === "string") return v;
  return JSON.stringify(v);
}

/**
 * Substitute {{body}} and {{body.field.path}} placeholders in a prompt with the
 * webhook's JSON body. The whole-body dump ({{body}}) and any individual field
 * value are each truncated to WEBHOOK_BODY_CAP_BYTES so a large payload cannot
 * blow up the prompt. Unknown fields render as an empty string. The body is
 * passed as the ALREADY-parsed object: the raw request size is capped separately
 * by the webhook route's own `express.json({ limit: WEBHOOK_BODY_CAP_BYTES })`
 * (server/automations/api.ts → registerWebhookRoute), which is mounted ahead of
 * the app-wide parser and answers 413 for a larger body. The per-value
 * truncation here is a second guard on the rendered prompt.
 */
export function renderPromptTemplate(prompt: string, body: unknown): string {
  const cap = (s: string): string =>
    s.length > WEBHOOK_BODY_CAP_BYTES ? s.slice(0, WEBHOOK_BODY_CAP_BYTES) + "…[truncated]" : s;
  return prompt.replace(/\{\{\s*body(?:\.([\w.]+))?\s*\}\}/g, (_match, path?: string) => {
    if (!path) return cap(renderValue(body));
    return cap(renderValue(lookupPath(body, path)));
  });
}
