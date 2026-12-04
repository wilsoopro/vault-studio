/**
 * server/tools/diff.ts — a compact, dependency-free unified-diff generator.
 *
 * Line-level LCS (Longest Common Subsequence) producing a single-hunk unified
 * diff. This is for human-readable DiffCards in the UI, not for machine
 * patching, so a simple whole-file hunk is sufficient and predictable.
 */

/** Compute the LCS table lengths for two line arrays. */
function lcsLengths(a: string[], b: string[]): number[][] {
  const n = a.length;
  const m = b.length;
  const dp: number[][] = Array.from({ length: n + 1 }, () => new Array<number>(m + 1).fill(0));
  for (let i = n - 1; i >= 0; i--) {
    for (let j = m - 1; j >= 0; j--) {
      dp[i]![j] = a[i] === b[j] ? dp[i + 1]![j + 1]! + 1 : Math.max(dp[i + 1]![j]!, dp[i]![j + 1]!);
    }
  }
  return dp;
}

/** Build a unified diff body (no file headers) from old/new text. */
export function unifiedDiff(oldText: string, newText: string, pathLabel = "file"): string {
  const a = oldText.length === 0 ? [] : oldText.split("\n");
  const b = newText.length === 0 ? [] : newText.split("\n");
  const dp = lcsLengths(a, b);

  const lines: string[] = [];
  let i = 0;
  let j = 0;
  while (i < a.length && j < b.length) {
    if (a[i] === b[j]) {
      lines.push(` ${a[i]}`);
      i++;
      j++;
    } else if (dp[i + 1]![j]! >= dp[i]![j + 1]!) {
      lines.push(`-${a[i]}`);
      i++;
    } else {
      lines.push(`+${b[j]}`);
      j++;
    }
  }
  while (i < a.length) {
    lines.push(`-${a[i]}`);
    i++;
  }
  while (j < b.length) {
    lines.push(`+${b[j]}`);
    j++;
  }

  const header = `--- a/${pathLabel}\n+++ b/${pathLabel}\n@@ -1,${a.length} +1,${b.length} @@`;
  return `${header}\n${lines.join("\n")}`;
}
