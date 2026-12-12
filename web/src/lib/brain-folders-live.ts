/**
 * web/src/lib/brain-folders-live.ts — the Vault Brain "Add a folder" handler
 * (lib/brain-folders.ts) bound to the real server calls and the store. Used
 * by the Vault Brain page and by New project > "From a folder I have", so a
 * folder is allowed the same way from both.
 */
import { api } from "../api/client";
import { useStore } from "../store";
import { addBrainFolder, type AddBrainFolderResult } from "./brain-folders";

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
