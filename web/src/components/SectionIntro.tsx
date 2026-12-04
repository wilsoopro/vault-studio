/**
 * web/src/components/SectionIntro.tsx — the one-line intro under each view's
 * title saying what it is and when to use it (wave 1, #2).
 *
 * The copy lives in lib/section-intro.ts. The × hides it and the choice is
 * remembered by this browser; a collapsed "About this view" button brings it
 * back (`compact` views render nothing when dismissed, to save vertical
 * space; Settings → Home restores every intro). Theme tokens only, so it
 * reads on all seven themes.
 */
import { SECTION_INTROS } from "../lib/section-intro";
import type { AppView } from "../lib/views";
import { useStore } from "../store";

export function SectionIntro({ view, compact = false }: { view: AppView; compact?: boolean }) {
  const dismissed = useStore((s) => s.introDismissed.includes(view));
  const setDismissed = useStore((s) => s.setIntroDismissed);
  const text = SECTION_INTROS[view];

  if (dismissed) {
    if (compact) return null;
    return (
      <button type="button" className="vs-intro-restore" data-testid={`section-intro-${view}-restore`} aria-expanded={false} onClick={() => setDismissed(view, false)}>
        <span aria-hidden="true">ⓘ</span> About this view
      </button>
    );
  }
  return (
    <div className={compact ? "vs-section-intro vs-section-intro-compact" : "vs-section-intro"} data-testid={`section-intro-${view}`} role="note">
      <p>{text}</p>
      <button
        type="button"
        className="vs-btn-ghost vs-btn vs-intro-dismiss"
        data-testid={`section-intro-${view}-dismiss`}
        aria-label="Hide this intro"
        title="Hide this intro"
        onClick={() => setDismissed(view, true)}
      >
        ×
      </button>
    </div>
  );
}
