/**
 * web/src/components/ApprovalPicker.tsx — the composer's approval chip and
 * menu (design 2026-12-11, D14, mock 2). The menu lists the three everyday
 * levels by the same names as the wizard and Settings (lib/approval-modes.ts),
 * each with an icon and one help line. The timed fourth mode, "No limits
 * (timed)", sits behind More with its warning; its durations sit in its row (no
 * separate confirm card), and the chip counts its time down. On an agent CLI
 * the chip says the CLI only reads, and the menu says these modes apply to
 * Vault Studio's own tools; the pane keeps its mode for when the chat moves
 * back to an API provider.
 */
import { useState, type KeyboardEvent, type ReactNode, type RefObject } from "react";
import { BookOpen, CaretDown, Check, Lightning, Lock, ShieldCheck, Shield } from "@phosphor-icons/react";
import type { ApprovalMode } from "@shared/types";
import { useStore, type Pane } from "../store";
import { Popover, type PopoverCloseReason } from "./Popover";
import { PLAIN_MODES, SAFETY_WORDS, TIMED_MODE, TIMED_MODE_SHORT, TIMED_MODE_WARNING, UNTIMED_MODE_NOTE, cliChatPermissions, formatYoloLeft, timedChipText } from "../lib/approval-modes";
import { providerDisplayName } from "../lib/model-picker";
import { runsOwnTools } from "../lib/agent-fit";

const ICONS: Record<ApprovalMode, ReactNode> = {
  ask: <Shield size={15} aria-hidden="true" />,
  "trust-reads": <BookOpen size={15} aria-hidden="true" />,
  trust: <ShieldCheck size={15} aria-hidden="true" />,
  yolo: <Lightning size={15} weight="fill" aria-hidden="true" />,
};

export function ApprovalPicker({
  pane,
  compact,
  open,
  onPressStart,
  onToggle,
  onClose,
  onChoose,
  onYolo,
  anchorRef,
}: {
  pane: Pane;
  compact: boolean;
  open: boolean;
  /** A press began on the chip (the composer tells a close-press from an open-press). */
  onPressStart: () => void;
  onToggle: () => void;
  onClose: (reason: PopoverCloseReason) => void;
  /** A mode other than YOLO was chosen. */
  onChoose: (mode: ApprovalMode) => void;
  /** YOLO for this many minutes. */
  onYolo: (minutes: number) => void;
  anchorRef: RefObject<HTMLButtonElement | null>;
}) {
  const config = useStore((s) => s.config);
  const yolo = useStore((s) => s.yolo);
  const pc = pane.provider ? config?.providers[pane.provider] : undefined;
  const cli = runsOwnTools(pc) ? cliChatPermissions(providerDisplayName(pane.provider!, pc)) : undefined;
  const mode: ApprovalMode = yolo.active ? "yolo" : pane.approvalMode;
  // A pane can hold the fourth mode with no timer (the Settings default, "No
  // limits: never ask"): the chip then must not say "(timed)".
  const text = cli ? cli.chip : yolo.active ? timedChipText(yolo.remainingSec) : mode === TIMED_MODE ? TIMED_MODE_SHORT : SAFETY_WORDS[mode].label;
  return (
    <>
      <button
        ref={anchorRef}
        type="button"
        className="vs-chip-btn vs-approval-chip"
        data-testid="approval-mode"
        data-mode={mode}
        data-cli={cli ? "true" : undefined}
        data-compact={compact ? "true" : undefined}
        aria-haspopup="dialog"
        aria-expanded={open}
        aria-label={`Safety level: ${text}. Change how tools are approved`}
        title={cli ? cli.note : `Safety level: ${text}`}
        onPointerDown={onPressStart}
        onClick={onToggle}
      >
        {cli ? <Lock size={15} aria-hidden="true" /> : ICONS[mode]}
        {!compact && <span className="vs-chip-approval">{text}</span>}
        <CaretDown className="vs-chip-caret" size={12} aria-hidden="true" />
      </button>
      <Popover open={open} onClose={onClose} anchor={anchorRef} label="Safety level" sheetTitle="Safety level" testId="approval-panel" width={420}>
        <ApprovalMenu pane={pane} cliNote={cli?.note} onChoose={onChoose} onYolo={onYolo} />
      </Popover>
    </>
  );
}

function ApprovalMenu({ pane, cliNote, onChoose, onYolo }: { pane: Pane; cliNote?: string | undefined; onChoose: (m: ApprovalMode) => void; onYolo: (minutes: number) => void }) {
  const yolo = useStore((s) => s.yolo);
  const durations = useStore((s) => s.config?.yolo.durations ?? [15, 30, 60]);
  const providerName = useStore((s) => (pane.provider ? providerDisplayName(pane.provider, s.config?.providers[pane.provider]) : ""));
  const current: ApprovalMode = yolo.active ? "yolo" : pane.approvalMode;
  const timed = SAFETY_WORDS[TIMED_MODE];
  const [more, setMore] = useState(false);
  // While the fourth mode is on its row always shows (its timer and Restart live there).
  const rowPinned = current === "yolo";
  const moreOpen = more || rowPinned;
  // On with no timer (a saved default): say so, not "for the time you pick".
  const untimed = rowPinned && !yolo.active;
  const rowLabel = untimed ? TIMED_MODE_SHORT : timed.label;
  const rowNote = yolo.active
    ? `On for every chat: ${formatYoloLeft(yolo.remainingSec)} left. Pick another level to end it now.`
    : untimed
      ? UNTIMED_MODE_NOTE
      : TIMED_MODE_WARNING;

  // Up / Down move between the modes; Enter or Space picks (native for buttons).
  function onKeyDown(e: KeyboardEvent<HTMLDivElement>) {
    if (e.key !== "ArrowDown" && e.key !== "ArrowUp") return;
    const items = Array.from(e.currentTarget.querySelectorAll<HTMLElement>("[data-approval-item]"));
    const at = items.indexOf(document.activeElement as HTMLElement);
    const next = items[(at + (e.key === "ArrowDown" ? 1 : -1) + items.length) % items.length];
    if (next) {
      e.preventDefault();
      next.focus();
    }
  }

  return (
    <div className="vs-approval-panel" role="menu" aria-label="Safety level" onKeyDown={onKeyDown}>
      <div className="vs-approval-head">
        <span>Safety level</span>
        {providerName && <span>This chat runs on {providerName}</span>}
      </div>
      {PLAIN_MODES.map((m) => {
        const info = SAFETY_WORDS[m];
        const checked = current === m;
        return (
          <button
            key={m}
            type="button"
            role="menuitemradio"
            aria-checked={checked}
            data-testid={`approval-${m}`}
            data-mode={m}
            data-approval-item
            // The open menu puts the cursor on the current mode (Popover focuses [data-autofocus]).
            data-autofocus={checked ? "" : undefined}
            className="vs-approval-item"
            onClick={() => onChoose(m)}
          >
            <span className="vs-approval-icon">{ICONS[m]}</span>
            <span className="vs-approval-text">
              <span className="vs-approval-label">{info.label}</span>
              <span className="vs-approval-desc">{info.help}</span>
            </span>
            {checked && <Check size={15} className="vs-model-check" aria-hidden="true" />}
          </button>
        );
      })}
      {/* The timed fourth mode is not an everyday choice: it sits behind More (open while it runs). */}
      {/* While the row is pinned open "Less" could not close it, so the button is off, not a dead control. */}
      <button
        type="button"
        className="vs-approval-more"
        data-testid="approval-more"
        data-approval-item={rowPinned ? undefined : ""}
        aria-expanded={moreOpen}
        disabled={rowPinned}
        title={rowPinned ? "Shown while No limits is on" : "Show the timed mode with no limits"}
        onClick={() => setMore(!moreOpen)}
      >
        <CaretDown size={12} aria-hidden="true" style={moreOpen ? { transform: "rotate(180deg)" } : undefined} />
        {moreOpen ? "Less" : "More"}
      </button>
      {moreOpen && (
        <div className="vs-approval-item" data-testid="approval-yolo" data-mode="yolo" data-untimed={untimed ? "true" : undefined} role="menuitemradio" aria-checked={current === "yolo"} aria-label={`${rowLabel}: ${untimed ? UNTIMED_MODE_NOTE : TIMED_MODE_WARNING}`}>
          <span className="vs-approval-icon">{ICONS.yolo}</span>
          <span className="vs-approval-text">
            <span className="vs-approval-label">{rowLabel}</span>
            <span className="vs-approval-desc">{rowNote}</span>
            <span className="vs-approval-durations">
              {durations.map((d, k) => (
                <button key={d} type="button" className="vs-yolo-duration" data-testid={`yolo-${d}`} data-approval-item data-autofocus={current === "yolo" && k === 0 ? "" : undefined} onClick={() => onYolo(d)}>
                  {yolo.active ? `Restart: ${d} min` : `${d} min`}
                </button>
              ))}
            </span>
          </span>
          {current === "yolo" && <Check size={15} className="vs-model-check" aria-hidden="true" />}
        </div>
      )}
      {cliNote && <div className="vs-approval-cli-note" data-testid="approval-cli-note">{cliNote}</div>}
    </div>
  );
}
