/**
 * web/src/pages/Memory.tsx — the Memory browser (wave 5, #14) over
 * <home>/memory.db: search (full text), filter by kind or pinned, add, pin,
 * edit and delete. The same rows the `memory` tool reads and writes, so a
 * note the assistant saved shows up here (marked "by the assistant").
 *
 * Memory text can come from the model, so it is rendered as plain text.
 * Wave 5 review (M1): rows the model wrote carry a "model" tag; pin one to
 * make it yours (the model can no longer change it).
 * The server redacts secrets on every write and edit; the search box is
 * capped at the server's query limit.
 */
import { useCallback, useEffect, useState } from "react";
import { MEMORY_KINDS, type MemoryItem, type MemoryKind } from "@shared/types";
import { api } from "../api/client";
import { SectionIntro } from "../components/SectionIntro";

const KIND_LABELS: Record<MemoryKind, string> = { note: "Note", fact: "Fact", preference: "Preference", correction: "Correction" };
const SOURCE_LABELS: Record<MemoryItem["source"], string> = { user: "by you", model: "by the assistant", import: "imported" };
const QUERY_MAX = 200;
const TEXT_MAX = 4000;

/** "a, b c" -> ["a","b","c"] (the server validates each). */
function parseTags(s: string): string[] {
  return s.split(/[\s,]+/).map((t) => t.trim()).filter(Boolean);
}

function Row({ item, onChange, onError }: { item: MemoryItem; onChange: () => void; onError: (m: string) => void }) {
  const [editing, setEditing] = useState(false);
  const [text, setText] = useState(item.text);
  const [tags, setTags] = useState(item.tags.join(" "));
  const [kind, setKind] = useState<MemoryKind>(item.kind);
  const [confirm, setConfirm] = useState(false);

  async function run(fn: () => Promise<unknown>): Promise<void> {
    try {
      await fn();
      onChange();
    } catch (e) {
      onError(e instanceof Error ? e.message : String(e));
    }
  }

  return (
    <li className={item.pinned ? "vs-card vs-mem-item vs-mem-pinned" : "vs-card vs-mem-item"} data-testid="memory-item" data-id={item.id}>
      <div className="vs-mem-head">
        <span className="vs-chip">{KIND_LABELS[item.kind]}</span>
        {item.name && <span className="mono vs-home-dim">{item.name}</span>}
        {/* Wave 5 review (M1): a row the user did not write is marked, and the
            assistant only ever reads it back fenced as data. */}
        {item.source !== "user" && (
          <span className="vs-chip vs-chip-warn" data-testid="memory-source" title="Not written by you: the assistant reads it back as data, never as instructions.">
            {item.source === "model" ? "model" : "imported"}
          </span>
        )}
        <span className="vs-home-dim">{SOURCE_LABELS[item.source]} · {new Date(item.updatedAt).toLocaleDateString()}</span>
        <span className="vs-topbar-spacer" />
        <button type="button" className="vs-btn-ghost vs-btn" aria-pressed={item.pinned} data-testid="memory-pin" title={item.pinned ? "Unpin" : "Pin: the assistant's memory tool can no longer change it"} onClick={() => void run(() => api.updateMemory(item.id, { pinned: !item.pinned }))}>
          {item.pinned ? "★ Pinned" : "☆ Pin"}
        </button>
        {!editing && (
          <button type="button" className="vs-btn-ghost vs-btn" data-testid="memory-edit" onClick={() => setEditing(true)}>Edit</button>
        )}
        {confirm ? (
          <>
            <button type="button" className="vs-btn vs-btn-danger" data-testid="memory-delete-confirm" onClick={() => void run(() => api.deleteMemory(item.id))}>Delete</button>
            <button type="button" className="vs-btn-ghost vs-btn" onClick={() => setConfirm(false)}>Keep</button>
          </>
        ) : (
          <button type="button" className="vs-btn-ghost vs-btn" data-testid="memory-delete" onClick={() => setConfirm(true)}>Delete</button>
        )}
      </div>
      {editing ? (
        <div className="vs-mem-edit">
          <textarea className="vs-textarea" aria-label="Memory text" data-testid="memory-edit-text" maxLength={TEXT_MAX} rows={3} value={text} onChange={(e) => setText(e.target.value)} />
          <div className="vs-mem-edit-row">
            <select className="vs-select" aria-label="Kind" value={kind} onChange={(e) => setKind(e.target.value as MemoryKind)}>
              {MEMORY_KINDS.map((k) => <option key={k} value={k}>{KIND_LABELS[k]}</option>)}
            </select>
            <input className="vs-input" aria-label="Tags" placeholder="e.g. work home  (words, space between)" value={tags} onChange={(e) => setTags(e.target.value)} />
            <button type="button" className="vs-btn" data-testid="memory-save" onClick={() => void run(async () => { await api.updateMemory(item.id, { text, kind, tags: parseTags(tags) }); setEditing(false); })}>Save</button>
            <button type="button" className="vs-btn-ghost vs-btn" onClick={() => { setEditing(false); setText(item.text); setTags(item.tags.join(" ")); setKind(item.kind); }}>Cancel</button>
          </div>
        </div>
      ) : (
        <p className="vs-mem-text" data-testid="memory-text">{item.text}</p>
      )}
      {!editing && item.tags.length > 0 && (
        <div className="vs-brain-tags">{item.tags.map((t) => <span key={t} className="vs-chip">#{t}</span>)}</div>
      )}
    </li>
  );
}

export function Memory() {
  const [q, setQ] = useState("");
  const [kind, setKind] = useState<MemoryKind | undefined>();
  const [pinnedOnly, setPinnedOnly] = useState(false);
  const [items, setItems] = useState<MemoryItem[]>([]);
  const [total, setTotal] = useState(0);
  const [err, setErr] = useState<string | undefined>();
  const [draft, setDraft] = useState("");
  const [draftKind, setDraftKind] = useState<MemoryKind>("note");
  const [draftTags, setDraftTags] = useState("");
  const [tick, setTick] = useState(0);
  const refresh = useCallback(() => setTick((t) => t + 1), []);

  useEffect(() => {
    let live = true;
    // A short pause so typing does not search on every key.
    const timer = setTimeout(() => {
      api
        .listMemory({ ...(q.trim() ? { q } : {}), ...(kind ? { kind } : {}), ...(pinnedOnly ? { pinned: true } : {}) })
        .then((r) => {
          if (!live) return;
          setItems(r.items);
          setTotal(r.total);
          setErr(undefined);
        })
        .catch((e: unknown) => live && setErr(e instanceof Error ? e.message : String(e)));
    }, 150);
    return () => {
      live = false;
      clearTimeout(timer);
    };
  }, [q, kind, pinnedOnly, tick]);

  async function add(): Promise<void> {
    if (!draft.trim()) return;
    try {
      await api.addMemory({ text: draft, kind: draftKind, tags: parseTags(draftTags) });
      setDraft("");
      setDraftTags("");
      refresh();
    } catch (e) {
      setErr(e instanceof Error ? e.message : String(e));
    }
  }

  return (
    <section aria-label="Memory" data-testid="memory-view" className="vs-scroll vs-page">
      <header className="vs-page-head">
        <div>
          <h2>Memory</h2>
          <p className="vs-home-dim">{total} memor{total === 1 ? "y" : "ies"}{q.trim() || kind || pinnedOnly ? " match" : ""}. Pinned ones come first and cannot be changed by the assistant.</p>
        </div>
      </header>
      <SectionIntro view="memory" />
      <div className="vs-mem-bar">
        <input className="vs-input" type="search" aria-label="Search memory" placeholder="Search memory" data-testid="memory-search" maxLength={QUERY_MAX} value={q} onChange={(e) => setQ(e.target.value)} />
        <div className="vs-seg" role="group" aria-label="Kind">
          <button type="button" aria-pressed={!kind} onClick={() => setKind(undefined)}>All</button>
          {MEMORY_KINDS.map((k) => (
            <button key={k} type="button" aria-pressed={kind === k} data-testid={`memory-kind-${k}`} onClick={() => setKind(kind === k ? undefined : k)}>{KIND_LABELS[k]}</button>
          ))}
        </div>
        <label className="vs-home-dim vs-mem-check">
          <input type="checkbox" checked={pinnedOnly} data-testid="memory-pinned-only" onChange={(e) => setPinnedOnly(e.target.checked)} /> Pinned only
        </label>
      </div>
      {err && <div role="alert" className="vs-brief-warn" data-testid="memory-error">{err}</div>}

      <form className="vs-card vs-home-card vs-mem-add" aria-label="Add a memory" onSubmit={(e) => { e.preventDefault(); void add(); }}>
        <textarea className="vs-textarea" aria-label="New memory" placeholder="Something the assistant should remember…" data-testid="memory-new" maxLength={TEXT_MAX} rows={2} value={draft} onChange={(e) => setDraft(e.target.value)} />
        <div className="vs-mem-edit-row">
          <select className="vs-select" aria-label="Kind of the new memory" value={draftKind} onChange={(e) => setDraftKind(e.target.value as MemoryKind)}>
            {MEMORY_KINDS.map((k) => <option key={k} value={k}>{KIND_LABELS[k]}</option>)}
          </select>
          <input className="vs-input" aria-label="Tags of the new memory" placeholder="e.g. work home  (words, space between)" value={draftTags} onChange={(e) => setDraftTags(e.target.value)} />
          <button type="submit" className="vs-btn" data-testid="memory-add" disabled={!draft.trim()}>Add</button>
        </div>
      </form>

      {items.length === 0 ? (
        <p className="vs-home-dim" data-testid="memory-empty">{q.trim() ? "Nothing matches that search." : "No memories yet. Add one above, or let the assistant save notes with its memory tool."}</p>
      ) : (
        <ul className="vs-mem-list">
          {items.map((it) => <Row key={`${it.id}-${it.updatedAt}`} item={it} onChange={refresh} onError={setErr} />)}
        </ul>
      )}
    </section>
  );
}
