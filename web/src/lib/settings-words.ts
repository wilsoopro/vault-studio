/**
 * web/src/lib/settings-words.ts — words the Settings screens build from state
 * (no React): what "Show my models" says, and the red line for a folder that
 * may not be added. The rule they are tested against is shared/settings-words.ts.
 */

/* ------------------------------ Your AI: models ---------------------------- */

/** What "Show my models" is doing or found. */
export type ModelLookState = { kind: "idle" } | { kind: "looking" } | { kind: "found"; count: number } | { kind: "failed" };

/**
 * What a finished look says. A read that failed (status "error": the request
 * did not arrive, or the service refused it) is not the same as a list that
 * came back empty, so it gets its own line.
 */
export function modelLookAfter(status: string | undefined, count: number): ModelLookState {
  return status === "error" ? { kind: "failed" } : { kind: "found", count };
}

/** The words beside "Which model?": what to do, that it is working, or what came back. */
export function modelLookText(s: ModelLookState): string {
  if (s.kind === "idle") return "(press Show my models, then pick one)";
  if (s.kind === "looking") return "Looking for your models…";
  if (s.kind === "failed") return "Your models could not be read. Press Show my models again.";
  if (s.count === 0) return "No models found. Sign in below, then try again.";
  return `✓ ${s.count} model${s.count === 1 ? "" : "s"} found. Pick one in the list.`;
}

/** True when the look ended with nothing: the line is shown in red. */
export const modelLookFailed = (s: ModelLookState): boolean => s.kind === "failed" || (s.kind === "found" && s.count === 0);

/* --------------------------------- Folders --------------------------------- */

/**
 * What the allowed folders limit, and what they do not. Scoped on purpose:
 * the built-in file tools go through the sandbox (server/tools/sandbox.ts),
 * but a shell command only starts in an allowed folder and can open files
 * outside it, and an agent CLI follows its own rules (docs/SECURITY.md).
 */
export const FOLDERS_SCOPE_LINE = "Studio's own file tools work only inside these folders.";
export const FOLDERS_REACH_LINE = "An approved command, or a signed-in AI tool, can reach further.";

/** Why a folder can be refused, said once, on the red line (not in the section's help). */
export const FOLDER_REFUSED_HELP =
  "Your whole home folder, the whole disk and folders that hold keys (such as .ssh or .aws) cannot be added. Choose a folder inside your home folder instead.";

/** The red line after a refused folder: the reason, then the rule and the one fix. */
export function folderRefusedLine(reason: string): string {
  const why = reason.trim().replace(/[.\s]+$/, "");
  return `Not added: ${why}. ${FOLDER_REFUSED_HELP}`;
}
