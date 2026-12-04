/**
 * server/builds/env.ts — the env scrubber shared by everything a build spawns:
 * setup / verify (verify.ts), the agent CLIs (providers/cli/spawn.ts) and,
 * since fix round F1 (M2), the server's OWN git calls (worktree.ts). It lives
 * in its own module so worktree.ts and verify.ts do not import each other.
 *
 * The env is built from a small allowlist plus explicit pass-through names;
 * any secret-looking name (token, key, password, credentials, AWS identity)
 * and every VAULT_STUDIO_* name (the data home, and so the login token's
 * location) is dropped even when asked for. CI=1 is set so tools run
 * non-interactively.
 */

/** Env names always passed through (values are not secrets). Matched case-insensitively. */
const ENV_ALLOW = new Set([
  "PATH", "HOME", "USERPROFILE", "LANG", "LANGUAGE", "TERM", "TZ", "TMPDIR", "TMP", "TEMP",
  "SYSTEMROOT", "COMSPEC", "PATHEXT", "WINDIR", "AWS_REGION", "AWS_DEFAULT_REGION",
]);

/** A name that looks like it holds a credential is never passed, even on request. */
const SECRET_NAME_RE = /(secret|password|passwd|token|api[_-]?key|credential|private[_-]?key|session|auth|cookie)/i;
const AWS_IDENTITY_RE = /^AWS_(ACCESS|SECRET|SESSION|PROFILE|ROLE|WEB_IDENTITY|CONTAINER|SHARED_CREDENTIALS|CONFIG_FILE)/i;

export function scrubEnv(base: NodeJS.ProcessEnv, passthrough: readonly string[] = []): NodeJS.ProcessEnv {
  const wanted = new Set(passthrough.map((n) => n.toUpperCase()));
  const out: NodeJS.ProcessEnv = {};
  for (const [k, v] of Object.entries(base)) {
    if (v === undefined) continue;
    const up = k.toUpperCase();
    const allowed = ENV_ALLOW.has(up) || up.startsWith("LC_") || wanted.has(up);
    if (!allowed) continue;
    // The data home (and so the login token's location) never reaches a build.
    if (SECRET_NAME_RE.test(k) || AWS_IDENTITY_RE.test(k) || up.startsWith("VAULT_STUDIO")) continue;
    out[k] = v;
  }
  out.CI = "1";
  return out;
}
