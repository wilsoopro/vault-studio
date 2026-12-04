/**
 * server/insights/analyze.ts — what the first prompts of your sessions say
 * (wave 3, #11). Pure functions: no fs, no network, no logging.
 *
 * From the first user message of each session it answers:
 *  1. how much each assistant is used (counts per source);
 *  2. what you keep asking (repeated prompts, after volatile tokens such as
 *     numbers, paths, URLs, dates and ids are normalised away);
 *  3. which words recur (themes, stop words removed);
 *  4. which repeated asks should become a reusable skill (a SKILL.md draft
 *     the user can stage as an evolve proposal);
 *  5. a per-day timeline.
 * Prompts a tool generates (warm-ups, pings, "you are a helpful ...") are
 * not the user's intent and are dropped first.
 */
import type { InsightsRepeated, InsightsSkillCandidate } from "../../shared/types.js";

export interface AnalyzeRow {
  source: string;
  text: string;
  ts: number;
}

const MACHINE_PREFIXES = ["warmup", "say pong", "reply ok", "ping. say pong", "you are a helpful", "reply with the single word", "<local-command-caveat>", "<command-name>", "<system-reminder>"];
const MACHINE_EXACT = new Set(['"', "ok", "pong", "ping", "test", "hi", "hello"]);

export function isMachinePrompt(text: string): boolean {
  const t = text.toLowerCase().trim();
  return MACHINE_EXACT.has(t) || MACHINE_PREFIXES.some((p) => t.startsWith(p));
}

/** Collapse near-identical prompts ("fix bug 41" / "fix bug 42") into one stem. */
export function normaliseStem(text: string): string {
  let t = text.toLowerCase().trim();
  t = t.replace(/https?:\/\/\S+/g, "<url>");
  t = t.replace(/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/g, "<id>");
  t = t.replace(/\b\d{4}-\d{2}-\d{2}\b/g, "<date>");
  t = t.replace(/\b[a-z]:\\[^\s"']+/g, "<path>");
  t = t.replace(/(?:^|\s)\.{0,2}\/[^\s"']+/g, (m) => `${m.startsWith(" ") ? " " : ""}<path>`);
  t = t.replace(/\b\d+\b/g, "<n>");
  t = t.replace(/[.!?]+$/, "");
  return t.replace(/\s+/g, " ").trim().slice(0, 140);
}

const STOPWORDS = new Set(
  (
    "the a an and or but if then to of in on for with at by from up out is are was were be been being do does did have has had this that these those " +
    "i you it we they me my your can could would should will shall may might must please want need get got make made use using used add added set so as " +
    "into now just also like what when where why how which who all any some not no yes ok okay let lets go going here there thing things way able back still " +
    "one two more much its im ive dont"
  ).split(" "),
);

function words(text: string): string[] {
  return text
    .toLowerCase()
    .replace(/https?:\/\/\S+/g, " ")
    .replace(/[^a-z0-9\s-]/g, " ")
    .split(/\s+/)
    .filter((w) => w.length >= 3 && !STOPWORDS.has(w) && !/\d/.test(w));
}

/** A kebab-case skill name: lowercase, hyphens, at most six words / 64 chars. */
function skillName(stem: string): string {
  const parts = stem
    .replace(/<[a-z]+>/g, " ")
    .toLowerCase()
    .replace(/[^a-z0-9\s-]/g, " ")
    .split(/\s+/)
    .filter((w) => w && !STOPWORDS.has(w))
    .slice(0, 6);
  return parts.join("-").replace(/-+/g, "-").replace(/^-|-$/g, "").slice(0, 64) || "repeated-ask";
}

function skillMarkdown(name: string, description: string, examples: string[]): string {
  const title = name
    .split("-")
    .map((w) => (w ? w[0]!.toUpperCase() + w.slice(1) : w))
    .join(" ");
  return [
    "---",
    `name: ${name}`,
    `description: ${description.replace(/\n/g, " ")}`,
    "---",
    "",
    `# ${title}`,
    "",
    "## When to use",
    "",
    "When the user asks for this again (it keeps coming up across sessions).",
    "",
    "## Steps",
    "",
    "1. Confirm what the user wants this time and anything that differs from last time.",
    "2. Do the work the same way each time; note any project-specific checks here.",
    "3. Report what was done and what is left.",
    "",
    "## Examples of how it was asked",
    "",
    ...examples.map((e) => `- ${e}`),
    "",
  ].join("\n");
}

export interface Analysis {
  total: number;
  bySource: Record<string, number>;
  repeated: InsightsRepeated[];
  themes: { term: string; count: number }[];
  skillCandidates: InsightsSkillCandidate[];
  timeline: { date: string; count: number }[];
}

/** At most this many repeated stems / themes / skill candidates are reported. */
const TOP = { repeated: 20, themes: 20, skills: 10 } as const;
/** An ask must recur this often before it is offered as a skill. */
const SKILL_MIN = 3;

export function analyzePrompts(input: readonly AnalyzeRow[]): Analysis {
  const rows = input.filter((r) => r.text.trim() && !isMachinePrompt(r.text));
  const bySource: Record<string, number> = {};
  for (const r of rows) bySource[r.source] = (bySource[r.source] ?? 0) + 1;

  const groups = new Map<string, { count: number; example: string; sources: Set<string>; examples: string[] }>();
  for (const r of rows) {
    const stem = normaliseStem(r.text);
    if (!stem) continue;
    const g = groups.get(stem) ?? { count: 0, example: r.text, sources: new Set<string>(), examples: [] };
    g.count++;
    g.sources.add(r.source);
    if (g.examples.length < 3 && !g.examples.includes(r.text)) g.examples.push(r.text);
    groups.set(stem, g);
  }
  const repeated = [...groups.entries()]
    .filter(([, g]) => g.count >= 2)
    .sort((a, b) => b[1].count - a[1].count || (a[0] < b[0] ? -1 : 1))
    .slice(0, TOP.repeated)
    .map(([stem, g]): InsightsRepeated => ({ stem, count: g.count, example: g.example, sources: [...g.sources].sort() }));

  const termCounts = new Map<string, number>();
  for (const r of rows) for (const w of new Set(words(r.text))) termCounts.set(w, (termCounts.get(w) ?? 0) + 1);
  const themes = [...termCounts.entries()]
    .filter(([, n]) => n >= 2)
    .sort((a, b) => b[1] - a[1] || (a[0] < b[0] ? -1 : 1))
    .slice(0, TOP.themes)
    .map(([term, count]) => ({ term, count }));

  const usedNames = new Set<string>();
  const skillCandidates: InsightsSkillCandidate[] = [];
  for (const r of repeated) {
    if (r.count < SKILL_MIN || skillCandidates.length >= TOP.skills) continue;
    let name = skillName(r.stem);
    for (let n = 2; usedNames.has(name); n++) name = `${skillName(r.stem).slice(0, 60)}-${n}`;
    usedNames.add(name);
    const g = groups.get(r.stem)!;
    const description = `Use when asked to "${r.example.slice(0, 120)}" (asked ${r.count} times, in ${r.sources.join(", ")}).`;
    skillCandidates.push({ name, description, occurrences: r.count, sources: r.sources, examples: g.examples, skillMarkdown: skillMarkdown(name, description, g.examples) });
  }

  const days = new Map<string, number>();
  for (const r of rows) {
    const d = new Date(r.ts).toISOString().slice(0, 10);
    days.set(d, (days.get(d) ?? 0) + 1);
  }
  const timeline = [...days.entries()].sort((a, b) => (a[0] < b[0] ? -1 : 1)).map(([date, count]) => ({ date, count }));

  return { total: rows.length, bySource, repeated, themes, skillCandidates, timeline };
}
