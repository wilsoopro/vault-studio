/**
 * web/src/components/ToolMissing.tsx — what a direct link shows for a tool
 * whose outside program is not on this computer: one plain line and a way
 * back, not a page of controls that cannot work.
 */
import { useStore } from "../store";

export const TOOL_MISSING_LINE = "This tool needs a program that is not installed.";

export function ToolMissing({ name }: { name: string }) {
  const setView = useStore((s) => s.setView);
  return (
    <section aria-label={name} data-testid="tool-missing" className="vs-tool-missing">
      <h2>{name}</h2>
      <p>{TOOL_MISSING_LINE}</p>
      {/* A direct link has no page before it in this tab: Back goes Home. */}
      <button type="button" className="vs-btn" data-testid="tool-missing-back" onClick={() => setView("home")}>
        Back
      </button>
    </section>
  );
}
