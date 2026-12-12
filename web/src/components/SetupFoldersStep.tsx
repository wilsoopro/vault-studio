/**
 * web/src/components/SetupFoldersStep.tsx — the setup wizard's step 3, "Add
 * your folders". It adds a folder the same way the Vault Brain page does
 * (lib/brain-folders-live.ts): what adding allows is said before the add, a
 * folder outside the allowed folders is named in a confirm step first, and
 * the result says "Found N projects". A dropped folder goes the same way
 * when the browser hands over its path; a plain browser does not, and the
 * step then says to press Add a folder.
 */
import { useState, type DragEvent } from "react";
import { api } from "../api/client";
import { useStore } from "../store";
import { MISSING_FOLDER_LINE, starterLine, type AddBrainFolderResult } from "../lib/brain-folders";
import { addBrainFolderLive } from "../lib/brain-folders-live";
import { droppedFolderPath } from "../lib/setup-wizard";
import { BrainAddResultView, BrainAllowConfirmBody, BrainPathRow, type BrainStarterState } from "./BrainFolders";
import { FolderPicker } from "./FolderPicker";
import { ConfirmDialog } from "./ops";
import { FoldersStepView } from "./SetupSteps";

export function SetupFoldersStep() {
  const folders = useStore((s) => s.config?.brain?.roots ?? NO_FOLDERS);
  // An absolute path (POSIX or Windows); the picker can open only those.
  const startAt = useStore((s) => s.config?.workspaceRoots.find((p) => p.startsWith("/") || /^[A-Za-z]:[\\/]/.test(p)));
  const [picking, setPicking] = useState(false);
  const [adding, setAdding] = useState(false);
  const [added, setAdded] = useState<AddBrainFolderResult | undefined>();
  // A folder outside the allowed folders waits here until the user agrees to allow it.
  const [toAllow, setToAllow] = useState<string | undefined>();
  const [typedPath, setTypedPath] = useState("");
  const [starter, setStarter] = useState<BrainStarterState>({ busy: false });
  const [over, setOver] = useState(false);
  const [dropUnsupported, setDropUnsupported] = useState(false);

  /** Allow the folder (when it is outside the allowed folders), add it to Vault Brain, rescan. */
  async function addFolder(folder: string, insideRoot: boolean): Promise<void> {
    setAdding(true);
    setAdded(undefined);
    const r = await addBrainFolderLive(folder, insideRoot);
    setAdded(r);
    // The one project list (left menu, Projects page) includes this folder's projects.
    void useStore.getState().refreshProjects();
    setStarter({ busy: false });
    if (r.ok) setTypedPath("");
    setAdding(false);
  }

  /** A folder already inside the allowed folders is added at once; any other is named in a confirm step first. */
  function chooseFolder(folder: string, insideRoot: boolean): void {
    if (insideRoot) void addFolder(folder, true);
    else setToAllow(folder);
  }

  /** A pasted or dropped path: ask the server where it sits, then go on the same way as a picked one. */
  async function addPath(path: string): Promise<void> {
    const typed = path.trim();
    if (!typed) return;
    // No answer (a path the server refuses outright) counts as not inside yet: the confirm step shows.
    const r = await api.folderInside(typed).catch(() => ({ path: typed, insideRoot: false, isFolder: undefined }));
    if (r.insideRoot && r.isFolder === false) return setAdded({ ok: false, error: MISSING_FOLDER_LINE });
    chooseFolder(r.path, r.insideRoot);
  }

  function onDrop(e: DragEvent<HTMLDivElement>): void {
    e.preventDefault();
    setOver(false);
    const path = droppedFolderPath(e.dataTransfer);
    setDropUnsupported(path === undefined);
    if (path) void addPath(path);
  }

  async function makeStarter(folder: string): Promise<void> {
    setStarter({ busy: true });
    try {
      setStarter({ busy: false, done: starterLine(await api.makeBrainStarter(folder)) });
      void useStore.getState().refreshProjects();
    } catch (e) {
      setStarter({ busy: false, done: starterLine({ error: e }) });
    }
  }

  return (
    <>
      <FoldersStepView
        folders={folders}
        busy={adding}
        over={over}
        dropUnsupported={dropUnsupported}
        onAdd={() => setPicking(true)}
        onDragOver={(e) => {
          // Without this the browser refuses the drop.
          e.preventDefault();
          setOver(true);
        }}
        onDragLeave={() => setOver(false)}
        onDrop={onDrop}
      >
        <BrainPathRow value={typedPath} busy={adding} onChange={setTypedPath} onAdd={() => void addPath(typedPath)} />
        <BrainAddResultView result={added} starter={starter} {...(added?.ok ? { onStarter: () => void makeStarter(added.folder) } : {})} />
      </FoldersStepView>
      {picking && (
        // The picker opens in the first allowed folder when there is one (else the server's default).
        <FolderPicker title="Add a folder to Vault Brain" scope="home" {...(startAt ? { start: startAt } : {})} onPick={(p, info) => chooseFolder(p, info.insideRoot)} onClose={() => setPicking(false)} />
      )}
      <ConfirmDialog
        open={toAllow !== undefined}
        title="Allow this folder?"
        confirmLabel="Allow and add"
        testId="setup-allow-confirm"
        onCancel={() => setToAllow(undefined)}
        onConfirm={() => {
          const folder = toAllow;
          setToAllow(undefined);
          if (folder) void addFolder(folder, false);
        }}
      >
        {toAllow !== undefined && <BrainAllowConfirmBody folder={toAllow} />}
      </ConfirmDialog>
    </>
  );
}

/** One stable empty list, so the store selector does not make a new array on every read. */
const NO_FOLDERS: readonly string[] = [];
