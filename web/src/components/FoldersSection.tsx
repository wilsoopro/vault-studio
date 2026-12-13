/**
 * web/src/components/FoldersSection.tsx — Settings > Folders (S2).
 *
 * The workspace roots (the folders chat tools, Files, builds and the Command
 * Centre may use) with "Remove this folder" (asks once) and "Add a folder" (the server-side picker), and
 * the Command Centre's sync repos (git checkouts inside a root). Every change
 * is saved at once through PUT /api/config/roots or /api/config/sync and
 * applies without a restart. A removal never drops a vault, Brain or sync
 * folder that pointed into the removed root: the server lists each one as a
 * problem, shown here, and it keeps working again once it is inside a root.
 */
import { useEffect, useState } from "react";
import type { FoldersSaveResult, RootStatus } from "@shared/types";
import { api, type PublicConfig } from "../api/client";
import { useStore } from "../store";
import { addRoot, removeRoot } from "../lib/folders";
import { folderRefusedLine } from "../lib/settings-words";
import { FolderPicker } from "./FolderPicker";
import { ConfirmDialog } from "./ops";

type Picking = "root" | "sync" | undefined;

/**
 * Said after every save here. The server's own note (FoldersSaveResult.restart)
 * says the same with the tools named; this is the short form for the reader.
 */
const SAVED_NOTE = "In use at once. Work that is already running keeps its old folders until it ends.";

export function FoldersSection() {
  const config = useStore((s) => s.config);
  const [roots, setRoots] = useState<RootStatus[]>([]);
  const [problems, setProblems] = useState<string[]>([]);
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | undefined>();
  const [picking, setPicking] = useState<Picking>();
  // A removal asks once: which list, and which folder.
  const [confirm, setConfirm] = useState<{ kind: "root" | "sync"; path: string } | undefined>();
  const [busy, setBusy] = useState(false);
  const repos = config?.sync?.repos ?? [];

  useEffect(() => {
    api
      .folderRoots()
      .then((r) => {
        setRoots(r.roots);
        setProblems(r.problems);
      })
      .catch((e: unknown) => setMsg({ ok: false, text: e instanceof Error ? e.message : String(e) }));
  }, []);

  /**
   * Save, then say what happened. `refused` turns the server's reason into the
   * red line for a folder that may not be added (what cannot be added, and the fix).
   */
  async function apply(run: () => Promise<FoldersSaveResult & { config: PublicConfig }>, done: string, refused?: (reason: string) => string): Promise<void> {
    setBusy(true);
    setMsg(undefined);
    try {
      const r = await run();
      setRoots(r.roots);
      setProblems(r.problems);
      useStore.setState({ config: r.config });
      setMsg({ ok: true, text: `✓ ${done} ${SAVED_NOTE}` });
    } catch (e) {
      const reason = e instanceof Error ? e.message : String(e);
      setMsg({ ok: false, text: refused ? refused(reason) : reason });
    } finally {
      setBusy(false);
    }
  }

  const paths = roots.map((r) => r.path);
  const saveRoots = (next: string[], done: string): Promise<void> => apply(() => api.saveFolderRoots(next), done, next.length > paths.length ? folderRefusedLine : undefined);
  const saveRepos = (next: string[], done: string): Promise<void> => apply(() => api.saveSyncRepos(next), done);

  function remove(p: string): void {
    const next = removeRoot(paths, p);
    if ("error" in next) return setMsg({ ok: false, text: next.error });
    void saveRoots(next, "Folder removed.");
  }

  return (
    <section data-testid="folders-settings" style={{ marginBottom: 16 }}>
      <h3 style={{ fontSize: 15, marginBottom: 4 }}>Folders your AI can use</h3>
      <p style={{ margin: "0 0 2px", fontSize: 13, color: "var(--text-dim)" }}>Your AI can open and change files only inside these folders.</p>
      {/* What cannot be added is said on the red line when a folder is refused (lib/settings-words.ts), not here. */}
      <p data-help data-testid="folders-help" style={{ margin: "0 0 8px", fontSize: 12, color: "var(--text-faint)" }}>Add the folders that hold your work. A change applies at once.</p>
      <ul className="vs-folder-roots" data-testid="folders-roots">
        {roots.map((r) => (
          <li key={r.id} data-testid={`folders-root-${r.id}`}>
            <span className="mono" title={r.path}>{r.path}</span>
            {!r.ok && <span className="vs-chip" style={{ color: "var(--danger)" }}>{r.reason ?? "missing"}</span>}
            {r.needsRestart && <span className="vs-chip">not in use yet</span>}
            <button
              type="button"
              className="vs-btn-ghost vs-btn"
              data-testid={`folders-remove-${r.id}`}
              disabled={busy || roots.length <= 1}
              title={roots.length <= 1 ? "Studio needs at least one folder. Add another one first." : undefined}
              onClick={() => setConfirm({ kind: "root", path: r.path })}
            >
              Remove this folder
            </button>
          </li>
        ))}
      </ul>
      <button type="button" className="vs-btn" data-testid="folders-add" disabled={busy || roots.length >= 20} onClick={() => setPicking("root")}>
        Add a folder
      </button>
      {busy && <span role="status" data-testid="folders-busy" style={{ marginLeft: 8, fontSize: 12, color: "var(--text-dim)" }}>Saving…</span>}
      {problems.length > 0 && (
        <div role="alert" data-testid="folders-problems" className="vs-card" style={{ padding: 8, marginTop: 8, borderLeft: "3px solid var(--danger)", fontSize: 12 }}>
          <strong>These settings now point outside every folder above and stop working until you fix them:</strong>
          <ul style={{ margin: "4px 0 0", paddingLeft: 18 }}>
            {problems.map((p) => (
              <li key={p} className="mono">{p}</li>
            ))}
          </ul>
        </div>
      )}
      {msg && (
        <p role={msg.ok ? "status" : "alert"} data-testid="folders-msg" style={{ margin: "6px 0 0", fontSize: 12, color: msg.ok ? "var(--text-dim)" : "var(--danger)" }}>
          {msg.text}
        </p>
      )}
      {/* For people who write code: folded away, and open when a project folder is already listed. */}
      <details data-testid="folders-sync-fold" open={repos.length > 0 || undefined} style={{ marginTop: 10 }}>
        <summary style={{ fontSize: 13, cursor: "pointer", color: "var(--text-dim)" }}>Code projects for the Command Centre</summary>
        <fieldset style={{ border: "1px solid var(--border)", borderRadius: 6, margin: "6px 0 0", padding: "6px 10px" }} data-testid="folders-sync">
          <legend className="vs-field-label">Command Centre sync repos</legend>
          <p style={{ margin: "0 0 6px", fontSize: 12, color: "var(--text-dim)" }}>
            A repo is a code project folder tracked with git. The Command Centre keeps the ones listed here in sync. Each must be inside a folder above.
          </p>
          {repos.length === 0 ? (
            <p style={{ margin: "0 0 6px", fontSize: 12, color: "var(--text-dim)" }}>None yet. Press Add a code project to add one.</p>
          ) : (
            <ul className="vs-folder-roots">
              {repos.map((p) => (
                <li key={p} data-testid="folders-sync-repo">
                  <span className="mono">{p}</span>
                  <button type="button" className="vs-btn-ghost vs-btn" disabled={busy} onClick={() => setConfirm({ kind: "sync", path: p })}>
                    Remove this code project
                  </button>
                </li>
              ))}
            </ul>
          )}
          <button type="button" className="vs-btn-ghost vs-btn" data-testid="folders-sync-add" disabled={busy || repos.length >= 20} onClick={() => setPicking("sync")}>
            Add a code project
          </button>
        </fieldset>
      </details>
      <ConfirmDialog
        open={confirm !== undefined}
        testId="folders-remove-confirm"
        title={confirm?.kind === "sync" ? "Remove this code project from the list?" : "Remove this folder from the list?"}
        confirmLabel={confirm?.kind === "sync" ? "Remove this code project" : "Remove this folder"}
        tone="danger"
        onConfirm={() => {
          const c = confirm;
          setConfirm(undefined);
          if (c?.kind === "root") remove(c.path);
          if (c?.kind === "sync") void saveRepos(repos.filter((x) => x !== c.path), "Removed from the list.");
        }}
        onCancel={() => setConfirm(undefined)}
      >
        <span className="mono">{confirm?.path}</span>
        {confirm?.kind === "sync"
          ? " The Command Centre stops keeping it in sync. No file is deleted."
          : " Your AI can no longer open or change files in it. No file is deleted."}
      </ConfirmDialog>
      {picking === "root" && (
        <FolderPicker title="Choose a folder your AI can use" scope="home" onPick={(p) => void saveRoots(addRoot(paths, p), "Folder added.")} onClose={() => setPicking(undefined)} />
      )}
      {picking === "sync" && (
        <FolderPicker
          title="Choose a code project folder"
          scope="roots"
          rule={{ insideRoot: true, gitTop: true }}
          onPick={(p) => void saveRepos(addRoot(repos, p), "Code project added.")}
          onClose={() => setPicking(undefined)}
        />
      )}
    </section>
  );
}
