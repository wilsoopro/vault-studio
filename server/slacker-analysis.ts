/**
 * server/slacker-analysis.ts — the pure half of the Slacker tab (edition 3,
 * package A): the prompt template, the stage heuristic, recipe parsing and
 * the derived "analysis" view of one run. No I/O except reading a recipe
 * file the caller names; server/slacker.ts owns processes and routes.
 *
 * Nothing here invents data: every Screens / APIs / Impact entry is a line
 * or step that the run's own output or saved recipe contains. The UI labels
 * it "derived from the run log".
 */
import fs from "node:fs";
import path from "node:path";
import type { SlackerAnalysis, SlackerRecipeSummary, SlackerRunRecord, SlackerStage } from "../shared/types.js";
import { RECIPE_NAME_RE } from "../shared/slacker-names.js";

export { RECIPE_NAME_RE };
/** Largest recipe file read (a recipe is a small JSON document). */
const MAX_RECIPE_BYTES = 1024 * 1024;

/**
 * The prompt sent on stdin when the user gives a site. It asks the CLI to
 * follow the four documented stages (Orient -> Capture -> Prove -> Freeze) and
 * to PRINT a heading line for each, which is what makes the stage strip work
 * (see detectStage), then to finish with an IMPACT heading the Impact tab
 * reads (see extractImpact). {site}, {goal} and {recipeName} are filled in by
 * buildSlackerPrompt; the user's text is data inside the prompt, never argv.
 */
export const SLACKER_PROMPT_TEMPLATE =
  "Reverse-engineer {site} for this goal: {goal}. Work in four stages and print a heading line for each: " +
  "ORIENT (list the screens/pages the goal needs), " +
  "CAPTURE (record the real network calls behind them), " +
  "PROVE (replay each call standalone and show the proof), " +
  "FREEZE (save a programmatic recipe if possible, else an agentic recipe, named {recipeName}). " +
  "Finish with a heading IMPACT and 5-10 plain sentences: what the recipe reads or writes, what login/credentials it needs, " +
  "how fragile it is (what breaks it), who it helps and the time it saves, and any rate-limit or terms-of-use risk.";

export function buildSlackerPrompt(v: { site: string; goal: string; recipeName: string }): string {
  // Replace with functions so a "$&" in the user's goal is not a replacement pattern.
  return SLACKER_PROMPT_TEMPLATE.replace("{site}", () => v.site)
    .replace("{goal}", () => v.goal.replace(/\s+/g, " ").trim())
    .replace("{recipeName}", () => v.recipeName);
}

/** An http(s) URL with no embedded user:password, or an error message. */
export function checkSite(raw: unknown): { site: string } | { error: string } {
  if (typeof raw !== "string" || raw.trim() === "") return { error: "site is required" };
  const s = raw.trim();
  if (s.length > 2048) return { error: "site is longer than 2048 characters" };
  let u: URL;
  try {
    u = new URL(/^[a-z][a-z0-9+.-]*:\/\//i.test(s) ? s : `https://${s}`);
  } catch {
    return { error: "site is not a URL (e.g. https://example.com/reports)" };
  }
  if (u.protocol !== "https:" && u.protocol !== "http:") return { error: "site must be an http:// or https:// address" };
  if (u.username || u.password) return { error: "site must not carry a user name or password; sign in through the browser instead" };
  return { site: u.toString() };
}

/** A recipe name from the site's host and the goal's first words (lowercase, [a-z0-9_]); shared with the page. */
export { deriveRecipeName } from "../shared/slacker-names.js";

/* ------------------------------ stage heuristic ------------------------------ */

const STAGE_HEADS: readonly [SlackerStage, RegExp][] = [
  ["orient", /^orient/i],
  ["capture", /^captur/i],
  ["prove", /^(prov(e|ing)|proof|replay)/i],
  ["freeze", /^(freez|sav(e|ed|ing)\b|recipe saved)/i],
];

/** A line with leading markup (#, **, >, "1.", "[", "Stage 2:") removed. */
function headOf(line: string): string {
  return line
    .replace(/^[\s#*_>=`|[\](){}\-\u2013\u2014.:0-9]+/, "")
    .replace(/^(stage|step|phase)\s*\d*\s*[:.)\-\u2013\u2014]?\s*/i, "");
}

/**
 * HEURISTIC: which of the four stages a line of stdout announces, or null.
 * It only looks at the START of a line (after markdown/numbering), because
 * the prompt asks the CLI to print a heading per stage; a sentence that
 * merely mentions "capture" mid-line is not a stage change, and an echoed
 * prompt (which starts "Reverse-engineer ...") never matches. "Replay" counts
 * as Prove and "Saved ..." as Freeze, the words the CLI uses for those
 * steps. It can be wrong: it is a progress hint, never a result.
 */
export function detectStage(line: string): SlackerStage | null {
  const head = headOf(line);
  for (const [stage, re] of STAGE_HEADS) if (re.test(head)) return stage;
  return null;
}

/** Forward-only: a later heading for an earlier stage does not move the strip back. */
export class StageTracker {
  current: SlackerStage | null = null;
  /** The stage this line moves to, or null when it does not advance. */
  advance(line: string): SlackerStage | null {
    const s = detectStage(line);
    if (!s) return null;
    const order = ["orient", "capture", "prove", "freeze"];
    if (this.current && order.indexOf(s) <= order.indexOf(this.current)) return null;
    this.current = s;
    return s;
  }
}

/* --------------------------------- recipes --------------------------------- */

type Json = Record<string, unknown>;

function summarise(file: string, doc: Json | null, mtime?: Date): SlackerRecipeSummary {
  const base = path.basename(file, ".json");
  if (!doc) return { name: base, file, type: "unreadable", description: "Could not parse this recipe JSON.", exportable: false, steps: 0 };
  const type = typeof doc["type"] === "string" ? (doc["type"] as string) : "agentic";
  const named = typeof doc["name"] === "string" && RECIPE_NAME_RE.test(doc["name"] as string) ? (doc["name"] as string) : base;
  const created = typeof doc["created_at"] === "string" ? (doc["created_at"] as string) : mtime?.toISOString();
  return {
    name: named,
    file,
    type,
    description: typeof doc["description"] === "string" ? (doc["description"] as string).slice(0, 500) : "",
    exportable: type === "programmatic",
    ...(created ? { createdAt: created } : {}),
    steps: Array.isArray(doc["steps"]) ? (doc["steps"] as unknown[]).length : 0,
  };
}

/** One recipe file (a regular file, at most 1 MB): its summary and parsed JSON (null when unreadable). */
export function readRecipeFile(dir: string, file: string): { summary: SlackerRecipeSummary; doc: Json | null } | null {
  const full = path.join(dir, file);
  let st: fs.Stats;
  try {
    st = fs.lstatSync(full);
  } catch {
    return null;
  }
  if (!st.isFile() || st.size > MAX_RECIPE_BYTES) return null;
  let doc: Json | null = null;
  try {
    const parsed = JSON.parse(fs.readFileSync(full, "utf8")) as unknown;
    doc = parsed && typeof parsed === "object" && !Array.isArray(parsed) ? (parsed as Json) : null;
  } catch {
    doc = null; // a half-written recipe is listed as unreadable, not hidden
  }
  return { summary: summarise(file, doc, st.mtime), doc };
}

/** Every <dir>/*.json recipe (at most 200), by name. A missing folder is an empty list. */
export function listRecipes(dir: string): SlackerRecipeSummary[] {
  let names: string[];
  try {
    names = fs.readdirSync(dir).filter((f) => f.toLowerCase().endsWith(".json")).slice(0, 200);
  } catch {
    return [];
  }
  return names
    .map((f) => readRecipeFile(dir, f)?.summary)
    .filter((r): r is SlackerRecipeSummary => r !== undefined)
    .sort((a, b) => a.name.localeCompare(b.name));
}

/** A recipe by its name or file stem; `name` must already match RECIPE_NAME_RE. */
export function findRecipe(dir: string, name: string): { summary: SlackerRecipeSummary; doc: Json | null } | null {
  const direct = readRecipeFile(dir, `${name}.json`);
  if (direct) return direct;
  const hit = listRecipes(dir).find((r) => r.name === name);
  return hit ? readRecipeFile(dir, hit.file) : null;
}

/* --------------------------------- analysis --------------------------------- */

const VERB = "GET|POST|PUT|PATCH|DELETE|HEAD|OPTIONS";
/** "GET https://host/path" or "POST /api/x" anywhere in a line. */
const VERB_URL_RE = new RegExp(`\\b(${VERB})\\s+((?:https?://|/)[^\\s"'<>\`)\\]]+)`, "g");
/** JSON-ish {"method": "GET", ..., "url": "..."} (either order). */
const JSON_PAIR_RES = [
  new RegExp(`"method"\\s*:\\s*"(${VERB})"[^{}]{0,400}?"url"\\s*:\\s*"([^"]+)"`, "gi"),
  new RegExp(`"url"\\s*:\\s*"([^"]+)"[^{}]{0,400}?"method"\\s*:\\s*"(${VERB})"`, "gi"),
];
const URL_RE = /https?:\/\/[^\s"'<>`)\]]+/g;
const PATH_RE = /(?:https?:\/\/[^\s"'<>`)\]]+|(?<![\w/])\/[A-Za-z0-9._~\-/%]+(?:\?[^\s"'<>`)\]]*)?)/;
const tidyUrl = (u: string) => u.replace(/[.,;:]+$/, "");
const MAX_ITEMS = 200;

type Api = SlackerAnalysis["apis"][number];
type Screen = SlackerAnalysis["uiMap"][number];

function addApi(out: Api[], seen: Set<string>, method: string, url: string, source: Api["source"]): void {
  const m = method.toUpperCase();
  const u = tidyUrl(url);
  const key = `${m} ${u}`;
  if (!u || seen.has(key) || out.length >= MAX_ITEMS) return;
  // A bare URL from the recipe is dropped when the same URL is already known with a verb.
  if (!m && out.some((a) => a.url === u)) return;
  seen.add(key);
  out.push({ method: m, url: u, source });
}

function apisIn(text: string, source: Api["source"], out: Api[], seen: Set<string>, bareUrls: boolean): void {
  for (const m of text.matchAll(VERB_URL_RE)) addApi(out, seen, m[1]!, m[2]!, source);
  for (const m of text.matchAll(JSON_PAIR_RES[0]!)) addApi(out, seen, m[1]!, m[2]!, source);
  for (const m of text.matchAll(JSON_PAIR_RES[1]!)) addApi(out, seen, m[2]!, m[1]!, source);
  if (bareUrls) for (const m of text.matchAll(URL_RE)) addApi(out, seen, "", m[0], source);
}

/** The stdout text of a run (stderr is the CLI's own logging). */
export function stdoutOf(rec: Pick<SlackerRunRecord, "log">): string {
  return rec.log.filter((c) => c.s === "o").map((c) => c.t).join("");
}

/** The lines between the ORIENT heading and the next stage heading. */
function orientSection(lines: string[]): string[] {
  const start = lines.findIndex((l) => detectStage(l) === "orient");
  if (start < 0) return [];
  const out: string[] = [];
  for (const l of lines.slice(start + 1)) {
    const s = detectStage(l);
    if (s && s !== "orient") break;
    out.push(l);
  }
  return out;
}

/**
 * The Impact text: everything after the LAST line that starts with an
 * "IMPACT" heading (the last, so an echoed prompt does not win), including
 * any text on the heading line after "IMPACT:". Null when there is none.
 */
export function extractImpact(stdout: string): string | null {
  const lines = stdout.split(/\r?\n/);
  let at = -1;
  for (let i = lines.length - 1; i >= 0; i--) {
    if (/^impact\b/i.test(headOf(lines[i]!))) {
      at = i;
      break;
    }
  }
  if (at < 0) return null;
  const rest = headOf(lines[at]!).replace(/^impact\b[\s*_:.\-\u2013\u2014]*/i, "");
  const text = [rest, ...lines.slice(at + 1)].join("\n").trim();
  return text ? text.slice(0, 4000) : null;
}

/** The derived Screens / APIs / Recipe / Impact view of one run. */
export function analyseRun(rec: SlackerRunRecord, recipe: { summary: SlackerRecipeSummary; doc: Json | null } | null): SlackerAnalysis {
  const stdout = stdoutOf(rec);
  const lines = stdout.split(/\r?\n/);
  const apis: Api[] = [];
  const seen = new Set<string>();
  const steps = recipe?.doc && Array.isArray(recipe.doc["steps"]) ? (recipe.doc["steps"] as unknown[]) : [];
  for (const step of steps) apisIn(JSON.stringify(step), "recipe", apis, seen, true);
  apisIn(stdout, "log", apis, seen, false);

  const uiMap: Screen[] = [];
  const labels = new Set<string>();
  const addScreen = (label: string, source: Screen["source"]) => {
    const l = label.replace(/\s+/g, " ").trim().slice(0, 200);
    if (!l || labels.has(l.toLowerCase()) || uiMap.length >= 50) return;
    labels.add(l.toLowerCase());
    const p = PATH_RE.exec(l)?.[0];
    uiMap.push({ label: l, ...(p ? { path: tidyUrl(p) } : {}), source });
  };
  for (const l of orientSection(lines)) {
    const m = /^\s*(?:[-*\u2022]|\d+[.)])\s+(.+)$/.exec(l);
    if (m) addScreen(m[1]!.replace(/\*\*/g, ""), "log");
  }
  const stepList = steps.slice(0, 100).map((s) => {
    const o = s && typeof s === "object" ? (s as Json) : {};
    return { tool: typeof o["tool"] === "string" ? (o["tool"] as string) : "", intent: typeof o["intent"] === "string" ? (o["intent"] as string).slice(0, 500) : "" };
  });
  for (const s of stepList) if (/\b(page|screen|view|tab|navigate|open)\b/i.test(s.intent) || /https?:\/\//i.test(s.intent)) addScreen(s.intent, "recipe");

  return {
    runId: rec.id,
    uiMap,
    apis,
    recipe: recipe ? { ...recipe.summary, stepList } : null,
    impact: extractImpact(stdout),
  };
}
