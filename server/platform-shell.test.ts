/**
 * server/platform-shell.test.ts — the interpreter picked per platform for a
 * command line. Pure: the platform is passed in, so both branches run on
 * every machine.
 */
import { describe, expect, it } from "vitest";
import { shellArgv, shellSpawnOptions } from "./platform-shell.js";

describe("shellArgv", () => {
  it("win32: cmd.exe by absolute path, AutoRun off, the line inside one outer pair of quotes", () => {
    expect(shellArgv('echo "a b" & dir', "win32", { SystemRoot: "C:\\Windows" })).toEqual(["C:\\Windows\\System32\\cmd.exe", "/d", "/s", "/c", '"echo "a b" & dir"']);
  });

  it.each([
    ["SystemRoot names another drive", { SystemRoot: "D:\\WINNT" }, "D:\\WINNT\\System32\\cmd.exe"],
    ["the name is in capitals", { SYSTEMROOT: "C:\\Windows" }, "C:\\Windows\\System32\\cmd.exe"],
    ["SystemRoot ends in a backslash", { SystemRoot: "C:\\Windows\\" }, "C:\\Windows\\System32\\cmd.exe"],
    ["SystemRoot is not set", {}, "C:\\Windows\\System32\\cmd.exe"],
    ["SystemRoot is empty", { SystemRoot: "" }, "C:\\Windows\\System32\\cmd.exe"],
    ["SystemRoot is a relative path", { SystemRoot: "Windows" }, "C:\\Windows\\System32\\cmd.exe"],
    ["SystemRoot is a network share", { SystemRoot: "\\\\host\\share" }, "C:\\Windows\\System32\\cmd.exe"],
    ["SystemRoot climbs out with ..", { SystemRoot: "C:\\Windows\\..\\Temp" }, "C:\\Windows\\System32\\cmd.exe"],
    ["SystemRoot holds a quote", { SystemRoot: 'C:\\Win"dows' }, "C:\\Windows\\System32\\cmd.exe"],
  ])("win32 cmd.exe path when %s", (_name, env, expected) => {
    expect(shellArgv("dir", "win32", env)[0]).toBe(expected);
  });

  it("win32: never a bare program name, which would be looked up in the working folder", () => {
    expect(shellArgv("dir", "win32", {})[0]).toMatch(/^[A-Za-z]:\\/);
  });

  it.each(["linux", "darwin", "freebsd"] as const)("%s: /bin/sh -c with the line as one argument", (platform) => {
    expect(shellArgv("echo hi && ls", platform)).toEqual(["/bin/sh", "-c", "echo hi && ls"]);
  });

  it("defaults to the platform it runs on", () => {
    expect(shellArgv("x")).toEqual(shellArgv("x", process.platform));
  });
});

describe("shellSpawnOptions", () => {
  it("win32: arguments are passed verbatim, so the line's quotes are not escaped again", () => {
    expect(shellSpawnOptions("win32")).toEqual({ windowsVerbatimArguments: true });
  });

  it.each(["linux", "darwin", "freebsd"] as const)("%s: no verbatim arguments", (platform) => {
    expect(shellSpawnOptions(platform)).toEqual({ windowsVerbatimArguments: false });
  });
});
