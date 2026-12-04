/**
 * server/communications/triage.ts — deterministic local triage. No model, no
 * network, no remote change. A rule only ever yields a LABEL in a dry-run
 * report; nothing is moved, labelled, sent or created in any mailbox.
 *
 * First matching rule wins; built-ins come after rules from the optional
 * user file (edited by hand, never written by the server).
 */
import { z } from "zod/v3";
import { COMM_SOURCE_KINDS, type CommItem, type TriageCategory, type TriageResult, type TriageRule } from "../../shared/communications.js";
import { isAutomatedSender } from "../brief/mail.js";

export const CATEGORIES: readonly TriageCategory[] = ["urgent", "needs-reply", "meeting", "fyi", "automated"];

export const BUILT_IN_RULES: readonly TriageRule[] = [
  { id: "builtin-urgent", label: "Urgent wording", category: "urgent", terms: ["urgent", "asap", "immediately", "outage", "sev1", "sev-1", "p0", "deadline today"], fields: ["subject", "preview"] },
  { id: "builtin-meeting", label: "Meeting wording", category: "meeting", terms: ["invitation:", "meeting", "reschedul", "calendar", "teams meeting", "zoom"], fields: ["subject"] },
  { id: "builtin-reply", label: "A question or request to you", category: "needs-reply", terms: ["?", "can you", "could you", "please review", "please confirm", "let me know", "thoughts"], fields: ["subject", "preview"] },
];

export const RuleFileSchema = z.object({
  rules: z
    .array(
      z.object({
        id: z.string().regex(/^[a-z0-9][a-z0-9-]{0,39}$/),
        label: z.string().min(1).max(80),
        category: z.enum(["urgent", "needs-reply", "meeting", "fyi", "automated"]),
        terms: z.array(z.string().min(1).max(80)).min(1).max(20),
        fields: z.array(z.enum(["from", "subject", "preview"])).min(1).max(3).default(["subject", "preview"]),
        kinds: z.array(z.enum(COMM_SOURCE_KINDS)).optional(),
      }),
    )
    .max(50),
});

/** Parse the optional rules file text. Problems are returned, never thrown; bad rules are skipped. */
export function parseRuleFile(text: string): { rules: TriageRule[]; problems: string[] } {
  if (text.length > 64 * 1024) return { rules: [], problems: ["rules file is larger than 64 KB; ignored"] };
  let json: unknown;
  try {
    json = JSON.parse(text);
  } catch {
    return { rules: [], problems: ["rules file is not valid JSON; ignored"] };
  }
  const r = RuleFileSchema.safeParse(json);
  if (!r.success) return { rules: [], problems: [`rules file is invalid (${r.error.issues[0]?.path.join(".") ?? ""}: ${r.error.issues[0]?.message ?? "bad"}); ignored`] };
  return { rules: r.data.rules as TriageRule[], problems: [] };
}

function matches(rule: TriageRule, item: CommItem): string | undefined {
  if (rule.kinds && !rule.kinds.includes(item.sourceKind)) return undefined;
  for (const f of rule.fields) {
    const hay = item[f].toLowerCase();
    const t = rule.terms.find((x) => hay.includes(x.toLowerCase()));
    if (t) return `"${t}" in ${f}`;
  }
  return undefined;
}

export function triageItem(item: CommItem, userRules: readonly TriageRule[]): TriageResult {
  for (const rule of [...userRules, ...BUILT_IN_RULES.slice(0, 1)]) {
    const why = matches(rule, item);
    if (why) return { itemId: item.id, category: rule.category, ruleId: rule.id, reason: `${rule.label}: ${why}` };
  }
  if (isAutomatedSender(item.from, item.from)) return { itemId: item.id, category: "automated", ruleId: "builtin-automated", reason: "Sender looks automated" };
  for (const rule of BUILT_IN_RULES.slice(1)) {
    const why = matches(rule, item);
    if (why) return { itemId: item.id, category: rule.category, ruleId: rule.id, reason: `${rule.label}: ${why}` };
  }
  return { itemId: item.id, category: "fyi", ruleId: "builtin-default", reason: "No rule matched" };
}

export function triageAll(items: readonly CommItem[], userRules: readonly TriageRule[]): { results: TriageResult[]; counts: Record<TriageCategory, number> } {
  const counts: Record<TriageCategory, number> = { urgent: 0, "needs-reply": 0, meeting: 0, fyi: 0, automated: 0 };
  const results = items.map((i) => triageItem(i, userRules));
  for (const r of results) counts[r.category]++;
  return { results, counts };
}
