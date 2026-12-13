/**
 * web/src/components/FilePicker.tsx — a small modal for choosing ONE file
 * (the Site Decoder setup's "Choose the file"), over GET /api/fs/dirs with
 * files=1. It walks exactly what the folder picker walks: the server lists
 * names only, hides dot names and never opens a credential folder, and only
 * goes inside the user home and the allowed folders.
 *
 * FilePickerView is the stateless view (rendered in node by the tests);
 * FilePicker owns the fetches. A folder the server refuses shows the server's
 * reason and keeps the current listing.
 */
import { useCallback, useEffect, useState } from "react";
import { ArrowUp, File, Folder } from "@phosphor-icons/react";
import type { FsDirsResponse } from "@shared/types";
import { api } from "../api/client";
import { childPath, crumbs } from "../lib/folders";

export const FILE_PICKER_HELP = "Open folders until you see the program, then press it.";

export interface FilePickerViewProps {
  title: string;
  listing: FsDirsResponse | undefined;
  error: string | undefined;
  loading: boolean;
  /** Places to jump to: the home folder and the allowed folders (the only places the server walks). */
  places: readonly FilePlace[];
  /** `undefined` opens the home folder. */
  onOpen: (path: string | undefined) => void;
  onPick: (path: string) => void;
  onClose: () => void;
}

export interface FilePlace {
  label: string;
  /** Absolute; unset = the user's home folder. */
  path?: string | undefined;
}

/** "Home" plus each allowed folder by its own name, for the picker's jump buttons. */
export function filePlaces(allowedFolders: readonly string[]): FilePlace[] {
  const name = (p: string): string => p.replace(/[\\/]+$/, "").split(/[\\/]/).pop() || p;
  return [{ label: "Home" }, ...allowedFolders.map((p) => ({ label: name(p), path: p }))];
}

export function FilePickerView(props: FilePickerViewProps) {
  const { listing } = props;
  const files = listing?.files ?? [];
  const empty = listing !== undefined && listing.entries.length === 0 && files.length === 0;
  return (
    <div
      className="vs-modal-backdrop vs-folder-picker-backdrop"
      role="dialog"
      aria-modal="true"
      aria-label={props.title}
      data-testid="file-picker"
      onClick={(e) => {
        e.stopPropagation();
        props.onClose();
      }}
      onKeyDown={(e) => {
        // One Escape closes the picker only, never the Settings layer under it.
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
          <button type="button" className="vs-btn-ghost vs-btn" data-testid="file-picker-close" autoFocus onClick={props.onClose}>Cancel</button>
        </div>
        <p data-help style={{ margin: 0, fontSize: 12, color: "var(--text-dim)" }}>{FILE_PICKER_HELP}</p>
        {props.places.length > 1 && (
          <div className="vs-sd-controls" role="group" aria-label="Start from" data-testid="file-picker-places">
            <span style={{ fontSize: 12, color: "var(--text-dim)" }}>Start from:</span>
            {props.places.map((p, i) => (
              <button key={p.path ?? "home"} type="button" className="vs-btn-ghost vs-btn" data-testid={`file-picker-place-${i}`} onClick={() => props.onOpen(p.path)}>{p.label}</button>
            ))}
          </div>
        )}
        {listing && (
          <nav aria-label="Folder you are in" className="vs-folder-crumbs mono" data-testid="file-picker-crumbs">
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
          <p role="alert" data-testid="file-picker-error" style={{ margin: 0, fontSize: 12, color: "var(--danger)" }}>{props.error}</p>
        )}
        <ul className="vs-folder-list vs-scroll" data-testid="file-picker-list" aria-busy={props.loading}>
          {!listing && props.loading && <li style={{ fontSize: 12, color: "var(--text-dim)", padding: 6 }}>Loading…</li>}
          {listing?.parent && (
            <li>
              <button type="button" className="vs-folder-row" data-testid="file-picker-up" onClick={() => props.onOpen(listing.parent!)}>
                <span aria-hidden="true" className="vs-files-icon"><ArrowUp /></span> Up one folder
              </button>
            </li>
          )}
          {listing?.entries.map((e) => (
            <li key={`d-${e.name}`}>
              <button type="button" className="vs-folder-row" data-testid={`file-picker-dir-${e.name}`} onClick={() => props.onOpen(childPath(listing.path, e.name))}>
                <span aria-hidden="true" className="vs-files-icon"><Folder /></span> {e.name}
                <span className="vs-sr-only"> (folder, opens it)</span>
              </button>
            </li>
          ))}
          {listing &&
            files.map((f) => (
              <li key={`f-${f.name}`}>
                <button type="button" className="vs-folder-row" data-testid={`file-picker-file-${f.name}`} onClick={() => props.onPick(childPath(listing.path, f.name))}>
                  <span aria-hidden="true" className="vs-files-icon"><File /></span> {f.name}
                  <span className="vs-sr-only"> (file, chooses it)</span>
                </button>
              </li>
            ))}
          {empty && <li style={{ fontSize: 12, color: "var(--text-dim)", padding: 6 }}>Nothing to choose in this folder.</li>}
        </ul>
        {listing && (listing.hidden > 0 || listing.truncated) && (
          <p style={{ margin: 0, fontSize: 12, color: "var(--text-dim)" }}>
            {listing.hidden > 0 ? `${listing.hidden} hidden or protected item${listing.hidden === 1 ? "" : "s"} not shown.` : ""}
            {listing.truncated ? " The list is cut at 1000 names." : ""}
          </p>
        )}
      </div>
    </div>
  );
}

export interface FilePickerProps {
  title: string;
  /** Where to open first (absolute); the user's home when unset or refused. */
  start?: string;
  /** The allowed folders, offered as places to jump to beside Home. */
  allowedFolders?: readonly string[];
  onPick: (path: string) => void;
  onClose: () => void;
}

export function FilePicker(props: FilePickerProps) {
  const { start, onClose, onPick } = props;
  const [listing, setListing] = useState<FsDirsResponse | undefined>();
  const [error, setError] = useState<string | undefined>();
  const [loading, setLoading] = useState(true);

  const open = useCallback(async (p: string | undefined, fallback = false): Promise<void> => {
    setLoading(true);
    try {
      setListing(await api.listDirs(p, "home", true));
      setError(undefined);
    } catch (e) {
      // A refused or missing start folder falls back to the home once.
      if (fallback) return void (await open(undefined));
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void open(start || undefined, Boolean(start));
  }, [open, start]);

  // Focus returns to the button that opened the picker. Read during the first
  // render, before autoFocus moves it to Cancel.
  const [opener] = useState(() => (typeof document === "undefined" ? null : (document.activeElement as HTMLElement | null)));
  useEffect(() => {
    return () => {
      if (opener && typeof opener.focus === "function") opener.focus();
    };
  }, [opener]);

  return (
    <FilePickerView
      title={props.title}
      listing={listing}
      error={error}
      loading={loading}
      places={filePlaces(props.allowedFolders ?? [])}
      onOpen={(p) => void open(p)}
      onPick={(p) => {
        onPick(p);
        onClose();
      }}
      onClose={onClose}
    />
  );
}
