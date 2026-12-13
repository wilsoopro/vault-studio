/**
 * web/src/components/DefaultModelField.tsx — "Which model?" beside "Which AI
 * should new chats use?" (Settings > Your AI). A stateless view (rendered in
 * node by the tests); the Settings form owns the value.
 *
 *   Demo AI   no box: one line that says what the demo model does
 *   a real AI a dropdown of friendly names filled by "Show my models"
 *
 * The raw model id is never in the first view. It can still be typed under
 * the closed fold "Type the model's exact name instead".
 */
import { demoModelLine } from "../lib/demo-ai";
import type { ModelOption } from "../lib/default-model";
import { modelLookFailed, modelLookText, type ModelLookState } from "../lib/settings-words";

export interface DefaultModelFieldProps {
  /** The chosen AI is the built-in demo AI. */
  demo: boolean;
  /** The model in the form ("" = none). */
  value: string;
  /** The dropdown's rows (lib/default-model.ts modelOptions). */
  options: readonly ModelOption[];
  look: ModelLookState;
  onChange: (id: string) => void;
  onShowModels: () => void;
}

const labelStyle = { fontSize: 12, color: "var(--text-dim)" } as const;

export function DefaultModelField(props: DefaultModelFieldProps) {
  return (
    <div>
      {props.demo ? (
        <>
          <div style={labelStyle}>Which model?</div>
          <p className="vs-model-demo" data-testid="demo-ai-help">
            {demoModelLine(props.value)}
          </p>
        </>
      ) : (
        <>
          <label htmlFor="default-model-select" style={labelStyle}>
            Which model?{" "}
            <span role="status" data-testid="default-model-status" data-state={props.look.kind} style={{ color: modelLookFailed(props.look) ? "var(--danger)" : "var(--text-faint)" }}>
              {modelLookText(props.look)}
            </span>
          </label>
          <div style={{ display: "flex", gap: 8 }}>
            {/* Trimmed like the option ids (lib/default-model.ts), so a typed value with a stray space still shows as chosen. */}
            <select id="default-model-select" className="vs-select" data-testid="default-model-select" value={props.value.trim()} onChange={(e) => props.onChange(e.target.value)}>
              {props.options.map((m) => (
                <option key={m.id} value={m.id}>{m.label}</option>
              ))}
            </select>
            <button type="button" className="vs-btn-ghost vs-btn" data-testid="default-model-load" disabled={props.look.kind === "looking"} onClick={props.onShowModels}>
              Show my models
            </button>
          </div>
        </>
      )}
      <details className="vs-model-fold" data-testid="default-model-fold">
        <summary>Type the model's exact name instead</summary>
        <label htmlFor="default-model-input" style={labelStyle}>Model ID (the exact name your AI service uses)</label>
        <input id="default-model-input" className="vs-input mono" data-testid="default-model" placeholder="Blank: choose in each chat" value={props.value} onChange={(e) => props.onChange(e.target.value)} />
      </details>
    </div>
  );
}
