/**
 * server/platform-shell.ts — the one place that picks the command interpreter
 * for a command LINE (a string the user wrote, run through a shell on purpose).
 *
 *  - win32: cmd.exe /d /s /c <line>. /d skips AutoRun registry commands, /s
 *    keeps the line's own quoting as written. %ComSpec% is not read: an
 *    environment value must not choose the program that runs the line.
 *  - everywhere else: /bin/sh -c <line>.
 *
 * Callers that start a program from an argv (no shell) do not use this.
 */

/** The argv that runs `commandLine` through the platform's own shell. */
export function shellArgv(commandLine: string, platform: NodeJS.Platform = process.platform): [string, ...string[]] {
  return platform === "win32" ? ["cmd.exe", "/d", "/s", "/c", commandLine] : ["/bin/sh", "-c", commandLine];
}
