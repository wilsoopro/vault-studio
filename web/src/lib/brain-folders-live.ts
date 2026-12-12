/**
 * web/src/lib/brain-folders-live.ts — the Vault Brain "Add a folder" handler
 * (lib/brain-folders.ts) bound to the real server calls and the store. Used
 * by the Vault Brain page and by New project > "From a folder I have", so a
 * folder is allowed the same way from both.
 */
import { api } from "../api/client";
import { useStore } from "../store";
import { addBrainFolder, removeFolderAccess, type AddBrainFolderResult, type FolderAccessAdded } from "./brain-folders";

/** Whether `folder` is the top of a git checkout: the picker's own listing, read from the server. */
export async function isGitFolderLive(folder: string): Promise<boolean> {
  return (await api.listDirs(folder, "home")).gitTop;
}

/**
 * Take the one folder a widening added back off the lists. Both lists are
 * read from the SERVER first (not this tab's copy), so a folder added in
 * another tab meanwhile is kept.
 */
export function removeFolderAccessLive(added: FolderAccessAdded): Promise<void> {
  return removeFolderAccess(added, {
    brainRoots: async () => {
      await useStore.getState().refreshConfig();
      return [...(useStore.getState().config?.brain?.roots ?? [])];
    },
    allowedRoots: async () => (await api.folderRoots()).roots.map((x) => x.path),
    saveAllowedRoots: async (roots) => useStore.setState({ config: (await api.saveFolderRoots(roots)).config }),
    saveBrainRoots: async (roots) => useStore.setState({ config: (await api.saveHomeSettings({ brain: { roots } })).config }),
    rebuild: () => api.rebuildBrain(),
  });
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
