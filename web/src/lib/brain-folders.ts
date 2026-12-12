/**
 * web/src/lib/brain-folders.ts — "Add a folder" on the Vault Brain page.
 *
 * One handler does what used to take a trip to Settings: allow the folder
 * (the workspace roots), add it to the Brain's own folder list, then rescan.
 * The server calls are passed in, so the steps and their failure lines are
 * tested in node without a browser. Every failure is ONE line that ends with
 * the fix.
 */

/** The server calls the handler needs (api/client.ts and the store in the app; fakes in tests). */
export interface AddBrainFolderDeps {
  /** The allowed folders as written in config.json. */
  allowedRoots: () => Promise<string[]>;
  /** Replace the allowed folders. */
  saveAllowedRoots: (roots: string[]) => Promise<unknown>;
  /** Replace the Brain's folder list. */
  saveBrainRoots: (roots: string[]) => Promise<unknown>;
  /** Rescan; answers with the number of projects found in every Brain folder. */
  rebuild: () => Promise<{ projects: number }>;
}

export interface AddBrainFolderInput {
  /** The absolute folder the picker returned. */
  folder: string;
  /** The picker's own answer: the folder is already an allowed folder or inside one. */
  insideRoot: boolean;
  /** The Brain's folder list before this add. */
  brainRoots: readonly string[];
  /** Projects on the page before this add (0 when there are none). */
  projectsBefore: number;
}

export type AddBrainFolderResult =
  | { ok: true; folder: string; added: boolean; found: number }
  | { ok: false; error: string };

const reason = (e: unknown): string => (e instanceof Error ? e.message : String(e)).replace(/[.\s]+$/, "");

/**
 * Add `folder` to the allowed folders (unless it already sits inside one) and
 * to the Brain's folders, then rescan. `found` is how many projects the scan
 * gained. A folder the Brain already has is not added twice (`added: false`).
 */
export async function addBrainFolder(input: AddBrainFolderInput, deps: AddBrainFolderDeps): Promise<AddBrainFolderResult> {
  const { folder } = input;
  if (input.brainRoots.includes(folder)) return { ok: true, folder, added: false, found: 0 };

  let rootsBefore: string[] | undefined;
  if (!input.insideRoot) {
    try {
      const roots = await deps.allowedRoots();
      if (!roots.includes(folder)) {
        await deps.saveAllowedRoots([...roots, folder]);
        rootsBefore = roots;
      }
    } catch (e) {
      return { ok: false, error: `Could not allow that folder: ${reason(e)}. Pick a different folder.` };
    }
  }
  try {
    await deps.saveBrainRoots([...input.brainRoots, folder]);
  } catch (e) {
    // Do not leave a folder allowed that the Brain then refused: put the list back (best effort).
    if (rootsBefore) await deps.saveAllowedRoots(rootsBefore).catch(() => undefined);
    return { ok: false, error: `Could not add it to Vault Brain: ${reason(e)}. Pick a different folder.` };
  }
  try {
    const { projects } = await deps.rebuild();
    return { ok: true, folder, added: true, found: Math.max(0, projects - input.projectsBefore) };
  } catch (e) {
    return { ok: false, error: `The folder was added, but reading it failed: ${reason(e)}. Press Refresh.` };
  }
}

/** Under every Brain folder picker: a synced drive is just a folder. */
export const GOOGLE_DRIVE_HINT = "Using Google Drive? Add your G:\\My Drive folder.";

/** The line under the starter button after a press, from the server's answer or its error. */
export function starterLine(r: { projects: number } | { error: unknown }): { ok: boolean; text: string } {
  if ("error" in r) return { ok: false, text: `Could not make the starter: ${reason(r.error)}. Pick a different folder.` };
  return { ok: true, text: `Starter made. Vault Brain now has ${r.projects} project${r.projects === 1 ? "" : "s"}.` };
}

/** The line shown after an add: "Found 4 projects", or that there are none yet. */
export function foundLine(r: { added: boolean; found: number }): string {
  if (!r.added) return "That folder is already in Vault Brain.";
  if (r.found === 0) return "Found no projects yet.";
  return `Found ${r.found} project${r.found === 1 ? "" : "s"}.`;
}
