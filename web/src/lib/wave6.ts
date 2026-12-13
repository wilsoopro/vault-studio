/**
 * web/src/lib/wave6.ts — pure helpers for the wave 6 views (no DOM).
 *
 *  - splitArgv: the CLI panel's input line -> an argv array. Quotes group
 *    words; NOTHING is interpreted (no $, no globs, no pipes): an operator
 *    like `|` or `&&` is just an argument, and the panel says so.
 *  - readNdjson: the CLI run stream, one event per complete line.
 *  - healthTone / serviceState / fixIsLink: what the Health and Services
 *    views show.
 *  - homeDraftProblem / parseArgsJson: Settings → Home checks its draft with
 *    the SAME shared validators the server runs, before the save.
 */
// Relative (as lib/home.ts does), so the vitest run resolves the shared validators without the vite alias.
import { BriefConfigSchema, ConfigSchema, ScheduleConfigSchema, isValidTimeZone, type CliRunEvent, type HealthStatus, type ServiceView } from "../../../shared/types";

/** Shell operators that a user might expect to work; here they are plain arguments. */
const SHELL_LOOKING = /^(\||\|\||&&|;|>|>>|<|&)$|\$\(|`|\$\{?[A-Za-z_]/;

export type SplitResult = { argv: string[]; warning?: string } | { error: string };

export function splitArgv(line: string): SplitResult {
  const argv: string[] = [];
  let cur = "";
  let has = false;
  let quote: '"' | "'" | null = null;
  for (let i = 0; i < line.length; i++) {
    const ch = line[i]!;
    if (quote) {
      if (ch === quote) quote = null;
      else if (ch === "\\" && quote === '"' && (line[i + 1] === '"' || line[i + 1] === "\\")) cur += line[++i];
      else cur += ch;
      continue;
    }
    if (ch === '"' || ch === "'") {
      quote = ch;
      has = true;
      continue;
    }
    if (ch === "\\" && i + 1 < line.length) {
      cur += line[++i];
      has = true;
      continue;
    }
    if (/\s/.test(ch)) {
      if (has) argv.push(cur);
      cur = "";
      has = false;
      continue;
    }
    cur += ch;
    has = true;
  }
  if (quote) return { error: `unbalanced ${quote} quote` };
  if (has) argv.push(cur);
  if (argv.length === 0) return { error: "the command line is empty" };
  const warning = argv.some((a) => SHELL_LOOKING.test(a)) ? "This is not a shell: | ; && > and $( ) are passed to the program as plain arguments." : undefined;
  return warning ? { argv, warning } : { argv };
}

/** Parse every COMPLETE line in rest+chunk; the partial tail is returned as `rest`. */
export function readNdjson(rest: string, chunk: string): { events: CliRunEvent[]; rest: string } {
  const buf = rest + chunk;
  const lines = buf.split("\n");
  const tail = lines.pop() ?? "";
  const events: CliRunEvent[] = [];
  for (const l of lines) {
    if (!l.trim()) continue;
    try {
      const ev = JSON.parse(l) as CliRunEvent;
      if (ev && typeof ev === "object" && typeof (ev as { type?: unknown }).type === "string") events.push(ev);
    } catch {
      /* a malformed line is skipped, never thrown */
    }
  }
  return { events, rest: tail };
}

export function healthTone(summary: Record<HealthStatus, number>): HealthStatus {
  if (summary.error > 0) return "error";
  if (summary.warning > 0) return "warning";
  return "ok";
}

export type ServiceState = "invalid" | "blocked" | "online" | "starting" | "offline";

export function serviceState(s: ServiceView): ServiceState {
  if (s.problem) return "invalid";
  if (s.online) return "online";
  if (s.platformBlocked) return "blocked";
  if (s.running) return "starting";
  return "offline";
}

/** A copy-fix is shown as a link only when it is an http(s) URL; anything else is text to copy. */
export function fixIsLink(text: string): boolean {
  return /^https?:\/\/[^\s]+$/i.test(text);
}

export interface HomeDraft {
  displayName: string;
  timezone: string;
  schedule: { workDays: number[]; start: string; end: string };
  brief: unknown;
}

/** The first problem with a Settings → Home draft, using the shared validators, or null. */
export function homeDraftProblem(d: HomeDraft): string | null {
  const name = ConfigSchema.shape.displayName.safeParse(d.displayName);
  if (!name.success) return "Your name must be 80 characters or fewer.";
  if (d.timezone.trim() && !isValidTimeZone(d.timezone.trim())) return `Timezone "${d.timezone.trim()}" is not an IANA zone (for example Europe/London).`;
  const sched = ScheduleConfigSchema.safeParse(d.schedule);
  if (!sched.success) return `Work hours: ${sched.error.issues[0]?.message ?? "invalid"}`;
  if (d.brief !== null && d.brief !== undefined) {
    const b = BriefConfigSchema.safeParse(d.brief);
    if (!b.success) {
      const i = b.error.issues[0];
      return `Morning brief: ${i ? `${i.path.join(".")} ${i.message}` : "invalid"}`;
    }
  }
  return null;
}

/**
 * Whether a refused Home save names a field inside the "More" fold (daily
 * brief, work hours, command panel, digests), so the fold can be opened and
 * the field seen. Matches this page's own lines and the server's field names.
 */
export function homeRefusalInMoreFold(reason: string): boolean {
  return /^(daily brief|morning brief|work hours)\b|\b(brief|schedule|calendar|clipanel|digests)\b/i.test(reason);
}

/** The mail tool's extra arguments, typed as JSON: an object, or why not. */
export function parseArgsJson(text: string): { value: Record<string, unknown> } | { error: string } {
  if (!text.trim()) return { value: {} };
  let v: unknown;
  try {
    v = JSON.parse(text);
  } catch {
    return { error: "the tool arguments are not valid JSON" };
  }
  if (typeof v !== "object" || v === null || Array.isArray(v)) return { error: "the tool arguments must be a JSON object, like {\"folder\":\"Inbox\"}" };
  return { value: v as Record<string, unknown> };
}
