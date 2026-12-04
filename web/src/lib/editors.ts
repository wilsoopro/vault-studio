/**
 * web/src/lib/editors.ts — S3: pure helpers for the project and service
 * editors (Command Centre / Builds "Add project", the Services form).
 *
 * A command is typed ONE ARGUMENT PER LINE and sent as an argv array: the
 * browser never splits a command line on spaces (that would be a shell's
 * job, and the server refuses shell strings). Client checks here only give
 * early feedback; the server re-checks everything.
 */
import type { ServiceEntry } from "@shared/types";

/** An argv from the editor's one-argument-per-line text (blank lines dropped). */
export function argvFromLines(text: string): string[] {
  return text
    .split(/\r?\n/)
    .map((s) => s.trim())
    .filter(Boolean);
}

/** The editor text for an argv. */
export function argvToLines(argv: readonly string[] | undefined): string {
  return (argv ?? []).join("\n");
}

/** A hint when one line holds a whole command ("npm run dev"), which the server would refuse. */
export function argvLinesHint(text: string): string | undefined {
  const argv = argvFromLines(text);
  if (argv.length === 1 && /\s/.test(argv[0]!)) return "Put each argument on its own line (npm, then run, then dev): a command is never run through a shell.";
  return undefined;
}

/** POSIX absolute, a Windows drive path, or a UNC path. */
export function looksAbsolute(p: string): boolean {
  return p.startsWith("/") || /^[A-Za-z]:[\\/]/.test(p) || p.startsWith("\\\\");
}

/** Early feedback for a repository path; the server makes the real checks (git top level, workspace roots, data home). */
export function repoPathHint(p: string): string | undefined {
  const t = p.trim();
  if (!t) return undefined;
  if (!looksAbsolute(t)) return "Use the absolute path of the repository's top folder (where its .git is).";
  return undefined;
}

/** The Services form's fields, all as typed. */
export interface ServiceForm {
  id: string;
  label: string;
  description: string;
  port: string;
  scheme: "http" | "https";
  path: string;
  argv: string;
  cwd: string;
  confirm: boolean;
  startTimeoutSec: string;
  /** Not editable here; kept so a Save does not drop it. */
  platforms?: string[];
}

export function serviceFormFromEntry(e?: ServiceEntry): ServiceForm {
  return {
    id: e?.id ?? "",
    label: e?.label ?? "",
    description: e?.description ?? "",
    port: e ? String(e.port) : "",
    scheme: e?.scheme ?? "http",
    path: e?.path ?? "",
    argv: argvToLines(e?.argv),
    cwd: e?.cwd ?? "",
    confirm: e?.confirm === true,
    startTimeoutSec: e?.startTimeoutSec !== undefined ? String(e.startTimeoutSec) : "",
    ...(e?.platforms ? { platforms: e.platforms } : {}),
  };
}

const ID_RE = /^[a-z0-9][a-z0-9-]{0,62}$/;

/** The entry a form describes (blank optional fields omitted), or the first problem with it. */
export function serviceEntryFromForm(f: ServiceForm): { entry: ServiceEntry } | { error: string } {
  const id = f.id.trim();
  if (!ID_RE.test(id)) return { error: "The id is lower-case letters, digits and dashes (e.g. notes-app)." };
  const port = Number(f.port.trim());
  if (!Number.isInteger(port) || port < 1 || port > 65535) return { error: "The port is a whole number from 1 to 65535." };
  const urlPath = f.path.trim();
  if (urlPath && !/^\/(?!\/)/.test(urlPath)) return { error: "The path starts with a single / (e.g. /app)." };
  const hint = argvLinesHint(f.argv);
  if (hint) return { error: hint };
  const timeout = f.startTimeoutSec.trim();
  const timeoutN = Number(timeout);
  if (timeout && (!Number.isInteger(timeoutN) || timeoutN < 1 || timeoutN > 120)) return { error: "The start wait is 1 to 120 seconds." };
  const argv = argvFromLines(f.argv);
  const entry: ServiceEntry = {
    id,
    port,
    ...(f.label.trim() ? { label: f.label.trim() } : {}),
    ...(f.description.trim() ? { description: f.description.trim() } : {}),
    ...(f.scheme === "https" ? { scheme: "https" as const } : {}),
    ...(urlPath ? { path: urlPath } : {}),
    ...(argv.length > 0 ? { argv } : {}),
    ...(f.cwd.trim() ? { cwd: f.cwd.trim() } : {}),
    ...(f.confirm ? { confirm: true } : {}),
    ...(timeout ? { startTimeoutSec: timeoutN } : {}),
    ...(f.platforms ? { platforms: f.platforms } : {}),
  };
  return { entry };
}
