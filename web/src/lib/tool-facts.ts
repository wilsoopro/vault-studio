/**
 * web/src/lib/tool-facts.ts — which optional tools this computer can run,
 * shared by the menu, Settings and the Site Decoder page. The server already
 * knows both answers: GET /api/slacker/status (the program was detected, or
 * the saved command resolves) and GET /api/desktop-apps (`supported` = the
 * server runs on Windows).
 *
 * Read once when the first screen asks, again when the Site Decoder page
 * opens, and again after the Site Decoder settings are saved. A read that
 * fails is tried once more; if that fails too the fact stays unknown (hidden
 * from the menu, as before) and `failed` says so, so a page can offer a retry
 * instead of calling the tool "not installed".
 */
import { useSyncExternalStore } from "react";
import type { SlackerStatus } from "@shared/types";
import { api } from "../api/client";

export interface OptionalToolFacts {
  siteDecoder: boolean | undefined;
  desktopApps: boolean | undefined;
  /** The last read of a fact failed twice and no earlier answer is known. */
  failed: { siteDecoder: boolean; desktopApps: boolean };
}

type FactKey = "siteDecoder" | "desktopApps";

/** Found on this machine, or already set up with a command that resolves. */
export function siteDecoderAvailable(status: Pick<SlackerStatus, "detected" | "installed">): boolean {
  return status.detected === true || status.installed === true;
}

const UNKNOWN: OptionalToolFacts = { siteDecoder: undefined, desktopApps: undefined, failed: { siteDecoder: false, desktopApps: false } };

const listeners = new Set<() => void>();
let facts: OptionalToolFacts = UNKNOWN;
let pending: Promise<void> | undefined;
// Each read carries its number: an older read that answers late is dropped.
let generation = 0;

function set(next: OptionalToolFacts): void {
  facts = next;
  for (const l of listeners) l();
}

async function readFact(key: FactKey, read: () => Promise<boolean>, mine: number): Promise<void> {
  let value: boolean | undefined;
  try {
    // One retry: a single slow or dropped call must not hide the tool.
    value = await read().catch(() => read());
  } catch {
    value = undefined;
  }
  if (mine !== generation) return;
  if (value === undefined) {
    // A failed read is not "cannot use". An earlier answer stays in force.
    if (facts[key] === undefined) set({ ...facts, failed: { ...facts.failed, [key]: true } });
    return;
  }
  set({ ...facts, [key]: value, failed: { ...facts.failed, [key]: false } });
}

/**
 * Read both facts again. A call while a read is still running joins it (one
 * fetch); `force` starts a new read whose answer wins (after a settings save,
 * when the running read may already be out of date).
 */
export function refreshToolFacts(opts: { force?: boolean } = {}): Promise<void> {
  if (pending && !opts.force) return pending;
  const mine = ++generation;
  const run = Promise.all([
    readFact("siteDecoder", () => api.slackerStatus().then(siteDecoderAvailable), mine),
    readFact("desktopApps", () => api.listDesktopApps().then((l) => l.supported === true), mine),
  ]).then(() => {
    if (pending === run) pending = undefined;
  });
  pending = run;
  return run;
}

export function getToolFacts(): OptionalToolFacts {
  return facts;
}

export function subscribeToolFacts(listener: () => void): () => void {
  listeners.add(listener);
  // The first screen that asks starts the one read.
  if (generation === 0) void refreshToolFacts();
  return () => listeners.delete(listener);
}

export function useToolFacts(): OptionalToolFacts {
  return useSyncExternalStore(subscribeToolFacts, getToolFacts, () => UNKNOWN);
}
