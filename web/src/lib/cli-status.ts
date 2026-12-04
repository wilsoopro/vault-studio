/**
 * web/src/lib/cli-status.ts — one CLI check shared by Settings > Tools &
 * connections and Settings > Agent CLIs, so opening Settings runs each CLI's
 * version / login probe ONCE (not once per section). A call while a check is
 * in flight joins it; a finished result is pushed to every subscriber, so
 * "Check all" on the board also refreshes the Agent CLI rows. Nothing is
 * cached across checks: every call after the last one finished probes again.
 */
import type { CliStatus } from "@shared/types";
import { api } from "../api/client";

type Listener = (list: CliStatus[]) => void;
let inFlight: Promise<CliStatus[]> | undefined;
const listeners = new Set<Listener>();

export function checkClis(fetcher: () => Promise<CliStatus[]> = () => api.getClis()): Promise<CliStatus[]> {
  if (inFlight) return inFlight;
  const p = fetcher().then((list) => {
    for (const l of listeners) l(list);
    return list;
  });
  inFlight = p;
  const clear = () => {
    if (inFlight === p) inFlight = undefined;
  };
  p.then(clear, clear);
  return p;
}

/** Hear every finished check (returns the unsubscribe). */
export function onCliStatus(l: Listener): () => void {
  listeners.add(l);
  return () => {
    listeners.delete(l);
  };
}

/** A single row was saved: tell the other views without probing again. */
export function publishCliRow(row: CliStatus, list: CliStatus[] | undefined): void {
  const next = (list ?? []).map((c) => (c.id === row.id ? row : c));
  for (const l of listeners) l(next);
}
