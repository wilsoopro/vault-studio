/**
 * web/src/pages/CalendarHub.tsx — the Calendar Hub (D3): one 14-day agenda
 * from several READ-ONLY sources (a calendar MCP, ICS feeds; more kinds in
 * later phases), in five layers that can be shown or hidden.
 *
 * Layout: a header (range, ‹ Previous / Today / Next ›, Sync now); a left
 * column with the Layers and Sources cards (each source type opens a setup
 * card with numbered steps, the official links and its form: an MCP
 * calendar, an ICS feed, the People roster file, the Daily brief's tasks,
 * and the Site rhythm pattern editor), the Rules card (importance,
 * reminder leads and draft template; a starter set) and the Notifications
 * card (desktop / browser / Slack, a test, the quiet hours); the Agenda
 * grouped by local day, then the Reminders card (next and fired) and the
 * Drafts card (the drafts in the vault, and send cards waiting for your
 * Approve / Deny); a details panel for the chosen event; and the draft
 * panel. At phone width the columns stack.
 *
 * Drafts are the one markdown path: the server escapes the calendar text in
 * them, every image is removed before rendering, and the renderer escapes
 * raw HTML. "Send" only asks: the server creates an approval card and the
 * draft goes out only when you press Approve on it.
 *
 * Calendar text came from other people: every field is rendered as plain
 * text, never as HTML or markdown. An ICS address is sent once, on Add, and
 * never shown again (the server keeps it in its secret store; the page
 * shows the host only).
 */
import { useCallback, useEffect, useMemo, useState } from "react";
import {
  parseLead,
  type HubAddSourceBody,
  type HubDraft,
  type HubDraftDetail,
  type HubEventView,
  type HubPendingSend,
  type HubRemindersView,
  type HubRuleInput,
  type HubSourceStatus,
  type HubView,
} from "@shared/calendar-hub";
import { CALENDAR_HUB_STREAM, HUB_DRAFT_TEMPLATES, HUB_EVENT_KINDS, HUB_IMPORTANCE, type HubDraftTemplate, type HubImportance, type HubLayer, type HubRule } from "@shared/types";
import { api } from "../api/client";
import { useStore } from "../store";
import { SectionIntro } from "../components/SectionIntro";
import { useStreamNudges } from "../components/ops";
import { JoinLink } from "./Calendar";
import { renderMarkdown } from "../lib/markdown";
import { clockLabel, stripImages, todayIn } from "../lib/wave5";
import {
  agendaDays,
  draftState,
  DRAFT_TEMPLATE_LABELS,
  EMPTY_RULE_FORM,
  importanceBadge,
  KIND_LABELS,
  kindTag,
  LAYER_LABELS,
  LAYER_ORDER,
  layerChipText,
  ruleFromForm,
  ruleSummary,
  setupGuide,
  sourceWhere,
  splitList,
  STARTER_RULES,
  syncSummary,
  toggleHidden,
  visibleEvents,
  WEEKDAYS,
  withStarterRules,
  type RuleForm,
  type SetupGuide,
} from "../lib/calendar-hub";
import { SETTINGS_PATHS as SP } from "@shared/settings-paths";

const DAYS = 14;

function addDays(date: string, n: number): string {
  const [y, m, d] = date.split("-").map(Number) as [number, number, number];
  return new Date(Date.UTC(y, m - 1, d) + n * 86_400_000).toISOString().slice(0, 10);
}
function dayHeading(date: string): string {
  const [y, m, d] = date.split("-").map(Number) as [number, number, number];
  return new Intl.DateTimeFormat("en-GB", { weekday: "short", day: "numeric", month: "short", timeZone: "UTC" }).format(Date.UTC(y, m - 1, d));
}
const errText = (e: unknown): string => (e instanceof Error ? e.message : String(e));

function LayerSelect({ value, onChange, testId }: { value: HubLayer; onChange: (l: HubLayer) => void; testId: string }) {
  return (
    <select className="vs-select" data-testid={testId} value={value} onChange={(e) => onChange(e.target.value as HubLayer)}>
      {LAYER_ORDER.map((l) => (
        <option key={l} value={l}>
          {LAYER_LABELS[l]}
        </option>
      ))}
    </select>
  );
}

function GuideSteps({ guide }: { guide: SetupGuide }) {
  return (
    <>
      <ol className="vs-hub-steps">
        {guide.steps.map((s) => (
          <li key={s}>{s}</li>
        ))}
      </ol>
      <p className="vs-hub-links">
        {guide.links.map((l) => (
          <a key={l.url} href={l.url} target="_blank" rel="noopener noreferrer" referrerPolicy="no-referrer">
            {l.label}
          </a>
        ))}
      </p>
    </>
  );
}

/** The ICS setup card: steps, links and the add form. */
function IcsSetup({ onAdded, onCancel }: { onAdded: (s: HubSourceStatus) => void; onCancel: () => void }) {
  const [label, setLabel] = useState("");
  const [url, setUrl] = useState("");
  const [layer, setLayer] = useState<HubLayer>("personal");
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | undefined>();
  async function add(): Promise<void> {
    setBusy(true);
    setErr(undefined);
    try {
      const s = await api.calendarHubAddSource({ kind: "ics", label: label.trim(), layer, url: url.trim() });
      setUrl("");
      onAdded(s);
    } catch (e) {
      setErr(errText(e));
    } finally {
      setBusy(false);
    }
  }
  const guide = setupGuide("ics");
  return (
    <section className="vs-card vs-home-card vs-hub-setup" data-testid="hub-setup-ics" aria-label={guide.title}>
      <h4>{guide.title}</h4>
      <GuideSteps guide={guide} />
      <form
        className="vs-hub-form"
        onSubmit={(e) => {
          e.preventDefault();
          void add();
        }}
      >
        <label className="vs-field">
          <span className="vs-field-label">Name</span>
          <input className="vs-input" data-testid="hub-ics-label" value={label} maxLength={60} placeholder="Home calendar" onChange={(e) => setLabel(e.target.value)} />
        </label>
        <label className="vs-field">
          <span className="vs-field-label">Feed address (https:// or webcal://)</span>
          <input className="vs-input mono" data-testid="hub-ics-url" value={url} autoComplete="off" spellCheck={false} placeholder="https://…/basic.ics" onChange={(e) => setUrl(e.target.value)} />
        </label>
        <label className="vs-field">
          <span className="vs-field-label">Layer</span>
          <LayerSelect value={layer} onChange={setLayer} testId="hub-ics-layer" />
        </label>
        {err && <div role="alert" className="vs-brief-warn">{err}</div>}
        <div className="vs-cie-actions">
          <button type="submit" className="vs-btn" data-testid="hub-ics-add" disabled={busy || !label.trim() || !url.trim()}>
            {busy ? "Adding…" : "Add"}
          </button>
          <button type="button" className="vs-btn" onClick={onCancel}>Cancel</button>
        </div>
      </form>
    </section>
  );
}

/** The MCP setup card: steps, links and the add form (server/tool optional). */
function McpSetup({ onAdded, onCancel }: { onAdded: (s: HubSourceStatus) => void; onCancel: () => void }) {
  const [label, setLabel] = useState("Work calendar");
  const [layer, setLayer] = useState<HubLayer>("work");
  const [server, setServer] = useState("");
  const [tool, setTool] = useState("");
  const [startArg, setStartArg] = useState("");
  const [endArg, setEndArg] = useState("");
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | undefined>();
  async function add(): Promise<void> {
    setBusy(true);
    setErr(undefined);
    try {
      const own = server.trim() && tool.trim();
      const s = await api.calendarHubAddSource({
        kind: "mcp",
        label: label.trim(),
        layer,
        ...(own ? { calendar: { server: server.trim(), tool: tool.trim(), ...(startArg.trim() ? { startArg: startArg.trim() } : {}), ...(endArg.trim() ? { endArg: endArg.trim() } : {}) } } : {}),
      });
      onAdded(s);
    } catch (e) {
      setErr(errText(e));
    } finally {
      setBusy(false);
    }
  }
  const guide = setupGuide("mcp");
  return (
    <section className="vs-card vs-home-card vs-hub-setup" data-testid="hub-setup-mcp" aria-label={guide.title}>
      <h4>{guide.title}</h4>
      <GuideSteps guide={guide} />
      <form
        className="vs-hub-form"
        onSubmit={(e) => {
          e.preventDefault();
          void add();
        }}
      >
        <label className="vs-field">
          <span className="vs-field-label">Name</span>
          <input className="vs-input" data-testid="hub-mcp-label" value={label} maxLength={60} onChange={(e) => setLabel(e.target.value)} />
        </label>
        <label className="vs-field">
          <span className="vs-field-label">Layer</span>
          <LayerSelect value={layer} onChange={setLayer} testId="hub-mcp-layer" />
        </label>
        <p className="vs-home-dim">Leave server and tool blank to use the calendar set in {SP.calendar}.</p>
        <div className="vs-hub-form-row">
          <label className="vs-field">
            <span className="vs-field-label">MCP server id</span>
            <input className="vs-input mono" data-testid="hub-mcp-server" value={server} placeholder="ms365-outlook" onChange={(e) => setServer(e.target.value)} />
          </label>
          <label className="vs-field">
            <span className="vs-field-label">List tool</span>
            <input className="vs-input mono" data-testid="hub-mcp-tool" value={tool} placeholder="list-calendar-events" onChange={(e) => setTool(e.target.value)} />
          </label>
        </div>
        <div className="vs-hub-form-row">
          <label className="vs-field">
            <span className="vs-field-label">Start argument</span>
            <input className="vs-input mono" value={startArg} placeholder="startDateTime" onChange={(e) => setStartArg(e.target.value)} />
          </label>
          <label className="vs-field">
            <span className="vs-field-label">End argument</span>
            <input className="vs-input mono" value={endArg} placeholder="endDateTime" onChange={(e) => setEndArg(e.target.value)} />
          </label>
        </div>
        {err && <div role="alert" className="vs-brief-warn">{err}</div>}
        <div className="vs-cie-actions">
          <button type="submit" className="vs-btn" data-testid="hub-mcp-add" disabled={busy || !label.trim()}>
            {busy ? "Adding…" : "Add"}
          </button>
          <button type="button" className="vs-btn" onClick={onCancel}>Cancel</button>
        </div>
      </form>
    </section>
  );
}

/** The shared Add / Cancel footer and error line of a setup form. */
function SetupActions({ err, busy, disabled, testId, onCancel }: { err: string | undefined; busy: boolean; disabled: boolean; testId: string; onCancel: () => void }) {
  return (
    <>
      {err && <div role="alert" className="vs-brief-warn">{err}</div>}
      <div className="vs-cie-actions">
        <button type="submit" className="vs-btn" data-testid={testId} disabled={busy || disabled}>
          {busy ? "Adding…" : "Add"}
        </button>
        <button type="button" className="vs-btn" onClick={onCancel}>Cancel</button>
      </div>
    </>
  );
}

/** Add a source from a setup form: busy and error state around one call. */
function useAddSource(onAdded: (s: HubSourceStatus) => void) {
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | undefined>();
  async function add(body: HubAddSourceBody): Promise<void> {
    setBusy(true);
    setErr(undefined);
    try {
      onAdded(await api.calendarHubAddSource(body));
    } catch (e) {
      setErr(errText(e));
    } finally {
      setBusy(false);
    }
  }
  return { busy, err, setErr, add };
}

/** The People setup card: steps and the roster file path (inside the vault). */
function RosterSetup({ onAdded, onCancel }: { onAdded: (s: HubSourceStatus) => void; onCancel: () => void }) {
  const [label, setLabel] = useState("Team birthdays");
  const [file, setFile] = useState("People/roster.csv");
  const [layer, setLayer] = useState<HubLayer>("people");
  const { busy, err, add } = useAddSource(onAdded);
  const guide = setupGuide("roster");
  return (
    <section className="vs-card vs-home-card vs-hub-setup" data-testid="hub-setup-roster" aria-label={guide.title}>
      <h4>{guide.title}</h4>
      <GuideSteps guide={guide} />
      <form
        className="vs-hub-form"
        onSubmit={(e) => {
          e.preventDefault();
          void add({ kind: "roster", label: label.trim(), layer, file: file.trim() });
        }}
      >
        <label className="vs-field">
          <span className="vs-field-label">Name</span>
          <input className="vs-input" data-testid="hub-roster-label" value={label} maxLength={60} onChange={(e) => setLabel(e.target.value)} />
        </label>
        <label className="vs-field">
          <span className="vs-field-label">Roster file (inside the vault)</span>
          <input className="vs-input mono" data-testid="hub-roster-file" value={file} maxLength={200} spellCheck={false} onChange={(e) => setFile(e.target.value)} />
        </label>
        <label className="vs-field">
          <span className="vs-field-label">Layer</span>
          <LayerSelect value={layer} onChange={setLayer} testId="hub-roster-layer" />
        </label>
        <SetupActions err={err} busy={busy} disabled={!label.trim() || !file.trim()} testId="hub-roster-add" onCancel={onCancel} />
      </form>
    </section>
  );
}

/** The Tasks setup card: one toggle-style add (the list is the Daily brief's). */
function TasksSetup({ onAdded, onCancel }: { onAdded: (s: HubSourceStatus) => void; onCancel: () => void }) {
  const [label, setLabel] = useState("Daily brief tasks");
  const [layer, setLayer] = useState<HubLayer>("tasks");
  const { busy, err, add } = useAddSource(onAdded);
  const guide = setupGuide("tasks");
  return (
    <section className="vs-card vs-home-card vs-hub-setup" data-testid="hub-setup-tasks" aria-label={guide.title}>
      <h4>{guide.title}</h4>
      <GuideSteps guide={guide} />
      <form
        className="vs-hub-form"
        onSubmit={(e) => {
          e.preventDefault();
          void add({ kind: "tasks", label: label.trim(), layer });
        }}
      >
        <label className="vs-field">
          <span className="vs-field-label">Name</span>
          <input className="vs-input" data-testid="hub-tasks-label" value={label} maxLength={60} onChange={(e) => setLabel(e.target.value)} />
        </label>
        <label className="vs-field">
          <span className="vs-field-label">Layer</span>
          <LayerSelect value={layer} onChange={setLayer} testId="hub-tasks-layer" />
        </label>
        <p className="vs-home-dim">Once added, use Turn off / Turn on on its row to hide or show the tasks.</p>
        <SetupActions err={err} busy={busy} disabled={!label.trim()} testId="hub-tasks-add" onCancel={onCancel} />
      </form>
    </section>
  );
}

type PatternKind = "shift" | "meeting" | "review" | "peak" | "other";
interface PatternDraft {
  key: number;
  title: string;
  kind: PatternKind;
  start: string;
  end: string;
  type: "weekly" | "cycle";
  days: number[];
  everyWeeks: number;
  anchor: string;
  on: number;
  off: number;
}
const PATTERN_KINDS: readonly { id: PatternKind; label: string }[] = [
  { id: "shift", label: "Shift" },
  { id: "meeting", label: "Meeting" },
  { id: "review", label: "Review" },
  { id: "peak", label: "Peak" },
  { id: "other", label: "Other" },
];
let patternKey = 0;
function newPattern(): PatternDraft {
  return { key: ++patternKey, title: "", kind: "shift", start: "06:00", end: "18:00", type: "weekly", days: [1, 2, 3, 4, 5], everyWeeks: 1, anchor: "", on: 4, off: 4 };
}
function patternBody(p: PatternDraft): NonNullable<HubAddSourceBody["patterns"]>[number] {
  const repeat =
    p.type === "weekly"
      ? { type: "weekly" as const, days: [...p.days].sort((a, b) => a - b), everyWeeks: p.everyWeeks, ...(p.anchor ? { anchor: p.anchor } : {}) }
      : { type: "cycle" as const, on: p.on, off: p.off, anchor: p.anchor };
  return { title: p.title.trim(), kind: p.kind, start: p.start, end: p.end, repeat };
}
function patternReady(p: PatternDraft): boolean {
  if (!p.title.trim() || !p.start || !p.end) return false;
  if (p.type === "weekly") return p.days.length > 0 && (p.everyWeeks <= 1 || Boolean(p.anchor));
  return Boolean(p.anchor) && p.on >= 1 && p.off >= 1;
}

/** One pattern in the rhythm editor. */
function PatternEditor({ p, index, onChange, onRemove }: { p: PatternDraft; index: number; onChange: (p: PatternDraft) => void; onRemove?: () => void }) {
  const set = (patch: Partial<PatternDraft>): void => onChange({ ...p, ...patch });
  return (
    <fieldset className="vs-hub-pattern" data-testid="hub-rhythm-pattern">
      <legend>Pattern {index + 1}</legend>
      <div className="vs-hub-form-row">
        <label className="vs-field">
          <span className="vs-field-label">Title</span>
          <input className="vs-input" data-testid="hub-rhythm-title" value={p.title} maxLength={80} placeholder="Day shift" onChange={(e) => set({ title: e.target.value })} />
        </label>
        <label className="vs-field">
          <span className="vs-field-label">Kind</span>
          <select className="vs-select" data-testid="hub-rhythm-kind" value={p.kind} onChange={(e) => set({ kind: e.target.value as PatternKind })}>
            {PATTERN_KINDS.map((k) => (
              <option key={k.id} value={k.id}>{k.label}</option>
            ))}
          </select>
        </label>
      </div>
      <div className="vs-hub-form-row">
        <label className="vs-field">
          <span className="vs-field-label">Start</span>
          <input className="vs-input mono" type="time" data-testid="hub-rhythm-start" value={p.start} onChange={(e) => set({ start: e.target.value })} />
        </label>
        <label className="vs-field">
          <span className="vs-field-label">End (at or before start = overnight)</span>
          <input className="vs-input mono" type="time" data-testid="hub-rhythm-end" value={p.end} onChange={(e) => set({ end: e.target.value })} />
        </label>
      </div>
      <div className="vs-seg" role="group" aria-label="Repeats">
        <button type="button" aria-pressed={p.type === "weekly"} data-testid="hub-rhythm-weekly" onClick={() => set({ type: "weekly" })}>Weekly</button>
        <button type="button" aria-pressed={p.type === "cycle"} data-testid="hub-rhythm-cycle" onClick={() => set({ type: "cycle" })}>On/off cycle</button>
      </div>
      {p.type === "weekly" ? (
        <>
          <div className="vs-hub-days" role="group" aria-label="Days">
            {WEEKDAYS.map((d) => (
              <label key={d.n} className="vs-hub-day-pick">
                <input
                  type="checkbox"
                  data-testid={`hub-rhythm-day-${d.n}`}
                  checked={p.days.includes(d.n)}
                  onChange={(e) => set({ days: e.target.checked ? [...p.days, d.n] : p.days.filter((x) => x !== d.n) })}
                />
                {d.label}
              </label>
            ))}
          </div>
          <div className="vs-hub-form-row">
            <label className="vs-field">
              <span className="vs-field-label">Every how many weeks</span>
              <input className="vs-input" type="number" min={1} max={8} data-testid="hub-rhythm-every" value={p.everyWeeks} onChange={(e) => set({ everyWeeks: Math.min(8, Math.max(1, Number(e.target.value) || 1)) })} />
            </label>
            <label className="vs-field">
              <span className="vs-field-label">A date in a week it runs{p.everyWeeks > 1 ? "" : " (optional)"}</span>
              <input className="vs-input mono" type="date" data-testid="hub-rhythm-anchor" value={p.anchor} onChange={(e) => set({ anchor: e.target.value })} />
            </label>
          </div>
        </>
      ) : (
        <div className="vs-hub-form-row">
          <label className="vs-field">
            <span className="vs-field-label">Days on</span>
            <input className="vs-input" type="number" min={1} max={14} data-testid="hub-rhythm-on" value={p.on} onChange={(e) => set({ on: Math.min(14, Math.max(1, Number(e.target.value) || 1)) })} />
          </label>
          <label className="vs-field">
            <span className="vs-field-label">Days off</span>
            <input className="vs-input" type="number" min={1} max={14} data-testid="hub-rhythm-off" value={p.off} onChange={(e) => set({ off: Math.min(14, Math.max(1, Number(e.target.value) || 1)) })} />
          </label>
          <label className="vs-field">
            <span className="vs-field-label">First day on</span>
            <input className="vs-input mono" type="date" data-testid="hub-rhythm-anchor" value={p.anchor} onChange={(e) => set({ anchor: e.target.value })} />
          </label>
        </div>
      )}
      {onRemove && (
        <button type="button" className="vs-btn" onClick={onRemove}>Remove pattern</button>
      )}
    </fieldset>
  );
}

/** The Site rhythm setup card: steps and the pattern editor. */
function RhythmSetup({ onAdded, onCancel }: { onAdded: (s: HubSourceStatus) => void; onCancel: () => void }) {
  const [label, setLabel] = useState("Site rhythm");
  const [layer, setLayer] = useState<HubLayer>("site");
  const [patterns, setPatterns] = useState<PatternDraft[]>(() => [newPattern()]);
  const { busy, err, add } = useAddSource(onAdded);
  const guide = setupGuide("rhythm");
  const ready = patterns.length > 0 && patterns.every(patternReady);
  return (
    <section className="vs-card vs-home-card vs-hub-setup" data-testid="hub-setup-rhythm" aria-label={guide.title}>
      <h4>{guide.title}</h4>
      <GuideSteps guide={guide} />
      <form
        className="vs-hub-form"
        onSubmit={(e) => {
          e.preventDefault();
          void add({ kind: "rhythm", label: label.trim(), layer, patterns: patterns.map(patternBody) });
        }}
      >
        <label className="vs-field">
          <span className="vs-field-label">Name</span>
          <input className="vs-input" data-testid="hub-rhythm-label" value={label} maxLength={60} onChange={(e) => setLabel(e.target.value)} />
        </label>
        <label className="vs-field">
          <span className="vs-field-label">Layer</span>
          <LayerSelect value={layer} onChange={setLayer} testId="hub-rhythm-layer" />
        </label>
        {patterns.map((p, i) => (
          <PatternEditor
            key={p.key}
            p={p}
            index={i}
            onChange={(next) => setPatterns((all) => all.map((x) => (x.key === p.key ? next : x)))}
            {...(patterns.length > 1 ? { onRemove: () => setPatterns((all) => all.filter((x) => x.key !== p.key)) } : {})}
          />
        ))}
        {patterns.length < 20 && (
          <button type="button" className="vs-btn" data-testid="hub-rhythm-add-pattern" onClick={() => setPatterns((all) => [...all, newPattern()])}>
            Add another pattern
          </button>
        )}
        <SetupActions err={err} busy={busy} disabled={!label.trim() || !ready} testId="hub-rhythm-add" onCancel={onCancel} />
      </form>
    </section>
  );
}

function SourceRow({ s, onRemove, onToggle }: { s: HubSourceStatus; onRemove: () => void; onToggle: () => void }) {
  return (
    <li className="vs-hub-source" data-testid="hub-source-row" data-source={s.id}>
      <div className="vs-hub-source-head">
        <span className={`vs-hub-dot vs-hub-dot-${s.layer}`} aria-hidden="true" />
        <strong>{s.label}</strong>
        <span className="vs-chip">{LAYER_LABELS[s.layer]}</span>
        {!s.enabled && <span className="vs-chip">Off</span>}
      </div>
      <p className="vs-home-dim">{sourceWhere(s)}</p>
      <p className="vs-home-dim" data-testid="hub-source-sync">
        {s.lastAttemptAt ? `Last sync ${new Date(s.lastAttemptAt).toLocaleString()} · ${syncSummary(s)} · ${s.total} stored` : "Not synced yet"}
      </p>
      {s.error && <div role="alert" className="vs-brief-warn" data-testid="hub-source-error">{s.error}</div>}
      {s.warnings.length > 0 && (
        <ul className="vs-hub-warnings">
          {s.warnings.map((w) => (
            <li key={w} className="vs-home-dim">{w}</li>
          ))}
        </ul>
      )}
      <div className="vs-cie-actions">
        <button type="button" className="vs-btn" onClick={onToggle}>{s.enabled ? "Turn off" : "Turn on"}</button>
        <button type="button" className="vs-btn" data-testid="hub-source-remove" onClick={onRemove}>Remove</button>
      </div>
    </li>
  );
}

function EventDetail(props: { ev: HubEventView; tz: string; sourceLabel: string; onClose: () => void; onOpenDraft: (id: string) => void }) {
  const { ev, tz, sourceLabel, onClose } = props;
  const tag = kindTag(ev.kind);
  const badge = importanceBadge(ev.importance);
  const [template, setTemplate] = useState<HubDraftTemplate>(ev.draftTemplate ?? (ev.kind === "birthday" ? "birthday-note" : ev.kind === "anniversary" ? "anniversary-note" : "meeting-prep"));
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | undefined>();
  async function prepare(): Promise<void> {
    setBusy(true);
    setErr(undefined);
    try {
      const d = await api.calendarHubCreateDraft(ev.id, template);
      props.onOpenDraft(d.draft.id);
    } catch (e) {
      setErr(errText(e));
    } finally {
      setBusy(false);
    }
  }
  return (
    <section aria-label={`Event: ${ev.title}`} className="vs-card vs-home-card vs-hub-detail" data-testid="hub-event-detail">
      <div className="vs-hub-detail-head">
        <h3 className={ev.canceled ? "vs-hub-canceled" : undefined}>{ev.title}</h3>
        <button type="button" className="vs-btn" onClick={onClose}>Close</button>
      </div>
      <p className="vs-home-dim">
        {ev.allDay ? `All day${ev.date ? ` · ${ev.date}${ev.endDate && ev.endDate > addDays(ev.date, 1) ? ` to ${addDays(ev.endDate, -1)}` : ""}` : ""}` : `${new Date(ev.start).toLocaleDateString()} ${clockLabel(ev.start, tz)}–${clockLabel(ev.end, tz)}`}
        {ev.canceled ? " · Cancelled" : ""}
      </p>
      <dl className="vs-hub-fields">
        <dt>Layer</dt>
        <dd>{LAYER_LABELS[ev.layer]}</dd>
        <dt>Source</dt>
        <dd>{sourceLabel}</dd>
        {ev.location && (
          <>
            <dt>Location</dt>
            <dd>{ev.location}</dd>
          </>
        )}
        {ev.organizer && (
          <>
            <dt>Organiser</dt>
            <dd>{ev.organizer}</dd>
          </>
        )}
        {ev.attendees > 0 && (
          <>
            <dt>Attendees</dt>
            <dd>{ev.attendees}</dd>
          </>
        )}
        {(tag || badge) && (
          <>
            <dt>Tags</dt>
            <dd>{[tag, badge ? `${badge} importance` : null].filter(Boolean).join(" · ")}</dd>
          </>
        )}
        <dt>Reminders</dt>
        <dd>{ev.reminders.length ? ev.reminders.map((r) => `${r.lead} (${new Date(r.fireAt).toLocaleString()})`).join(", ") : "None planned"}</dd>
      </dl>
      {ev.body && <pre className="vs-cal-body">{ev.body}</pre>}
      <div className="vs-cie-actions">
        <JoinLink url={ev.joinUrl} />
        {ev.draftId ? (
          <button type="button" className="vs-btn" data-testid="hub-detail-draft" onClick={() => props.onOpenDraft(ev.draftId!)}>
            Open draft
          </button>
        ) : (
          <>
            <select className="vs-select" aria-label="Draft template" data-testid="hub-detail-template" value={template} onChange={(e) => setTemplate(e.target.value as HubDraftTemplate)}>
              {HUB_DRAFT_TEMPLATES.map((t) => (
                <option key={t} value={t}>
                  {DRAFT_TEMPLATE_LABELS[t]}
                </option>
              ))}
            </select>
            <button type="button" className="vs-btn" data-testid="hub-detail-prepare" disabled={busy} onClick={() => void prepare()}>
              {busy ? "Preparing…" : "Prepare draft"}
            </button>
          </>
        )}
      </div>
      {err && <div role="alert" className="vs-brief-warn">{err}</div>}
    </section>
  );
}

/** The Rules card: the list, the add form and the starter set (D9, D10). */
function RulesCard({ rules, onSaved }: { rules: HubRule[]; onSaved: () => Promise<void> }) {
  const [form, setForm] = useState<RuleForm>(EMPTY_RULE_FORM);
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | undefined>();
  const set = (patch: Partial<RuleForm>): void => setForm((f) => ({ ...f, ...patch }));
  const leadErr = useMemo(() => {
    for (const l of splitList(form.reminders)) {
      const p = parseLead(l.replace(/\s+/g, " "));
      if ("error" in p) return p.error;
    }
    return undefined;
  }, [form.reminders]);

  async function save(next: HubRuleInput[]): Promise<boolean> {
    setBusy(true);
    setErr(undefined);
    try {
      await api.calendarHubRules(next);
      await onSaved();
      return true;
    } catch (e) {
      setErr(errText(e));
      return false;
    } finally {
      setBusy(false);
    }
  }
  async function add(): Promise<void> {
    const r = ruleFromForm(form);
    if ("error" in r) return void setErr(r.error);
    if (await save([...rules, r.rule])) {
      setForm(EMPTY_RULE_FORM);
      setOpen(false);
    }
  }
  const toggleIn = <T,>(list: T[], v: T): T[] => (list.includes(v) ? list.filter((x) => x !== v) : [...list, v]);
  const missingStarters = STARTER_RULES.some((s) => !rules.some((r) => r.id === s.id));

  return (
    <section className="vs-card vs-home-card" aria-label="Rules" data-testid="hub-rules">
      <h3 className="vs-brief-col-head">Rules</h3>
      <p className="vs-home-dim">Rules set an event's importance, its reminders and its draft. Every matching rule applies; the highest importance wins.</p>
      {rules.length === 0 && <p className="vs-home-dim">No rules yet, so nothing is reminded.</p>}
      <ul className="vs-hub-source-list">
        {rules.map((r) => (
          <li key={r.id} className="vs-hub-source" data-testid="hub-rule-row" data-rule={r.id}>
            <div className="vs-hub-source-head">
              <strong>{r.name}</strong>
              {importanceBadge(r.importance) && <span className={`vs-chip vs-hub-badge-${r.importance}`}>{importanceBadge(r.importance)}</span>}
              {!r.enabled && <span className="vs-chip">Off</span>}
            </div>
            <p className="vs-home-dim">{ruleSummary(r)}</p>
            <div className="vs-cie-actions">
              <button type="button" className="vs-btn" disabled={busy} onClick={() => void save(rules.map((x) => (x.id === r.id ? { ...x, enabled: !x.enabled } : x)))}>
                {r.enabled ? "Turn off" : "Turn on"}
              </button>
              <button type="button" className="vs-btn" data-testid="hub-rule-remove" disabled={busy} onClick={() => void save(rules.filter((x) => x.id !== r.id))}>
                Remove
              </button>
            </div>
          </li>
        ))}
      </ul>
      {err && !open && <div role="alert" className="vs-brief-warn">{err}</div>}
      <div className="vs-cie-actions">
        {!open && (
          <button type="button" className="vs-btn" data-testid="hub-rule-add" onClick={() => { setErr(undefined); setOpen(true); }}>
            Add a rule
          </button>
        )}
        {missingStarters && (
          <button type="button" className="vs-btn" data-testid="hub-rules-starter" disabled={busy} onClick={() => void save(withStarterRules(rules))}>
            Add starter rules
          </button>
        )}
      </div>
      {open && (
        <form
          className="vs-hub-form vs-hub-setup"
          data-testid="hub-rule-form"
          onSubmit={(e) => {
            e.preventDefault();
            void add();
          }}
        >
          <label className="vs-field">
            <span className="vs-field-label">Name</span>
            <input className="vs-input" data-testid="hub-rule-name" value={form.name} maxLength={80} placeholder="Ops reviews" onChange={(e) => set({ name: e.target.value })} />
          </label>
          <label className="vs-field">
            <span className="vs-field-label">Title keywords (comma-separated whole phrases)</span>
            <input className="vs-input" data-testid="hub-rule-keywords" value={form.keywords} placeholder="weekly review, safety walk" onChange={(e) => set({ keywords: e.target.value })} />
          </label>
          <label className="vs-field">
            <span className="vs-field-label">Organiser contains (comma-separated)</span>
            <input className="vs-input" data-testid="hub-rule-organizer" value={form.organizer} onChange={(e) => set({ organizer: e.target.value })} />
          </label>
          <div className="vs-hub-days" role="group" aria-label="Layers">
            {LAYER_ORDER.map((l) => (
              <label key={l} className="vs-hub-day-pick">
                <input type="checkbox" data-testid={`hub-rule-layer-${l}`} checked={form.layers.includes(l)} onChange={() => set({ layers: toggleIn(form.layers, l) })} />
                {LAYER_LABELS[l]}
              </label>
            ))}
          </div>
          <div className="vs-hub-days" role="group" aria-label="Kinds">
            {HUB_EVENT_KINDS.map((k) => (
              <label key={k} className="vs-hub-day-pick">
                <input type="checkbox" data-testid={`hub-rule-kind-${k}`} checked={form.kinds.includes(k)} onChange={() => set({ kinds: toggleIn(form.kinds, k) })} />
                {KIND_LABELS[k]}
              </label>
            ))}
          </div>
          <div className="vs-hub-form-row">
            <label className="vs-field">
              <span className="vs-field-label">At least this many attendees</span>
              <input className="vs-input" inputMode="numeric" data-testid="hub-rule-min" value={form.minAttendees} onChange={(e) => set({ minAttendees: e.target.value })} />
            </label>
            <label className="vs-field">
              <span className="vs-field-label">At most this many attendees</span>
              <input className="vs-input" inputMode="numeric" data-testid="hub-rule-max" value={form.maxAttendees} onChange={(e) => set({ maxAttendees: e.target.value })} />
            </label>
          </div>
          <div className="vs-hub-form-row">
            <label className="vs-field">
              <span className="vs-field-label">Importance</span>
              <select className="vs-select" data-testid="hub-rule-importance" value={form.importance} onChange={(e) => set({ importance: e.target.value as HubImportance })}>
                {HUB_IMPORTANCE.map((i) => (
                  <option key={i} value={i}>{i === "high" ? "High" : i === "low" ? "Low" : "Normal"}</option>
                ))}
              </select>
            </label>
            <label className="vs-field">
              <span className="vs-field-label">Draft</span>
              <select className="vs-select" data-testid="hub-rule-draft" value={form.draft} onChange={(e) => set({ draft: e.target.value as RuleForm["draft"] })}>
                <option value="">No draft</option>
                {HUB_DRAFT_TEMPLATES.map((t) => (
                  <option key={t} value={t}>{DRAFT_TEMPLATE_LABELS[t]}</option>
                ))}
              </select>
            </label>
          </div>
          <label className="vs-field">
            <span className="vs-field-label">Reminders (comma-separated: 30m, 2h, 1d, 1w, or 1d 09:00)</span>
            <input className="vs-input mono" data-testid="hub-rule-reminders" value={form.reminders} placeholder="1d 09:00, 30m" aria-invalid={leadErr ? true : undefined} onChange={(e) => set({ reminders: e.target.value })} />
          </label>
          {leadErr && <p className="vs-home-dim" data-testid="hub-rule-lead-error">{leadErr}</p>}
          {err && <div role="alert" className="vs-brief-warn">{err}</div>}
          <div className="vs-cie-actions">
            <button type="submit" className="vs-btn" data-testid="hub-rule-save" disabled={busy || !form.name.trim() || Boolean(leadErr)}>
              {busy ? "Saving…" : "Save rule"}
            </button>
            <button type="button" className="vs-btn" onClick={() => { setOpen(false); setErr(undefined); }}>Cancel</button>
          </div>
        </form>
      )}
    </section>
  );
}

type Permission = "granted" | "denied" | "default" | "unsupported";
const browserPermission = (): Permission => (typeof Notification === "undefined" ? "unsupported" : Notification.permission);

/** The Notifications card: channels, browser permission, a test, quiet hours. */
function NotificationsCard({ rem, onChanged }: { rem: HubRemindersView; onChanged: () => Promise<void> }) {
  const [perm, setPerm] = useState<Permission>(browserPermission);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | undefined>();
  const [result, setResult] = useState<string | undefined>();
  async function toggle(k: "desktop" | "browser" | "slack"): Promise<void> {
    setBusy(true);
    setErr(undefined);
    try {
      await api.calendarHubNotify({ [k]: !rem.notify[k] });
      await onChanged();
    } catch (e) {
      setErr(errText(e));
    } finally {
      setBusy(false);
    }
  }
  async function enableBrowser(): Promise<void> {
    if (typeof Notification === "undefined") return;
    try {
      setPerm(await Notification.requestPermission());
    } catch {
      setPerm(browserPermission());
    }
  }
  async function test(): Promise<void> {
    setBusy(true);
    setErr(undefined);
    setResult(undefined);
    try {
      const r = await api.calendarHubNotifyTest();
      const parts: string[] = [];
      if (r.desktop) parts.push(`Desktop: ${r.desktop.ok ? "shown" : r.desktop.detail}`);
      if (r.slack) parts.push(`Slack: ${r.slack.ok ? "posted" : r.slack.detail}`);
      if (r.browser) {
        if (browserPermission() === "granted") {
          try {
            new Notification("Vault Studio test notification", { body: "Calendar Hub reminders will look like this.", tag: "vs-hub-test" });
            parts.push("Browser: shown");
          } catch {
            parts.push("Browser: this browser refused it");
          }
        } else parts.push("Browser: allow notifications first");
      }
      setResult(parts.length ? parts.join(" · ") : "Every channel is off.");
    } catch (e) {
      setErr(errText(e));
    } finally {
      setBusy(false);
    }
  }
  const row = (k: "desktop" | "browser" | "slack", label: string) => (
    <label className="vs-hub-day-pick">
      <input type="checkbox" data-testid={`hub-notify-${k}`} checked={rem.notify[k]} disabled={busy} onChange={() => void toggle(k)} />
      {label}
    </label>
  );
  return (
    <section className="vs-card vs-home-card" aria-label="Notifications" data-testid="hub-notifications">
      <h3 className="vs-brief-col-head">Notifications</h3>
      <div className="vs-hub-form">
        {row("desktop", "Desktop notification (while Studio runs)")}
        {row("browser", "Browser notification")}
        {row("slack", "Slack message to your own DM")}
      </div>
      {!rem.notify.slack && rem.slackProblem && <p className="vs-home-dim">Slack needs the Daily brief's self-DM: {rem.slackProblem}</p>}
      {rem.notify.browser && perm !== "granted" && (
        <p className="vs-home-dim">
          {perm === "unsupported" ? "This browser has no notifications." : perm === "denied" ? "This browser blocks notifications from Studio; allow them in the site settings." : "Allow this browser to show notifications."}
        </p>
      )}
      <div className="vs-cie-actions">
        {rem.notify.browser && perm === "default" && (
          <button type="button" className="vs-btn" data-testid="hub-browser-enable" onClick={() => void enableBrowser()}>
            Enable browser notifications
          </button>
        )}
        <button type="button" className="vs-btn" data-testid="hub-notify-test" disabled={busy || rem.killSwitch} onClick={() => void test()}>
          Send a test notification
        </button>
      </div>
      {result && <p role="status" className="vs-home-dim" data-testid="hub-notify-result">{result}</p>}
      {err && <div role="alert" className="vs-brief-warn">{err}</div>}
      <p className="vs-home-dim" data-testid="hub-quiet-hours">{rem.quietHours}</p>
    </section>
  );
}

/** The Reminders card: what fired, and the next few. */
function RemindersCard({ rem, tz, onOpenDraft }: { rem: HubRemindersView; tz: string | undefined; onOpenDraft: (id: string) => void }) {
  const at = (ts: number): string => `${new Date(ts).toLocaleDateString()} ${clockLabel(ts, tz)}`;
  const ch = (label: string, c: { ok: boolean; detail: string } | undefined): string | null => (c ? `${label} ${c.ok ? "✓" : `failed: ${c.detail}`}` : null);
  return (
    <section className="vs-card vs-home-card" aria-label="Reminders" data-testid="hub-reminders">
      <h3 className="vs-brief-col-head">Reminders</h3>
      {rem.killSwitch && <p className="vs-home-dim">Paused: the kill switch is on.</p>}
      {rem.waiting > 0 && <p className="vs-home-dim">{rem.waiting} reminder{rem.waiting === 1 ? " is" : "s are"} due and waiting (quiet hours, or the next minute).</p>}
      <h4 className="vs-hub-day-head">Next</h4>
      {rem.upcoming.length === 0 ? (
        <p className="vs-home-dim">Nothing planned. Add a rule with reminders.</p>
      ) : (
        <ul className="vs-hub-events">
          {rem.upcoming.map((u) => (
            <li key={u.key} className="vs-hub-reminder-row" data-testid="hub-upcoming">
              <span className="mono vs-hub-time">{at(u.fireAt)}</span> <span className="vs-hub-title">{u.title}</span> <span className="vs-chip">{u.lead}</span>
            </li>
          ))}
        </ul>
      )}
      <h4 className="vs-hub-day-head">Fired</h4>
      {rem.fired.length === 0 ? (
        <p className="vs-home-dim">None yet.</p>
      ) : (
        <ul className="vs-hub-events">
          {rem.fired.slice(0, 20).map((f) => (
            <li key={f.key} className="vs-hub-reminder-row" data-testid="hub-reminder">
              <span className="mono vs-hub-time">{at(f.firedAt)}</span> <span className="vs-hub-title">{f.title}</span> <span className="vs-chip">{f.lead}</span>
              {f.late && <span className="vs-chip">Late</span>}
              <span className="vs-home-dim"> {[ch("Desktop", f.channels.desktop), ch("Slack", f.channels.slack)].filter(Boolean).join(" · ")}</span>
              {f.draftId && (
                <button type="button" className="vs-btn" data-testid="hub-reminder-draft" onClick={() => onOpenDraft(f.draftId!)}>
                  Draft
                </button>
              )}
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}

/** One approval card for a draft send waiting for a human (the Daily brief's card). */
function HubSendCard({ p, onDone }: { p: HubPendingSend; onDone: () => void }) {
  const [busy, setBusy] = useState(false);
  // Show EVERY argument the tool will receive, exactly as it will receive it.
  const [first, ...rest] = Object.entries(p.toolCall.args);
  async function decide(d: "approve" | "deny"): Promise<void> {
    setBusy(true);
    try {
      await api.resolveApproval(p.approvalId, d);
    } finally {
      setBusy(false);
      onDone();
    }
  }
  return (
    <div className="vs-card vs-brief-send" role="group" aria-label="Send waiting for approval" data-testid="hub-send-card">
      <div className="vs-brief-send-head">
        <span className="vs-chip vs-chip-warn">Approval needed</span>
        <strong>
          Send “{p.title}” {first ? `to ${String(first[1])}` : ""}
        </strong>
        <span className="mono vs-home-dim">{p.toolCall.name}</span>
      </div>
      {rest.map(([k, v]) => (
        <div key={k}>
          <span className="vs-field-label mono">{k}</span>
          <pre className="vs-brief-send-text">{typeof v === "string" ? v : JSON.stringify(v)}</pre>
        </div>
      ))}
      <div className="vs-brief-actions">
        <button type="button" className="vs-btn" data-testid="hub-send-approve" disabled={busy} onClick={() => void decide("approve")}>
          Approve and send
        </button>
        <button type="button" className="vs-btn-ghost vs-btn" data-testid="hub-send-deny" disabled={busy} onClick={() => void decide("deny")}>
          Deny
        </button>
        <span className="vs-home-dim">Expires {new Intl.DateTimeFormat(undefined, { hour: "2-digit", minute: "2-digit" }).format(p.expiresAt)}</span>
      </div>
    </div>
  );
}

/** The open draft: its markdown (images removed, escaping renderer), Regenerate, the prep brief and Send. */
function DraftPanel(props: { id: string; ev: HubEventView | undefined; send: { enabled: boolean; channel?: string }; waiting: boolean; onClose: () => void; onChanged: () => void }) {
  const { id, ev, send, waiting } = props;
  const [detail, setDetail] = useState<HubDraftDetail | undefined>();
  const [busy, setBusy] = useState<string | undefined>();
  const [err, setErr] = useState<string | undefined>();
  const [msg, setMsg] = useState<string | undefined>();
  useEffect(() => {
    let live = true;
    setDetail(undefined);
    setErr(undefined);
    setMsg(undefined);
    api
      .calendarHubDraft(id)
      .then((d) => live && setDetail(d))
      .catch((e) => live && setErr(errText(e)));
    return () => {
      live = false;
    };
  }, [id]);
  const html = useMemo(() => (detail ? renderMarkdown(stripImages(detail.markdown)) : ""), [detail]);
  async function act(what: string, fn: () => Promise<HubDraftDetail | undefined>, done?: string): Promise<void> {
    setBusy(what);
    setErr(undefined);
    setMsg(undefined);
    try {
      const d = await fn();
      if (d) setDetail(d);
      if (done) setMsg(done);
      props.onChanged();
    } catch (e) {
      setErr(errText(e));
    } finally {
      setBusy(undefined);
    }
  }
  const d = detail?.draft;
  const timed = ev ? !ev.allDay : d?.template === "meeting-prep";
  return (
    <section className="vs-card vs-home-card vs-hub-detail" aria-label="Draft" data-testid="hub-draft-panel">
      <div className="vs-hub-detail-head">
        <h3>{d ? `${DRAFT_TEMPLATE_LABELS[d.template]}: ${d.title}` : "Draft"}</h3>
        <button type="button" className="vs-btn" onClick={props.onClose}>Close</button>
      </div>
      {d && (
        <p className="vs-home-dim">
          <span className="mono" data-testid="hub-draft-file">{d.file}</span> in your vault
          {draftState(d).map((s) => (
            <span key={s} className="vs-chip">{s}</span>
          ))}
        </p>
      )}
      {d?.edited && <p className="vs-home-dim">You edited this file, so Studio will not change it again (Regenerate and the prep brief are refused).</p>}
      {err && <div role="alert" className="vs-brief-warn">{err}</div>}
      {msg && <p role="status" className="vs-home-dim">{msg}</p>}
      {/* Draft markdown only: images removed, raw HTML escaped by the renderer. */}
      {detail && <div className="vs-markdown vs-hub-draft-view" data-testid="hub-draft-view" dangerouslySetInnerHTML={{ __html: html }} />}
      {d && (
        <div className="vs-cie-actions">
          <button type="button" className="vs-btn" data-testid="hub-draft-regenerate" disabled={Boolean(busy) || d.edited} onClick={() => void act("regen", () => api.calendarHubRegenerateDraft(id), "Regenerated from the event.")}>
            {busy === "regen" ? "Regenerating…" : "Regenerate"}
          </button>
          {timed && (
            <button type="button" className="vs-btn" data-testid="hub-draft-prep-brief" disabled={Boolean(busy) || d.edited} onClick={() => void act("brief", () => api.calendarHubPrepBrief(id), "The model's prep brief was added at the end.")}>
              {busy === "brief" ? "Drafting…" : "Draft prep brief with model"}
            </button>
          )}
          {send.enabled && (
            <button
              type="button"
              className="vs-btn"
              data-testid="hub-draft-send"
              disabled={Boolean(busy) || waiting || d.sent?.ok === true}
              onClick={() =>
                void act(
                  "send",
                  async () => {
                    await api.calendarHubSendDraft(id);
                    return undefined;
                  },
                  "An approval card is waiting below. Nothing is sent until you approve it.",
                )
              }
            >
              {waiting ? "Waiting for approval" : `Send to ${send.channel ?? "Slack"}…`}
            </button>
          )}
        </div>
      )}
      {timed && <p className="vs-home-dim">The prep brief sends this meeting's details to your model provider ({SP.ai}). The model gets no tools.</p>}
    </section>
  );
}

/** The Drafts card: every draft Studio wrote, and the send cards waiting for you. */
function DraftsCard(props: { drafts: HubDraft[]; pending: HubPendingSend[]; tz: string | undefined; onOpen: (id: string) => void; onDone: () => void }) {
  const { drafts, pending, tz } = props;
  return (
    <section className="vs-card vs-home-card" aria-label="Drafts" data-testid="hub-drafts">
      <h3 className="vs-brief-col-head">Drafts</h3>
      {pending.map((p) => (
        <HubSendCard key={p.approvalId} p={p} onDone={props.onDone} />
      ))}
      {drafts.length === 0 ? (
        <p className="vs-home-dim">No drafts yet. A rule with a draft template prepares one before the event, and you can prepare one from an event.</p>
      ) : (
        <ul className="vs-hub-events">
          {drafts.map((d) => (
            <li key={d.id} className="vs-hub-reminder-row" data-testid="hub-draft-row">
              <span className="mono vs-hub-time">{`${new Date(d.eventStart).toLocaleDateString()} ${clockLabel(d.eventStart, tz)}`}</span> <span className="vs-hub-title">{d.title}</span>{" "}
              <span className="vs-chip">{DRAFT_TEMPLATE_LABELS[d.template]}</span>
              {draftState(d).map((s) => (
                <span key={s} className="vs-chip">{s}</span>
              ))}
              <button type="button" className="vs-btn" data-testid="hub-draft-open" onClick={() => props.onOpen(d.id)}>
                Open
              </button>
            </li>
          ))}
        </ul>
      )}
      <p className="vs-home-dim">Drafts are markdown files in your vault. Nothing is sent automatically: a send needs your approval on a card here.</p>
    </section>
  );
}

export function CalendarHub() {
  const timezone = useStore((s) => s.config?.timezone ?? undefined);
  const [from, setFrom] = useState<string>(() => todayIn(timezone));
  const [view, setView] = useState<HubView | undefined>();
  const [hidden, setHidden] = useState<HubLayer[]>([]);
  const [err, setErr] = useState<string | undefined>();
  const [notice, setNotice] = useState<string | undefined>();
  const [syncing, setSyncing] = useState(false);
  const [adding, setAdding] = useState<HubSourceStatus["kind"] | "choose" | undefined>();
  const [selected, setSelected] = useState<string | undefined>();
  const [rem, setRem] = useState<HubRemindersView | undefined>();
  const [drafts, setDrafts] = useState<HubDraft[]>([]);
  const [send, setSend] = useState<{ enabled: boolean; channel?: string }>({ enabled: false });
  const [pending, setPending] = useState<HubPendingSend[]>([]);
  const [openDraft, setOpenDraft] = useState<string | undefined>();

  const load = useCallback(async () => {
    try {
      const [v, r, d, p] = await Promise.all([api.calendarHub(from, DAYS), api.calendarHubReminders(), api.calendarHubDrafts(), api.calendarHubSends()]);
      setView(v);
      setHidden(v.hiddenLayers);
      setRem(r);
      setDrafts(d.drafts);
      setSend(d.send);
      setPending(p);
      setErr(undefined);
    } catch (e) {
      setErr(errText(e));
    }
  }, [from]);
  useEffect(() => {
    void load();
  }, [load]);
  useStreamNudges(CALENDAR_HUB_STREAM, () => void load());

  async function sync(sourceId?: string): Promise<void> {
    setSyncing(true);
    setNotice(undefined);
    try {
      const r = await api.calendarHubSync(sourceId);
      const okCount = r.results.filter((x) => x.ok).length;
      const sum = r.results.reduce((a, x) => ({ added: a.added + x.added, changed: a.changed + x.changed, removed: a.removed + x.removed }), { added: 0, changed: 0, removed: 0 });
      const failed = r.results.length - okCount;
      setNotice(
        r.results.length === 0
          ? "No source is turned on yet."
          : `Synced ${okCount} of ${r.results.length} source${r.results.length === 1 ? "" : "s"}: ${syncSummary(sum)}${failed ? ` · ${failed} failed (see Sources)` : ""}${r.remindersPaused ? " · reminders are paused (kill switch)" : r.fired ? ` · ${r.fired} reminder${r.fired === 1 ? "" : "s"} sent` : ""}`,
      );
      await load();
    } catch (e) {
      setErr(errText(e));
    } finally {
      setSyncing(false);
    }
  }

  async function toggleLayer(layer: HubLayer): Promise<void> {
    const before = hidden;
    const next = toggleHidden(hidden, layer);
    setHidden(next);
    try {
      setHidden(await api.calendarHubLayers(next));
    } catch (e) {
      setHidden(before);
      setErr(errText(e));
    }
  }

  async function removeSource(s: HubSourceStatus): Promise<void> {
    if (!window.confirm(`Remove "${s.label}" and its stored events? The calendar itself is not changed.`)) return;
    try {
      await api.calendarHubRemoveSource(s.id);
      await load();
    } catch (e) {
      setErr(errText(e));
    }
  }

  async function toggleSource(s: HubSourceStatus): Promise<void> {
    try {
      await api.calendarHubPatchSource(s.id, { enabled: !s.enabled });
      await load();
    } catch (e) {
      setErr(errText(e));
    }
  }

  async function added(s: HubSourceStatus): Promise<void> {
    setAdding(undefined);
    await sync(s.id);
  }

  const tz = view?.timezone ?? timezone;
  const shown = useMemo(() => (view ? visibleEvents(view.events, hidden) : []), [view, hidden]);
  const days = useMemo(() => (view ? agendaDays(shown, tz, view.from, view.days) : []), [shown, tz, view]);
  const selectedEvent = view?.events.find((e) => e.id === selected);
  const sourceLabel = (id: string): string => view?.sources.find((s) => s.id === id)?.label ?? id;

  return (
    <section aria-label="Calendar Hub" data-testid="calendar-hub-view" className="vs-scroll vs-page">
      <header className="vs-page-head">
        <div>
          <h2>Calendar Hub</h2>
          <p className="vs-home-dim" data-testid="hub-range">
            {view ? `${DAYS} days from ${dayHeading(view.from)} to ${dayHeading(addDays(view.from, view.days - 1))} · ${shown.length} event${shown.length === 1 ? "" : "s"} shown · ${view.timezone}` : "One agenda from your read-only calendar sources."}
          </p>
        </div>
        <span className="vs-topbar-spacer" />
        <div className="vs-seg" role="group" aria-label="Range">
          <button type="button" data-testid="hub-prev" onClick={() => setFrom((f) => addDays(f, -DAYS))}>‹ Previous</button>
          <button type="button" data-testid="hub-today" onClick={() => setFrom(todayIn(tz))}>Today</button>
          <button type="button" data-testid="hub-next" onClick={() => setFrom((f) => addDays(f, DAYS))}>Next ›</button>
        </div>
        <button type="button" className="vs-btn" data-testid="hub-sync" disabled={syncing} onClick={() => void sync()}>
          {syncing ? "Syncing…" : "Sync now"}
        </button>
      </header>
      <SectionIntro view="calendar-hub" />
      {view?.killSwitch && (
        <div role="status" className="vs-brief-warn" data-testid="hub-kill-banner">
          The kill switch is on: reminders are paused. Sync now still reads your sources.
        </div>
      )}
      {err && <div role="alert" className="vs-brief-warn" data-testid="hub-error">{err}</div>}
      {notice && <p role="status" className="vs-home-dim" data-testid="hub-notice">{notice}</p>}

      <div className="vs-hub-grid">
        <div className="vs-hub-side">
          <section className="vs-card vs-home-card" aria-label="Layers" data-testid="hub-layers">
            <h3 className="vs-brief-col-head">Layers</h3>
            <div className="vs-hub-layer-chips">
              {LAYER_ORDER.map((l) => (
                <button key={l} type="button" className="vs-chip vs-hub-layer" data-testid={`hub-layer-${l}`} aria-pressed={!hidden.includes(l)} onClick={() => void toggleLayer(l)}>
                  <span className={`vs-hub-dot vs-hub-dot-${l}`} aria-hidden="true" />
                  {layerChipText(l, view?.layerCounts[l] ?? 0)}
                </button>
              ))}
            </div>
          </section>

          <section className="vs-card vs-home-card" aria-label="Sources" data-testid="hub-sources">
            <h3 className="vs-brief-col-head">Sources</h3>
            {view && view.sources.length === 0 && <p className="vs-home-dim">No sources yet. Add your work calendar or a calendar feed to start.</p>}
            <ul className="vs-hub-source-list">
              {view?.sources.map((s) => (
                <SourceRow key={s.id} s={s} onRemove={() => void removeSource(s)} onToggle={() => void toggleSource(s)} />
              ))}
            </ul>
            {!adding && (
              <button type="button" className="vs-btn" data-testid="hub-add-source" onClick={() => setAdding("choose")}>
                Add a source
              </button>
            )}
            {adding === "choose" && (
              <div className="vs-hub-chooser" role="group" aria-label="Choose a source type">
                <button type="button" className="vs-btn" data-testid="hub-choose-ics" onClick={() => setAdding("ics")}>Calendar feed (ICS link)</button>
                <button type="button" className="vs-btn" data-testid="hub-choose-mcp" onClick={() => setAdding("mcp")}>Work calendar (MCP)</button>
                <button type="button" className="vs-btn" data-testid="hub-choose-roster" onClick={() => setAdding("roster")}>Team birthdays (roster)</button>
                <button type="button" className="vs-btn" data-testid="hub-choose-tasks" onClick={() => setAdding("tasks")}>Daily brief tasks</button>
                <button type="button" className="vs-btn" data-testid="hub-choose-rhythm" onClick={() => setAdding("rhythm")}>Site rhythm</button>
                <button type="button" className="vs-btn" onClick={() => setAdding(undefined)}>Cancel</button>
              </div>
            )}
            {adding === "ics" && <IcsSetup onAdded={(s) => void added(s)} onCancel={() => setAdding(undefined)} />}
            {adding === "mcp" && <McpSetup onAdded={(s) => void added(s)} onCancel={() => setAdding(undefined)} />}
            {adding === "roster" && <RosterSetup onAdded={(s) => void added(s)} onCancel={() => setAdding(undefined)} />}
            {adding === "tasks" && <TasksSetup onAdded={(s) => void added(s)} onCancel={() => setAdding(undefined)} />}
            {adding === "rhythm" && <RhythmSetup onAdded={(s) => void added(s)} onCancel={() => setAdding(undefined)} />}
          </section>

          {view && <RulesCard rules={view.rules} onSaved={load} />}
          {rem && <NotificationsCard rem={rem} onChanged={load} />}
        </div>

        <div className="vs-hub-main">
          {openDraft ? (
            <DraftPanel
              key={openDraft}
              id={openDraft}
              ev={view?.events.find((e) => e.id === drafts.find((d) => d.id === openDraft)?.eventId)}
              send={send}
              waiting={pending.some((p) => p.draftId === openDraft)}
              onClose={() => setOpenDraft(undefined)}
              onChanged={() => void load()}
            />
          ) : null}
          {selectedEvent && tz ? (
            <EventDetail
              key={selectedEvent.id}
              ev={selectedEvent}
              tz={tz}
              sourceLabel={sourceLabel(selectedEvent.sourceId)}
              onClose={() => setSelected(undefined)}
              onOpenDraft={(id) => {
                setOpenDraft(id);
                void load();
              }}
            />
          ) : null}
          <section className="vs-card vs-home-card" aria-label="Agenda" data-testid="hub-agenda">
            <h3 className="vs-brief-col-head">Agenda</h3>
            {view && shown.length === 0 && <p className="vs-home-dim">Nothing in these {DAYS} days{hidden.length ? " (some layers are hidden)" : ""}.</p>}
            {days
              .filter((d) => d.events.length > 0)
              .map((d) => (
                <div key={d.date} className="vs-hub-day">
                  <h4 className="vs-hub-day-head">{dayHeading(d.date)}</h4>
                  <ul className="vs-hub-events">
                    {d.events.map((e) => {
                      const badge = importanceBadge(e.importance);
                      const tag = kindTag(e.kind);
                      return (
                        <li key={`${d.date}-${e.id}`}>
                          <button
                            type="button"
                            className="vs-hub-event"
                            data-testid="hub-event"
                            data-layer={e.layer}
                            data-importance={e.importance}
                            aria-pressed={selected === e.id}
                            onClick={() => setSelected(e.id)}
                          >
                            <span className="mono vs-hub-time">{e.allDay ? "All day" : clockLabel(e.start, tz)}</span>
                            <span className={`vs-hub-dot vs-hub-dot-${e.layer}`} aria-label={LAYER_LABELS[e.layer]} />
                            <span className={e.canceled ? "vs-hub-title vs-hub-canceled" : "vs-hub-title"}>{e.title}</span>
                            {badge && <span className={`vs-chip vs-hub-badge-${e.importance}`} data-testid={`hub-badge-${e.importance}`}>{badge}</span>}
                            {tag && <span className="vs-chip">{tag}</span>}
                            {e.reminders.map((r) => (
                              <span key={r.lead} className="vs-chip">{r.lead}</span>
                            ))}
                          </button>
                          {e.draftId && (
                            <button type="button" className="vs-btn vs-hub-draft-link" data-testid="hub-event-draft" aria-label={`Draft for ${e.title}`} onClick={() => setOpenDraft(e.draftId)}>
                              Draft
                            </button>
                          )}
                        </li>
                      );
                    })}
                  </ul>
                </div>
              ))}
          </section>
          {rem && <RemindersCard rem={rem} tz={tz} onOpenDraft={setOpenDraft} />}
          <DraftsCard drafts={drafts} pending={pending} tz={tz} onOpen={setOpenDraft} onDone={() => void load()} />
        </div>
      </div>
    </section>
  );
}
