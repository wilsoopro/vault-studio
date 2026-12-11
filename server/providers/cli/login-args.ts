/**
 * server/providers/cli/login-args.ts — each CLI's OWN sign-in command (argv
 * after the binary). The Sign in button opens it in a new, visible terminal
 * window on this computer: the user signs in inside the official CLI, and
 * Studio never sees the password or token. The chat model picker shows the
 * same command when a model listing finds the CLI signed out.
 */
import type { CliId } from "../../../shared/types.js";

export const CLI_LOGIN_ARGS: Record<CliId, readonly string[]> = {
  claude: ["auth", "login"],
  // agy signs in on its first interactive launch (no separate login subcommand is documented).
  antigravity: [],
  codex: ["login"],
  kiro: ["login"],
};

/** The sign-in command as a user types it in their own terminal ("kiro-cli login"). */
export function signInCommand(id: CliId, program: string): string {
  const args = CLI_LOGIN_ARGS[id];
  return args.length > 0 ? `${program} ${args.join(" ")}` : program;
}
