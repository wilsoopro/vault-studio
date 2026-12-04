/**
 * web/src/lib/retention.ts — Settings → Retention input parsing (overhaul
 * W3-H). Kept out of the component so it unit-tests in node.
 */

/** A whole number of days in [min, max] (up to 4 digits), else null. */
export function parseDays(raw: string, min: number, max: number): number | null {
  if (!/^\d{1,4}$/.test(raw.trim())) return null;
  const n = Number(raw.trim());
  return n >= min && n <= max ? n : null;
}
