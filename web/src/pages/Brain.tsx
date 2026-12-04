/**
 * web/src/pages/Brain.tsx — the Vault Brain view (wave 2, #5).
 *
 * Stat tiles (projects, per track, active in the last 7 days, with a state
 * file), a full-text search box over every project's memory files, the
 * connections (tags two or more projects share, labelled from the user's own
 * inventory), and one card per project grouped by track. All file text is
 * rendered as text; search matches are <mark> elements built from plain
 * text parts (lib/brain.ts), never HTML.
 */
import { useEffect, useId, useState, type FormEvent } from "react";
import type { BrainProject, BrainSearchHit, BrainSnapshot } from "@shared/types";
import { api } from "../api/client";
import { useStore } from "../store";
import { SectionIntro } from "../components/SectionIntro";
import { ageLabel, highlightParts } from "../lib/brain";

function Highlighted({ text, q }: { text: string; q: string }) {
  return (
    <>
      {highlightParts(text, q).map((p, i) => (p.mark ? <mark key={i}>{p.text}</mark> : <span key={i}>{p.text}</span>))}
    </>
  );
}

function Stat({ label, value, accent = false }: { label: string; value: number | string; accent?: boolean }) {
  return (
    <div className={accent ? "vs-brain-stat vs-brain-stat-accent" : "vs-brain-stat"}>
      <span className="vs-ring-stat-label">{label}</span>
      <span className="vs-brain-stat-value">{value}</span>
    </div>
  );
}

function ProjectCard({ p }: { p: BrainProject }) {
  return (
    <li className="vs-card vs-brain-project" data-testid={`brain-project-${p.id}`}>
      <div className="vs-brain-project-head">
        <strong>{p.name}</strong>
        <span className="vs-topbar-spacer" />
        {p.active ? <span className="vs-chip vs-chip-ok">● active</span> : <span className="vs-chip">{ageLabel(p.ageDays)}</span>}
      </div>
      {p.stack && <div className="vs-home-dim">{p.stack}</div>}
      {p.state.headline && <p className="vs-brain-headline">{p.state.headline}</p>}
      <dl className="vs-brain-facts">
        {p.backlogTop && (
          <>
            <dt>Next up</dt>
            <dd>{p.backlogTop}</dd>
          </>
        )}
        <dt>Journal</dt>
        <dd>{p.journal.present ? `${p.journal.count} entr${p.journal.count === 1 ? "y" : "ies"}, latest ${p.journal.latest ?? "—"}` : "none"}</dd>
        <dt>Features</dt>
        <dd>{p.features.present ? `${p.features.count} logged${p.features.latest ? `, latest ${p.features.latest}` : ""}` : "none"}</dd>
      </dl>
      {p.tags.length > 0 && (
        <div className="vs-brain-tags">
          {p.tags.map((t) => (
            <span key={t} className="vs-chip">{t}</span>
          ))}
        </div>
      )}
      <div className="vs-home-dim mono vs-brain-path">{`${p.root.replace(/\/+$/, "")}/${p.dir}`}</div>
    </li>
  );
}

export function Brain() {
  const setSettings = useStore((s) => s.setSettings);
  const searchId = useId();
  const [snap, setSnap] = useState<BrainSnapshot | undefined>();
  const [err, setErr] = useState<string | undefined>();
  const [busy, setBusy] = useState(false);
  const [q, setQ] = useState("");
  const [result, setResult] = useState<{ q: string; hits: BrainSearchHit[]; total: number } | undefined>();
  const [track, setTrack] = useState<string>("all");

  useEffect(() => {
    api.getBrain().then(setSnap).catch((e: unknown) => setErr(e instanceof Error ? e.message : String(e)));
  }, []);

  async function rebuild(): Promise<void> {
    setBusy(true);
    setErr(undefined);
    try {
      await api.rebuildBrain();
      setSnap(await api.getBrain());
      if (result) setResult(await api.searchBrain(result.q));
    } catch (e) {
      setErr(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  }

  async function search(e: FormEvent): Promise<void> {
    e.preventDefault();
    if (q.trim().length < 2) {
      setResult(undefined);
      return;
    }
    try {
      setResult(await api.searchBrain(q.trim()));
    } catch (er) {
      setErr(er instanceof Error ? er.message : String(er));
    }
  }

  const byName = new Map(snap?.projects.map((p) => [p.id, p.name]) ?? []);
  const tracks = Object.entries(snap?.stats.tracks ?? {}).sort((a, b) => b[1] - a[1]);
  const shown = (snap?.projects ?? []).filter((p) => track === "all" || p.track === track);
  const groups = [...new Set(shown.map((p) => p.track))].map((t) => ({ track: t, projects: shown.filter((p) => p.track === t) }));

  return (
    <section aria-label="Vault Brain" data-testid="brain-view" className="vs-scroll vs-page">
      <header className="vs-page-head">
        <div>
          <h2>Vault Brain</h2>
          {snap && <p className="vs-home-dim">Built {new Intl.DateTimeFormat(undefined, { dateStyle: "medium", timeStyle: "short" }).format(snap.generatedAt)}{snap.truncated ? " · stopped at a size limit" : ""}</p>}
        </div>
        <span className="vs-topbar-spacer" />
        <button type="button" className="vs-btn-ghost vs-btn" data-testid="brain-rebuild" disabled={busy} onClick={() => void rebuild()}>
          {busy ? "Rebuilding…" : "Rebuild"}
        </button>
      </header>
      <SectionIntro view="brain" />
      {err && <div role="alert" className="vs-brief-warn">{err}</div>}

      {snap && snap.roots.length === 0 && (
        <div className="vs-card vs-home-card vs-home-empty" data-testid="brain-empty">
          <strong>No project folders yet.</strong>
          <p>Add one or more folders (inside your workspace roots) under Settings → Home → Vault Brain. Each sub-folder with a STATE.md, FEATURES.md, BACKLOG.md or journal/ becomes a project.</p>
          <button type="button" className="vs-btn" onClick={() => setSettings(true)}>Open Settings</button>
        </div>
      )}

      {snap && snap.roots.length > 0 && (
        <>
          <div className="vs-brain-stats" data-testid="brain-stats">
            <Stat label="Projects" value={snap.stats.projectCount} />
            {tracks.map(([t, n]) => (
              <Stat key={t} label={t} value={n} />
            ))}
            <Stat label="Active (7d)" value={snap.stats.activeLast7Days} accent />
            <Stat label="With state" value={snap.stats.withState} />
          </div>
          {snap.roots.some((r) => !r.ok) && (
            <ul className="vs-brief-banners">
              {snap.roots.filter((r) => !r.ok).map((r) => (
                <li key={r.root} className="vs-brief-warn">{r.root}: {r.error}</li>
              ))}
            </ul>
          )}

          <form className="vs-brain-search" role="search" onSubmit={(e) => void search(e)}>
            <label htmlFor={searchId} className="vs-field-label">Search every project's notes</label>
            <div className="vs-brain-search-row">
              <input id={searchId} className="vs-input" type="search" data-testid="brain-search-input" placeholder="e.g. pipeline" value={q} onChange={(e) => setQ(e.target.value)} />
              <button type="submit" className="vs-btn" data-testid="brain-search-go">Search</button>
            </div>
          </form>
          {result && (
            <section aria-label="Search results" className="vs-card vs-home-card" data-testid="brain-results">
              <p className="vs-home-dim" style={{ marginTop: 0 }}>
                {result.total} file{result.total === 1 ? "" : "s"} mention “{result.q}”
              </p>
              <ol className="vs-brain-hits">
                {result.hits.map((h) => (
                  <li key={h.path} data-testid="brain-hit">
                    <div className="vs-brain-hit-head">
                      <strong>{byName.get(h.project) ?? h.project}</strong>
                      <span className="mono vs-home-dim">{h.path}:{h.line}</span>
                      <span className="vs-chip">{h.count}×</span>
                    </div>
                    <div className="vs-brain-snippet">
                      <Highlighted text={h.snippet} q={result.q} />
                    </div>
                  </li>
                ))}
              </ol>
            </section>
          )}

          {snap.connections.length > 0 && (
            <section aria-label="Connections">
              <h3 className="vs-brief-col-head">Connections <span className="vs-home-dim mono">{snap.connections.length} shared</span></h3>
              <ul className="vs-brain-connections" data-testid="brain-connections">
                {snap.connections.map((c) => (
                  <li key={c.tag} className="vs-card vs-brain-connection">
                    <div className="vs-brain-project-head">
                      <span className="vs-chip vs-chip-kind">{c.kind}</span>
                      <strong>{c.label}</strong>
                      <span className="vs-topbar-spacer" />
                      <span className="vs-home-dim mono">{c.members.length}</span>
                    </div>
                    <div className="vs-brain-tags">
                      {c.members.map((m) => (
                        <span key={m} className="vs-chip">{byName.get(m) ?? m}</span>
                      ))}
                    </div>
                  </li>
                ))}
              </ul>
            </section>
          )}

          {tracks.length > 1 && (
            <div className="vs-seg" role="group" aria-label="Track" style={{ margin: "14px 0 4px" }}>
              {["all", ...tracks.map(([t]) => t)].map((t) => (
                <button key={t} type="button" aria-pressed={track === t} data-testid={`brain-track-${t}`} onClick={() => setTrack(t)}>
                  {t === "all" ? "All" : t}
                </button>
              ))}
            </div>
          )}
          {groups.map((g) => (
            <section key={g.track} aria-label={`${g.track} projects`}>
              <h3 className="vs-brief-col-head">{g.track} <span className="vs-home-dim mono">{g.projects.length}</span></h3>
              <ul className="vs-brain-projects">
                {g.projects.map((p) => (
                  <ProjectCard key={p.id} p={p} />
                ))}
              </ul>
            </section>
          ))}
          {snap.projects.length === 0 && <p className="vs-home-dim">No projects found under those folders yet.</p>}
          {snap.inventory === "invalid" && <p className="vs-brief-warn">brain/inventory.json in your data home could not be read; names and tags are not applied.</p>}
        </>
      )}
    </section>
  );
}
