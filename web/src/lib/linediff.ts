/**
 * web/src/lib/linediff.ts — a dependency-free line diff for the optimiser modal
 * (original vs optimised). The server already sends unified diffs for file
 * edits; this is only for the client-side before/after of a prompt rewrite.
 *
 * A classic LCS over lines, rendered as a list of {type, text} rows the
 * DiffCard renders. Not a minimal-edit-script optimiser — prompts are short.
 */
export type DiffRow = { type: "add" | "del" | "ctx"; text: string };

export function lineDiff(before: string, after: string): DiffRow[] {
  const a = before.split("\n");
  const b = after.split("\n");
  const n = a.length;
  const m = b.length;
  // LCS length table.
  const lcs: number[][] = Array.from({ length: n + 1 }, () => new Array<number>(m + 1).fill(0));
  for (let i = n - 1; i >= 0; i--) {
    for (let j = m - 1; j >= 0; j--) {
      lcs[i]![j] = a[i] === b[j] ? lcs[i + 1]![j + 1]! + 1 : Math.max(lcs[i + 1]![j]!, lcs[i]![j + 1]!);
    }
  }
  const rows: DiffRow[] = [];
  let i = 0;
  let j = 0;
  while (i < n && j < m) {
    if (a[i] === b[j]) {
      rows.push({ type: "ctx", text: a[i]! });
      i++;
      j++;
    } else if (lcs[i + 1]![j]! >= lcs[i]![j + 1]!) {
      rows.push({ type: "del", text: a[i]! });
      i++;
    } else {
      rows.push({ type: "add", text: b[j]! });
      j++;
    }
  }
  while (i < n) rows.push({ type: "del", text: a[i++]! });
  while (j < m) rows.push({ type: "add", text: b[j++]! });
  return rows;
}
