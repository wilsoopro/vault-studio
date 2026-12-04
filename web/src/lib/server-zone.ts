/**
 * web/src/lib/server-zone.ts — the Automations job form's timezone line
 * (overhaul W3-H). Cron schedules fire in the SERVER's local zone
 * (shared/cron.ts), while the form's "next 3 runs" preview is computed in this
 * browser's zone. When the two differ the preview can be off by the zone
 * difference, so the form says so instead of implying a per-job zone exists.
 */

export interface ZoneNote {
  text: string;
  /** True when the browser and server zones differ (the preview may be wrong). */
  mismatch: boolean;
}

export function zoneNote(serverZone: string | undefined, browserZone: string | undefined): ZoneNote | null {
  if (!serverZone) return null;
  if (!browserZone || browserZone === serverZone) {
    return { text: `Cron times use the server's timezone (${serverZone}).`, mismatch: false };
  }
  return {
    text: `Cron times use the server's timezone (${serverZone}), but this preview is in your browser's (${browserZone}), so the times shown may not match when the job fires.`,
    mismatch: true,
  };
}

/** This browser's IANA zone, or undefined when Intl cannot say. */
export function browserZone(): string | undefined {
  try {
    return Intl.DateTimeFormat().resolvedOptions().timeZone || undefined;
  } catch {
    return undefined;
  }
}
