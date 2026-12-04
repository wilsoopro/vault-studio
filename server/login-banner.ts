/**
 * server/login-banner.ts — the sign-in lines main() prints on start (S1
 * onboarding).
 *
 * A fresh browser has no cookie, so every /api call answers 401 until the
 * user opens `/login?token=…` once. The README promises the server prints
 * that URL; this is what prints it. The FULL token is printed on purpose on
 * an interactive terminal, exactly like scripts/gen-token.mjs: it goes to the
 * user's own terminal, the same place the token file already lives. When
 * stdout is not a terminal (a log file) it is masked. Doctor prints it masked.
 *
 * Host: a wildcard bind (0.0.0.0 / ::) is not an address a browser can
 * open, so the loopback address is printed instead; a bare IPv6 host is
 * bracketed. Same rule as scripts/doctor.mjs loginUrl().
 */

/** The host part of a URL a browser on this machine can open. */
export function browserHost(host: string): string {
  if (!host || host === "0.0.0.0" || host === "::") return "127.0.0.1";
  return host.includes(":") ? `[${host}]` : host;
}

/** `http://<host>:<port>/login?token=<token>` (full token). */
export function loginUrl(host: string, port: number, token: string): string {
  return `http://${browserHost(host)}:${port}/login?token=${encodeURIComponent(token)}`;
}

/** `abcdef…wxyz` -> `****wxyz` (same rule as scripts/doctor.mjs maskToken). */
export function maskToken(token: string): string {
  const t = token.trim();
  return t.length <= 4 ? "****" : `****${t.slice(-4)}`;
}

/**
 * The lines printed after `listening on …`, in order. Fix2 (review W1
 * MINOR 1): the FULL URL only on an interactive terminal (`tty`, the caller
 * passes process.stdout.isTTY); under systemd, pm2 or nohup stdout is a log
 * file that keeps it, so the token is masked there and the user is pointed
 * at doctor and gen-token.mjs. Default: masked.
 */
export function loginBanner(host: string, port: number, token: string, opts: { tty?: boolean } = {}): string[] {
  if (!opts.tty) {
    return [
      `[vault-studio] sign in: open http://${browserHost(host)}:${port}/login?token=${maskToken(token)} (token masked: stdout is not a terminal)`,
      "[vault-studio] Run npm run doctor to check the setup; node scripts/gen-token.mjs prints the full link.",
    ];
  }
  return [
    `[vault-studio] sign in: open ${loginUrl(host, port, token)}`,
    "[vault-studio] Run npm run doctor if the browser shows 401.",
  ];
}
