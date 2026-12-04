/**
 * server/redact.ts — the ONE shared redactor for everything the learning system
 * persists (lessons, observations, exports) and anything it logs.
 *
 * The learning system records what the agent did and what the user corrected,
 * so its inputs routinely contain credentials (an `Authorization` header the
 * agent sent, an AWS key in a tool argument, the login token in a URL). None of
 * that must reach disk. Every module that stores learning data routes its free
 * text and structured payloads through here FIRST, so a new secret shape is
 * closed off for every caller in one place rather than per call site.
 *
 * What it removes:
 *  - AWS access-key ids (AKIA) and temporary key ids (ASIA);
 *  - provider tokens (fix round F1): sk-ant-, sk-, ghp_ / github_pat_, Slack
 *    xox?-, Google AIza / GOCSPX-, and a 40-char AWS secret key after its name;
 *  - `Authorization:` header values and `Bearer <token>` credentials;
 *  - 12-digit AWS account ids (as text or as a bare number);
 *  - long hex blobs (session tokens, the 64-hex login token, webhook secrets);
 *  - the value of any field whose NAME looks secret (secret, password, token,
 *    apiKey, authorization, sessionToken, secretHash, clientSecret, …);
 *  - any caller-supplied literal secret (the login token, a webhook secret),
 *    passed in `opts.secrets`.
 *
 * Learning-system design inspired by ECC (MIT, Affaan Mustafa); reimplemented
 * independently, no source copied. See the NOTICE file.
 */

/** The placeholder every removed secret is replaced with. */
export const REDACTED = "[redacted]";

/** Default size cap for a summarised value before it is truncated. */
const DEFAULT_MAX_LEN = 2000;

/** How deep redactValue will recurse before it stops descending. */
const MAX_DEPTH = 8;

export interface RedactOptions {
  /**
   * Extra EXACT-match secrets to scrub wherever they appear (the login token, a
   * webhook secret). Each is matched literally, not as a pattern. A FUNCTION is
   * read on every call (fix round F1, m1): the app passes its live secret list
   * so a key saved after boot is scrubbed too.
   */
  secrets?: SecretSource;
  /** Max length of a summarised string before truncation (summarizeForStorage). */
  maxLen?: number;
}

/** A literal-secret list, or a function returning the CURRENT list (read per call). */
export type SecretSource = readonly string[] | (() => readonly string[]);

/** The literal secrets a SecretSource holds right now. */
export function secretList(source: SecretSource | undefined): string[] {
  if (!source) return [];
  return [...(typeof source === "function" ? source() : source)];
}

/** A field NAME matching this always has its value removed, whatever it holds. */
const SECRET_KEY_RE =
  /(authorization|secret|password|passwd|token|api[_-]?key|credential|client[_-]?secret|session[_-]?token|private[_-]?key)/i;

/**
 * String PATTERNS that are secrets wherever they occur. Order matters: the
 * `Authorization`/`Bearer` rules run before the generic hex rule so the scheme
 * word survives ("Bearer [redacted]" rather than "[redacted] [redacted]").
 */
type ReplaceFn = (match: string, ...groups: (string | undefined)[]) => string;

/**
 * A secret-sounding word inside a field NAME (VS-M2), used by the free-text
 * `NAME=value` / `NAME: value` rule. Each word must END at a non-alphanumeric
 * boundary so ordinary words stay readable: "author" and "secretary" are not
 * secret names; "DB_PASSWORD", "X_AUTH", "GITHUB_TOKEN" and "Mail.Password"
 * are. Review round 1: plurals and run-together forms count too
 * ("CLIENT_SECRETS", "GITHUB_TOKENS", "SECRETKEY", "PASSPHRASE"); "max_tokens"
 * with a count stays readable because a short number is not a credential
 * (see `looksLikeCredential`). `Authorization` is excluded here on purpose:
 * its own rule below keeps the auth scheme word. Review round 2: `pin`,
 * `otp` and `passcode` count too, as whole name segments only (so "spin" or
 * "mapping" never do), and the word is captured so the value rule can treat
 * `token(s)` names (counts, parser messages) differently from secrets.
 */
const SECRET_NAME_WORD = String.raw`(?<word>pass(?:word|wd|phrase|code)s?|pwd|secret(?:[_-]?key)?s?|tokens?|api[_-]?keys?|access[_-]?keys?|private[_-]?keys?|credentials?|auth|(?<![A-Za-z0-9])(?:pin|otp)s?)(?![A-Za-z0-9])`;

/**
 * Values that follow a secret-sounding name but are plainly not credentials
 * (review round 1): status words in logs and docs ("auth: required",
 * "token: null"), and placeholders. Compared case-insensitively.
 */
const NON_CREDENTIAL_WORDS: ReadonlySet<string> = new Set([
  "required", "optional", "none", "null", "nil", "true", "false", "yes", "no", "on", "off",
  "undefined", "empty", "unset", "disabled", "enabled", "missing", "invalid", "unknown",
  "default", "hidden", "redacted", "string", "number", "boolean", "any", "n/a", "na",
]);

/**
 * Review round 3: a name segment that makes a `token(s)` name a secret name
 * ("secret_token", "auth_token", "SECRETTOKEN", "password_tokens"). Segments
 * are split on `_ . -` and on camelCase, then lower-cased.
 */
const SECRET_SEGMENT_RE = /^(?:pass\w*|pwd|secret\w*|pins?|otps?|keys?|api[_-]?keys?|credentials?|auth\w*|private)$/;

/** Whether a field name (the head before `:`/`=`) is a plain token-count name like "max_tokens". */
function isPlainTokenName(head: string): boolean {
  const name = head.replace(/[\\"' \t]*[:=][ \t]*$/, "").replace(/[\\"']/g, "");
  const segments = name
    .replace(/([a-z0-9])([A-Z])/g, "$1_$2")
    .split(/[_.-]+/)
    .map((s) => s.toLowerCase())
    .filter((s) => s.length > 0);
  // "secrettoken" as one segment: its own secret prefix also disqualifies it.
  return segments.every((s) => !SECRET_SEGMENT_RE.test(s) && !/^(?:secret|pass|auth|pin|otp)\w*tokens?$/.test(s));
}

/**
 * Whether a value after a secret-sounding name looks like a credential. Never
 * when it is a status word from NON_CREDENTIAL_WORDS ("auth: required").
 * Review round 2: the punctuation-only and short-number exemptions apply ONLY
 * under a `token(s)` name — "Unexpected token: }" and "max_tokens=512" stay
 * readable, while "DB_PASSWORD=482913", "pin: 1234" and "password=!@#$%^&*"
 * are real secrets and are redacted. Review round 3: and only when no other
 * part of the name is a secret word, so "secret_token=42" is redacted.
 */
function looksLikeCredential(value: string, word: string, head: string): boolean {
  const v = value.replace(/^\\?["']|\\?["']$/g, "").trim();
  if (v.length === 0) return false;
  if (NON_CREDENTIAL_WORDS.has(v.toLowerCase())) return false;
  if (/^tokens?$/i.test(word) && isPlainTokenName(head)) {
    if (/^[\p{P}\p{S}]+$/u.test(v)) return false;
    if (/^\d{1,7}$/.test(v)) return false;
  }
  return true;
}

/**
 * `NAME=value` / `NAME: value` with a secret-sounding NAME, anywhere in free
 * text (a .env file, a YAML config, a shell line). The name may carry any
 * prefix (DB_, API_, --) and dot/underscore/dash-separated suffix segments.
 * The separator never crosses a line, so "password:" at a line end cannot eat
 * the next line. A quoted value is removed whole (spaces included) and keeps
 * its quotes; an unquoted value ends at whitespace, a quote, a backslash (a
 * JSON escape), `,` / `;`, or an `&` that starts the next `key=` (so a query
 * string keeps its other parameters; review round 2: an `&` inside a value
 * such as `!@#$%^&*` no longer ends it).
 * Review round 1: escaped JSON carried inside a string (`{\"password\":\"x\"}`)
 * is matched too, keeping its `\"` quotes so the outer JSON stays valid.
 * Review round 2: such a value may itself hold escaped backslashes
 * (`\"a\\\\b\"`), so inside `\"…\"` a doubled backslash is consumed as one
 * unit before the closing `\"` is looked for.
 */
const SECRET_ASSIGNMENT_RE = new RegExp(
  String.raw`(?<![A-Za-z0-9_.-])([A-Za-z0-9_.-]*${SECRET_NAME_WORD}(?:[_.-][A-Za-z0-9]+)*(?:\\?["'])?[ \t]*[:=][ \t]*)` +
    String.raw`(?:\\"(?:\\\\|[^"\\\n])*\\"|"[^"\n]*"|'[^'\n]*'|[^\s"'\\,;&]+(?:&(?![A-Za-z0-9_.-]+=)[^\s"'\\,;&]*)*)`,
  "gi",
);

const STRING_RULES: { re: RegExp; replace: string | ReplaceFn }[] = [
  // VS-M2: a PEM private-key block, header to footer, replaced whole. A block
  // cut off before its END line (truncated input) is removed to the end.
  { re: /-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----[\s\S]*?(?:-----END [A-Z0-9 ]*PRIVATE KEY-----|$)/g, replace: REDACTED },
  // VS-M2: a JWT — three base64url segments, the first starting "eyJ" ('{"').
  { re: /\beyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]*/g, replace: REDACTED },
  // `Authorization: <scheme?> <credential>` — keep the field name AND an optional
  // auth scheme word (Bearer/Basic/Token), drop only the credential after it.
  {
    re: /\b(authorization\s*[:=]\s*)(bearer\s+|basic\s+|token\s+)?\S+/gi,
    replace: (_m, head, scheme) => `${head ?? ""}${scheme ?? ""}${REDACTED}`,
  },
  // A bare `Bearer <token>` (no Authorization prefix) — keep the scheme.
  { re: /\bBearer\s+[A-Za-z0-9._~+/=-]+/gi, replace: `Bearer ${REDACTED}` },
  // VS-M2: the password in URL userinfo (`scheme://user:pass@host`). Keep the
  // scheme, user and host so the line stays useful; drop only the password.
  {
    re: /\b([a-z][a-z0-9+.-]*:\/\/[^\s:@/?#]+:)[^\s@/?#]+@/gi,
    replace: (_m, head) => `${head ?? ""}${REDACTED}@`,
  },
  // VS-M2: a MySQL/MariaDB client password glued to `-p` (`mysql -pS3cret`).
  // Only for those clients, and case-sensitive, because `-p` means a port to
  // ssh, "parents" to mkdir and `-P` is the MySQL port flag.
  {
    re: /\b((?:mysql|mysqldump|mysqladmin|mysqlimport|mysqlcheck|mysqlshow|mysqlpump|mariadb(?:-dump|-admin)?)\b[^\n|;&]*?\s-p)(?:'[^'\n]*'|"[^"\n]*"|[^\s'"]+)/g,
    replace: (_m, head) => `${head ?? ""}${REDACTED}`,
  },
  // VS-M2: `--password VALUE` (the space-separated flag form). The `=` form is
  // covered by the NAME=value rule below. A following flag is not a value.
  {
    re: /(--(?:password|passwd|token|secret|api-key)[ \t]+)(?!-)(?:'[^'\n]*'|"[^"\n]*"|[^\s'"]+)/gi,
    replace: (_m, head) => `${head ?? ""}${REDACTED}`,
  },
  // VS-M2: free-text NAME=value / NAME: value with a secret-sounding NAME.
  {
    re: SECRET_ASSIGNMENT_RE,
    replace: (m, head, word) => {
      const value = m.slice((head ?? "").length);
      // Review round 1: leave a status word in place (and, under a token(s)
      // name only, punctuation or a short count — review round 2).
      if (!looksLikeCredential(value, word ?? "", head ?? "")) return m;
      const q = value.startsWith('\\"') ? '\\"' : value[0] === '"' || value[0] === "'" ? value[0] : "";
      return `${head ?? ""}${q}${REDACTED}${q}`;
    },
  },
  // Fix round F1 (m1): provider token shapes. These run BEFORE the generic
  // hex / 12-digit rules so a whole token is replaced as one, not piecemeal.
  // Anthropic API keys (sk-ant-…) and OpenAI-style keys (sk-…, sk-proj-…).
  // The generic sk- form needs 32+ key characters so words like "sk-learn"
  // or "task-runner" (no word boundary before "sk") are left alone.
  { re: /\bsk-ant-[A-Za-z0-9_-]{20,}/g, replace: REDACTED },
  { re: /\bsk-(?:proj-|svcacct-|admin-)?[A-Za-z0-9_-]{32,}/g, replace: REDACTED },
  // GitHub tokens: classic / OAuth / user-to-server / server / refresh, and fine-grained PATs.
  { re: /\bgh[pousr]_[A-Za-z0-9]{36,}\b/g, replace: REDACTED },
  { re: /\bgithub_pat_[A-Za-z0-9_]{22,}/g, replace: REDACTED },
  // Slack tokens (bot, user, app-level, refresh, …).
  { re: /\bxox[abposr]-[A-Za-z0-9-]{10,}/g, replace: REDACTED },
  // Google API keys and Google OAuth client secrets.
  { re: /\bAIza[0-9A-Za-z_-]{35}(?![0-9A-Za-z_-])/g, replace: REDACTED },
  { re: /\bGOCSPX-[A-Za-z0-9_-]{20,}/g, replace: REDACTED },
  // A 40-char AWS secret access key after its name (`aws_secret_access_key = …`,
  // `AWS_SECRET_ACCESS_KEY="…"`, `"aws_secret_access_key": "…"`). The key has
  // no fixed prefix, so it is only recognisable by the name in front of it;
  // keep the name, drop the value.
  {
    re: /\b(aws_?secret_?access_?key["']?\s*[:=]\s*["']?)([A-Za-z0-9/+=]{40})(?![A-Za-z0-9/+=])/gi,
    replace: (_m, head) => `${head ?? ""}${REDACTED}`,
  },
  // AWS access-key id (AKIA) and temporary/STS key id (ASIA).
  { re: /\b(?:AKIA|ASIA)[0-9A-Z]{16}\b/g, replace: REDACTED },
  // Long hex blob (>=32): session tokens, the 64-hex login token, webhook secrets.
  { re: /\b[0-9a-f]{32,}\b/gi, replace: REDACTED },
  // 12-digit AWS account id.
  { re: /\b\d{12}\b/g, replace: REDACTED },
];

/** Escape a literal string for safe inclusion in a RegExp. */
function escapeRegex(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

/**
 * Redact a single string: first scrub any caller-supplied literal secrets, then
 * apply the pattern rules. Idempotent — running it twice changes nothing more.
 */
export function redactString(input: string, opts: RedactOptions = {}): string {
  let out = input;
  for (const secret of secretList(opts.secrets)) {
    // Only scrub non-trivial secrets; a 1-2 char "secret" would mangle text.
    if (secret && secret.length >= 4) {
      out = out.replace(new RegExp(escapeRegex(secret), "g"), REDACTED);
    }
  }
  for (const rule of STRING_RULES) {
    out = typeof rule.replace === "string" ? out.replace(rule.re, rule.replace) : out.replace(rule.re, rule.replace);
  }
  return out;
}

/**
 * Recursively redact an arbitrary value. Strings are run through redactString;
 * a field whose NAME looks secret has its value removed outright (so a secret
 * survives even when its value is not pattern-recognisable); a bare number that
 * is a 12-digit account id is removed. Arrays/objects are rebuilt so the input
 * is never mutated, and recursion is depth-bounded as a cycle guard.
 */
export function redactValue(value: unknown, opts: RedactOptions = {}, depth = 0): unknown {
  if (typeof value === "string") return redactString(value, opts);
  // An account id can be persisted as a JSON number, which no string rule sees.
  if (typeof value === "number") return /^\d{12}$/.test(String(value)) ? REDACTED : value;
  if (value === null || typeof value !== "object") return value;
  if (depth >= MAX_DEPTH) return REDACTED;

  if (Array.isArray(value)) return value.map((v) => redactValue(v, opts, depth + 1));

  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
    out[k] = SECRET_KEY_RE.test(k) ? REDACTED : redactValue(v, opts, depth + 1);
  }
  return out;
}

/**
 * Summarise + redact + size-cap an arbitrary payload (a tool arg or result)
 * into a single string ready for storage. The value is redacted structurally
 * first (so the secret-field-name rule applies), serialised, run through the
 * string redactor WHOLE, and only then truncated to `maxLen` (VS-M2): a cut
 * made before redaction could leave a secret fragment no rule recognises.
 */
export function summarizeForStorage(value: unknown, opts: RedactOptions = {}): string {
  const maxLen = opts.maxLen ?? DEFAULT_MAX_LEN;
  const redacted = redactValue(value, opts);
  let text: string;
  try {
    text = typeof redacted === "string" ? redacted : JSON.stringify(redacted);
  } catch {
    // Circular / non-serialisable payloads fall back to a plain string form.
    text = String(redacted);
  }
  text = redactString(text, opts);
  if (text.length > maxLen) {
    text = text.slice(0, maxLen) + `… (${text.length - maxLen} more chars truncated)`;
  }
  return text;
}

/**
 * Fix round F1 (M5): redact a STREAM of text deltas (an agent CLI's reply).
 * Redacting each delta on its own would miss a secret that arrives split
 * across two chunks ("sk-ant-ab" + "cdef…"). Credentials never contain
 * whitespace, so the tail after the last whitespace is held back until more
 * text (or flush()) shows where that word ends; the released part is then
 * redacted whole. A word longer than `maxHold` is released anyway so a reply
 * with no whitespace still streams (it is still redacted as one piece).
 */
export class StreamRedactor {
  private held = "";
  constructor(
    private readonly secrets: () => readonly string[],
    private readonly maxHold = 4096,
  ) {}

  /** Feed a delta; returns the redacted text that is safe to emit now ("" when all of it is held). */
  push(delta: string): string {
    this.held += delta;
    const cut = Math.max(this.held.lastIndexOf(" "), this.held.lastIndexOf("\n"), this.held.lastIndexOf("\t"));
    let release: string;
    if (cut >= 0) {
      release = this.held.slice(0, cut + 1);
      this.held = this.held.slice(cut + 1);
    } else if (this.held.length > this.maxHold) {
      release = this.held;
      this.held = "";
    } else {
      return "";
    }
    return redactString(release, { secrets: this.secrets() });
  }

  /** Release (redacted) whatever is still held: at a tool boundary or the end of the stream. */
  flush(): string {
    const out = this.held ? redactString(this.held, { secrets: this.secrets() }) : "";
    this.held = "";
    return out;
  }
}
