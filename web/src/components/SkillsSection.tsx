/**
 * web/src/components/SkillsSection.tsx — Settings > Skills ("Import my skills").
 *
 * Lists every skill Studio knows (built by Evolve, imported, or from the
 * bundled catalogue) with its status, size, an Enabled toggle (a disabled
 * skill stays on disk but is not added to chats) and Delete. "Add skills from a folder"
 * picks a folder (one skill, or a folder of skill folders), shows the server's
 * dry run as a review table (name, files, warnings, conflict) and imports the
 * ticked rows. Nothing is imported before that review.
 *
 * Skills usually live under ~/.kiro, a hidden folder the folder picker never
 * opens, so the form also takes a typed path and offers the usual locations
 * that exist (GET /api/skills/import/locations). The server reads such a
 * folder read-only; see docs/CONFIG.md "Skills".
 *
 * SkillsListView and SkillImportPreviewView are stateless (rendered in node
 * by the tests); SkillsSection owns the fetches.
 */
import { useEffect, useRef, useState } from "react";
import type { SkillImportPreview, SkillImportResult, SkillImportSkipped, SkillListing } from "@shared/types";
import { SKILL_IMPORT_PREVIEW_LINES } from "@shared/types";
import { api } from "../api/client";
import { FolderPicker } from "./FolderPicker";
import { useSettingsFocus } from "./useSettingsFocus";

/** "12.3 KiB" / "512 B". */
export function formatBytes(n: number | undefined): string {
  if (n === undefined) return "";
  return n < 1024 ? `${n} B` : `${(n / 1024).toFixed(1)} KiB`;
}

const STATUS_TEXT: Record<SkillListing["status"], string> = {
  accepted: "approved",
  modified: "changed since you approved it (not used)",
  unreviewed: "not approved yet (not used)",
  missing: "file missing",
};

export interface SkillsListViewProps {
  skills: SkillListing[];
  busy: boolean;
  onToggle: (name: string, enabled: boolean) => void;
  onDelete: (name: string) => void;
}

export function SkillsListView({ skills, busy, onToggle, onDelete }: SkillsListViewProps) {
  if (skills.length === 0) {
    return <p style={{ margin: "0 0 8px", fontSize: 12, color: "var(--text-dim)" }} data-testid="skills-empty">No skills yet. Use Add skills from a folder below to add one.</p>;
  }
  return (
    <table className="vs-skills-table" data-testid="skills-list" style={{ width: "100%", fontSize: 13, borderCollapse: "collapse" }}>
      <thead>
        <tr style={{ textAlign: "left", color: "var(--text-dim)", fontSize: 12 }}>
          <th scope="col">Skill</th>
          <th scope="col">Where it came from</th>
          <th scope="col">Size</th>
          <th scope="col">Status</th>
          <th scope="col">Use in chats</th>
          <th scope="col"><span className="vs-sr-only">Actions</span></th>
        </tr>
      </thead>
      <tbody>
        {skills.map((s) => {
          const canToggle = s.status !== "unreviewed";
          return (
            <tr key={`${s.source ?? "built"}:${s.name}`} data-testid={`skills-row-${s.name}`}>
              <td>
                <span className="mono">{s.name}</span>
                {s.description && <div style={{ fontSize: 12, color: "var(--text-dim)" }}>{s.description}</div>}
              </td>
              <td>{s.source ?? "built"}</td>
              <td>{formatBytes(s.bytes)}</td>
              <td style={{ color: s.status === "accepted" ? undefined : "var(--danger)" }}>{STATUS_TEXT[s.status]}</td>
              <td>
                <input
                  type="checkbox"
                  aria-label={`Use ${s.name} in chats`}
                  data-testid={`skills-enabled-${s.name}`}
                  disabled={busy || !canToggle}
                  checked={canToggle && s.enabled !== false}
                  onChange={(e) => onToggle(s.name, e.target.checked)}
                />
              </td>
              <td>
                <button type="button" className="vs-btn-ghost vs-btn" data-testid={`skills-delete-${s.name}`} disabled={busy} aria-label={`Delete the skill ${s.name}`} onClick={() => onDelete(s.name)}>
                  Delete this skill
                </button>
              </td>
            </tr>
          );
        })}
      </tbody>
    </table>
  );
}

/** The last segment of a path ("/a/b/c" -> "c"); the server sends real absolute paths. */
function baseName(p: string): string {
  return p.split(/[\\/]/).filter((s) => s !== "").pop() ?? p;
}

/** What was not imported, and why: one collapsed list, shared by the preview and the import result. */
export function SkippedList({ skipped, testId }: { skipped: readonly SkillImportSkipped[]; testId: string }) {
  return (
    <details style={{ marginTop: 6, fontSize: 12 }} data-testid={testId}>
      <summary>Skipped, and why ({skipped.length})</summary>
      <ul style={{ margin: "4px 0 0", paddingLeft: 18 }}>
        {skipped.map((s) => (
          <li key={`${s.dir}:${s.reason}`}>
            <span className="mono" title={s.dir}>{baseName(s.dir)}</span>: {s.reason}
          </li>
        ))}
      </ul>
    </details>
  );
}

/** The outcome of an import: how many went in, and every skipped folder with its reason. */
export function SkillImportResultView({ result }: { result: SkillImportResult }) {
  const n = result.imported.length;
  return (
    <div role="status" data-testid="skills-import-result" style={{ margin: "6px 0 0", fontSize: 12 }}>
      <p style={{ margin: 0, color: n === 0 ? "var(--danger)" : "var(--text-dim)" }}>
        {n > 0 ? "✓ " : ""}Added {n} skill{n === 1 ? "" : "s"}.{n > 0 ? ` Your AI reads ${n === 1 ? "it" : "them"} from the next chat message.` : ""}
        {result.skipped.length > 0 ? " Some were skipped; see why below." : ""}
      </p>
      {result.skipped.length > 0 && <SkippedList skipped={result.skipped} testId="skills-import-skipped" />}
    </div>
  );
}

export interface SkillImportPreviewViewProps {
  preview: SkillImportPreview;
  selected: ReadonlySet<string>;
  replace: boolean;
  busy: boolean;
  onSelect: (name: string, on: boolean) => void;
  onReplace: (on: boolean) => void;
  onImport: () => void;
  onCancel: () => void;
}

export function SkillImportPreviewView(p: SkillImportPreviewViewProps) {
  const { preview } = p;
  const blocked = (name: string, conflict: boolean) => conflict && !p.replace && p.selected.has(name);
  const chosen = preview.found.filter((f) => p.selected.has(f.name) && (!f.conflict || p.replace)).length;
  return (
    <div className="vs-card" style={{ padding: 10, marginTop: 8 }} data-testid="skills-preview">
      <p style={{ margin: "0 0 6px", fontSize: 13 }}>
        Found {preview.found.length} skill{preview.found.length === 1 ? "" : "s"}
        {preview.skipped.length > 0 ? " (some folders were skipped, see why below)" : ""}. Nothing is added until you press Add these skills.
      </p>
      {preview.found.length > 0 && (
        <table style={{ width: "100%", fontSize: 12, borderCollapse: "collapse" }} data-testid="skills-preview-found">
          <thead>
            <tr style={{ textAlign: "left", color: "var(--text-dim)" }}>
              <th scope="col"><span className="vs-sr-only">Import</span></th>
              <th scope="col">Skill</th>
              <th scope="col">Files that will be copied</th>
              <th scope="col">Warnings</th>
              <th scope="col">Same name already here?</th>
            </tr>
          </thead>
          <tbody>
            {preview.found.map((f) => (
              <tr key={f.name} data-testid={`skills-preview-row-${f.name}`}>
                <td>
                  <input type="checkbox" aria-label={`Import ${f.name}`} data-testid={`skills-preview-pick-${f.name}`} checked={p.selected.has(f.name)} onChange={(e) => p.onSelect(f.name, e.target.checked)} />
                </td>
                <td>
                  <span className="mono">{f.name}</span> <span style={{ color: "var(--text-dim)" }}>({formatBytes(f.bytes)})</span>
                  {f.description && <div style={{ color: "var(--text-dim)" }}>{f.description}</div>}
                  <details style={{ marginTop: 2 }} data-testid={`skills-preview-text-${f.name}`}>
                    <summary>Read the skill (first {SKILL_IMPORT_PREVIEW_LINES} lines of its SKILL.md file)</summary>
                    <pre className="mono" role="region" aria-label={`SKILL.md of ${f.name}`} tabIndex={0} style={{ margin: "4px 0 0", maxHeight: 240, overflow: "auto", whiteSpace: "pre-wrap", fontSize: 11 }}>{f.skillMdHead}</pre>
                  </details>
                </td>
                <td className="mono">{f.files.join(", ")}</td>
                <td>{f.warnings.length === 0 ? "none" : <ul style={{ margin: 0, paddingLeft: 16 }}>{f.warnings.map((w) => <li key={w}>{w}</li>)}</ul>}</td>
                <td style={{ color: blocked(f.name, f.conflict) ? "var(--danger)" : undefined }}>{f.conflict ? (p.replace ? "yes: it will be replaced" : "yes: tick Replace to add it") : "no"}</td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
      {preview.skipped.length > 0 && <SkippedList skipped={preview.skipped} testId="skills-preview-skipped" />}
      <div style={{ display: "flex", gap: 8, alignItems: "center", marginTop: 8, flexWrap: "wrap" }}>
        <button type="button" className="vs-btn" data-testid="skills-import-confirm" disabled={p.busy || chosen === 0} onClick={p.onImport}>
          {p.busy ? "Adding…" : `Add these skills (${chosen})`}
        </button>
        {preview.found.some((f) => f.conflict) && (
          <label style={{ fontSize: 12, display: "flex", gap: 4, alignItems: "center" }}>
            <input type="checkbox" data-testid="skills-import-replace" checked={p.replace} onChange={(e) => p.onReplace(e.target.checked)} />
            Replace skills with the same name
          </label>
        )}
        <button type="button" className="vs-btn-ghost vs-btn" data-testid="skills-import-cancel" onClick={p.onCancel}>Cancel, add nothing</button>
      </div>
    </div>
  );
}

/** Settings > Skills: the list plus the import flow. */
export function SkillsSection() {
  const [skills, setSkills] = useState<SkillListing[]>([]);
  const [locations, setLocations] = useState<{ path: string; label: string }[]>([]);
  const [dir, setDir] = useState("");
  const [preview, setPreview] = useState<{ dir: string; data: SkillImportPreview } | undefined>();
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [replace, setReplace] = useState(false);
  const [picking, setPicking] = useState(false);
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | undefined>();
  const [result, setResult] = useState<SkillImportResult | undefined>();
  // The Connections Skills row lands here (store.openSettingsAt).
  const sectionRef = useRef<HTMLElement>(null);
  useSettingsFocus("skills", sectionRef);

  const fail = (e: unknown) => setMsg({ ok: false, text: e instanceof Error ? e.message : String(e) });
  const reload = () => api.listSkills().then(setSkills).catch(fail);

  useEffect(() => {
    void reload();
    api.skillLocations().then(setLocations).catch(() => setLocations([]));
  }, []);

  async function run(fn: () => Promise<void>): Promise<void> {
    setBusy(true);
    try {
      await fn();
    } catch (e) {
      fail(e);
    } finally {
      setBusy(false);
    }
  }

  const scan = (target: string) =>
    run(async () => {
      setMsg(undefined);
      setResult(undefined);
      const data = await api.previewSkillImport(target);
      setPreview({ dir: target, data });
      // Every new, conflict-free skill is ticked; a name clash waits for Replace.
      setSelected(new Set(data.found.filter((f) => !f.conflict).map((f) => f.name)));
      setReplace(false);
    });

  const doImport = () =>
    run(async () => {
      if (!preview) return;
      const names = preview.data.found.filter((f) => selected.has(f.name) && (!f.conflict || replace)).map((f) => f.name);
      const r = await api.importSkills(preview.dir, names, replace);
      setPreview(undefined);
      setMsg(undefined);
      setResult(r);
      await reload();
    });

  return (
    <section ref={sectionRef} data-testid="skills-settings" style={{ marginBottom: 16 }}>
      <h3 style={{ fontSize: 15, marginBottom: 4 }}>Skills</h3>
      <p style={{ margin: "0 0 8px", fontSize: 12, color: "var(--text-dim)" }}>
        Skills are how-to notes your AI reads before it answers. Untick one to keep it without using it. Only notes are copied (SKILL.md, references/,
        templates/); a program inside a skill folder is never copied or run.
      </p>
      <SkillsListView
        skills={skills}
        busy={busy}
        onToggle={(name, enabled) =>
          void run(async () => {
            setSkills((await api.setSkillEnabled(name, enabled)).skills);
          })
        }
        onDelete={(name) => {
          if (!window.confirm(`Delete skill "${name}"? Its files in Studio are removed (your original folder is not touched).`)) return;
          void run(async () => {
            await api.removeSkill(name);
            await reload();
          });
        }}
      />
      <fieldset style={{ border: "1px solid var(--border)", borderRadius: 6, margin: "10px 0 0", padding: "6px 10px" }} data-testid="skills-import">
        <legend className="vs-field-label">Add skills from a folder</legend>
        <div style={{ display: "flex", gap: 6, flexWrap: "wrap", alignItems: "center" }}>
          <label htmlFor="skills-import-dir" className="vs-field-label" style={{ width: "100%" }}>Which folder holds your skills?</label>
          <p data-help data-testid="skills-import-help" style={{ width: "100%", margin: "0 0 2px", fontSize: 12, color: "var(--text-faint)" }}>Preview lists what it finds. Nothing is added yet.</p>
          <input
            id="skills-import-dir"
            className="vs-input mono"
            style={{ flex: 1, minWidth: 240 }}
            data-testid="skills-import-dir"
            placeholder="Press Choose folder, or type e.g. /home/me/skills"
            value={dir}
            onChange={(e) => setDir(e.target.value)}
          />
          <button type="button" className="vs-btn-ghost vs-btn" data-testid="skills-import-pick" disabled={busy} onClick={() => setPicking(true)}>Choose folder</button>
          <button type="button" className="vs-btn" data-testid="skills-import-scan" disabled={busy || dir.trim() === ""} onClick={() => void scan(dir.trim())}>{busy && !preview ? "Looking…" : "Preview"}</button>
        </div>
        {locations.length > 0 && (
          <p style={{ margin: "6px 0 0", fontSize: 12 }} data-testid="skills-import-locations">
            Found on this computer (press one to fill the box):{" "}
            {locations.map((l) => (
              <button key={l.path} type="button" className="vs-link" style={{ marginRight: 8 }} title={l.path} onClick={() => setDir(l.path)}>{l.label}</button>
            ))}
          </p>
        )}
        {preview && (
          <SkillImportPreviewView
            preview={preview.data}
            selected={selected}
            replace={replace}
            busy={busy}
            onSelect={(name, on) => setSelected((s) => {
              const next = new Set(s);
              if (on) next.add(name);
              else next.delete(name);
              return next;
            })}
            onReplace={setReplace}
            onImport={() => void doImport()}
            onCancel={() => setPreview(undefined)}
          />
        )}
      </fieldset>
      {result && <SkillImportResultView result={result} />}
      {msg && (
        <p role={msg.ok ? "status" : "alert"} data-testid="skills-msg" style={{ margin: "6px 0 0", fontSize: 12, color: msg.ok ? "var(--text-dim)" : "var(--danger)" }}>
          {msg.text}
        </p>
      )}
      {picking && <FolderPicker title="Choose a skills folder" scope="home" onPick={(p) => setDir(p)} onClose={() => setPicking(false)} />}
    </section>
  );
}
