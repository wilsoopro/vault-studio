/**
 * web/src/pages/Artifacts.tsx — the Artifacts view (S4).
 *
 * Every file a run made, newest first, from GET /api/artifacts: files chat
 * tools wrote (the runs ledger), files a build changed on its branch, and
 * CLI runs saved into the vault. Filter chips pick the kinds; images show as
 * a thumbnail grid (fetched from their raw link with the auth cookie), every
 * other file as a list. A click opens the shared preview pane
 * (components/FilePreview.tsx); "Open in Files" lands on that file in the
 * Files view when it lies in a workspace root. A file that is gone is listed
 * as missing. Under 640 px everything is one column, preview first.
 */
import { Fragment, useCallback, useEffect, useMemo, useState, type CSSProperties } from "react";
import { FileText } from "@phosphor-icons/react";
import type { ArtifactItem, ArtifactKind } from "@shared/types";
import { api } from "../api/client";
import { FilePreview, formatBytes, previewKind, RawImage } from "../components/FilePreview";
import { SectionIntro } from "../components/SectionIntro";
import { staggerIndex } from "../lib/motion";
import { useStore } from "../store";

export const ARTIFACT_KINDS: readonly { id: ArtifactKind; label: string }[] = [
  { id: "chat", label: "Chat" },
  { id: "build", label: "Builds" },
  { id: "cli", label: "CLI" },
];
/** Thumbnails fetched at most (each is one raw request). */
const THUMBS_MAX = 60;

function kindLabel(k: ArtifactKind): string {
  return k === "chat" ? "Chat" : k === "build" ? "Build" : "CLI";
}

function baseName(p: string): string {
  return p.split("/").pop() || p;
}

/** True when the item is shown as a thumbnail (an image that can be fetched). */
export function isThumb(a: ArtifactItem): boolean {
  return !a.missing && a.raw !== undefined && previewKind(a.path) === "image";
}

function source(a: ArtifactItem): string {
  const who = a.title ? `${kindLabel(a.kind)}: ${a.title}` : kindLabel(a.kind);
  return `${who} · ${a.rootName}`;
}

function ArtifactRow({ a, i, selected, onPick }: { a: ArtifactItem; i: number; selected: boolean; onPick: () => void }) {
  return (
    <li data-testid="artifact-row" data-kind={a.kind} data-missing={a.missing ? "true" : undefined} className={selected ? "vs-files-selected" : undefined} style={{ "--vs-i": staggerIndex(i) } as CSSProperties}>
      <button type="button" className="vs-files-entry" aria-current={selected ? "true" : undefined} onClick={onPick}>
        <span aria-hidden="true" className="vs-files-icon"><FileText /></span>
        <span className="vs-art-row-main">
          <span className="vs-files-name mono">{a.path}</span>
          <span className="vs-home-dim vs-art-row-src">{source(a)}</span>
        </span>
        <span className="vs-home-dim vs-files-meta">{a.missing ? "missing" : formatBytes(a.size)}</span>
      </button>
    </li>
  );
}

function ArtifactThumb({ a, i, selected, onPick }: { a: ArtifactItem; i: number; selected: boolean; onPick: () => void }) {
  return (
    <li data-testid="artifact-thumb" data-kind={a.kind} style={{ "--vs-i": staggerIndex(i) } as CSSProperties}>
      <button type="button" className={selected ? "vs-art-thumb vs-art-thumb-on" : "vs-art-thumb"} aria-current={selected ? "true" : undefined} onClick={onPick} title={`${a.path} (${source(a)})`}>
        <RawImage raw={a.raw!} alt={baseName(a.path)} className="vs-art-thumb-img" />
        <span className="vs-art-thumb-name">{baseName(a.path)}</span>
      </button>
    </li>
  );
}

export function Artifacts() {
  const theme = useStore((s) => s.theme);
  const openInFiles = useStore((s) => s.openInFiles);
  const [kinds, setKinds] = useState<ArtifactKind[]>(["chat", "build", "cli"]);
  const [items, setItems] = useState<ArtifactItem[] | undefined>();
  const [truncated, setTruncated] = useState(false);
  const [err, setErr] = useState<string | undefined>();
  const [selectedId, setSelectedId] = useState<string | undefined>();
  /**
   * vs-anim: bumped on every load (first load, a filter change, Refresh). Its
   * parity flips the list's animation name (styles.css .vs-art-items[data-anim]),
   * which replays the staggered entrance WITHOUT re-mounting the rows, so the
   * thumbnails are not fetched again.
   */
  const [loadGen, setLoadGen] = useState(0);

  const load = useCallback(async (): Promise<void> => {
    try {
      const r = await api.artifacts({ kinds });
      setItems(r.artifacts);
      setTruncated(r.truncated);
      setErr(undefined);
      setLoadGen((g) => g + 1);
    } catch (e) {
      setErr(e instanceof Error ? e.message : String(e));
    }
  }, [kinds]);
  useEffect(() => {
    void load();
  }, [load]);

  function toggle(k: ArtifactKind): void {
    // At least one kind stays on: an empty filter would show nothing and look broken.
    setKinds((cur) => (cur.includes(k) ? (cur.length > 1 ? cur.filter((x) => x !== k) : cur) : [...cur, k]));
  }

  const thumbs = useMemo(() => (items ?? []).filter(isThumb).slice(0, THUMBS_MAX), [items]);
  const rows = useMemo(() => {
    const shown = new Set(thumbs.map((t) => t.id));
    return (items ?? []).filter((a) => !shown.has(a.id));
  }, [items, thumbs]);
  const selected = items?.find((a) => a.id === selectedId);

  return (
    <section aria-label="Artifacts" data-testid="artifacts-view" className="vs-scroll vs-page">
      <header className="vs-page-head">
        <div>
          {/* Fix2 (review W1 NIT 3): no subtitle here; the section intro below already says it. */}
          <h2>Artifacts</h2>
        </div>
        <span className="vs-topbar-spacer" />
        <div className="vs-seg" role="group" aria-label="Show artifacts from" data-testid="artifacts-filter">
          {ARTIFACT_KINDS.map((k) => (
            <button key={k.id} type="button" aria-pressed={kinds.includes(k.id)} data-testid={`artifacts-kind-${k.id}`} onClick={() => toggle(k.id)}>
              {k.label}
            </button>
          ))}
        </div>
        <button type="button" className="vs-btn-ghost vs-btn" data-testid="artifacts-refresh" onClick={() => void load()}>
          Refresh
        </button>
      </header>
      <SectionIntro view="artifacts" />
      {err && <div role="alert" className="vs-brief-warn" data-testid="artifacts-error">{err}</div>}

      <div className="vs-art-grid">
        <section aria-label="Artifact list" className="vs-card vs-art-items" data-testid="artifacts-list" data-anim={loadGen % 2 === 0 ? "a" : "b"}>
          {items === undefined ? (
            <p className="vs-home-dim">Loading…</p>
          ) : items.length === 0 ? (
            <p className="vs-home-dim" data-testid="artifacts-empty">Nothing yet. Files your chat tools write, files a build changes and CLI runs you save show up here.</p>
          ) : (
            <>
              {thumbs.length > 0 && (
                <ul className="vs-art-thumbs" aria-label="Images" data-testid="artifacts-thumbs">
                  {thumbs.map((a, i) => (
                    <ArtifactThumb key={a.id} a={a} i={i} selected={a.id === selectedId} onPick={() => setSelectedId(a.id)} />
                  ))}
                </ul>
              )}
              {rows.length > 0 && (
                <ul className="vs-files-entries" aria-label="Files" data-testid="artifacts-rows">
                  {rows.map((a, i) => (
                    <ArtifactRow key={a.id} a={a} i={i} selected={a.id === selectedId} onPick={() => setSelectedId(a.id)} />
                  ))}
                </ul>
              )}
              {truncated && <p className="vs-home-dim">Only the newest {items.length} are listed.</p>}
            </>
          )}
        </section>
        <section aria-label="Preview" className="vs-card vs-files-preview vs-art-preview" data-testid="artifacts-preview">
          {!selected ? (
            <p className="vs-home-dim">Select an artifact to preview it.</p>
          ) : (
            // vs-anim: keyed by the selection, so the pane's contents fade in afresh on each pick.
            <Fragment key={selected.id}>
              <p className="vs-home-dim vs-art-src" data-testid="artifacts-source">{source(selected)}</p>
              <FilePreview theme={theme} file={{ path: selected.path, size: selected.size, mtime: selected.mtime, mime: selected.mime, missing: selected.missing, ...(selected.raw ? { raw: selected.raw } : {}) }} />
              {selected.root !== null && !selected.missing && (
                <button type="button" className="vs-btn" data-testid="artifacts-open-in-files" onClick={() => openInFiles(selected.root!, selected.path)}>
                  Open in Files
                </button>
              )}
            </Fragment>
          )}
        </section>
      </div>
    </section>
  );
}
