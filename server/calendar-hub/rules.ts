/**
 * server/calendar-hub/rules.ts — the importance / reminder / draft rules (D9).
 *
 *  - Within one rule every given condition must match (AND). Inside a
 *    keyword or organiser list any entry may match (OR).
 *  - Keywords are case-insensitive whole phrases (word boundaries) in the
 *    title. Organiser is a case-insensitive substring of the organiser's
 *    display name.
 *  - Every matching rule applies: importance is the highest of them
 *    (high > normal > low; default normal), the reminders are the union of
 *    their leads (de-duplicated, first-seen order), and the draft template is
 *    the first matching rule's (list order) that names one.
 *  - A turned-off rule never matches. A cancelled event gets no reminders.
 *
 * Pure: no I/O. Calendar text is data; it is only ever tested, never run.
 */
import type { HubDraftTemplate, HubEventKind, HubImportance, HubLayer, HubRule } from "../../shared/types.js";
import { parseLead } from "../../shared/calendar-hub.js";

export const RULES_MAX = 50;
export const RULE_LEADS_MAX = 5;

/** The event fields a rule looks at. */
export interface RuleEvent {
  title: string;
  organizer: string;
  layer: HubLayer;
  kind: HubEventKind;
  attendees: number;
  canceled?: boolean;
}

export interface RuleOutcome {
  importance: HubImportance;
  /** Normalised leads (e.g. "1d 09:00"), de-duplicated. Empty for a cancelled event. */
  leads: string[];
  draft?: HubDraftTemplate;
  /** Ids of the rules that matched, in list order. */
  matched: string[];
}

const RANK: Record<HubImportance, number> = { low: 0, normal: 1, high: 2 };

/** A lead written one way: trimmed, single-spaced. */
export function normLead(raw: string): string {
  return raw.trim().replace(/\s+/g, " ");
}

const phraseCache = new Map<string, RegExp>();
/** Whole-phrase, case-insensitive: "review" matches "Weekly Review" but not "reviewer". */
function phraseRe(phrase: string): RegExp {
  let re = phraseCache.get(phrase);
  if (!re) {
    const body = phrase
      .trim()
      .split(/\s+/)
      .map((w) => w.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"))
      .join("\\s+");
    re = new RegExp(`(?:^|[^\\p{L}\\p{N}])${body}(?:$|[^\\p{L}\\p{N}])`, "iu");
    if (phraseCache.size > 500) phraseCache.clear();
    phraseCache.set(phrase, re);
  }
  return re;
}

/** Whether every condition the rule gives matches the event. */
export function ruleMatches(rule: HubRule, ev: RuleEvent): boolean {
  if (rule.enabled === false) return false;
  const w = rule.when;
  let conditions = 0;
  if (w.keywords?.length) {
    conditions++;
    if (!w.keywords.some((k) => k.trim() && phraseRe(k).test(ev.title))) return false;
  }
  if (w.organizer?.length) {
    conditions++;
    const org = ev.organizer.toLowerCase();
    if (!org || !w.organizer.some((o) => o.trim() && org.includes(o.trim().toLowerCase()))) return false;
  }
  if (w.layers?.length) {
    conditions++;
    if (!w.layers.includes(ev.layer)) return false;
  }
  if (w.kinds?.length) {
    conditions++;
    if (!w.kinds.includes(ev.kind)) return false;
  }
  if (w.minAttendees !== undefined) {
    conditions++;
    if (ev.attendees < w.minAttendees) return false;
  }
  if (w.maxAttendees !== undefined) {
    conditions++;
    if (ev.attendees > w.maxAttendees) return false;
  }
  // A rule with no condition never matches (it is also refused on save).
  return conditions > 0;
}

/** What the rules say about one event. */
export function applyRules(ev: RuleEvent, rules: readonly HubRule[]): RuleOutcome {
  let importance: HubImportance = "normal";
  let anyImportance = false;
  const leads: string[] = [];
  let draft: HubDraftTemplate | undefined;
  const matched: string[] = [];
  for (const r of rules) {
    if (!ruleMatches(r, ev)) continue;
    matched.push(r.id);
    const imp = r.importance ?? "normal";
    // The highest matching importance wins; with no match the default is normal.
    if (!anyImportance || RANK[imp] > RANK[importance]) importance = imp;
    anyImportance = true;
    for (const l of r.reminders ?? []) {
      const n = normLead(l);
      if (!("error" in parseLead(n)) && !leads.includes(n)) leads.push(n);
    }
    if (draft === undefined && r.draft) draft = r.draft;
  }
  return { importance, leads: ev.canceled ? [] : leads, ...(draft ? { draft } : {}), matched };
}

/** The parts of a rule rulesProblem checks (before the schema parse, for clearer messages). */
export interface RuleLike {
  name?: string;
  when?: Partial<HubRule["when"]>;
  reminders?: readonly string[];
}

/**
 * Why a rule list cannot be saved, or undefined when it can: more than 50
 * rules, a rule with no condition, min above max attendees, more than 5
 * leads, or a lead parseLead refuses.
 */
export function rulesProblem(rules: readonly RuleLike[]): string | undefined {
  if (rules.length > RULES_MAX) return `at most ${RULES_MAX} rules`;
  for (const [i, r] of rules.entries()) {
    const name = typeof r.name === "string" && r.name.trim() ? `"${r.name.trim().slice(0, 40)}"` : `rule ${i + 1}`;
    const w = r.when ?? {};
    const has = Boolean(w.keywords?.length || w.organizer?.length || w.layers?.length || w.kinds?.length || w.minAttendees !== undefined || w.maxAttendees !== undefined);
    if (!has) return `${name} needs at least one condition (keywords, organiser, layers, kinds or attendees)`;
    if (w.minAttendees !== undefined && w.maxAttendees !== undefined && w.minAttendees > w.maxAttendees) return `${name}: the minimum attendees is above the maximum`;
    const leads = r.reminders ?? [];
    if (leads.length > RULE_LEADS_MAX) return `${name}: at most ${RULE_LEADS_MAX} reminders per rule`;
    for (const l of leads) {
      const p = parseLead(normLead(String(l)));
      if ("error" in p) return `${name}: ${p.error}`;
    }
  }
  return undefined;
}
