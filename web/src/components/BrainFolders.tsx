/**
 * web/src/components/BrainFolders.tsx — the Vault Brain page's folder views:
 * the empty state (no folders yet), the "paste a path" row with the Google
 * Drive hint, and the line shown after "Add a folder" (with the starter
 * offer when the folder has no notes yet).
 * Stateless (props in, callbacks out), so the tests render them in node.
 */
import { useId, type ReactNode } from "react";
import { Check } from "@phosphor-icons/react";
import { FOLDER_ACCESS_LINE, FOLDER_GRANT_HELP, foundLine, GOOGLE_DRIVE_HINT, type AddBrainFolderResult } from "../lib/brain-folders";

export interface BrainPathRowProps {
  value: string;
  busy: boolean;
  onChange: (value: string) => void;
  onAdd: () => void;
}

/**
 * A folder the picker cannot walk to (another drive, such as a Google Drive
 * letter) is added by pasting its path. The server checks it like any other.
 */
export function BrainPathRow({ value, busy, onChange, onAdd }: BrainPathRowProps) {
  const id = useId();
  return (
    <form
      className="vs-brain-path-row"
      data-testid="brain-path-row"
      style={{ display: "grid", gap: 4, margin: "8px 0", textAlign: "left" }}
      onSubmit={(e) => {
        e.preventDefault();
        onAdd();
      }}
    >
      <label htmlFor={id} className="vs-field-label">Or paste a folder path</label>
      <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
        <input id={id} className="vs-input mono" data-testid="brain-path-input" style={{ flex: 1, minWidth: 0 }} value={value} placeholder="e.g. G:\My Drive" onChange={(e) => onChange(e.target.value)} />
        <button type="submit" className="vs-btn-ghost vs-btn" data-testid="brain-path-add" disabled={busy || value.trim() === ""}>Add</button>
      </div>
      {/* Said before the add, not after: adding a folder also allows it. */}
      <span className="vs-home-dim" data-testid="brain-grant-help" style={{ margin: 0, fontSize: 12 }}>{FOLDER_GRANT_HELP}</span>
      <span className="vs-home-dim" data-testid="brain-drive-hint" style={{ margin: 0, fontSize: 12 }}>{GOOGLE_DRIVE_HINT}</span>
    </form>
  );
}

/** What the confirm step shows for a folder outside the allowed folders: the grant, then the folder by name. */
export function BrainAllowConfirmBody({ folder }: { folder: string }) {
  return (
    <>
      <span data-testid="brain-allow-line">{FOLDER_ACCESS_LINE}</span>
      <span className="mono" data-testid="brain-allow-folder" style={{ display: "block", marginTop: 6, overflowWrap: "anywhere" }}>{folder}</span>
    </>
  );
}

/** One grey line per Brain folder the server cannot watch (too many sub-folders): Refresh is the way. */
export function BrainWatchNoteView({ roots }: { roots: readonly { root: string; watch?: "too-big" }[] }) {
  const big = roots.filter((r) => r.watch === "too-big");
  if (big.length === 0) return null;
  return (
    <ul className="vs-home-dim" data-testid="brain-too-big" style={{ margin: "8px 0", paddingLeft: 18, fontSize: 13 }}>
      {big.map((r, i) => (
        <li key={`${r.root}-${i}`}><span className="mono">{r.root}</span>: Too big to watch. Press Refresh after changes.</li>
      ))}
    </ul>
  );
}

export interface BrainEmptyViewProps {
  /** An add is running: the buttons wait. */
  busy: boolean;
  onAdd: () => void;
  onOpenSettings: () => void;
  /** The "paste a path" row, under the buttons. */
  children?: ReactNode;
}

/** No Brain folders yet: say what a folder does and offer the one next step. */
export function BrainEmptyView({ busy, onAdd, onOpenSettings, children }: BrainEmptyViewProps) {
  return (
    <div className="vs-card vs-home-card vs-home-empty" data-testid="brain-empty">
      <strong>No folders yet.</strong>
      <p>Add a notes folder. Each sub-folder with a STATE.md becomes a project.</p>
      <div style={{ display: "flex", gap: 8, flexWrap: "wrap", justifyContent: "center" }}>
        <button type="button" className="vs-btn" data-testid="brain-add-folder" disabled={busy} onClick={onAdd}>
          {busy ? "Adding…" : "Add a folder"}
        </button>
        <button type="button" className="vs-btn-ghost vs-btn" data-testid="brain-open-settings" onClick={onOpenSettings}>Open Settings</button>
      </div>
      {children}
    </div>
  );
}

/** The starter offer's state: running, or how the last press ended. */
export interface BrainStarterState {
  busy: boolean;
  done?: { ok: boolean; text: string };
}

export interface BrainAddResultViewProps {
  result: AddBrainFolderResult | undefined;
  starter?: BrainStarterState;
  /** Absent: no starter offer. */
  onStarter?: () => void;
}

/**
 * After an add: a green tick with what was found, or one red line with the
 * fix. A folder with no notes yet gets the starter offer right there.
 */
export function BrainAddResultView({ result, starter, onStarter }: BrainAddResultViewProps) {
  if (!result) return null;
  if (!result.ok) {
    return <p role="alert" data-testid="brain-add-error" style={{ margin: "8px 0", fontSize: 13, color: "var(--danger)" }}>{result.error}</p>;
  }
  const offer = result.added && result.found === 0 && onStarter !== undefined && !starter?.done?.ok;
  return (
    <div data-testid="brain-add-result" style={{ margin: "8px 0", fontSize: 13 }}>
      <p role="status" style={{ display: "flex", alignItems: "center", gap: 6, margin: 0 }}>
        {result.added && result.found > 0 && <Check size={16} weight="bold" color="var(--ok)" aria-hidden="true" />}
        <span>{foundLine(result)}</span>
      </p>
      {/* Adding a folder also allows it. It was said before the add; this confirms it happened. */}
      {result.added && <p className="vs-home-dim" data-testid="brain-add-allowed" style={{ margin: "2px 0 0" }}>Studio can now read and write in that folder.</p>}
      {offer && (
        <p style={{ display: "flex", alignItems: "center", gap: 8, flexWrap: "wrap", margin: "6px 0 0" }}>
          <span className="vs-home-dim" style={{ margin: 0 }}>No notes yet?</span>
          <button type="button" className="vs-btn" data-testid="brain-starter" disabled={starter?.busy === true} onClick={onStarter}>
            {starter?.busy ? "Making…" : "Make a starter"}
          </button>
          <span className="vs-home-dim" style={{ margin: 0 }}>Adds a short STATE.md to that folder.</span>
        </p>
      )}
      {starter?.done && (
        <p
          role={starter.done.ok ? "status" : "alert"}
          data-testid="brain-starter-result"
          style={{ display: "flex", alignItems: "center", gap: 6, margin: "6px 0 0", ...(starter.done.ok ? {} : { color: "var(--danger)" }) }}
        >
          {starter.done.ok && <Check size={16} weight="bold" color="var(--ok)" aria-hidden="true" />}
          <span>{starter.done.text}</span>
        </p>
      )}
    </div>
  );
}
