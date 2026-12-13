/**
 * web/src/components/YoloBanner.tsx — the YOLO countdown banner. Visible only
 * while a grant is active; shows mm:ss remaining and a one-click stop. The grant
 * auto-expires in the store, which hides this banner and reverts the mode.
 */
import { useStore } from "../store";
import { TIMED_MODE_SHORT } from "../lib/approval-modes";

function fmt(sec: number): string {
  const m = Math.floor(sec / 60);
  const s = sec % 60;
  return `${m}:${s.toString().padStart(2, "0")}`;
}

export function YoloBanner() {
  const yolo = useStore((s) => s.yolo);
  const stopYolo = useStore((s) => s.stopYolo);
  if (!yolo.active) return null;
  return (
    <div
      role="status"
      aria-live="polite"
      data-testid="yolo-banner"
      style={{
        display: "flex",
        alignItems: "center",
        gap: 12,
        padding: "6px 14px",
        background: "var(--warn)",
        color: "var(--warn-contrast)",
        fontWeight: 600,
      }}
    >
      <span>{TIMED_MODE_SHORT}: auto-approving all tools (denylist still blocks)</span>
      <span className="mono" data-testid="yolo-countdown">{fmt(yolo.remainingSec)}</span>
      <button
        type="button"
        data-testid="yolo-stop"
        onClick={() => void stopYolo()}
        style={{ marginLeft: "auto", background: "var(--warn-contrast)", color: "var(--warn)", border: "none", borderRadius: 6, padding: "4px 10px", cursor: "pointer", fontWeight: 700 }}
      >
        Stop
      </button>
    </div>
  );
}
