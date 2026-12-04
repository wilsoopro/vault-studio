/**
 * web/src/components/OptimizeModal.tsx — the prompt-optimiser result modal.
 *
 * Shows the original vs optimised prompt as a line diff, the reasons the
 * optimiser gives (the improvement over KiroCrew), and an estimated clarity
 * score. Accept replaces the composer draft; Edit lets the user tweak the
 * optimised text before accepting; Keep original dismisses.
 */
import { useState } from "react";
import { useStore } from "../store";
import { lineDiff } from "../lib/linediff";

export function OptimizeModal() {
  const modal = useStore((s) => s.optimizeModal);
  const accept = useStore((s) => s.acceptOptimized);
  const close = useStore((s) => s.closeOptimize);
  const patchPane = useStore((s) => s.patchPane);
  const [editing, setEditing] = useState(false);
  const [text, setText] = useState("");

  if (!modal) return null;
  const { result, original } = modal;
  const rows = lineDiff(original, result.optimized);

  function acceptEdited() {
    patchPane(modal!.paneId, { draft: text });
    close();
  }

  return (
    <div className="vs-modal-backdrop" role="dialog" aria-modal="true" aria-label="Prompt optimiser" data-testid="optimize-modal" onClick={close}>
      <div className="vs-card" style={{ width: "min(760px, 92vw)", maxHeight: "86vh", display: "flex", flexDirection: "column", padding: 16 }} onClick={(e) => e.stopPropagation()}>
        <div style={{ display: "flex", alignItems: "center", gap: 10, marginBottom: 10 }}>
          <h2 style={{ margin: 0, fontSize: 16 }}>Prompt optimiser</h2>
          <span className="vs-chip" data-testid="clarity-score">clarity {result.clarityScore}</span>
          <span className="vs-chip" style={{ color: result.changed ? "var(--ok)" : "var(--text-dim)" }}>{result.changed ? "changed" : "unchanged"}</span>
        </div>

        <div className="vs-scroll" style={{ flex: 1 }}>
          {!editing ? (
            <div className="vs-diff vs-card" style={{ padding: 10, marginBottom: 10 }} data-testid="optimize-diff">
              {rows.map((r, i) => (
                <div key={i} className={r.type === "add" ? "add" : r.type === "del" ? "del" : ""}>
                  {(r.type === "add" ? "+ " : r.type === "del" ? "- " : "  ") + (r.text || "\u00a0")}
                </div>
              ))}
            </div>
          ) : (
            <textarea className="vs-textarea mono" rows={8} value={text} onChange={(e) => setText(e.target.value)} aria-label="Edit optimised prompt" style={{ marginBottom: 10 }} />
          )}

          {result.reasons.length > 0 && (
            <div style={{ marginBottom: 8 }}>
              <div style={{ fontSize: 12, color: "var(--text-dim)", marginBottom: 4 }}>Why these changes</div>
              <ul data-testid="optimize-reasons" style={{ margin: 0, paddingLeft: 18 }}>
                {result.reasons.map((r, i) => (
                  <li key={i}>{r}</li>
                ))}
              </ul>
            </div>
          )}
        </div>

        <div style={{ display: "flex", gap: 8, marginTop: 12 }}>
          <button type="button" className="vs-btn" data-testid="optimize-accept" onClick={accept}>Accept</button>
          <button
            type="button"
            className="vs-btn-ghost vs-btn"
            data-testid="optimize-edit"
            onClick={() => {
              setText(result.optimized);
              setEditing((v) => !v);
            }}
          >
            {editing ? "Back to diff" : "Edit"}
          </button>
          {editing && (
            <button type="button" className="vs-btn" data-testid="optimize-accept-edited" onClick={acceptEdited}>Accept edited</button>
          )}
          <button type="button" className="vs-btn-ghost vs-btn" data-testid="optimize-keep" onClick={close}>Keep original</button>
        </div>
      </div>
    </div>
  );
}
