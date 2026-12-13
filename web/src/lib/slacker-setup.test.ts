/**
 * web/src/lib/slacker-setup.test.ts — the Site Decoder setup's shared rules
 * (shared/slacker-setup.ts): the state of the three rows, and the table of
 * known causes a failed check may show.
 */
import { describe, expect, it } from "vitest";
import { SETUP_CAUSES, SETUP_LINES, SETUP_QUESTIONS, causeText, rowsDone, setupRows, type SetupCause, type SetupFacts } from "@shared/slacker-setup";

const words = (s: string): number => s.trim().split(/\s+/).length;
/** Words the reader does not know; none may appear in a line they see. */
const JARGON = /\b(CLI|shell|path|argument|environment|variable|model ID|recipe|secrets\.json|stdin|argv)\b/i;

const NOTHING: SetupFacts = { hasCommand: false, installed: false, hasModel: false, enabled: false, ready: false };
const ALL: SetupFacts = { hasCommand: true, installed: true, hasModel: true, enabled: true, ready: true };

describe("the known causes", () => {
  const causes = Object.keys(SETUP_CAUSES) as SetupCause[];

  it("covers not found, wrong file, will not start and no sign-in; no AI chosen is not a failure", () => {
    expect(causes.sort()).toEqual(["no-sign-in", "not-found", "will-not-start", "wrong-file"]);
  });

  it.each(causes)("%s: one short line and one short fix, in plain words", (cause) => {
    const { line, fix } = SETUP_CAUSES[cause];
    expect(words(line)).toBeLessThanOrEqual(12);
    expect(words(fix)).toBeLessThanOrEqual(12);
    expect(`${line} ${fix}`).not.toMatch(JARGON);
    expect(causeText(cause)).toBe(`${line} ${fix}`);
  });

  it("every fix names a control the setup really has", () => {
    const controls = ["Choose the file", "Check it works", "Advanced"];
    for (const cause of causes) expect(controls.some((c) => SETUP_CAUSES[cause].fix.includes(c))).toBe(true);
  });
});

describe("setupRows", () => {
  it("a new user: only the optional AI row is done and nothing is red", () => {
    expect(setupRows(NOTHING)).toEqual({ program: { state: "todo" }, ai: { state: "done", line: SETUP_LINES.aiDefault }, check: { state: "todo" } });
    expect(rowsDone(setupRows(NOTHING))).toBe(1);
  });

  it("row 1: found is a tick; a search that found nothing and a file that cannot start are red", () => {
    expect(setupRows({ ...NOTHING, hasCommand: true, installed: true }).program).toEqual({ state: "done", line: SETUP_LINES.found });
    expect(setupRows({ ...NOTHING, searchedNotFound: true }).program).toEqual({ state: "problem", line: SETUP_LINES.notFound });
    expect(setupRows({ ...NOTHING, hasCommand: true, installed: false }).program).toEqual({ state: "problem", line: SETUP_LINES.badFile });
    // A saved location wins over an earlier empty search.
    expect(setupRows({ ...NOTHING, hasCommand: true, installed: true, searchedNotFound: true }).program.state).toBe("done");
  });

  it("row 2: a tick either way, for a saved AI or for the program's own choice", () => {
    expect(setupRows({ ...NOTHING, hasModel: true }).ai).toEqual({ state: "done", line: SETUP_LINES.aiChosen });
    expect(setupRows({ ...ALL, hasModel: false }).ai).toEqual({ state: "done", line: SETUP_LINES.aiDefault });
  });

  it("row 3 does not wait for an AI", () => {
    expect(setupRows({ ...ALL, hasModel: false }).check).toEqual({ state: "done", line: SETUP_LINES.ready });
  });

  it("row 3: a tick needs the switch on and a passed check or a ready server", () => {
    expect(setupRows(ALL).check).toEqual({ state: "done", line: SETUP_LINES.ready });
    expect(setupRows({ ...ALL, ready: false, check: { ok: true } }).check.state).toBe("done");
    // A passed check brings the version the program reported.
    expect(setupRows({ ...ALL, check: { ok: true, version: "1.2.3" } }).check).toEqual({ state: "done", line: SETUP_LINES.ready, note: "Version 1.2.3" });
    expect(setupRows({ ...ALL, enabled: false }).check.state).toBe("todo");
    expect(setupRows({ ...ALL, ready: false }).check.state).toBe("todo");
    expect(rowsDone(setupRows(ALL))).toBe(3);
  });

  it("row 3: a failed check is one red line with its fix, even over a ready server", () => {
    expect(setupRows({ ...ALL, check: { ok: false, cause: "wrong-file" } }).check).toEqual({ state: "problem", line: causeText("wrong-file") });
    // A failure with no cause still says something useful.
    expect(setupRows({ ...ALL, check: { ok: false } }).check.line).toBe(causeText("will-not-start"));
  });

  it("every line the rows can show is 12 words or fewer and in plain words", () => {
    for (const line of [...Object.values(SETUP_LINES), ...Object.values(SETUP_QUESTIONS)]) {
      expect(words(line)).toBeLessThanOrEqual(12);
      expect(line).not.toMatch(JARGON);
    }
  });
});
