/**
 * web/src/components/SiteDecoderSetup.tsx — the stateless views of the Site
 * Decoder setup (rendered in node by the tests; SlackerSettingsSection owns
 * the state and the saves).
 *
 * Three numbered rows, each a plain question, one help line, one main
 * control and a state: not done, done (a tick) or a problem (one red line
 * that ends with the fix). The words and the row rule are shared with the
 * Site Decoder page (shared/slacker-setup.ts).
 */
import type { ReactNode } from "react";
import { Check } from "@phosphor-icons/react";
import { SETUP_LINES, SETUP_QUESTIONS, type SetupRow, type SetupRowId } from "@shared/slacker-setup";
import { SAME_AS_CHAT, isOwnChoice, selectedChoice, type AiChoices } from "../lib/site-decoder-models";

export const SETUP_INTRO = "Site Decoder opens a website and maps its screens and data. It needs a separate program on this computer.";
export const SETUP_HOW = ["You give it a web address.", "It reads the pages.", "You get a map and a report."] as const;
export const SETUP_HELP: Readonly<Record<SetupRowId, string>> = {
  program: "Site Decoder runs a program you installed yourself.",
  ai: "It uses an AWS Bedrock model. You need an AWS sign-in.",
  check: "Starts the program once to make sure it runs.",
};

const STATE_WORD = { todo: "not done yet", done: "done", problem: "needs fixing" } as const;

/** One numbered row: the question, its help line, the controls, then the tick's words or the red line. */
export function SetupRowView(props: { n: number; id: SetupRowId; row: SetupRow; children: ReactNode }) {
  const { row } = props;
  return (
    <li className="vs-sd-row" data-testid={`slacker-row-${props.id}`} data-state={row.state}>
      <span className="vs-sd-mark" aria-hidden="true">{row.state === "done" ? <Check weight="bold" /> : props.n}</span>
      <div className="vs-sd-body">
        <h4 className="vs-sd-question">
          {SETUP_QUESTIONS[props.id]}
          <span className="vs-sr-only"> ({STATE_WORD[row.state]})</span>
        </h4>
        <p className="vs-sd-help">{SETUP_HELP[props.id]}</p>
        {props.children}
        {row.line && (
          <div className="vs-sd-outcome">
            <p className={row.state === "problem" ? "vs-sd-line vs-sd-line-problem" : row.state === "todo" ? "vs-sd-line vs-sd-line-todo" : "vs-sd-line"} role={row.state === "problem" ? "alert" : "status"} data-testid={`slacker-row-${props.id}-line`}>
              {row.line}
            </p>
            {row.note && <span className="vs-sd-note" data-testid={`slacker-row-${props.id}-note`}>{row.note}</span>}
          </div>
        )}
      </div>
    </li>
  );
}

export interface AiRowProps {
  choices: AiChoices;
  /** The saved AI ("" = none yet). */
  saved: string;
  /** A model list is still being read. */
  loading: boolean;
  busy: boolean;
  onPick: (id: string) => void;
  onReload: () => void;
}

/** The first choice in row 2's list; saved as "no model set", so the program uses its own. */
export const PROGRAM_CHOOSES = "Let the program choose (recommended)";

/**
 * Row 2's main control: the program's own choice first, then the user's own
 * models. The list is always usable: with no AWS Bedrock service in Studio,
 * or a model list that did not load, the first choice still works.
 */
export function AiRowControl(props: AiRowProps) {
  const { choices, saved } = props;
  const noList = choices.hasService && choices.groups.length === 0 && !choices.sameAsChat;
  return (
    <>
      <div className="vs-sd-controls">
        <select
          className="vs-input vs-sd-select"
          aria-label={SETUP_QUESTIONS.ai}
          data-testid="slacker-ai-select"
          disabled={props.busy}
          value={selectedChoice(choices, saved)}
          onChange={(e) => props.onPick(e.target.value === SAME_AS_CHAT ? (choices.sameAsChat?.id ?? "") : e.target.value)}
        >
          <option value="">{PROGRAM_CHOOSES}</option>
          {choices.sameAsChat && <option value={SAME_AS_CHAT}>{choices.sameAsChat.label}</option>}
          {isOwnChoice(choices, saved) && <option value={saved}>The one you typed in</option>}
          {choices.groups.map((g) => (
            <optgroup key={g.service} label={g.service}>
              {g.models.filter((m) => m.id !== choices.sameAsChat?.id).map((m) => (
                <option key={m.id} value={m.id}>{m.label}</option>
              ))}
            </optgroup>
          ))}
        </select>
      </div>
      {/* Not an error: the program reads the computer's own AWS sign-in. */}
      {!choices.hasService && <p className="vs-sd-help" data-testid="slacker-ai-none">{SETUP_LINES.ownSignIn}</p>}
      {noList && (
        <div className="vs-sd-controls">
          <span className="vs-sd-help" data-testid="slacker-ai-empty" role="status">{props.loading ? "Loading your AI list…" : "Your AI list did not load."}</span>
          {!props.loading && <button type="button" className="vs-btn-ghost vs-btn" data-testid="slacker-ai-reload" onClick={props.onReload}>Try again</button>}
        </div>
      )}
    </>
  );
}

/** A closed fold with one text box and one button, for the user who would rather type the answer. */
export function TypeItIn(props: { summary: string; label: string; help: string; placeholder: string; value: string; busy: boolean; testid: string; inputId: string; onChange: (v: string) => void; onUse: () => void }) {
  return (
    <details className="vs-sd-fold" data-testid={`${props.testid}-fold`}>
      <summary>{props.summary}</summary>
      <label htmlFor={props.inputId} className="vs-field-label">{props.label}</label>
      <div className="vs-sd-controls">
        <input id={props.inputId} className="vs-input mono vs-sd-text" placeholder={props.placeholder} data-testid={props.testid} aria-describedby={`${props.inputId}-help`} value={props.value} onChange={(e) => props.onChange(e.target.value)} />
        <button type="button" className="vs-btn-ghost vs-btn" disabled={props.busy || !props.value.trim()} data-testid={`${props.testid}-use`} onClick={props.onUse}>Use this</button>
      </div>
      <p id={`${props.inputId}-help`} className="vs-sd-help">{props.help}</p>
    </details>
  );
}

export interface EnvRow {
  key: string;
  value: string;
  /** A value is stored on the server (shown as "saved", never sent back). */
  stored: boolean;
}

export interface AdvancedProps {
  ids: { home: string; args: string };
  /** The value that stands for "keep the stored one". */
  mask: string;
  home: string;
  args: string;
  env: EnvRow[];
  busy: boolean;
  msg: { ok: boolean; text: string } | null;
  onHome: (v: string) => void;
  onArgs: (v: string) => void;
  onEnv: (rows: EnvRow[]) => void;
  onSave: () => void;
}

/** The fold for the three settings most people never touch. The technical word appears once, in brackets. */
export function AdvancedFold(props: AdvancedProps) {
  const { env, mask } = props;
  const setRow = (i: number, patch: Partial<EnvRow>) => props.onEnv(env.map((r, j) => (j === i ? { ...r, ...patch } : r)));
  return (
    <details className="vs-sd-fold vs-sd-advanced" data-testid="slacker-advanced">
      <summary>Advanced</summary>
      <div className="vs-sd-advanced-grid">
        <div>
          <label htmlFor={props.ids.home} className="vs-field-label">Where it keeps its files</label>
          <input id={props.ids.home} className="vs-input mono" placeholder="e.g. ~/site-decoder-data" data-testid="slacker-home" aria-describedby={`${props.ids.home}-help`} value={props.home} onChange={(e) => props.onHome(e.target.value)} />
          <p id={`${props.ids.home}-help`} className="vs-sd-help">Leave empty to use the program's own folder (data folder).</p>
        </div>
        <div>
          <label htmlFor={props.ids.args} className="vs-field-label">Extra options</label>
          <textarea id={props.ids.args} className="vs-input mono" rows={2} data-testid="slacker-args" aria-describedby={`${props.ids.args}-help`} value={props.args} onChange={(e) => props.onArgs(e.target.value)} />
          <p id={`${props.ids.args}-help`} className="vs-sd-help">One per line, passed to the program as typed (arguments).</p>
        </div>
        <fieldset className="vs-sd-fieldset">
          <legend className="vs-field-label">Extra settings it reads</legend>
          <p className="vs-sd-help">Names and values the program needs (environment variables). Values stay hidden.</p>
          {env.length === 0 && <p className="vs-sd-help">None yet.</p>}
          {env.map((r, i) => (
            <div key={i} className="vs-sd-controls" data-testid="slacker-env-row">
              <input className="vs-input mono" style={{ flex: "1 1 160px" }} aria-label={`Name ${i + 1}`} placeholder="Name, e.g. API_TOKEN" value={r.key} onChange={(e) => setRow(i, { key: e.target.value })} />
              <input
                className="vs-input mono"
                style={{ flex: "2 1 200px" }}
                type="password"
                autoComplete="off"
                aria-label={`Value of ${r.key || `name ${i + 1}`}`}
                placeholder={r.stored ? "saved (type to replace)" : "its value (needed)"}
                value={r.value === mask ? "" : r.value}
                onChange={(e) => setRow(i, { value: e.target.value === "" && r.stored ? mask : e.target.value })}
                data-testid="slacker-env-value"
              />
              {r.stored && r.value === mask && <span className="vs-chip">saved</span>}
              {!r.stored && !r.value && <span className="vs-chip vs-chip-warn">needs a value</span>}
              <button type="button" className="vs-btn-ghost vs-btn" aria-label={`Remove ${r.key || `row ${i + 1}`}`} onClick={() => props.onEnv(env.filter((_, j) => j !== i))}>Remove</button>
            </div>
          ))}
          <button type="button" className="vs-btn-ghost vs-btn" data-testid="slacker-env-add" onClick={() => props.onEnv([...env, { key: "", value: "", stored: false }])}>Add a setting</button>
        </fieldset>
      </div>
      <div className="vs-sd-controls">
        <button type="button" className="vs-btn-ghost vs-btn" disabled={props.busy} data-testid="slacker-advanced-save" onClick={props.onSave}>Save advanced settings</button>
        {props.msg && <span role="status" data-testid="slacker-settings-msg" className={props.msg.ok ? "vs-sd-help" : "vs-sd-line-problem"}>{props.msg.text}</span>}
      </div>
    </details>
  );
}
