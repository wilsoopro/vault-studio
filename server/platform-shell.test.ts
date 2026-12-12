/**
 * server/platform-shell.test.ts — the interpreter picked per platform for a
 * command line. Pure: the platform is passed in, so both branches run on
 * every machine.
 */
import { describe, expect, it } from "vitest";
import { shellArgv } from "./platform-shell.js";

describe("shellArgv", () => {
  it("win32: cmd.exe with AutoRun off and the line passed as written", () => {
    expect(shellArgv('echo "a b" & dir', "win32")).toEqual(["cmd.exe", "/d", "/s", "/c", 'echo "a b" & dir']);
  });

  it.each(["linux", "darwin", "freebsd"] as const)("%s: /bin/sh -c with the line as one argument", (platform) => {
    expect(shellArgv("echo hi && ls", platform)).toEqual(["/bin/sh", "-c", "echo hi && ls"]);
  });

  it("defaults to the platform it runs on", () => {
    expect(shellArgv("x")).toEqual(shellArgv("x", process.platform));
  });
});
