/**
 * server/calendar-hub/notify-desktop.test.ts — the per-OS desktop
 * notification commands (D1): Windows runs Windows PowerShell by its
 * absolute path with -File and passes the text ONLY in the environment;
 * macOS passes it as argv to an `on run argv` handler; Linux puts `--`
 * before it. Text is cleaned (control and bidi characters, one line, caps).
 * No real notification is shown: the spawn is a fake.
 */
import { describe, it, expect } from "vitest";
import { BODY_MAX, cleanNoteText, createDesktopNotifier, desktopCommand, findOnPath, NOTIFY_TOAST_SCRIPT, TITLE_MAX, type NotifySpawn } from "./notify-desktop.js";

const note = { title: "Reminder: Weekly review", body: "10:00 Mon 14 Jun" };

describe("desktopCommand", () => {
  it("Windows: absolute PowerShell path, -File the toast script, the text only in env", () => {
    const cmd = desktopCommand("win32", { SystemRoot: "C:\\Windows" }, note);
    if ("unsupported" in cmd) throw new Error(cmd.unsupported);
    expect(cmd.file).toBe("C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\powershell.exe");
    expect(cmd.args).toEqual(["-NoLogo", "-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-File", NOTIFY_TOAST_SCRIPT]);
    expect(NOTIFY_TOAST_SCRIPT.replace(/\\/g, "/")).toMatch(/scripts\/windows\/notify-toast\.ps1$/);
    expect(cmd.env).toEqual({ VS_NOTIFY_TITLE: note.title, VS_NOTIFY_BODY: note.body });
    const argv = cmd.args.join(" ");
    expect(argv).not.toContain("Weekly review");
    expect(argv).not.toContain("14 Jun");
  });

  it("Windows: a title that looks like a command still never reaches argv", () => {
    const cmd = desktopCommand("win32", {}, { title: "x'; Remove-Item -Recurse C:\\ ; '", body: "$(calc)" });
    if ("unsupported" in cmd) throw new Error(cmd.unsupported);
    expect(cmd.file).toMatch(/^C:\\Windows\\System32\\WindowsPowerShell\\v1\.0\\powershell\.exe$/);
    expect(cmd.args.some((a) => a.includes("Remove-Item") || a.includes("calc"))).toBe(false);
    expect(cmd.env["VS_NOTIFY_BODY"]).toBe("$(calc)");
  });

  it("macOS: osascript with an `on run argv` handler; the text is argv items, never in the script", () => {
    const cmd = desktopCommand("darwin", {}, { title: "-e do shell script", body: "quote \" and end run" });
    if ("unsupported" in cmd) throw new Error(cmd.unsupported);
    expect(cmd.file).toBe("/usr/bin/osascript");
    expect(cmd.args.slice(0, 6)).toEqual(["-e", "on run argv", "-e", "display notification (item 2 of argv) with title (item 1 of argv)", "-e", "end run"]);
    // A leading dash cannot be read as an option.
    expect(cmd.args.slice(6)).toEqual([" -e do shell script", 'quote " and end run']);
    expect(cmd.env).toEqual({});
  });

  it("Linux: notify-send found on PATH, `--` before the text; missing → a clear reason", () => {
    const isExec = (p: string) => p === "/usr/bin/notify-send";
    const cmd = desktopCommand("linux", { PATH: "relative/bin:/opt/none:/usr/bin" }, { title: "--help", body: note.body }, { isExec });
    if ("unsupported" in cmd) throw new Error(cmd.unsupported);
    expect(cmd.file).toBe("/usr/bin/notify-send");
    expect(cmd.args).toEqual(["--app-name=Vault Studio", "--", "--help", note.body]);
    expect(desktopCommand("linux", { PATH: "/usr/bin" }, note, { isExec: () => false })).toEqual({ unsupported: "notify-send is not installed" });
    expect(findOnPath("notify-send", { PATH: "bin:./x" }, () => true)).toBeUndefined();
  });

  it("other platforms are reported as unsupported", () => {
    expect(desktopCommand("freebsd", {}, note)).toEqual({ unsupported: "desktop notifications are not supported on freebsd" });
  });
});

describe("cleanNoteText", () => {
  it("removes control and bidi characters, makes one line and caps the length", () => {
    expect(cleanNoteText("a\u0007b\r\nc\u202Ed\u2066e", 50)).toBe("ab cde");
    expect(cleanNoteText("x".repeat(100), TITLE_MAX)).toHaveLength(TITLE_MAX);
    expect(cleanNoteText("y".repeat(300), BODY_MAX).endsWith("…")).toBe(true);
    const cmd = desktopCommand("win32", {}, { title: "", body: "b" });
    if ("unsupported" in cmd) throw new Error(cmd.unsupported);
    expect(cmd.env["VS_NOTIFY_TITLE"]).toBe("Vault Studio");
  });
});

describe("createDesktopNotifier", () => {
  it("runs the command with no shell, a 10 s timeout, windowsHide and a scrubbed env carrying the text", async () => {
    const calls: { file: string; args: readonly string[]; opts: Parameters<NotifySpawn>[2] }[] = [];
    const spawn: NotifySpawn = async (file, args, opts) => {
      calls.push({ file, args, opts });
      return { ok: true, detail: "" };
    };
    const notify = createDesktopNotifier({ platform: "win32", env: { SystemRoot: "C:\\Windows", PATH: "C:\\Windows", GITHUB_TOKEN: "tok-should-not-pass", VAULT_STUDIO_HOME: "C:\\data" }, spawn });
    expect(await notify(note)).toEqual({ ok: true, detail: "" });
    expect(calls).toHaveLength(1);
    const c = calls[0]!;
    expect(c.opts).toMatchObject({ timeout: 10_000, windowsHide: true, shell: false });
    expect(c.opts.env["VS_NOTIFY_TITLE"]).toBe(note.title);
    expect(c.opts.env["GITHUB_TOKEN"]).toBeUndefined();
    expect(c.opts.env["VAULT_STUDIO_HOME"]).toBeUndefined();
    expect(c.args).not.toContain(note.title);
  });

  it("reports an unsupported platform or a failed run without throwing", async () => {
    expect(await createDesktopNotifier({ platform: "aix", spawn: async () => ({ ok: true, detail: "" }) })(note)).toEqual({ ok: false, detail: "desktop notifications are not supported on aix" });
    const failing = createDesktopNotifier({ platform: "darwin", env: {}, spawn: async () => ({ ok: false, detail: "osascript exited 1" }) });
    expect(await failing(note)).toEqual({ ok: false, detail: "osascript exited 1" });
    const throwing = createDesktopNotifier({ platform: "darwin", env: {}, spawn: async () => { throw new Error("boom"); } });
    expect(await throwing(note)).toEqual({ ok: false, detail: "boom" });
  });
});
