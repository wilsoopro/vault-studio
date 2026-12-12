/**
 * web/src/lib/brain-folders-live.ts — the Vault Brain "Add a folder" handler
 * (lib/brain-folders.ts) bound to the real server calls and the store. Used
 * by the Vault Brain page and by New project > "From a folder I have", so a
 * folder is allowed the same way from both.
 */
import { api } from "../api/client";
import { useStore } from "../store";
import { addBrainFolder, type AddBrainFolderResult } from "./brain-folders";
import type { FolderAccessSnapshot } from "./projects";

/** Whether `folder` is the top of a git checkout: the picker's own listing, read from the server. */
export async function isGitFolderLive(folder: string): Promise<boolean> {
  return (await api.listDirs(folder, "home")).gitTop;
}

/** The allowed folders (as written in config.json) and the Brain's folders right now. */
export async function folderAccessSnapshot(): Promise<FolderAccessSnapshot> {
  const allowedRoots = (await api.folderRoots()).roots.map((x) => x.path);
  return { allowedRoots, brainRoots: [...(useStore.getState().config?.brain?.roots ?? [])] };
}

/**
 * Put both lists back as they were before a widening. The Brain's folders
 * go first (they must lie inside the allowed folders), then the allowed
 * folders; the rescan after it is best effort (the lists are what matter).
 */
export async function restoreFolderAccess(before: FolderAccessSnapshot): Promise<void> {
  useStore.setState({ config: (await api.saveHomeSettings({ brain: { roots: before.brainRoots } })).config });
  useStore.setState({ config: (await api.saveFolderRoots(before.allowedRoots)).config });
  await api.rebuildBrain().catch(() => undefined);
}

/** Allow `folder` (unless it is inside an allowed folder), add it to Vault Brain, rescan. */
export function addBrainFolderLive(folder: string, insideRoot: boolean, projectsBefore = 0): Promise<AddBrainFolderResult> {
  return addBrainFolder(
    { folder, insideRoot, brainRoots: useStore.getState().config?.brain?.roots ?? [], projectsBefore },
    {
      allowedRoots: async () => (await api.folderRoots()).roots.map((x) => x.path),
      saveAllowedRoots: async (roots) => useStore.setState({ config: (await api.saveFolderRoots(roots)).config }),
      saveBrainRoots: async (roots) => useStore.setState({ config: (await api.saveHomeSettings({ brain: { roots } })).config }),
      rebuild: () => api.rebuildBrain(),
    },
  );
}
