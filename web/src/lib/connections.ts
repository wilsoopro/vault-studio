import type { CliStatus } from "@shared/types";
export interface ConnectionState { label: string; tone: "neutral" | "ok" | "warn"; }
/** Evidence only: enabled config and key presence must never count as login. */
export function connectionState(cli: Pick<CliStatus, "installed" | "auth" | "error"> | undefined, checking = false, failed = false): ConnectionState {
  if (checking) return { label: "Checking", tone: "neutral" };
  if (failed || cli?.error) return { label: "Check unavailable", tone: "warn" };
  if (!cli) return { label: "Not checked", tone: "neutral" };
  if (!cli.installed) return { label: "Not detected on host", tone: "neutral" };
  if (cli.auth === "ok") return { label: "Login reported by CLI", tone: "ok" };
  if (cli.auth === "login-needed") return { label: "Sign-in needed", tone: "warn" };
  return { label: "Installed · login unverified", tone: "neutral" };
}
