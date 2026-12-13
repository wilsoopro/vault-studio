/**
 * server/platform-shell.ts — the one place that picks the command interpreter
 * for a command LINE (a string the user wrote, run through a shell on purpose).
 *
 *  - win32: <SystemRoot>\System32\cmd.exe /d /s /c "<line>". /d skips AutoRun
 *    registry commands. /s makes cmd.exe drop exactly the outer pair of quotes
 *    added here, so the line's own quoting reaches it as written; that only
 *    holds when the arguments are not re-quoted on the way, so the spawn must
 *    use shellSpawnOptions(). The path is absolute because a bare "cmd.exe"
 *    is looked up in the child's working folder first, where a workspace
 *    could hold a file of that name. %ComSpec% is not read: an environment
 *    value must not choose the program that runs the line. %SystemRoot% only
 *    names the Windows folder, and is used only when it is a plain drive path.
 *  - everywhere else: /bin/sh -c <line>.
 *
 * Callers that start a program from an argv (no shell) do not use this.
 */

const DEFAULT_WINDOWS_FOLDER = "C:\\Windows";

/** The Windows folder from %SystemRoot%, or C:\Windows when that is missing or not a plain drive path. */
function windowsFolder(env: NodeJS.ProcessEnv): string {
  // Windows environment names are case-insensitive, but a copied env object is not.
  const value = (env["SystemRoot"] ?? env["SYSTEMROOT"] ?? env["systemroot"] ?? "").trim().replace(/[\\/]+$/, "");
  // No white space either: the arguments are passed verbatim, so the program
  // path reaches the command line unquoted and a space would split it.
  return /^[A-Za-z]:\\[^"<>|*?%\s]*$/.test(value) && !value.split("\\").includes("..") ? value : DEFAULT_WINDOWS_FOLDER;
}

/** cmd.exe by absolute path. For callers that build their own cmd.exe arguments. */
export function cmdExePath(env: NodeJS.ProcessEnv = process.env): string {
  return `${windowsFolder(env)}\\System32\\cmd.exe`;
}

/** The argv that runs `commandLine` through the platform's own shell. Spawn it with shellSpawnOptions(). */
export function shellArgv(commandLine: string, platform: NodeJS.Platform = process.platform, env: NodeJS.ProcessEnv = process.env): [string, ...string[]] {
  if (platform !== "win32") return ["/bin/sh", "-c", commandLine];
  return [cmdExePath(env), "/d", "/s", "/c", `"${commandLine}"`];
}

/**
 * The spawn options that go with shellArgv(). On win32 the arguments are
 * passed verbatim: Node would otherwise escape every quote in the line, and
 * cmd.exe does not undo that escaping.
 */
export function shellSpawnOptions(platform: NodeJS.Platform = process.platform): { windowsVerbatimArguments: boolean } {
  return { windowsVerbatimArguments: platform === "win32" };
}
