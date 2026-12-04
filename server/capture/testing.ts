/**
 * server/capture/testing.ts — shared helpers for the capture tests and the
 * e2e specs. Not a test file itself (vitest only collects *.test.ts).
 */
import fs from "node:fs";

/**
 * A capture fixture's events with their timestamps moved so the newest is one
 * minute ago. The server refuses events older than the retention window, and
 * the fixtures carry fixed dates, so every test posts a rebased copy.
 */
export function rebasedFixture(file: string, now = Date.now()): { events: Record<string, unknown>[] } {
  const raw = JSON.parse(fs.readFileSync(file, "utf8")) as { events: Record<string, unknown>[] };
  const maxTs = Math.max(...raw.events.map((e) => Number(e["ts"])));
  const shift = now - 60_000 - maxTs;
  return { events: raw.events.map((e) => ({ ...e, ts: Number(e["ts"]) + shift })) };
}
