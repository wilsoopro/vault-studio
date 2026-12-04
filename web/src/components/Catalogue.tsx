/**
 * web/src/components/Catalogue.tsx — the read-only skills/steering catalogue
 * (wave 7, #27), shown as a tab of the Lessons overlay.
 *
 * Each bundled entry is listed with its kind, title and description; "Read"
 * loads its text, which is shown as PLAIN TEXT in a <pre> (React escapes it;
 * it is never rendered as markdown or HTML, so no image, link or markup in
 * it can do anything). "Copy" puts the text on the clipboard through the
 * browser (copyText). Nothing here installs or writes anything: the server
 * has no route for that. An entry that failed its integrity check shows the
 * reason and cannot be read.
 */
import { useEffect, useState } from "react";
import type { CatalogEntry } from "@shared/types";
import { api } from "../api/client";
import { copyText } from "../lib/clipboard";

export function Catalogue() {
  const [entries, setEntries] = useState<CatalogEntry[] | undefined>();
  const [problems, setProblems] = useState<string[]>([]);
  const [err, setErr] = useState<string | undefined>();
  const [open, setOpen] = useState<{ id: string; text: string } | undefined>();
  const [copied, setCopied] = useState<string | undefined>();

  useEffect(() => {
    let live = true;
    api
      .listCatalog()
      .then((c) => {
        if (!live) return;
        setEntries(c.entries);
        setProblems(c.problems);
      })
      .catch((e: unknown) => live && setErr(e instanceof Error ? e.message : String(e)));
    return () => {
      live = false;
    };
  }, []);

  async function read(id: string): Promise<void> {
    if (open?.id === id) {
      setOpen(undefined);
      return;
    }
    setErr(undefined);
    try {
      const r = await api.catalogText(id);
      setOpen({ id, text: r.text });
    } catch (e) {
      setErr(e instanceof Error ? e.message : String(e));
    }
  }

  async function copy(id: string, text: string): Promise<void> {
    const ok = await copyText(text);
    setCopied(ok ? id : undefined);
    if (!ok) setErr("Copy failed: your browser refused clipboard access. Select the text and copy it by hand.");
  }

  const kinds: { kind: CatalogEntry["kind"]; title: string; blurb: string }[] = [
    { kind: "steering", title: "Steering guides", blurb: "Working-discipline rules an agent follows on every task." },
    { kind: "skill", title: "Skills", blurb: "Step-by-step procedures an agent uses when the task calls for them." },
  ];

  return (
    <section data-testid="catalogue-section">
      <p style={{ fontSize: 13, color: "var(--text-dim)", margin: "0 0 10px" }}>
        A small, generic catalogue that ships with Vault Studio. It is read-only: read an entry, copy it, and paste it into your own agent's steering or skills
        folder if you want it. Nothing is installed from here.
      </p>
      {err && (
        <div role="alert" style={{ color: "var(--danger)", fontSize: 13, marginBottom: 8 }}>
          {err}
        </div>
      )}
      {problems.length > 0 && (
        <ul data-testid="catalogue-problems" style={{ fontSize: 12, color: "var(--danger)", margin: "0 0 8px" }}>
          {problems.map((p) => (
            <li key={p}>{p}</li>
          ))}
        </ul>
      )}
      {!entries ? (
        <div style={{ color: "var(--text-faint)", fontSize: 13 }}>Loading…</div>
      ) : (
        kinds.map((k) => {
          const list = entries.filter((e) => e.kind === k.kind);
          if (list.length === 0) return null;
          return (
            <div key={k.kind} style={{ marginBottom: 12 }}>
              <h3 style={{ fontSize: 14, margin: "0 0 2px" }}>{k.title}</h3>
              <p style={{ fontSize: 12, color: "var(--text-faint)", margin: "0 0 6px" }}>{k.blurb}</p>
              <ul className="vs-cat-list">
                {list.map((e) => (
                  <li key={e.id} className="vs-card vs-cat-row" data-testid={`catalogue-${e.id}`} data-verified={e.verified}>
                    <div style={{ flex: "1 1 260px", minWidth: 0 }}>
                      <strong>{e.title}</strong> <span className="vs-chip">{e.kind}</span>
                      <p>{e.description}</p>
                      {!e.verified && (
                        <p role="note" style={{ color: "var(--danger)" }}>
                          Not available: {e.problem ?? "it failed its integrity check"}.
                        </p>
                      )}
                    </div>
                    <div style={{ display: "flex", gap: 6 }}>
                      <button type="button" className="vs-btn-ghost vs-btn" data-testid={`catalogue-read-${e.id}`} disabled={!e.verified} aria-expanded={open?.id === e.id} onClick={() => void read(e.id)}>
                        {open?.id === e.id ? "Hide" : "Read"}
                      </button>
                      {open?.id === e.id && (
                        <button type="button" className="vs-btn-ghost vs-btn" data-testid={`catalogue-copy-${e.id}`} onClick={() => void copy(e.id, open.text)}>
                          {copied === e.id ? "Copied" : "Copy"}
                        </button>
                      )}
                    </div>
                    {open?.id === e.id && (
                      <pre className="vs-cat-text mono" data-testid={`catalogue-text-${e.id}`} style={{ flexBasis: "100%" }}>
                        {open.text}
                      </pre>
                    )}
                  </li>
                ))}
              </ul>
            </div>
          );
        })
      )}
    </section>
  );
}
