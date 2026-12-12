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
  /**
   * Rescan; answers with the number of projects found in every Brain folder
   * and, from a current server, the count per folder as configured.
   */
  rebuild: () => Promise<{ projects: number; folders?: readonly { folder: string; projects: number }[] }>;
}

/** A folder path without its trailing slashes (a bare "/" or "C:\" stays). */
export function trimFolder(p: string): string {
  const t = p.replace(/[\\/]+$/, "");
  return t === "" || /^[a-zA-Z]:$/.test(t) ? p.slice(0, t.length + 1) : t;
}

/** The same folder written with or without a trailing slash. */
export const sameFolder = (a: string, b: string): boolean => trimFolder(a) === trimFolder(b);

/** A pasted path inside the allowed folders that is not a folder: one line with the fix. */
export const MISSING_FOLDER_LINE = "That folder does not exist. Pick a different folder.";

/** By every "Add a folder" control, BEFORE the add: what adding a folder gives Studio. */
export const FOLDER_GRANT_HELP = "Studio can read and write in folders you add.";
/** The confirm step for a folder outside the allowed folders (also on New project > From a folder I have). */
export const FOLDER_ACCESS_LINE = "Studio will get read and write access to this folder.";

export interface AddBrainFolderInput {
  /** The absolute folder the picker returned. */
  folder: string;
  /** The server's answer (GET /fs/inside): the folder is already an allowed folder or inside one. */
  insideRoot: boolean;
  /** The Brain's folder list before this add. */
  brainRoots: readonly string[];
  /** Projects on the page before this add (0 when there are none). */
  projectsBefore: number;
}

/**
 * What one add put on the two lists, so a later failure can take exactly
 * that back off: the folder joined the Brain's folders, and `allowed` says
 * whether it was also newly added to the allowed folders.
 */
export interface FolderAccessAdded {
  folder: string;
  allowed: boolean;
}

export type AddBrainFolderResult =
  /** `access`: what this add changed (only with `added: true`). */
  | { ok: true; folder: string; added: boolean; found: number; access?: FolderAccessAdded }
  /** `access`: the lists WERE changed and stayed changed (only the rescan failed). */
  | { ok: false; error: string; access?: FolderAccessAdded };

const reason = (e: unknown): string => (e instanceof Error ? e.message : String(e)).replace(/[.\s]+$/, "");

/**
 * Add `folder` to the allowed folders (unless it already sits inside one) and
 * to the Brain's folders, then rescan. `found` is how many projects the scan
 * gained. A folder the Brain already has is not added twice (`added: false`).
 */
export async function addBrainFolder(input: AddBrainFolderInput, deps: AddBrainFolderDeps): Promise<AddBrainFolderResult> {
  const folder = trimFolder(input.folder);
  if (input.brainRoots.some((r) => sameFolder(r, folder))) return { ok: true, folder, added: false, found: 0 };

  let rootsBefore: string[] | undefined;
  if (!input.insideRoot) {
    try {
      const roots = await deps.allowedRoots();
      if (!roots.some((r) => sameFolder(r, folder))) {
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
  const access: FolderAccessAdded = { folder, allowed: rootsBefore !== undefined };
  try {
    const { projects, folders } = await deps.rebuild();
    // The server's own count for THIS folder; the growth of the total is only
    // a fallback (it is wrong when another folder changed meanwhile).
    const own = folders?.find((f) => sameFolder(f.folder, folder))?.projects;
    return { ok: true, folder, added: true, found: own ?? Math.max(0, projects - input.projectsBefore), access };
  } catch (e) {
    return { ok: false, error: `The folder was added, but reading it failed: ${reason(e)}. Press Refresh.`, access };
  }
}

/** The server calls removeFolderAccess needs: both lists are read fresh, then saved without the one folder. */
export interface RemoveFolderAccessDeps extends Pick<AddBrainFolderDeps, "allowedRoots" | "saveAllowedRoots" | "saveBrainRoots"> {
  /** The Brain's folders as the server has them now. */
  brainRoots: () => Promise<string[]>;
  rebuild: () => Promise<unknown>;
}

/**
 * Take back what one add put on the lists, and nothing else: each list is
 * read as it is NOW and saved without that one folder, so a folder added
 * meanwhile (another tab) stays. The Brain's folders go first (they must
 * lie inside the allowed folders); the rescan after it is best effort.
 */
export async function removeFolderAccess(added: FolderAccessAdded, deps: RemoveFolderAccessDeps): Promise<void> {
  const other = (r: string): boolean => !sameFolder(r, added.folder);
  const brain = await deps.brainRoots();
  if (!brain.every(other)) await deps.saveBrainRoots(brain.filter(other));
  if (added.allowed) {
    const roots = await deps.allowedRoots();
    if (!roots.every(other)) await deps.saveAllowedRoots(roots.filter(other));
  }
  await deps.rebuild().catch(() => undefined);
}

/** Under every Brain folder picker: a synced drive is just a folder. */
export const GOOGLE_DRIVE_HINT = "Using Google Drive? Add your G:\\My Drive folder.";

/**
 * Under the Settings folder list, which only takes folders inside an allowed
 * folder: a drive folder is added on the Vault Brain page, which allows it too.
 */
export const BRAIN_PAGE_HINT = "Folder on another drive? Add it on the Vault Brain page.";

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
