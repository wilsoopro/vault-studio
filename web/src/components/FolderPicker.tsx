/**
 * web/src/components/FolderPicker.tsx — S2: a small modal folder picker over
 * GET /api/fs/dirs. The server lists sub-folders only (no files, no dot
 * names, never a credential folder) and only inside the user home and the
 * workspace roots, so this view never sees anything it should not show.
 *
 * FolderPickerView is the stateless view (rendered in node by the tests);
 * FolderPicker owns the fetches. A breadcrumb or folder the server refuses
 * shows the server's reason and keeps the current listing.
 */
import { useCallback, useEffect, useState } from "react";
import { ArrowUp, Folder } from "@phosphor-icons/react";
import type { FsDirsResponse } from "@shared/types";
import { api } from "../api/client";
import { childPath, crumbs, pickProblem, type PickRule } from "../lib/folders";

export interface FolderPickerViewProps {
  title: string;
  listing: FsDirsResponse | undefined;
  error: string | undefined;
  loading: boolean;
  rule: PickRule;
  onOpen: (path: string) => void;
  onUse: (path: string) => void;
  onClose: () => void;
}

export function FolderPickerView(props: FolderPickerViewProps) {
  const { listing, rule } = props;
  const problem = pickProblem(listing, rule);
  return (
    <div
      className="vs-modal-backdrop vs-folder-picker-backdrop"
      role="dialog"
      aria-modal="true"
      aria-label={props.title}
      data-testid="folder-picker"
      onClick={(e) => {
        e.stopPropagation();
        props.onClose();
      }}
      onKeyDown={(e) => {
        // One Escape closes the picker only, never the Settings layer under it
        // (App's handler skips an event a layer already handled).
        if (e.key === "Escape") {
          e.preventDefault();
          e.stopPropagation();
          props.onClose();
        }
      }}
    >
      <div className="vs-card vs-folder-picker" onClick={(e) => e.stopPropagation()}>
        <div className="vs-folder-picker-head" style={{ display: "flex", alignItems: "center", gap: 8 }}>
          <h3 style={{ margin: 0, flex: 1, fontSize: 15 }}>{props.title}</h3>
          {/* A modal moves focus into itself; focus goes back to the opener on close. */}
          <button type="button" className="vs-btn-ghost vs-btn" data-testid="folder-picker-close" autoFocus onClick={props.onClose}>Cancel, choose nothing</button>
        </div>
        {listing && (
          <nav aria-label="Where this folder is" className="vs-folder-crumbs mono" data-testid="folder-picker-crumbs">
            {crumbs(listing.path).map((c, i, all) => (
              <span key={c.path}>
                {i < all.length - 1 ? (
                  <button type="button" className="vs-link vs-folder-crumb" onClick={() => props.onOpen(c.path)}>{c.label}</button>
                ) : (
                  <strong aria-current="location">{c.label}</strong>
                )}
                {i < all.length - 1 && c.label !== "/" && <span aria-hidden="true"> / </span>}
              </span>
            ))}
          </nav>
        )}
        {props.error && (
          <p role="alert" data-testid="folder-picker-error" style={{ margin: 0, fontSize: 12, color: "var(--danger)" }}>{props.error}</p>
        )}
        <ul className="vs-folder-list vs-scroll" data-testid="folder-picker-list" aria-busy={props.loading}>
          {listing?.parent && (
            <li>
              <button type="button" className="vs-folder-row" data-testid="folder-picker-up" onClick={() => props.onOpen(listing.parent!)}>
                <span aria-hidden="true" className="vs-files-icon"><ArrowUp /></span> Up one folder
              </button>
            </li>
          )}
          {listing?.entries.map((e) => (
            <li key={e.name}>
              <button type="button" className="vs-folder-row" data-testid={`folder-picker-dir-${e.name}`} onClick={() => props.onOpen(childPath(listing.path, e.name))}>
                <span aria-hidden="true" className="vs-files-icon"><Folder /></span> {e.name}
                {e.git && <span className="vs-chip" style={{ marginLeft: 6 }}>code project</span>}
              </button>
            </li>
          ))}
          {listing && listing.entries.length === 0 && <li style={{ fontSize: 12, color: "var(--text-dim)", padding: 6 }}>No folders inside this one.</li>}
        </ul>
        {listing && (listing.hidden > 0 || listing.truncated) && (
          <p style={{ margin: 0, fontSize: 12, color: "var(--text-dim)" }}>
            {listing.hidden > 0 ? `${listing.hidden} hidden or protected folder${listing.hidden === 1 ? "" : "s"} not shown.` : ""}
            {listing.truncated ? " Only the first 1000 folders are listed." : ""}
          </p>
        )}
        <div style={{ display: "flex", gap: 8, alignItems: "center", flexWrap: "wrap" }}>
          <button type="button" className="vs-btn" data-testid="folder-picker-use" disabled={problem !== null} onClick={() => listing && props.onUse(listing.path)}>
            Use this folder
          </button>
          {problem && listing && <span style={{ fontSize: 12, color: "var(--text-dim)" }}>{problem}</span>}
        </div>
      </div>
    </div>
  );
}

export interface FolderPickerProps {
  title: string;
  /** "home" walks the home and the roots; "roots" stays inside the workspace roots. */
  scope: "home" | "roots";
  /** Where to open first (absolute); the server's default (home or first root) when unset or refused. */
  start?: string;
  rule?: PickRule;
  /** `info.insideRoot`: the server says the folder is already an allowed folder or inside one. */
  onPick: (path: string, info: { insideRoot: boolean }) => void;
  onClose: () => void;
}

export function FolderPicker(props: FolderPickerProps) {
  const { scope, start, onClose } = props;
  const [listing, setListing] = useState<FsDirsResponse | undefined>();
  const [error, setError] = useState<string | undefined>();
  const [loading, setLoading] = useState(false);

  const open = useCallback(
    async (p: string | undefined, fallback = false): Promise<void> => {
      setLoading(true);
      try {
        setListing(await api.listDirs(p, scope));
        setError(undefined);
      } catch (e) {
        // A refused or missing start folder falls back to the server's default once.
        if (fallback) return void (await open(undefined));
        setError(e instanceof Error ? e.message : String(e));
      } finally {
        setLoading(false);
      }
    },
    [scope],
  );

  useEffect(() => {
    void open(start || undefined, Boolean(start));
  }, [open, start]);

  // Focus returns to the button that opened the picker (as ops ConfirmDialog
  // does). Read during the first render, before autoFocus moves it to Cancel.
  const [opener] = useState(() => (typeof document === "undefined" ? null : (document.activeElement as HTMLElement | null)));
  useEffect(() => {
    return () => {
      if (opener && typeof opener.focus === "function") opener.focus();
    };
  }, [opener]);

  return (
    <FolderPickerView
      title={props.title}
      listing={listing}
      error={error}
      loading={loading}
      rule={props.rule ?? {}}
      onOpen={(p) => void open(p)}
      onUse={(p) => {
        // Ask the server: a row can be used without being opened, and only
        // the server knows the real paths (a nested folder, a link, a
        // trailing slash). If the question fails, the open listing's answer
        // is used, which can only err towards "not inside yet".
        void api.folderInside(p).then(
          (r) => r,
          () => ({ path: p, insideRoot: listing?.path === p && listing.insideRoot }),
        ).then((r) => {
          props.onPick(r.path, { insideRoot: r.insideRoot });
          onClose();
        });
      }}
      onClose={onClose}
    />
  );
}
