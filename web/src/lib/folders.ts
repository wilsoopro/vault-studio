/**
 * web/src/lib/folders.ts — S2: pure helpers for Settings > Folders and the
 * folder picker (breadcrumbs, whether "Use this folder" is allowed, the
 * root list edits). No DOM; tested in node.
 */
import type { FsDirsResponse } from "@shared/types";

/** One breadcrumb: its label and the absolute path it opens. */
export interface Crumb {
  label: string;
  path: string;
}

/** Breadcrumbs for an absolute POSIX or Windows path ("/a/b" -> /, a, b). */
export function crumbs(abs: string): Crumb[] {
  const win = /^[A-Za-z]:[\\/]/.test(abs);
  const sep = win ? "\\" : "/";
  const parts = abs.split(/[\\/]+/).filter(Boolean);
  if (win) {
    const drive = parts.shift() ?? "";
    const out: Crumb[] = [{ label: drive, path: `${drive}\\` }];
    parts.forEach((p, i) => out.push({ label: p, path: `${drive}\\${parts.slice(0, i + 1).join(sep)}` }));
    return out;
  }
  const out: Crumb[] = [{ label: "/", path: "/" }];
  parts.forEach((p, i) => out.push({ label: p, path: `/${parts.slice(0, i + 1).join("/")}` }));
  return out;
}

/** Join a listed folder and one child name with the listing's separator. */
export function childPath(parent: string, name: string): string {
  const sep = /^[A-Za-z]:[\\/]/.test(parent) ? "\\" : "/";
  return parent.endsWith(sep) ? `${parent}${name}` : `${parent}${sep}${name}`;
}

/** What the picker must hold before "Use this folder" is offered. */
export interface PickRule {
  /** The folder must be a workspace root or inside one (vault, brain, sync). */
  insideRoot?: boolean;
  /** The folder must be a git checkout's top level (sync.repos). */
  gitTop?: boolean;
}

/** Why the listed folder cannot be picked under `rule`, or null. */
export function pickProblem(listing: FsDirsResponse | undefined, rule: PickRule): string | null {
  if (!listing) return "Open a folder first.";
  if (rule.insideRoot && !listing.insideRoot) return "Pick a folder inside one of the workspace roots.";
  if (rule.gitTop && !listing.gitTop) return "Pick the top folder of a git checkout (the one holding .git).";
  return null;
}

/** The root list with `add` appended (no duplicate of the same string). */
export function addRoot(roots: readonly string[], add: string): string[] {
  return roots.includes(add) ? [...roots] : [...roots, add];
}

/** The root list without `remove`; refuses to empty it (the tools need one root). */
export function removeRoot(roots: readonly string[], remove: string): string[] | { error: string } {
  const next = roots.filter((r) => r !== remove);
  return next.length === 0 ? { error: "Keep at least one folder: the agent tools need a workspace root." } : next;
}

/** The Brain roots (kept as one folder per line) as a list, for the rows Settings shows. */
export function brainLines(text: string): string[] {
  return text.split("\n").map((l) => l.trim()).filter((l) => l !== "");
}

/** The Brain roots without `remove`. */
export function removeBrainLine(text: string, remove: string): string {
  return brainLines(text).filter((l) => l !== remove).join("\n");
}

/** The Brain roots (one folder per line) with `add` appended unless it is already a line. */
export function addBrainLine(text: string, add: string): string {
  const lines = text.split("\n").map((l) => l.trim()).filter((l) => l !== "");
  return lines.includes(add) ? lines.join("\n") : [...lines, add].join("\n");
}
