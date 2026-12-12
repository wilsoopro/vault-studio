/**
 * server/secrets.ts — provider API keys live here, NEVER in config.json and
 * NEVER in the repo.
 *
 * Keys are stored in `$VAULT_STUDIO_HOME/secrets.json` with mode 0600 (owner
 * read/write only). The HTTP layer merges a stored key into the in-memory
 * provider config at load time so adapters can use it, but it strips the value
 * from every /api/config response — the browser only ever learns whether a key
 * is set (a masked indicator), never the key itself.
 *
 * Phase 3 item 8 adds SECRET REFS: other secret values (MCP server env vars
 * and headers) live in the same 0600 file under a reserved top-level key,
 * addressed by an opaque `secret://…` ref. Config files hold only the ref;
 * the value is read back solely to launch the thing that needs it. The
 * provider-key half and the ref half of the file are written independently,
 * and each writer preserves the other half.
 */
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";

/**
 * AWS Bedrock sign-in material pasted into the Bedrock card: access keys
 * (SigV4) or a Bedrock API key (bearer). Kept per provider, here only.
 */
export type BedrockCredentials =
  | { mode: "keys"; accessKeyId: string; secretAccessKey: string; sessionToken?: string }
  | { mode: "bearer"; apiKey: string };

/** provider name -> secret bundle: an API key and/or Bedrock credentials. */
export type SecretStore = Record<string, { apiKey?: string; bedrock?: BedrockCredentials }>;

/** The masked placeholder the API returns and accepts in place of a real key. */
export const SECRET_MASK = "__VAULT_SECRET_SET__";

/** The scheme every secret ref uses. */
export const SECRET_REF_PREFIX = "secret://";
/** Reserved top-level key holding ref -> value. Never a provider name. */
const REFS_KEY = "__secret_refs__";

/** Parse the raw file into an object, or {} when absent / corrupt. */
function readRaw(file: string): Record<string, unknown> {
  let raw: string;
  try {
    raw = fs.readFileSync(file, "utf8");
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === "ENOENT") return {};
    throw err;
  }
  try {
    const parsed = JSON.parse(raw) as unknown;
    return parsed && typeof parsed === "object" && !Array.isArray(parsed) ? (parsed as Record<string, unknown>) : {};
  } catch {
    // A corrupt secrets file must not take the server down; treat as empty.
    return {};
  }
}

/** Read secrets.json, returning {} when it is absent or unreadable/invalid. */
export function readSecrets(file: string): SecretStore {
  const out: SecretStore = {};
  for (const [name, v] of Object.entries(readRaw(file))) {
    if (name === REFS_KEY) continue; // the ref half (item 8) is not a provider
    if (!v || typeof v !== "object") continue;
    const entry: SecretStore[string] = {};
    if (typeof (v as { apiKey?: unknown }).apiKey === "string") entry.apiKey = (v as { apiKey: string }).apiKey;
    const bedrock = parseBedrockCredentials((v as { bedrock?: unknown }).bedrock);
    if (bedrock) entry.bedrock = bedrock;
    if (entry.apiKey !== undefined || entry.bedrock) out[name] = entry;
  }
  return out;
}

const nonEmpty = (v: unknown): v is string => typeof v === "string" && v.length > 0;

/** A well-formed Bedrock credentials entry, or undefined (a half-filled one is never used). */
export function parseBedrockCredentials(v: unknown): BedrockCredentials | undefined {
  if (!v || typeof v !== "object") return undefined;
  const c = v as Record<string, unknown>;
  if (c["mode"] === "keys" && nonEmpty(c["accessKeyId"]) && nonEmpty(c["secretAccessKey"])) {
    return {
      mode: "keys",
      accessKeyId: c["accessKeyId"],
      secretAccessKey: c["secretAccessKey"],
      ...(nonEmpty(c["sessionToken"]) ? { sessionToken: c["sessionToken"] } : {}),
    };
  }
  if (c["mode"] === "bearer" && nonEmpty(c["apiKey"])) return { mode: "bearer", apiKey: c["apiKey"] };
  return undefined;
}

/** Longest pasted value accepted (a session token is the longest real one, about 1-2 KB). */
const MAX_CREDENTIAL_CHARS = 8192;

/**
 * Why a pasted entry cannot be saved, or undefined when it can. The message
 * names the field, never the value.
 */
export function bedrockCredentialsProblem(c: BedrockCredentials): string | undefined {
  const fields: [string, string | undefined][] =
    c.mode === "bearer"
      ? [["Bedrock API key", c.apiKey]]
      : [["Access key ID", c.accessKeyId], ["Secret access key", c.secretAccessKey], ["Session token", c.sessionToken]];
  for (const [label, v] of fields) {
    if (v === undefined) continue;
    if (v.length > MAX_CREDENTIAL_CHARS) return `${label} is too long.`;
    // A space or line break inside a key means a bad paste (two values, or a wrapped line).
    if (/\s/.test(v)) return `${label} has a space or line break in it. Paste it again.`;
  }
  if (c.mode === "keys" && !/^[A-Z0-9]{16,128}$/.test(c.accessKeyId)) {
    return "Access key ID should be 16 or more capital letters and digits.";
  }
  return undefined;
}

/** Every secret string inside a Bedrock credentials entry (for log scrubbing). */
export function bedrockSecretValues(c: BedrockCredentials | undefined): string[] {
  if (!c) return [];
  return c.mode === "bearer" ? [c.apiKey] : [c.accessKeyId, c.secretAccessKey, ...(c.sessionToken ? [c.sessionToken] : [])];
}

/** Set (or clear, when undefined) one provider's Bedrock credentials on disk; its API key is kept. */
export function setProviderBedrockCredentials(file: string, provider: string, creds: BedrockCredentials | undefined): void {
  if (provider === REFS_KEY) throw new Error(`"${REFS_KEY}" is reserved and cannot be a provider name`);
  const store = readSecrets(file);
  const entry = { ...store[provider] };
  if (creds) entry.bedrock = creds;
  else delete entry.bedrock;
  if (entry.apiKey !== undefined || entry.bedrock) store[provider] = entry;
  else delete store[provider];
  writeSecrets(file, store);
}

/**
 * Atomically write secrets.json with mode 0600. The temp file carries a unique
 * random suffix (so two concurrent writers never collide on one temp name) and
 * is created 0600 before the rename, so the secret is never world-readable even
 * for the instant between create and rename.
 */
export function writeSecrets(file: string, store: SecretStore): void {
  // Keep the ref half of the file (item 8): a provider-key write never drops it.
  const refs = readSecretRefs(file);
  const doc: Record<string, unknown> = { ...store };
  delete doc[REFS_KEY];
  if (Object.keys(refs).length > 0) doc[REFS_KEY] = refs;
  writeRaw(file, doc);
}

/** The single 0600 atomic writer behind both halves of the file. */
function writeRaw(file: string, store: Record<string, unknown>): void {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = `${file}.${crypto.randomBytes(8).toString("hex")}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(store, null, 2) + "\n", { encoding: "utf8", mode: 0o600 });
  // writeFileSync's mode only applies on create; enforce it explicitly in case
  // the temp path already existed with a looser mode.
  fs.chmodSync(tmp, 0o600);
  fs.renameSync(tmp, file);
  fs.chmodSync(file, 0o600);
}

/** Set (or clear, when apiKey is undefined) one provider's API key on disk. */
export function setProviderApiKey(file: string, provider: string, apiKey: string | undefined): void {
  if (provider === REFS_KEY) throw new Error(`"${REFS_KEY}" is reserved and cannot be a provider name`);
  const store = readSecrets(file);
  if (apiKey && apiKey.length > 0) {
    store[provider] = { ...store[provider], apiKey };
  } else if (store[provider]?.bedrock) {
    // Clearing the API key keeps this provider's Bedrock credentials.
    store[provider] = { bedrock: store[provider]!.bedrock! };
  } else {
    delete store[provider];
  }
  writeSecrets(file, store);
}

/* ------------------------------ secret refs ------------------------------ */

/** Every stored ref -> value. Values are never logged or returned by an API. */
export function readSecretRefs(file: string): Record<string, string> {
  const v = readRaw(file)[REFS_KEY];
  if (!v || typeof v !== "object" || Array.isArray(v)) return {};
  const out: Record<string, string> = {};
  for (const [ref, val] of Object.entries(v as Record<string, unknown>)) {
    if (ref.startsWith(SECRET_REF_PREFIX) && typeof val === "string") out[ref] = val;
  }
  return out;
}

/**
 * Set (string) or delete (undefined) several refs in ONE atomic write,
 * preserving the provider keys. Only `secret://` refs are accepted.
 */
export function setSecretRefs(file: string, changes: Record<string, string | undefined>): void {
  const doc = readRaw(file);
  const refs = readSecretRefs(file);
  for (const [ref, val] of Object.entries(changes)) {
    if (!ref.startsWith(SECRET_REF_PREFIX)) throw new Error("not a secret ref");
    if (val === undefined) delete refs[ref];
    else refs[ref] = val;
  }
  if (Object.keys(refs).length > 0) doc[REFS_KEY] = refs;
  else delete doc[REFS_KEY];
  writeRaw(file, doc);
}

/** Delete every ref that starts with `prefix` (e.g. all of one MCP server's). */
export function deleteSecretRefsWithPrefix(file: string, prefix: string): void {
  if (!prefix.startsWith(SECRET_REF_PREFIX)) throw new Error("not a secret ref prefix");
  const gone = Object.keys(readSecretRefs(file)).filter((r) => r.startsWith(prefix));
  if (gone.length > 0) setSecretRefs(file, Object.fromEntries(gone.map((r) => [r, undefined])));
}

/** Wave 5 re-review (M2-bis): the ref holding the usage checkpoint's HMAC key. */
export const USAGE_CHECKPOINT_KEY_REF = `${SECRET_REF_PREFIX}vault-studio/usage-checkpoint-key`;

/**
 * The per-install key the usage checkpoint is signed with, created on first
 * use (32 random bytes, kept as a secret ref in the 0600 secrets.json, so it
 * is scrubbed from logs like every other secret).
 */
export function usageCheckpointKey(file: string): Buffer {
  const have = readSecretRefs(file)[USAGE_CHECKPOINT_KEY_REF];
  if (have && /^[0-9a-f]{64}$/.test(have)) return Buffer.from(have, "hex");
  const key = crypto.randomBytes(32);
  setSecretRefs(file, { [USAGE_CHECKPOINT_KEY_REF]: key.toString("hex") });
  return key;
}
