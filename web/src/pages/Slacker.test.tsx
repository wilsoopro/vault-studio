/**
 * web/src/pages/Slacker.test.tsx — the Site Decoder page's words (rendered
 * with react-dom/server, node): the setup checklist asks the same three
 * questions as Settings and has one button; a run's ending, a past run's
 * outcome and the kind of saved steps are said plainly, with no raw codes.
 */
import { describe, expect, it } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import type { SlackerRecipeSummary, SlackerStatus } from "@shared/types";
import { SETUP_QUESTIONS } from "@shared/slacker-setup";
import { SavedStepsItem, SetupChecklist, endLine, pageSetupRows, runOutcome, stepsKind } from "./Slacker";

const NEW: SlackerStatus = { configured: false, hasCommand: false, hasModel: false, detected: true, installed: false, enabled: false, ready: false, recipesDir: "~/x/recipes", running: false, missingEnv: [] };
const checklist = (s: SlackerStatus): string => renderToStaticMarkup(<SetupChecklist status={s} onSettings={() => {}} />);

describe("SetupChecklist", () => {
  it("a new user: the three questions, only the optional one done, and one button, Finish setup", () => {
    const html = checklist(NEW);
    for (const q of Object.values(SETUP_QUESTIONS)) expect(html).toContain(q);
    // Which AI is already answered: the program chooses until the user picks one.
    expect(html).toContain("1 of 3 done");
    expect(html).toMatch(/data-testid="slacker-setup-ai" data-state="done"/);
    expect(html.match(/<button/g)).toHaveLength(1);
    expect(html).toMatch(/data-testid="slacker-setup-open"[^>]*>Finish setup</);
    // The words only (an icon's markup has a <path> of its own).
    expect(html.replace(/<svg.*?<\/svg>/g, "")).not.toMatch(/\bCLI\b|path|model ID|command/i);
  });

  it("ticks what is answered and marks a program that cannot start", () => {
    const html = checklist({ ...NEW, configured: true, hasCommand: true, hasModel: true, installed: true });
    expect(html).toContain("2 of 3 done");
    expect(html).toMatch(/data-testid="slacker-setup-program" data-state="done"/);
    expect(html).toMatch(/data-testid="slacker-setup-check" data-state="todo"/);
    const bad = checklist({ ...NEW, hasCommand: true });
    expect(bad).toMatch(/data-testid="slacker-setup-program" data-state="problem"/);
    expect(bad).toContain("That file cannot be used. Press Choose the file.");
  });

  it("falls back to `configured` for a server that does not say which half is set", () => {
    const { hasCommand: _c, hasModel: _m, ...old } = NEW;
    const rows = pageSetupRows({ ...old, configured: true, installed: true });
    expect([rows.program.state, rows.ai.state]).toEqual(["done", "done"]);
  });
});

describe("plain endings", () => {
  it.each([
    [0, false, "Finished."],
    [0, true, "Stopped."],
    [3, false, "Stopped with a problem. Open Technical details."],
    [null, undefined, "Stopped with a problem. Open Technical details."],
  ] as const)("endLine(%s, %s) is %s", (code, aborted, text) => {
    expect(endLine(code, aborted)).toBe(text);
  });

  it.each([
    [{ aborted: true, exitCode: 1 }, "stopped"],
    [{}, "running"],
    [{ exitCode: 0 }, "finished"],
    [{ exitCode: 2 }, "had a problem"],
    [{ exitCode: null }, "had a problem"],
  ] as const)("runOutcome(%j) is %s", (run, word) => {
    expect(runOutcome(run)).toBe(word);
  });

  it("names the two kinds of saved steps by what they mean", () => {
    expect(stepsKind("programmatic")).toBe("Runs by itself");
    expect(stepsKind("agentic")).toBe("Needs an AI each time");
    expect(stepsKind("other")).toBe("other");
  });
});

describe("SavedStepsItem", () => {
  const RECIPE: SlackerRecipeSummary = { name: "example_read_table", file: "example_read_table.json", type: "agentic", description: "Reads the capacity table for a date.", exportable: false, steps: 2 };
  const item = (r: SlackerRecipeSummary): string => renderToStaticMarkup(<SavedStepsItem recipe={r} running={false} onUseAgain={() => {}} />);

  it("shows what the steps do as the title, and the raw name small and grey under it", () => {
    const html = item(RECIPE);

    expect(html).toMatch(/<strong data-testid="slacker-recipe-title">Reads the capacity table for a date\.<\/strong>/);
    expect(html).toMatch(/<p class="vs-home-dim vs-slk-recipe-name mono" data-testid="slacker-recipe-name">example_read_table<\/p>/);
  });

  it("with no description the name is the title and is not said twice", () => {
    const html = item({ ...RECIPE, description: "" });

    expect(html).toMatch(/<strong data-testid="slacker-recipe-title">example_read_table<\/strong>/);
    expect(html).not.toContain("slacker-recipe-name");
  });
});
