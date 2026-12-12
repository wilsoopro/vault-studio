/**
 * web/src/lib/tool-facts.ts — which optional tools this computer can run,
 * read once per page load and shared by the menu, Settings and the Site
 * Decoder page. The server already knows both answers: GET /api/slacker/status
 * (the program was detected, or the saved command resolves) and
 * GET /api/desktop-apps (`supported` = the server runs on Windows).
 */
import { useSyncExternalStore } from "react";
import type { SlackerStatus } from "@shared/types";
import { api } from "../api/client";

export interface OptionalToolFacts {
  siteDecoder: boolean | undefined;
  desktopApps: boolean | undefined;
}

/** Found on this machine, or already set up with a command that resolves. */
export function siteDecoderAvailable(status: Pick<SlackerStatus, "detected" | "installed">): boolean {
  return status.detected === true || status.installed === true;
}

const listeners = new Set<() => void>();
let facts: OptionalToolFacts = { siteDecoder: undefined, desktopApps: undefined };
let started = false;

function set(patch: Partial<OptionalToolFacts>): void {
  facts = { ...facts, ...patch };
  for (const l of listeners) l();
}

/** Read both facts again (e.g. after the Site Decoder settings are saved). */
export function refreshToolFacts(): void {
  started = true;
  // A failed read counts as "cannot use": the entry stays out of the menu.
  api.slackerStatus().then((s) => set({ siteDecoder: siteDecoderAvailable(s) })).catch(() => set({ siteDecoder: false }));
  api.listDesktopApps().then((l) => set({ desktopApps: l.supported === true })).catch(() => set({ desktopApps: false }));
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  if (!started) refreshToolFacts();
  return () => listeners.delete(listener);
}

const SERVER_SNAPSHOT: OptionalToolFacts = { siteDecoder: undefined, desktopApps: undefined };

export function useToolFacts(): OptionalToolFacts {
  return useSyncExternalStore(subscribe, () => facts, () => SERVER_SNAPSHOT);
}
