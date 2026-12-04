/*
 * Test-only: the argv-gate / saved-command tests run REAL `echo`, `pwd`,
 * `printenv`, `sleep`, `touch`, `yes` ... with shell:false. Windows has no such
 * executables on PATH, so on win32 the GNU coreutils that ship with Git for
 * Windows (<Git>\usr\bin, a hard prerequisite of this project's git tests
 * anyway) are put on PATH for the duration of the file. The product code and
 * every assertion are unchanged; a missing install fails loudly, it does not skip.
 */
import fs from "node:fs";
import path from "node:path";
import { beforeAll, afterAll } from "vitest";

function gitUsrBin(): string | null {
  const roots = [process.env["ProgramFiles"], process.env["ProgramW6432"], process.env["ProgramFiles(x86)"], process.env["LOCALAPPDATA"] && path.join(process.env["LOCALAPPDATA"]!, "Programs")]
    .filter((r): r is string => !!r);
  for (const r of roots) {
    const d = path.join(r, "Git", "usr", "bin");
    if (fs.existsSync(path.join(d, "echo.exe")) && fs.existsSync(path.join(d, "sleep.exe"))) return d;
  }
  return null;
}

/** Call at the top level of a test file: makes the POSIX probe programs resolvable on Windows (no-op elsewhere). */
export function usePosixProbeTools(): void {
  if (process.platform !== "win32") return;
  let before: string | undefined;
  beforeAll(() => {
    const dir = gitUsrBin();
    if (!dir) throw new Error("posix-tools-testing: Git for Windows coreutils (<Git>\\usr\\bin\\echo.exe, sleep.exe) not found; install Git for Windows to run this file");
    before = process.env["PATH"];
    process.env["PATH"] = `${dir}${path.delimiter}${before ?? ""}`;
  });
  afterAll(() => {
    if (before === undefined) delete process.env["PATH"];
    else process.env["PATH"] = before;
  });
}
