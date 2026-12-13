/**
 * web/src/components/SettingsChrome.tsx — the Settings frame around the
 * section editors: the left list (four tabs, each with its Basics sections and
 * a tick when a section is done), a tab panel with a Basics group and a closed
 * Advanced fold, the sticky Save bar, and the Home "Setup X of 5" bar.
 * Stateless views; the rules live in ../lib/settings-layout.ts.
 */
import type { ReactNode } from "react";
import {
  SETTINGS_TABS,
  UNTICKED_SECTIONS,
  saveButtonDisabled,
  type SaveBarState,
  type SettingsSectionId,
  type SettingsTabId,
  type SetupProgress,
} from "../lib/settings-layout";

/** The left list. A tab row switches the panel; a section row also scrolls to that section. */
export function SettingsRailView({
  active,
  sections,
  done,
  onTab,
  onSection,
}: {
  active: SettingsTabId;
  /** The Basics section each tab is showing. */
  sections: Record<SettingsTabId, SettingsSectionId>;
  done: Record<SettingsSectionId, boolean>;
  onTab: (tab: SettingsTabId) => void;
  onSection: (tab: SettingsTabId, section: SettingsSectionId) => void;
}) {
  return (
    <nav className="vs-settings-rail" aria-label="Settings sections" data-testid="settings-index">
      <div role="tablist" aria-orientation="vertical" className="vs-settings-tabs">
        {SETTINGS_TABS.map((t) => (
          <div key={t.id} role="presentation" className="vs-settings-tab-block" data-active={t.id === active}>
            <button
              type="button"
              role="tab"
              id={`vs-set-tab-${t.id}`}
              aria-selected={t.id === active}
              aria-controls={`vs-set-${t.id}`}
              className="vs-settings-tab"
              data-testid={`settings-index-${t.id}`}
              onClick={() => onTab(t.id)}
            >
              {t.title}
            </button>
            <ul className="vs-settings-sections">
              {t.sections.map((s) => (
                <li key={s.id}>
                  <button
                    type="button"
                    className="vs-settings-section-link"
                    data-testid={`settings-section-${s.id}`}
                    data-done={done[s.id]}
                    aria-current={t.id === active && sections[t.id] === s.id ? "true" : undefined}
                    onClick={() => onSection(t.id, s.id)}
                  >
                    <span className="vs-settings-tick" aria-hidden="true">{done[s.id] ? "✓" : ""}</span>
                    <span>{s.title}</span>
                    {!UNTICKED_SECTIONS.includes(s.id) && <span className="vs-sr-only">{done[s.id] ? " (done)" : " (to do)"}</span>}
                  </button>
                </li>
              ))}
            </ul>
          </div>
        ))}
      </div>
    </nav>
  );
}

/** One Basics section. Only the chosen one shows; the others stay mounted so their forms keep their edits. */
export function SettingsSectionPanel({ id, current, children }: { id: SettingsSectionId; current: SettingsSectionId; children: ReactNode }) {
  return (
    <div className="vs-settings-section-panel" data-testid={`settings-section-panel-${id}`} hidden={id !== current}>
      {children}
    </div>
  );
}

/** One tab's panel: Basics shown, Advanced folded. Hidden panels stay mounted so no form loses its edits. */
export function SettingsTabPanel({
  id,
  title,
  active,
  advancedOpen,
  onAdvancedToggle,
  basics,
  advanced,
}: {
  id: SettingsTabId;
  title: string;
  active: boolean;
  advancedOpen: boolean;
  onAdvancedToggle: (open: boolean) => void;
  basics: ReactNode;
  advanced: ReactNode;
}) {
  return (
    <div
      className="vs-settings-group"
      id={`vs-set-${id}`}
      data-testid={`settings-group-${id}`}
      role="tabpanel"
      aria-labelledby={`vs-set-tab-${id}`}
      aria-label={title}
      hidden={!active}
    >
      {/* The selected tab in the left list already shows the title. */}
      <h2 className="vs-sr-only">{title}</h2>
      <div className="vs-settings-basics" data-testid={`settings-basics-${id}`} role="group" aria-label="Basics">
        <h3 className="vs-settings-fold-title">Basics</h3>
        {basics}
      </div>
      <details
        className="vs-settings-advanced"
        data-testid={`settings-advanced-${id}`}
        open={advancedOpen}
        onToggle={(e) => onAdvancedToggle(e.currentTarget.open)}
      >
        <summary data-testid={`settings-advanced-toggle-${id}`}>Advanced</summary>
        <div className="vs-settings-advanced-body">{advanced}</div>
      </details>
    </div>
  );
}

/** The Save button's words. They never change: the note beside it carries the state. */
export const SAVE_BUTTON_LABEL = "Save changes";

/** The note beside the Save button, one per state (never blank). */
export function saveBarNote(state: SaveBarState, error?: string): string {
  switch (state) {
    case "clean": return "Nothing to save";
    case "dirty": return `You have unsaved changes. Press ${SAVE_BUTTON_LABEL}.`;
    case "saving": return "Saving…";
    case "saved": return "✓ Saved";
    case "error": return `Not saved: ${error ?? "try again"}`;
  }
}

/** The one Save for the main form. Live only with changes; says "Saved" for two seconds. */
export function SettingsSaveBarView({ state, error, onSave }: { state: SaveBarState; error?: string | undefined; onSave: () => void }) {
  return (
    <div className="vs-settings-savebar" data-testid="settings-savebar" data-state={state}>
      <span role="status" data-testid="settings-save-result" className="vs-settings-save-note" data-tone={state === "error" ? "danger" : "neutral"}>
        {saveBarNote(state, error)}
      </span>
      <button type="button" className="vs-btn" data-testid="settings-save" disabled={saveButtonDisabled(state)} aria-busy={state === "saving"} onClick={onSave}>
        {SAVE_BUTTON_LABEL}
      </button>
    </div>
  );
}

/** Home: how far setup is, until all five steps are done. One click opens the setup wizard. */
export function SetupProgressBarView({ progress, onOpen }: { progress: SetupProgress; onOpen: () => void }) {
  if (progress.finished) return null;
  const next = progress.steps.find((s) => !s.done);
  return (
    <button type="button" className="vs-setup-bar" data-testid="home-setup-bar" data-done={progress.done} onClick={onOpen}>
      <span className="vs-setup-bar-count">
        Setup {progress.done} of {progress.total}
      </span>
      <span
        className="vs-setup-bar-track"
        role="progressbar"
        aria-label="Setup progress"
        aria-valuemin={0}
        aria-valuemax={progress.total}
        aria-valuenow={progress.done}
      >
        {progress.steps.map((s) => (
          <span key={s.id} className="vs-setup-bar-step" data-testid={`home-setup-step-${s.id}`} data-done={s.done} title={s.label} />
        ))}
      </span>
      {next && <span className="vs-setup-bar-next">Next: {next.todo}</span>}
      <span className="vs-setup-bar-go">Continue setup</span>
    </button>
  );
}
