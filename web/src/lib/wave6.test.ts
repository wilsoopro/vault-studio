/**
 * web/src/lib/wave6.test.ts — the pure helpers behind the wave 6 views:
 * the CLI panel's argv tokeniser and NDJSON reader (#20), the Health and
 * Services tones (#18, #19), and the Settings → Home draft check (#21),
 * which runs the SAME shared validators the server runs.
 */
import { describe, it, expect } from "vitest";
import { splitArgv, readNdjson, healthTone, serviceState, homeDraftProblem, homeRefusalInMoreFold, parseArgsJson, fixIsLink } from "./wave6";

describe("splitArgv (the CLI panel's input line -> argv, no shell)", () => {
  it("splits on whitespace and honours single and double quotes", () => {
    expect(splitArgv("echo x")).toEqual({ argv: ["echo", "x"] });
    expect(splitArgv("  git   log --oneline -3 ")).toEqual({ argv: ["git", "log", "--oneline", "-3"] });
    expect(splitArgv(`grep "two words" 'it''s' a\\ b`)).toEqual({ argv: ["grep", "two words", "its", "a b"] });
    expect(splitArgv(`echo ""`)).toEqual({ argv: ["echo", ""] });
  });
  it("keeps shell operators as plain arguments (nothing is interpreted) and says so", () => {
    const r = splitArgv("ls | wc -l");
    expect(r).toEqual({ argv: ["ls", "|", "wc", "-l"], warning: expect.stringMatching(/not a shell/i) });
    expect(splitArgv("echo $(id)")).toMatchObject({ argv: ["echo", "$(id)"], warning: expect.any(String) });
  });
  it("refuses an empty line and unbalanced quotes", () => {
    expect(splitArgv("   ")).toEqual({ error: expect.stringMatching(/empty/i) });
    expect(splitArgv(`echo "open`)).toEqual({ error: expect.stringMatching(/quote/i) });
  });
});

describe("readNdjson", () => {
  it("returns complete lines as events and keeps a partial line for the next chunk", () => {
    const a = readNdjson("", '{"type":"start","runId":"r","argv":["echo"],"cwd":"/","shell":false}\n{"type":"out","str');
    expect(a.events).toHaveLength(1);
    expect(a.rest).toBe('{"type":"out","str');
    const b = readNdjson(a.rest, 'eam":"stdout","text":"x\\n"}\n');
    expect(b.events).toEqual([{ type: "out", stream: "stdout", text: "x\n" }]);
    expect(b.rest).toBe("");
  });
  it("skips a malformed line instead of throwing", () => {
    expect(readNdjson("", "not json\n{\"type\":\"notice\",\"text\":\"n\"}\n").events).toEqual([{ type: "notice", text: "n" }]);
  });
});

describe("tones", () => {
  it("health: any error -> error, else any warning -> warning, else ok", () => {
    expect(healthTone({ ok: 3, warning: 0, error: 0 })).toBe("ok");
    expect(healthTone({ ok: 3, warning: 1, error: 0 })).toBe("warning");
    expect(healthTone({ ok: 0, warning: 1, error: 1 })).toBe("error");
  });
  it("service: invalid, blocked, online, starting, offline", () => {
    const base = { id: "a", label: "A", description: "", port: 1, url: "http://127.0.0.1:1/", argv: [], online: false, launchable: false, confirm: false, platformBlocked: false, startTimeoutSec: 20, running: false };
    expect(serviceState({ ...base, problem: "bad" })).toBe("invalid");
    expect(serviceState({ ...base, platformBlocked: true })).toBe("blocked");
    expect(serviceState({ ...base, online: true })).toBe("online");
    expect(serviceState({ ...base, running: true })).toBe("starting");
    expect(serviceState(base)).toBe("offline");
  });
  it("a fix is a link only for an http(s) URL; anything else is copy-only text", () => {
    expect(fixIsLink("https://example.com/docs")).toBe(true);
    expect(fixIsLink("javascript:alert(1)")).toBe(false);
    expect(fixIsLink("aws sts get-caller-identity")).toBe(false);
  });
});

describe("homeDraftProblem (shared validators, before the save)", () => {
  const ok = { displayName: "Test User", timezone: "Asia/Singapore", schedule: { workDays: [1, 2, 3, 4, 5], start: "09:00", end: "17:00" }, brief: null };
  it("accepts a valid draft and an unset timezone", () => {
    expect(homeDraftProblem(ok)).toBeNull();
    expect(homeDraftProblem({ ...ok, timezone: "" })).toBeNull();
  });
  it("names the field that is wrong", () => {
    expect(homeDraftProblem({ ...ok, timezone: "Mars/Olympus" })).toMatch(/timezone/i);
    expect(homeDraftProblem({ ...ok, displayName: "x".repeat(81) })).toMatch(/name/i);
    expect(homeDraftProblem({ ...ok, schedule: { workDays: [1], start: "18:00", end: "09:00" } })).toMatch(/before/i);
    expect(homeDraftProblem({ ...ok, brief: { mail: { server: "m", tool: "list_messages", args: {}, maxMessages: 0 } } })).toMatch(/brief/i);
  });
  it.each([
    [homeDraftProblem({ ...ok, schedule: { workDays: [1], start: "18:00", end: "09:00" } }) ?? "", true],
    [homeDraftProblem({ ...ok, brief: { mail: { server: "m", tool: "list_messages", args: {}, maxMessages: 0 } } }) ?? "", true],
    ["Daily brief: the tool arguments are not valid JSON", true],
    ["cliPanel.timeoutSec: Number must be less than or equal to 600", true],
    ["digests.taskDays: Expected number", true],
    [homeDraftProblem({ ...ok, timezone: "Mars/Olympus" }) ?? "", false],
    [homeDraftProblem({ ...ok, displayName: "x".repeat(81) }) ?? "", false],
    ["vault.root must be inside a workspace root", false],
  ])("homeRefusalInMoreFold(%j) is %s", (reason, inFold) => {
    expect(reason).not.toBe("");
    expect(homeRefusalInMoreFold(reason)).toBe(inFold);
  });
  it("parseArgsJson: an object, or a message", () => {
    expect(parseArgsJson("")).toEqual({ value: {} });
    expect(parseArgsJson('{"folder":"Inbox"}')).toEqual({ value: { folder: "Inbox" } });
    expect(parseArgsJson("[1]")).toEqual({ error: expect.stringMatching(/object/i) });
    expect(parseArgsJson("{oops")).toEqual({ error: expect.stringMatching(/JSON/) });
  });
});
