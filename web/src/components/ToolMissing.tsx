/**
 * web/src/components/ToolMissing.tsx — what a direct link shows for a tool
 * whose outside program is not on this computer: one plain line, a way to
 * Home, and (when the tool has one) a way to say where the program is, not a
 * page of controls that cannot work.
 */
import { useStore } from "../store";

export const TOOL_MISSING_LINE = "This tool needs a program that is not installed.";
export const TOOL_MISSING_HOME = "Go to Home";
export const TOOL_MISSING_LOCATE = "Set its location";

export function ToolMissing({ name, onSetLocation }: { name: string; /** Opens the settings that hold the program's path. */ onSetLocation?: (() => void) | undefined }) {
  const setView = useStore((s) => s.setView);
  return (
    <section aria-label={name} data-testid="tool-missing" className="vs-tool-missing">
      <h2>{name}</h2>
      <p>{TOOL_MISSING_LINE}</p>
      <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
        {/* A direct link has no page before it in this tab, so the button names where it goes. */}
        <button type="button" className="vs-btn" data-testid="tool-missing-back" onClick={() => setView("home")}>
          {TOOL_MISSING_HOME}
        </button>
        {/* The program may be installed where auto-detect does not look: this is the one way to its path. */}
        {onSetLocation && (
          <button type="button" className="vs-btn-ghost vs-btn" data-testid="tool-missing-locate" onClick={onSetLocation}>
            {TOOL_MISSING_LOCATE}
          </button>
        )}
      </div>
    </section>
  );
}
