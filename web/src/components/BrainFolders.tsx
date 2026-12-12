/**
 * web/src/components/BrainFolders.tsx — the Vault Brain page's folder views:
 * the empty state (no folders yet) and the line shown after "Add a folder".
 * Stateless (props in, callbacks out), so the tests render them in node.
 */
import { Check } from "@phosphor-icons/react";
import { foundLine, type AddBrainFolderResult } from "../lib/brain-folders";

export interface BrainEmptyViewProps {
  /** An add is running: the buttons wait. */
  busy: boolean;
  onAdd: () => void;
  onOpenSettings: () => void;
}

/** No Brain folders yet: say what a folder does and offer the one next step. */
export function BrainEmptyView({ busy, onAdd, onOpenSettings }: BrainEmptyViewProps) {
  return (
    <div className="vs-card vs-home-card vs-home-empty" data-testid="brain-empty">
      <strong>No folders yet.</strong>
      <p>Add a folder of notes. Each sub-folder with a STATE.md becomes a project.</p>
      <div style={{ display: "flex", gap: 8, flexWrap: "wrap", justifyContent: "center" }}>
        <button type="button" className="vs-btn" data-testid="brain-add-folder" disabled={busy} onClick={onAdd}>
          {busy ? "Adding…" : "Add a folder"}
        </button>
        <button type="button" className="vs-btn-ghost vs-btn" data-testid="brain-open-settings" onClick={onOpenSettings}>Open Settings</button>
      </div>
    </div>
  );
}

/** After an add: a green tick with what was found, or one red line with the fix. */
export function BrainAddResultView({ result }: { result: AddBrainFolderResult | undefined }) {
  if (!result) return null;
  if (!result.ok) {
    return <p role="alert" data-testid="brain-add-error" style={{ margin: "8px 0", fontSize: 13, color: "var(--danger)" }}>{result.error}</p>;
  }
  return (
    <p role="status" data-testid="brain-add-result" style={{ display: "flex", alignItems: "center", gap: 6, margin: "8px 0" }}>
      {result.added && <Check size={16} weight="bold" color="var(--ok)" aria-hidden="true" />}
      <span>{foundLine(result)}</span>
    </p>
  );
}
