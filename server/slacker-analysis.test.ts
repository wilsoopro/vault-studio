/**
 * server/slacker-analysis.test.ts — edition 3 (package A): the pure half of
 * the Slacker tab. The prompt template (one constant), the site / name
 * checks, the stage HEURISTIC (line-start headings only, forward only) and
 * the derived analysis (APIs, screens, impact) from a fixture log.
 */
import { describe, expect, it } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import {
  RECIPE_NAME_RE,
  SLACKER_PROMPT_TEMPLATE,
  StageTracker,
  analyseRun,
  buildSlackerPrompt,
  checkSite,
  deriveRecipeName,
  detectStage,
  extractImpact,
  listRecipes,
} from "./slacker-analysis.js";
import type { SlackerRunRecord } from "../shared/types.js";

describe("prompt template", () => {
  it("asks for the four stage headings, the recipe name and an IMPACT section", () => {
    for (const word of ["ORIENT", "CAPTURE", "PROVE", "FREEZE", "IMPACT", "{site}", "{goal}", "{recipeName}"]) expect(SLACKER_PROMPT_TEMPLATE).toContain(word);
    expect(SLACKER_PROMPT_TEMPLATE).toContain("programmatic recipe if possible, else an agentic recipe");
    expect(SLACKER_PROMPT_TEMPLATE).toContain("rate-limit or terms-of-use risk");
  });

  it("fills the placeholders literally (a $& in the goal is not a replacement pattern) and folds whitespace", () => {
    const p = buildSlackerPrompt({ site: "https://example.com/", goal: "read  the $& table\nfor today", recipeName: "example_read" });
    expect(p.startsWith("Reverse-engineer https://example.com/ for this goal: read the $& table for today.")).toBe(true);
    expect(p).toContain("named example_read)");
    expect(p).not.toMatch(/\{(site|goal|recipeName)\}/);
  });
});

describe("site and recipe name checks", () => {
  it("accepts http(s), adds https:// to a bare host, refuses other schemes and embedded credentials", () => {
    expect(checkSite("example.com/reports")).toEqual({ site: "https://example.com/reports" });
    expect(checkSite("http://localhost:8080/x")).toEqual({ site: "http://localhost:8080/x" });
    expect(checkSite("ftp://example.com")).toHaveProperty("error");
    expect(checkSite("javascript:alert(1)")).toHaveProperty("error");
    expect(checkSite("https://user:pw@example.com")).toHaveProperty("error");
    expect(checkSite("")).toHaveProperty("error");
  });

  it("derives a safe recipe name from host + goal", () => {
    const n = deriveRecipeName("https://www.reports.example.com/x", "Read the capacity table for today!");
    expect(n).toBe("reports_example_read_the_capacity_table");
    expect(RECIPE_NAME_RE.test(n)).toBe(true);
    expect(RECIPE_NAME_RE.test(deriveRecipeName("not a url", "?!"))).toBe(true);
    expect(RECIPE_NAME_RE.test("../etc")).toBe(false);
  });
});

describe("stage heuristic", () => {
  it("matches a heading at the start of a line, after markdown or numbering", () => {
    expect(detectStage("## ORIENT")).toBe("orient");
    expect(detectStage("**Capture**: recording calls")).toBe("capture");
    expect(detectStage("Stage 3: Prove")).toBe("prove");
    expect(detectStage("Replaying GET /api")).toBe("prove");
    expect(detectStage("4. FREEZE")).toBe("freeze");
    expect(detectStage("Saved recipe demo")).toBe("freeze");
  });

  it("ignores a stage word mid-line and an echoed prompt", () => {
    expect(detectStage("I will now capture the traffic")).toBeNull();
    expect(detectStage(buildSlackerPrompt({ site: "https://x.test/", goal: "g", recipeName: "r" }))).toBeNull();
    expect(detectStage("")).toBeNull();
  });

  it("only moves forward", () => {
    const t = new StageTracker();
    expect(t.advance("ORIENT")).toBe("orient");
    expect(t.advance("PROVE")).toBe("prove");
    expect(t.advance("CAPTURE")).toBeNull();
    expect(t.advance("FREEZE")).toBe("freeze");
  });
});

const FIXTURE_LOG = [
  "Reverse-engineer https://x.test/ ... Finish with a heading IMPACT and 5-10 plain sentences",
  "## ORIENT",
  "- Capacity page /reports/capacity",
  "- **Daily table** screen https://x.test/reports/today.",
  "## CAPTURE",
  "Observed GET https://x.test/api/capacity?date=today, then POST /api/query",
  '{"method": "PUT", "url": "https://x.test/api/save"}',
  "## PROVE",
  "Replayed GET https://x.test/api/capacity?date=today standalone",
  "## FREEZE",
  "## IMPACT",
  "Reads the capacity table.",
  "Needs a browser session.",
  "",
].join("\n");

function record(log: string): SlackerRunRecord {
  return { id: "1-abcd", goal: "g", startedAt: "2026-01-01T00:00:00Z", log: [{ s: "o", t: log }, { s: "e", t: "GET https://stderr.test/ignored\n" }], recipeBefore: [], recipeAfter: [] };
}

describe("analysis", () => {
  it("takes the text after the LAST impact heading, or null", () => {
    expect(extractImpact(FIXTURE_LOG)).toBe("Reads the capacity table.\nNeeds a browser session.");
    expect(extractImpact("IMPACT: one line only")).toBe("one line only");
    expect(extractImpact("no heading here")).toBeNull();
  });

  it("extracts verb + URL pairs from stdout (deduped, not stderr) and the ORIENT list as screens", () => {
    const a = analyseRun(record(FIXTURE_LOG), null);
    expect(a.apis).toEqual([
      { method: "GET", url: "https://x.test/api/capacity?date=today", source: "log" },
      { method: "POST", url: "/api/query", source: "log" },
      { method: "PUT", url: "https://x.test/api/save", source: "log" },
    ]);
    expect(a.uiMap).toEqual([
      { label: "Capacity page /reports/capacity", path: "/reports/capacity", source: "log" },
      { label: "Daily table screen https://x.test/reports/today.", path: "https://x.test/reports/today", source: "log" },
    ]);
    expect(a.recipe).toBeNull();
    expect(a.impact).toContain("capacity table");
  });

  it("reads APIs and screens from recipe steps too, marked source recipe", () => {
    const doc = { steps: [{ tool: "http", intent: "Open the report page https://x.test/r" }, { tool: "http", intent: "DELETE https://x.test/api/item" }] };
    const a = analyseRun(record(""), { summary: { name: "r", file: "r.json", type: "agentic", description: "", exportable: false, steps: 2 }, doc });
    expect(a.apis).toContainEqual({ method: "", url: "https://x.test/r", source: "recipe" });
    expect(a.apis).toContainEqual({ method: "DELETE", url: "https://x.test/api/item", source: "recipe" });
    expect(a.uiMap[0]).toEqual({ label: "Open the report page https://x.test/r", path: "https://x.test/r", source: "recipe" });
    expect(a.recipe?.stepList).toEqual([{ tool: "http", intent: "Open the report page https://x.test/r" }, { tool: "http", intent: "DELETE https://x.test/api/item" }]);
  });
});

describe("recipe listing", () => {
  it("lists agentic (default) vs programmatic (exportable), and an unreadable file instead of hiding it", () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "vs-recipes-"));
    try {
      fs.writeFileSync(path.join(dir, "a.json"), JSON.stringify({ name: "a", description: "d", steps: [{}, {}] }));
      fs.writeFileSync(path.join(dir, "b.json"), JSON.stringify({ name: "b", type: "programmatic", steps: [], created_at: "2026-02-02T00:00:00Z" }));
      fs.writeFileSync(path.join(dir, "c.json"), "{ not json");
      fs.writeFileSync(path.join(dir, "notes.txt"), "x");
      const list = listRecipes(dir);
      expect(list.map((r) => [r.name, r.type, r.exportable, r.steps])).toEqual([
        ["a", "agentic", false, 2],
        ["b", "programmatic", true, 0],
        ["c", "unreadable", false, 0],
      ]);
      expect(list[1]!.createdAt).toBe("2026-02-02T00:00:00Z");
      expect(listRecipes(path.join(dir, "missing"))).toEqual([]);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
});
