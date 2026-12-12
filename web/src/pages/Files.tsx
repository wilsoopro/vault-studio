/**
 * web/src/pages/Files.tsx — the Files view (overhaul W2-D).
 *
 * Browse one folder level at a time inside a workspace root (root picker,
 * breadcrumb, list with dirs first), preview a file (S4: an image is shown,
 * a .md file is rendered as sanitised markdown, other text is shown as text
 * from the first 512 KB, any other binary file offers Download; see
 * components/FilePreview.tsx), upload by button or drag and
 * drop (raw bytes with a progress bar; an existing name asks before it is
 * replaced), make a folder, and delete one file (after a confirm; folders
 * are never deleted here). The Import panel sends a .md/.txt file into a
 * Brain root or into Memory, or a CI export (.json) into capture. S4: the
 * Artifacts view's "Open in Files" lands here on its root, folder and file.
 *
 * Everything shown came from the server's confined routes; file text is
 * rendered as text (a <pre>) or through the markdown sanitiser, never as raw
 * HTML. Under 640 px the list stacks
 * under the preview, and the Import panel under both.
 */
import { useCallback, useEffect, useId, useRef, useState, type DragEvent } from "react";
import { ArrowUp, FileText, Folder } from "@phosphor-icons/react";
import type { FileEntry, FilePreview as FilePreviewData, FileRoot } from "@shared/types";
import { api, ApiError, type FileRootsResponse } from "../api/client";
import { FilePreview, formatBytes } from "../components/FilePreview";
import { SectionIntro } from "../components/SectionIntro";
import { useStore } from "../store";
import { SETTINGS_PATHS as SP } from "@shared/settings-paths";

// S4: moved to components/FilePreview.tsx; kept importable from here.
export { formatBytes };

function errMsg(e: unknown): string {
  return e instanceof Error ? e.message : String(e);
}

/** S4: the /files/raw URL of one file. */
export function fileRawUrl(root: string, path: string): string {
  return `/api/files/raw?root=${encodeURIComponent(root)}&path=${encodeURIComponent(path)}`;
}

function join(dir: string, name: string): string {
  return dir ? `${dir}/${name}` : name;
}

function Breadcrumb({ root, dir, onGo }: { root: FileRoot | undefined; dir: string; onGo: (p: string) => void }) {
  const parts = dir ? dir.split("/") : [];
  return (
    <nav aria-label="Folder" className="vs-files-crumbs" data-testid="files-breadcrumb">
      <button type="button" className="vs-btn-ghost vs-btn" onClick={() => onGo("")} aria-current={parts.length === 0 ? "page" : undefined}>
        {root?.name ?? "root"}
      </button>
      {parts.map((p, i) => {
        const to = parts.slice(0, i + 1).join("/");
        return (
          <span key={to} className="vs-files-crumb">
            <span aria-hidden="true" className="vs-home-dim">/</span>
            <button type="button" className="vs-btn-ghost vs-btn" onClick={() => onGo(to)} aria-current={i === parts.length - 1 ? "page" : undefined}>
              {p}
            </button>
          </span>
        );
      })}
    </nav>
  );
}

function PreviewPane({ root, preview, loading, err }: { root: string; preview: FilePreviewData | undefined; loading: boolean; err: string | undefined }) {
  const theme = useStore((s) => s.theme);
  return (
    <section aria-label="Preview" className="vs-card vs-files-preview" data-testid="files-preview">
      {err ? (
        <p role="alert" className="vs-cie-err">{err}</p>
      ) : loading ? (
        <p className="vs-home-dim">Loading…</p>
      ) : !preview ? (
        <p className="vs-home-dim">Select a file to preview it.</p>
      ) : (
        <FilePreview theme={theme} file={{ ...preview, raw: fileRawUrl(root, preview.path) }} />
      )}
    </section>
  );
}

type ImportKind = "brain" | "memory" | "capture";

/** One Import card: pick a file, send it, show one result line. */
function ImportCard({ kind, title, hint, accept, brainRoots }: { kind: ImportKind; title: string; hint: string; accept: string; brainRoots: FileRootsResponse["brainRoots"] }) {
  const inputId = useId();
  const [file, setFile] = useState<File | undefined>();
  const [brainRoot, setBrainRoot] = useState("0");
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState<{ ok: boolean; text: string } | undefined>();
  const noBrain = kind === "brain" && brainRoots.length === 0;

  async function send(): Promise<void> {
    if (!file) return;
    setBusy(true);
    setResult(undefined);
    try {
      if (kind === "capture") {
        let doc: unknown;
        try {
          doc = JSON.parse(await file.text());
        } catch {
          throw new Error("that file is not JSON");
        }
        // A file over the server's 8 MB limit is sent in pieces.
        const r = await api.importCaptureFile(doc);
        const d = r.dropped;
        const dropped = d.invalid + d.denied + d.duplicate + d.stale + d.overCap;
        const pieces = r.pieces > 1 ? ` in ${r.pieces} parts` : "";
        setResult({ ok: true, text: `Imported ${r.accepted} event(s)${pieces} (${r.shape === "studio" ? "Vault Studio export" : "ci_events export"}); dropped ${dropped}: ${d.duplicate} duplicate, ${d.stale} too old, ${d.invalid} invalid, ${d.denied} denied site, ${d.overCap} over the cap.` });
      } else {
        const r = await api.importKnowledge(kind, file, kind === "brain" ? { brainRoot } : {});
        if (r.target === "memory") setResult({ ok: true, text: `Added ${r.notes} note(s) to Memory, tagged "import".` });
        else setResult({ ok: true, text: `Saved as ${r.path}${r.rebuilt ? `; the Brain now lists ${r.rebuilt.projects} project(s).` : "; the Brain picks it up on the next rebuild."}` });
      }
    } catch (e) {
      setResult({ ok: false, text: errMsg(e) });
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="vs-card vs-files-import-card" data-testid={`files-import-${kind}`}>
      <h4>{title}</h4>
      <p className="vs-home-dim">{hint}</p>
      {kind === "brain" && brainRoots.length > 1 && (
        <select className="vs-select" aria-label="Brain root" value={brainRoot} onChange={(e) => setBrainRoot(e.target.value)} data-testid="files-import-brain-root">
          {brainRoots.map((r) => (
            <option key={r.id} value={r.id}>{r.name}</option>
          ))}
        </select>
      )}
      <label htmlFor={inputId} className="vs-sr-only">{title} file</label>
      <input id={inputId} type="file" accept={accept} disabled={busy || noBrain} onChange={(e) => { setFile(e.target.files?.[0]); setResult(undefined); }} data-testid={`files-import-${kind}-input`} />
      <button type="button" className="vs-btn" disabled={busy || !file || noBrain} onClick={() => void send()} data-testid={`files-import-${kind}-send`}>
        {busy ? "Importing…" : "Import"}
      </button>
      {noBrain && <p className="vs-home-dim">Add a Brain root under Settings, Home first.</p>}
      {result && (
        <p role={result.ok ? "status" : "alert"} className={result.ok ? "vs-files-result" : "vs-cie-err"} data-testid={`files-import-${kind}-result`}>
          {result.text}
        </p>
      )}
    </div>
  );
}

function ImportPanel({ brainRoots, limits }: { brainRoots: FileRootsResponse["brainRoots"]; limits: FileRootsResponse["limits"] | undefined }) {
  const kb = limits ? formatBytes(limits.knowledgeBytes) : "256 KB";
  return (
    <aside aria-label="Import" className="vs-files-import" data-testid="files-import">
      <h3 className="vs-brief-col-head">Import</h3>
      <ImportCard kind="brain" title="Knowledge → Brain" accept=".md,.txt,text/markdown,text/plain" brainRoots={brainRoots}
        hint={`A .md or .txt file (up to ${kb}) saved in the Brain root's Imported/imports folder, then the Brain is rescanned so search finds it.`} />
      <ImportCard kind="memory" title="Knowledge → Memory" accept=".md,.txt,text/markdown,text/plain" brainRoots={brainRoots}
        hint={`A .md or .txt file (up to ${kb}) split at headings and paragraphs into Memory notes, tagged "import" and the file name.`} />
      <ImportCard kind="capture" title="CI export → capture" accept=".json,application/json" brainRoots={brainRoots}
        hint="A capture export (.json) from Vault Studio or the older CI dashboard. Every event is cleaned again; duplicates and events past retention are dropped." />
    </aside>
  );
}

export function Files() {
  const [meta, setMeta] = useState<FileRootsResponse | undefined>();
  // Review m1: a stable root id from /api/files/roots ("" until they load).
  const [root, setRoot] = useState("");
  const [dir, setDir] = useState("");
  const [entries, setEntries] = useState<FileEntry[]>([]);
  const [hidden, setHidden] = useState(0);
  const [selected, setSelected] = useState<string | undefined>();
  const [preview, setPreview] = useState<FilePreviewData | undefined>();
  const [previewErr, setPreviewErr] = useState<string | undefined>();
  const [previewLoading, setPreviewLoading] = useState(false);
  const [err, setErr] = useState<string | undefined>();
  const [note, setNote] = useState<string | undefined>();
  const [busy, setBusy] = useState(false);
  const [progress, setProgress] = useState<{ name: string; fraction: number } | undefined>();
  const [dragging, setDragging] = useState(false);
  const [folderName, setFolderName] = useState("");
  const uploadRef = useRef<HTMLInputElement>(null);
  const folderId = useId();

  useEffect(() => {
    api.fileRoots().then(
      (m) => {
        setMeta(m);
        // S4: "Open in Files" from Artifacts names a root and a file; taken once.
        const focus = useStore.getState().filesFocus;
        useStore.getState().clearFilesFocus();
        if (focus && m.roots.some((r) => r.id === focus.root && r.ok && !r.needsRestart)) {
          setRoot(focus.root);
          setDir(focus.path.split("/").slice(0, -1).join("/"));
          void showFile(focus.root, focus.path);
          return;
        }
        // The first root that can be used now (a root added since startup needs a restart).
        const first = m.roots.find((r) => r.ok && !r.needsRestart);
        if (first) setRoot(first.id);
      },
      (e: unknown) => setErr(errMsg(e)),
    );
    // showFile only sets state; the roots load once.
  }, []);

  const load = useCallback(async (): Promise<void> => {
    if (!root) return;
    try {
      const t = await api.fileTree(root, dir);
      setEntries(t.entries);
      setHidden(t.hidden);
      setErr(undefined);
    } catch (e) {
      setEntries([]);
      setErr(errMsg(e));
    }
  }, [root, dir]);
  useEffect(() => {
    void load();
  }, [load]);

  function go(p: string): void {
    setDir(p);
    setSelected(undefined);
    setPreview(undefined);
    setPreviewErr(undefined);
    setNote(undefined);
  }

  async function open(e: FileEntry): Promise<void> {
    if (e.type === "dir") return go(join(dir, e.name));
    await showFile(root, join(dir, e.name));
  }

  async function showFile(rootId: string, p: string): Promise<void> {
    setSelected(p);
    setPreviewLoading(true);
    setPreviewErr(undefined);
    try {
      setPreview(await api.fileRead(rootId, p));
    } catch (x) {
      setPreview(undefined);
      setPreviewErr(errMsg(x));
    } finally {
      setPreviewLoading(false);
    }
  }

  async function upload(files: FileList | File[]): Promise<void> {
    const list = [...files];
    if (list.length === 0) return;
    setBusy(true);
    setErr(undefined);
    let done = 0;
    try {
      for (const f of list) {
        if (meta && f.size > meta.limits.uploadBytes) throw new Error(`${f.name} is larger than ${formatBytes(meta.limits.uploadBytes)}`);
        setProgress({ name: f.name, fraction: 0 });
        const onProgress = (fraction: number) => setProgress({ name: f.name, fraction });
        try {
          await api.fileUpload(root, dir, f, { onProgress });
        } catch (x) {
          if (!(x instanceof ApiError && x.status === 409) || !window.confirm(`${f.name} already exists here. Replace it?`)) throw x;
          await api.fileUpload(root, dir, f, { overwrite: true, onProgress });
        }
        done++;
      }
      setNote(`Uploaded ${done} file(s).`);
    } catch (x) {
      setErr(done > 0 ? `Uploaded ${done} file(s), then: ${errMsg(x)}` : errMsg(x));
    } finally {
      setProgress(undefined);
      setBusy(false);
      await load();
    }
  }

  /** Run one change, then reload the folder. True when the change succeeded. */
  async function act(fn: () => Promise<unknown>, msg: string): Promise<boolean> {
    setBusy(true);
    setErr(undefined);
    try {
      await fn();
      setNote(msg);
      await load();
      return true;
    } catch (x) {
      setErr(errMsg(x));
      return false;
    } finally {
      setBusy(false);
    }
  }

  function onDrop(e: DragEvent<HTMLElement>): void {
    e.preventDefault();
    setDragging(false);
    if (!busy && e.dataTransfer.files.length > 0) void upload(e.dataTransfer.files);
  }

  const rootInfo = meta?.roots.find((r) => r.id === root);

  return (
    <section aria-label="Files" data-testid="files-view" className="vs-scroll vs-page">
      <header className="vs-page-head">
        <div>
          <h2>Files</h2>
          <p className="vs-home-dim">Your workspace roots: browse, preview, upload and import.</p>
        </div>
        <span className="vs-topbar-spacer" />
        {meta && meta.roots.length > 1 && (
          <select className="vs-select" aria-label="Workspace root" value={root} data-testid="files-root" onChange={(e) => { setRoot(e.target.value); go(""); }}>
            {meta.roots.map((r) => (
              <option key={r.id} value={r.id} disabled={!r.ok || r.needsRestart}>{r.needsRestart ? `${r.name} (not active yet)` : r.reason ? `${r.name} (${r.reason})` : r.name}</option>
            ))}
          </select>
        )}
        <button type="button" className="vs-btn-ghost vs-btn" data-testid="files-refresh" disabled={busy} onClick={() => void load()}>
          Refresh
        </button>
      </header>
      <SectionIntro view="files" />
      {err && <div role="alert" className="vs-brief-warn" data-testid="files-error">{err}</div>}
      {note && <div role="status" className="vs-cie-roi" data-testid="files-note">{note}</div>}
      {meta?.roots.some((r) => r.needsRestart) && (
        <p className="vs-home-dim" data-testid="files-needs-restart">
          {meta.roots.filter((r) => r.needsRestart).map((r) => r.name).join(", ")}: written into config.json while Vault Studio runs. Save {meta.roots.filter((r) => r.needsRestart).length > 1 ? "them" : "it"} once in {SP.folders} (or restart) to use {meta.roots.filter((r) => r.needsRestart).length > 1 ? "them" : "it"} here.
        </p>
      )}
      {meta?.roots.some((r) => r.reason) && (
        <p className="vs-home-dim" data-testid="files-root-reasons">
          {meta.roots.filter((r) => r.reason).map((r) => `${r.name}: ${r.reason}, so the Files view does not open it.`).join(" ")}
        </p>
      )}

      <div className="vs-files-grid">
        <section
          aria-label="Folder contents"
          className={dragging ? "vs-card vs-files-list vs-files-drop" : "vs-card vs-files-list"}
          data-testid="files-list"
          onDragOver={(e) => { e.preventDefault(); setDragging(true); }}
          onDragLeave={() => setDragging(false)}
          onDrop={onDrop}
        >
          <Breadcrumb root={rootInfo} dir={dir} onGo={go} />
          <div className="vs-files-toolbar">
            <input ref={uploadRef} type="file" multiple hidden onChange={(e) => { if (e.target.files) void upload(e.target.files); e.target.value = ""; }} data-testid="files-upload-input" />
            <button type="button" className="vs-btn" disabled={busy} onClick={() => uploadRef.current?.click()} data-testid="files-upload">
              Upload
            </button>
            <form className="vs-files-mkdir" onSubmit={(e) => { e.preventDefault(); const n = folderName.trim(); if (n) void act(() => api.fileMkdir(root, dir, n), `Folder ${n} created.`).then((ok) => { if (ok) setFolderName(""); }); }}>
              <label htmlFor={folderId} className="vs-sr-only">New folder name</label>
              {/* Live-check fix: the placeholder must not read "New folder" too, or the
                  empty field next to the (disabled) button looks like a second button. */}
              <input id={folderId} className="vs-input" placeholder="Folder name" value={folderName} maxLength={200} onChange={(e) => setFolderName(e.target.value)} data-testid="files-mkdir-name" />
              <button type="submit" className="vs-btn-ghost vs-btn" disabled={busy || !folderName.trim()} data-testid="files-mkdir">
                New folder
              </button>
            </form>
          </div>
          {progress && (
            <div className="vs-files-progress" data-testid="files-progress">
              <span className="mono">{progress.name}</span>
              <progress max={1} value={progress.fraction} aria-label={`Uploading ${progress.name}`} />
            </div>
          )}
          <p className="vs-home-dim vs-files-drop-hint">Drop files here to upload them into this folder.</p>
          {entries.length === 0 ? (
            <p className="vs-home-dim" data-testid="files-empty">This folder is empty.</p>
          ) : (
            <ul className="vs-files-entries" data-testid="files-entries">
              {dir && (
                <li>
                  <button type="button" className="vs-files-entry" onClick={() => go(dir.split("/").slice(0, -1).join("/"))} data-testid="files-up">
                    <span aria-hidden="true" className="vs-files-icon"><ArrowUp /></span> <span className="vs-files-name">Up one folder</span>
                  </button>
                </li>
              )}
              {entries.map((e) => {
                const p = join(dir, e.name);
                return (
                  <li key={e.name} data-testid="files-entry" data-type={e.type} data-name={e.name} className={selected === p ? "vs-files-selected" : undefined}>
                    <button type="button" className="vs-files-entry" aria-current={selected === p ? "true" : undefined} onClick={() => void open(e)}>
                      <span aria-hidden="true" className="vs-files-icon">{e.type === "dir" ? <Folder /> : <FileText />}</span>
                      <span className="vs-files-name">{e.name}</span>
                      <span className="vs-home-dim vs-files-meta">{e.type === "file" ? formatBytes(e.size) : "folder"}</span>
                    </button>
                    {e.type === "file" && (
                      <button
                        type="button"
                        className="vs-btn-ghost vs-btn vs-btn-danger"
                        aria-label={`Delete ${e.name}`}
                        disabled={busy}
                        data-testid="files-delete"
                        onClick={() => { if (window.confirm(`Delete ${e.name}? This cannot be undone.`)) void act(() => api.fileDelete(root, p), `${e.name} was deleted.`).then((ok) => { if (ok && selected === p) { setSelected(undefined); setPreview(undefined); } }); }}
                      >
                        Delete
                      </button>
                    )}
                  </li>
                );
              })}
            </ul>
          )}
          {hidden > 0 && <p className="vs-home-dim">{hidden} link(s) that lead outside this root are not shown.</p>}
        </section>
        <PreviewPane root={root} preview={preview} loading={previewLoading} err={previewErr} />
        <ImportPanel brainRoots={meta?.brainRoots ?? []} limits={meta?.limits} />
      </div>
    </section>
  );
}
