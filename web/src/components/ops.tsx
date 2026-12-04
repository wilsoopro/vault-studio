/**
 * web/src/components/ops.tsx — small pieces shared by the Command Centre and
 * Builds views (phase 3 items 6-7; the build viewer was named "CI Engine" before wave 3):
 *
 *  - ConfirmDialog: an accessible confirm step for consequential actions (kill
 *    switch, accept / reject / re-run). role="alertdialog", labelled and
 *    described, focus starts on Cancel (the safe choice), Escape cancels, Tab
 *    stays inside the dialog, and focus returns to the opener on close.
 *  - StatusChip: a build state as TEXT plus a colour cue (never colour alone).
 *  - useStreamNudges: subscribe to a pseudo-session (BUILD_STREAM,
 *    AUTOMATION_STREAM) on the tab's ONE shared SSE stream and call `onNudge`,
 *    coalesced, for each event or resync. No second connection is opened.
 */
import { useEffect, useId, useRef, type KeyboardEvent, type ReactNode } from "react";
import type { SseEvent } from "@shared/types";
import { subscribeSession } from "../api/client";

export interface ConfirmDialogProps {
  open: boolean;
  title: string;
  children: ReactNode;
  confirmLabel: string;
  /** "danger" styles the confirm button as destructive. */
  tone?: "danger" | "normal";
  onConfirm: () => void;
  onCancel: () => void;
  testId?: string;
}

export function ConfirmDialog({ open, title, children, confirmLabel, tone = "normal", onConfirm, onCancel, testId = "confirm-dialog" }: ConfirmDialogProps) {
  const titleId = useId();
  const descId = useId();
  const cancelRef = useRef<HTMLButtonElement>(null);
  const dialogRef = useRef<HTMLDivElement>(null);
  // The element that had focus when the dialog opened gets it back on close.
  const openerRef = useRef<Element | null>(null);

  useEffect(() => {
    if (!open) return;
    openerRef.current = document.activeElement;
    cancelRef.current?.focus();
    return () => {
      const opener = openerRef.current as HTMLElement | null;
      if (opener && typeof opener.focus === "function") opener.focus();
    };
  }, [open]);

  if (!open) return null;

  function onKeyDown(e: KeyboardEvent) {
    if (e.key === "Escape") {
      e.stopPropagation();
      onCancel();
      return;
    }
    // Keep Tab inside the dialog (it only holds its own buttons).
    if (e.key === "Tab" && dialogRef.current) {
      const focusables = [...dialogRef.current.querySelectorAll<HTMLElement>("button:not([disabled])")];
      if (focusables.length === 0) return;
      const first = focusables[0]!;
      const last = focusables[focusables.length - 1]!;
      if (e.shiftKey && document.activeElement === first) {
        e.preventDefault();
        last.focus();
      } else if (!e.shiftKey && document.activeElement === last) {
        e.preventDefault();
        first.focus();
      }
    }
  }

  return (
    <div className="vs-modal-backdrop" style={{ zIndex: 70 }} onClick={onCancel}>
      <div
        ref={dialogRef}
        role="alertdialog"
        aria-modal="true"
        aria-labelledby={titleId}
        aria-describedby={descId}
        data-testid={testId}
        className="vs-card"
        style={{ padding: 18, width: "min(460px, 92vw)" }}
        onClick={(e) => e.stopPropagation()}
        onKeyDown={onKeyDown}
      >
        <h3 id={titleId} style={{ marginTop: 0, fontSize: 16 }}>{title}</h3>
        <div id={descId} style={{ color: "var(--text-dim)", fontSize: 13 }}>{children}</div>
        <div style={{ display: "flex", gap: 8, justifyContent: "flex-end", marginTop: 14 }}>
          <button ref={cancelRef} type="button" className="vs-btn-ghost vs-btn" data-testid={`${testId}-cancel`} onClick={onCancel}>
            Cancel
          </button>
          <button
            type="button"
            className={tone === "danger" ? "vs-btn-danger vs-btn" : "vs-btn"}
            data-testid={`${testId}-confirm`}
            onClick={onConfirm}
          >
            {confirmLabel}
          </button>
        </div>
      </div>
    </div>
  );
}

/** Colour cue per build state; the state word is always shown as text too. */
const STATUS_COLOUR: Record<string, string> = {
  queued: "var(--text-dim)",
  planning: "var(--warn)",
  building: "var(--warn)",
  verifying: "var(--warn)",
  reviewing: "var(--warn)",
  ready: "var(--ok)",
  accepted: "var(--ok)",
  rejected: "var(--text-faint)",
  failed: "var(--danger)",
  cancelled: "var(--text-faint)",
};

export function StatusChip({ status, testId }: { status: string; testId?: string }) {
  const colour = STATUS_COLOUR[status] ?? "var(--text-dim)";
  return (
    <span className="vs-chip" data-testid={testId} data-status={status} style={{ borderColor: colour, color: "var(--text)" }}>
      <span aria-hidden="true" style={{ width: 8, height: 8, borderRadius: 999, background: colour, display: "inline-block" }} />
      {status}
    </span>
  );
}

/**
 * Call `onNudge` (at most once per `delayMs`) whenever an event arrives on the
 * given pseudo-session, or the server asks the tab to resync. The callback is
 * read through a ref so a re-render never re-subscribes.
 */
export function useStreamNudges(session: string, onNudge: (ev?: SseEvent) => void, delayMs = 120): void {
  const cb = useRef(onNudge);
  cb.current = onNudge;
  useEffect(() => {
    let timer: ReturnType<typeof setTimeout> | undefined;
    let last: SseEvent | undefined;
    const fire = (ev?: SseEvent) => {
      last = ev;
      if (timer) return;
      timer = setTimeout(() => {
        timer = undefined;
        cb.current(last);
      }, delayMs);
    };
    const sub = subscribeSession(session, (ev) => fire(ev), () => fire());
    return () => {
      if (timer) clearTimeout(timer);
      sub.close();
    };
  }, [session, delayMs]);
}

/** A labelled section card used by both views. */
export function OpsCard({ title, testId, children, actions }: { title: string; testId: string; children: ReactNode; actions?: ReactNode }) {
  const id = useId();
  return (
    <section aria-labelledby={id} data-testid={testId} className="vs-card" style={{ padding: 12, minWidth: 0 }}>
      <div style={{ display: "flex", alignItems: "center", gap: 8, marginBottom: 8 }}>
        <h3 id={id} style={{ margin: 0, fontSize: 14, flex: 1 }}>{title}</h3>
        {actions}
      </div>
      {children}
    </section>
  );
}

/** Small dim label + control pair; the label is a real <label> bound to the control id. */
export function Field({ label, htmlFor, children }: { label: string; htmlFor: string; children: ReactNode }) {
  return (
    <div style={{ marginBottom: 8 }}>
      <label htmlFor={htmlFor} style={{ display: "block", fontSize: 12, color: "var(--text-dim)", marginBottom: 2 }}>{label}</label>
      {children}
    </div>
  );
}
