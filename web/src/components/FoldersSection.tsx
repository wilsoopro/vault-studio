/**
 * web/src/components/FoldersSection.tsx — Settings > Folders (S2).
 *
 * The workspace roots (the folders chat tools, Files, builds and the Command
 * Centre may use) with Remove and "Add folder" (the server-side picker), and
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
import { FolderPicker } from "./FolderPicker";

type Picking = "root" | "sync" | undefined;

export function FoldersSection() {
  const config = useStore((s) => s.config);
  const [roots, setRoots] = useState<RootStatus[]>([]);
  const [problems, setProblems] = useState<string[]>([]);
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | undefined>();
  const [picking, setPicking] = useState<Picking>();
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

  async function apply(run: () => Promise<FoldersSaveResult & { config: PublicConfig }>): Promise<void> {
    setBusy(true);
    try {
      const r = await run();
      setRoots(r.roots);
      setProblems(r.problems);
      useStore.setState({ config: r.config });
      setMsg({ ok: true, text: `Saved. ${r.restart}` });
    } catch (e) {
      setMsg({ ok: false, text: e instanceof Error ? e.message : String(e) });
    } finally {
      setBusy(false);
    }
  }

  const paths = roots.map((r) => r.path);
  const saveRoots = (next: string[]): Promise<void> => apply(() => api.saveFolderRoots(next));
  const saveRepos = (next: string[]): Promise<void> => apply(() => api.saveSyncRepos(next));

  function remove(p: string): void {
    const next = removeRoot(paths, p);
    if ("error" in next) return setMsg({ ok: false, text: next.error });
    void saveRoots(next);
  }

  return (
    <section data-testid="folders-settings" style={{ marginBottom: 16 }}>
      <h3 style={{ fontSize: 15, marginBottom: 4 }}>Allowed folders</h3>
      <p style={{ margin: "0 0 8px", fontSize: 12, color: "var(--text-dim)" }}>
        Studio only reads and writes inside these folders (chat tools, Files, builds, the Command Centre). Changes apply at once, no restart. Your home folder
        itself, the whole disk and credential folders (.ssh, .aws, ...) cannot be added.
      </p>
      <ul className="vs-folder-roots" data-testid="folders-roots">
        {roots.map((r) => (
          <li key={r.id} data-testid={`folders-root-${r.id}`}>
            <span className="mono" title={r.path}>{r.path}</span>
            {!r.ok && <span className="vs-chip" style={{ color: "var(--danger)" }}>{r.reason ?? "missing"}</span>}
            {r.needsRestart && <span className="vs-chip">not active yet</span>}
            <button type="button" className="vs-btn-ghost vs-btn" data-testid={`folders-remove-${r.id}`} disabled={busy || roots.length <= 1} onClick={() => remove(r.path)}>
              Remove
            </button>
          </li>
        ))}
      </ul>
      <button type="button" className="vs-btn" data-testid="folders-add" disabled={busy || roots.length >= 20} onClick={() => setPicking("root")}>
        Add folder
      </button>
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
      <fieldset style={{ border: "1px solid var(--border)", borderRadius: 6, margin: "10px 0 0", padding: "6px 10px" }} data-testid="folders-sync">
        <legend className="vs-field-label">Command Centre sync repos (git project folders inside a folder above)</legend>
        {repos.length === 0 ? (
          <p style={{ margin: "0 0 6px", fontSize: 12, color: "var(--text-dim)" }}>None yet. Click Add repo to add one.</p>
        ) : (
          <ul className="vs-folder-roots">
            {repos.map((p) => (
              <li key={p} data-testid="folders-sync-repo">
                <span className="mono">{p}</span>
                <button type="button" className="vs-btn-ghost vs-btn" disabled={busy} onClick={() => void saveRepos(repos.filter((x) => x !== p))}>
                  Remove
                </button>
              </li>
            ))}
          </ul>
        )}
        <button type="button" className="vs-btn-ghost vs-btn" data-testid="folders-sync-add" disabled={busy || repos.length >= 20} onClick={() => setPicking("sync")}>
          Add repo
        </button>
      </fieldset>
      {msg && (
        <p role={msg.ok ? "status" : "alert"} data-testid="folders-msg" style={{ margin: "6px 0 0", fontSize: 12, color: msg.ok ? "var(--text-dim)" : "var(--danger)" }}>
          {msg.text}
        </p>
      )}
      {picking === "root" && (
        <FolderPicker title="Add a folder" scope="home" onPick={(p) => void saveRoots(addRoot(paths, p))} onClose={() => setPicking(undefined)} />
      )}
      {picking === "sync" && (
        <FolderPicker
          title="Add a sync repo"
          scope="roots"
          rule={{ insideRoot: true, gitTop: true }}
          onPick={(p) => void saveRepos(addRoot(repos, p))}
          onClose={() => setPicking(undefined)}
        />
      )}
    </section>
  );
}
