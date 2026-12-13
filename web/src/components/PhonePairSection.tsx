/**
 * web/src/components/PhonePairSection.tsx — the Settings section behind
 * "Log in my phone" (qr-pair). Owns the POST /api/pair request, the countdown
 * timer and the Cmd-K hand-off; the markup is the stateless PairPanelView
 * (./PhonePair.tsx). The code lives in this component's state only: it is
 * never logged, stored, or printed on screen (only encoded in the QR).
 */
import { useCallback, useEffect, useRef, useState } from "react";
import { api } from "../api/client";
import { useStore } from "../store";
import { PAIR_STEPS, PairPanelView, type PairState } from "./PhonePair";
import { PairedDevices } from "./PairedDevices";

export function PhonePairSection() {
  const [state, setState] = useState<PairState>({ kind: "idle" });
  // Absolute local deadline of the current code (from expiresInMs, so a
  // client/server clock skew cannot shorten or stretch the countdown).
  const deadline = useRef(0);
  const url = useRef("");
  // Only the newest request may update the panel (a double-click on New code).
  const seq = useRef(0);
  const sectionRef = useRef<HTMLElement>(null);
  const pending = useStore((s) => s.phonePairPending);
  const clearPending = useStore((s) => s.clearPhonePairPending);

  const generate = useCallback(async () => {
    const mine = ++seq.current;
    setState({ kind: "loading" });
    try {
      const p = await api.createPairCode();
      if (mine !== seq.current) return;
      deadline.current = Date.now() + p.expiresInMs;
      url.current = p.url;
      setState({ kind: "ready", url: p.url, remainingMs: p.expiresInMs });
    } catch (e) {
      if (mine !== seq.current) return;
      setState({ kind: "error", message: (e as Error).message });
    }
  }, []);

  // Tick the countdown while a code is live; stop once it reaches zero.
  const live = state.kind === "ready" && state.remainingMs > 0;
  // S5: reload the paired-device list when a code stops being live (spent or
  // expired), so a phone that just paired shows up.
  const [pairedRefresh, setPairedRefresh] = useState(0);
  const wasLive = useRef(false);
  useEffect(() => {
    if (wasLive.current && !live) setPairedRefresh((n) => n + 1);
    wasLive.current = live;
  }, [live]);
  useEffect(() => {
    if (!live) return;
    const t = setInterval(() => {
      const remainingMs = Math.max(0, deadline.current - Date.now());
      setState({ kind: "ready", url: url.current, remainingMs });
    }, 250);
    return () => clearInterval(t);
  }, [live]);

  // The Cmd-K "Log in my phone" entry opens Settings with a pending request:
  // take it, bring the section into view and make a code.
  useEffect(() => {
    if (!pending) return;
    clearPending();
    sectionRef.current?.scrollIntoView({ block: "start" });
    void generate();
  }, [pending, clearPending, generate]);

  return (
    <section ref={sectionRef} data-testid="phone-pair-section" style={{ marginBottom: 16 }}>
      <h3 style={{ fontSize: 15, marginBottom: 4 }}>Log in my phone</h3>
      <p style={{ margin: "0 0 4px", fontSize: 13, color: "var(--text-dim)" }}>Use Studio on your phone without typing a password.</p>
      <ol data-testid="pair-steps" style={{ margin: "0 0 4px", paddingLeft: 18, fontSize: 13, color: "var(--text-dim)", listStyle: "decimal" }}>
        {PAIR_STEPS.map((s) => (
          <li key={s}>{s}</li>
        ))}
      </ol>
      <p data-help style={{ margin: "0 0 8px", fontSize: 12, color: "var(--text-faint)" }}>Each code works once, and only for two minutes.</p>
      <PairPanelView state={state} onNew={() => void generate()} />
      {/* S5: each paired phone has its own sign-in; list them with Revoke. */}
      <PairedDevices refreshKey={pairedRefresh} />
    </section>
  );
}
