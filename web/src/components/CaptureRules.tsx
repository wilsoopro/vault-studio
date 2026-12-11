/**
 * web/src/components/CaptureRules.tsx — the "What gets recorded" card on the
 * CI Engine page. Plain-language controls for which sites and desktop apps the
 * recorder may record. Edits are a draft until Save; Save goes through
 * saveCapture, then offers to delete what was already stored for anything
 * newly blocked (the server counts exactly and does the deleting).
 */
import { useCallback, useEffect, useState } from "react";
import { CaptureConfigSchema } from "@shared/types";
import { api, type CaptureRulesInfo, type CaptureRulesFields } from "../api/client";

type Draft = Required<CaptureRulesFields>;

const FIELDS: (keyof Draft)[] = ["siteMode", "allowHosts", "denyHosts", "denyCategories", "desktopApps", "appDetail", "skipAppKinds", "denyApps", "detailHosts"];

function errMsg(e: unknown): string {
  return e instanceof Error ? e.message : String(e);
}

function toDraft(r: CaptureRulesInfo): Draft {
  return {
    siteMode: r.siteMode,
    allowHosts: [...r.allowHosts],
    denyHosts: [...r.denyHosts],
    denyCategories: [...r.denyCategories],
    desktopApps: r.desktopApps,
    appDetail: r.appDetail,
    skipAppKinds: [...r.skipAppKinds],
    denyApps: [...r.denyApps],
    detailHosts: [...(r.detailHosts ?? [])],
  };
}

function same(a: Draft, b: Draft): boolean {
  return JSON.stringify(FIELDS.map((f) => a[f])) === JSON.stringify(FIELDS.map((f) => b[f]));
}

/** A typed site: strip scheme, path and case so "https://Example.com/x" becomes "example.com". */
function cleanHost(v: string): string {
  return v.trim().toLowerCase().replace(/^[a-z][a-z0-9+.-]*:\/\//, "").replace(/[/?#].*$/, "");
}

/** The server's own list rules (shared schema), applied to the list as it would become. */
function checkList(field: "denyHosts" | "allowHosts" | "denyApps" | "detailHosts", next: string[]): string | undefined {
  const r = CaptureConfigSchema.shape[field].safeParse(next);
  return r.success ? undefined : (r.error.issues[0]?.message ?? "not allowed");
}

/** True when `next` refuses something `prev` allowed, so stored events may now be deletable. */
export function newlyBlocked(prev: Draft, next: Draft): boolean {
  const added = (a: string[], b: string[]): boolean => b.some((x) => !a.includes(x));
  return (
    added(prev.denyHosts, next.denyHosts) ||
    added(prev.denyCategories, next.denyCategories) ||
    added(prev.denyApps, next.denyApps) ||
    added(prev.skipAppKinds, next.skipAppKinds) ||
    (prev.desktopApps && !next.desktopApps) ||
    (prev.siteMode === "all" && next.siteMode === "only") ||
    (next.siteMode === "only" && prev.allowHosts.some((x) => !next.allowHosts.includes(x)))
  );
}

function ChipEditor({ id, label, placeholder, values, onChange, clean, check }: { id: string; label: string; placeholder: string; values: string[]; onChange: (v: string[]) => void; clean: (v: string) => string; check: (next: string[]) => string | undefined }) {
  const [text, setText] = useState("");
  const [problem, setProblem] = useState<string | undefined>();
  function add(): void {
    const v = clean(text);
    if (!v) return;
    const bad = values.includes(v) ? undefined : check([...values, v]);
    if (bad) {
      setProblem(`"${v}": ${bad}`);
      return;
    }
    setProblem(undefined);
    if (!values.includes(v)) onChange([...values, v]);
    setText("");
  }
  return (
    <div className="vs-cr-editor" data-testid={`rules-${id}`}>
      <label className="vs-cr-label" htmlFor={`rules-${id}-input`}>{label}</label>
      <ul className="vs-cr-chips" aria-label={label}>
        {values.length === 0 && <li className="vs-home-dim">None yet.</li>}
        {values.map((v) => (
          <li key={v} className="vs-chip" data-testid={`rules-${id}-chip`}>
            <span className="mono">{v}</span>
            <button type="button" className="vs-cr-x" aria-label={`Remove ${v}`} onClick={() => onChange(values.filter((x) => x !== v))}>×</button>
          </li>
        ))}
      </ul>
      <div className="vs-cr-add">
        <input
          id={`rules-${id}-input`}
          className="vs-input"
          data-testid={`rules-${id}-input`}
          value={text}
          placeholder={placeholder}
          aria-invalid={problem ? true : undefined}
          onChange={(e) => { setText(e.target.value); setProblem(undefined); }}
          onKeyDown={(e) => { if (e.key === "Enter") { e.preventDefault(); add(); } }}
        />
        <button type="button" className="vs-btn-ghost vs-btn" data-testid={`rules-${id}-add`} onClick={add}>Add</button>
      </div>
      {problem && <p role="alert" className="vs-cie-err" data-testid={`rules-${id}-error`}>{problem}</p>}
    </div>
  );
}

export function CaptureRules({ onChanged }: { onChanged?: (msg?: string) => void }) {
  const [info, setInfo] = useState<CaptureRulesInfo | undefined>();
  const [draft, setDraft] = useState<Draft | undefined>();
  const [saved, setSaved] = useState<Draft | undefined>();
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | undefined>();
  const [note, setNote] = useState<string | undefined>();

  const load = useCallback(async (): Promise<CaptureRulesInfo | undefined> => {
    try {
      const r = await api.captureRules();
      setInfo(r);
      const d = toDraft(r);
      setDraft(d);
      setSaved(d);
      return r;
    } catch (e) {
      setErr(errMsg(e));
      return undefined;
    }
  }, []);
  useEffect(() => {
    void load();
  }, [load]);

  if (!info || !draft || !saved) {
    return (
      <section aria-label="What gets recorded" className="vs-card vs-home-card vs-cr" data-testid="capture-rules">
        <h3>What gets recorded</h3>
        {err ? <p role="alert" className="vs-cie-err">{err}</p> : <p className="vs-home-dim">Loading…</p>}
      </section>
    );
  }

  const d: Draft = draft;
  const set = <K extends keyof Draft>(k: K, v: Draft[K]): void => setDraft({ ...d, [k]: v });
  const toggle = (k: "denyCategories" | "skipAppKinds", id: string, on: boolean): void =>
    set(k, on ? [...d[k], id] : d[k].filter((x) => x !== id));
  const dirty = !same(d, saved);
  const isApp = (tool: string): boolean => tool.startsWith("app:");
  const blocked = (tool: string): boolean => {
    if (isApp(tool)) {
      const name = tool.slice(4);
      return d.denyApps.includes(name) || d.skipAppKinds.includes(name);
    }
    return d.denyHosts.some((h) => tool.includes(h));
  };
  function stop(tool: string): void {
    if (isApp(tool)) {
      const name = tool.slice(4);
      if (info!.appKinds.includes(name)) set("skipAppKinds", [...d.skipAppKinds, name]);
      else set("denyApps", [...d.denyApps, name]);
    } else set("denyHosts", [...d.denyHosts, tool]);
  }

  async function save(): Promise<void> {
    if (!draft) return;
    setBusy(true);
    setErr(undefined);
    setNote(undefined);
    try {
      await api.saveCapture(draft);
      const r = await load();
      let msg = "Saved. The recorder follows these rules from now on.";
      const n = r?.refusedEvents ?? 0;
      if (newlyBlocked(saved!, draft) && n > 0 && window.confirm(`Also delete what was already recorded for these (${n} event${n === 1 ? "" : "s"})? This cannot be undone.`)) {
        const out = await api.applyCaptureRules();
        msg = `Saved. Deleted ${out.removed} event${out.removed === 1 ? "" : "s"} already recorded.`;
        await load();
      }
      setNote(msg);
      onChanged?.(msg);
    } catch (e) {
      setErr(errMsg(e));
    } finally {
      setBusy(false);
    }
  }

  const only = draft.siteMode === "only";
  return (
    <section aria-label="What gets recorded" className="vs-card vs-home-card vs-cr" data-testid="capture-rules" data-dirty={dirty}>
      <h3>What gets recorded</h3>

      <fieldset className="vs-cr-group">
        <legend>Websites</legend>
        <label className="vs-cie-check">
          <input type="radio" name="rules-sitemode" data-testid="rules-mode-all" checked={!only} onChange={() => set("siteMode", "all")} /> Record every site except the ones I block
        </label>
        <label className="vs-cie-check">
          <input type="radio" name="rules-sitemode" data-testid="rules-mode-only" checked={only} onChange={() => set("siteMode", "only")} /> Record only the sites I list
        </label>
        {only ? (
          <ChipEditor id="allow" label="Only record these sites" placeholder="example.com" values={draft.allowHosts} onChange={(v) => set("allowHosts", v)} clean={cleanHost} check={(n) => checkList("allowHosts", n)} />
        ) : null}
        <ChipEditor id="deny" label="Never record these sites" placeholder="example.com" values={draft.denyHosts} onChange={(v) => set("denyHosts", v)} clean={cleanHost} check={(n) => checkList("denyHosts", n)} />
      </fieldset>

      <fieldset className="vs-cr-group" data-testid="rules-detail">
        <legend>Keep page names</legend>
        <p className="vs-home-dim">
          Normally every site on one company domain is stored under that domain (tools.example.com becomes example.com) and page words become {"{slug}"}, so two tools on one domain look the same. For the sites you list, the full site name and the words in its addresses are kept (/reports/weekly-summary), so a suggestion can say which tool and page it is about. Ids, numbers, emails and names after /user/ or /people/ are still removed.
        </p>
        <p className="vs-home-dim">
          <span className="mono">example.com</span> covers it and its subdomains; <span className="mono">.example.com</span> covers only its subdomains (use that when the bare domain is a shop or a personal site).
        </p>
        <ChipEditor id="detail" label="Keep page names for these sites" placeholder=".example.com" values={draft.detailHosts} onChange={(v) => set("detailHosts", v)} clean={cleanHost} check={(n) => checkList("detailHosts", n)} />
      </fieldset>

      <div className="vs-cr-group" data-testid="rules-builtin">
        <strong>Always skipped</strong>
        <p className="vs-home-dim">Banking, payments, password managers, sign-in pages, government and health sites are never recorded, and this cannot be turned off.</p>
        <ul className="vs-cr-chips" aria-label="Always skipped sites">
          {info.builtInDenyHosts.map((h) => (
            <li key={h} className="vs-chip"><span className="mono">{h}</span></li>
          ))}
        </ul>
      </div>

      <fieldset className="vs-cr-group" data-testid="rules-categories">
        <legend>Quick blocks</legend>
        {info.categories.map((c) => (
          <label key={c.id} className="vs-cie-check vs-cr-cat">
            <input type="checkbox" data-testid={`rules-cat-${c.id}`} checked={draft.denyCategories.includes(c.id)} onChange={(e) => toggle("denyCategories", c.id, e.target.checked)} />
            <span>{c.label} <span className="vs-home-dim mono">{c.hosts.join(", ")}</span></span>
          </label>
        ))}
      </fieldset>

      <fieldset className="vs-cr-group" data-testid="rules-apps">
        <legend>Desktop apps</legend>
        <label className="vs-cie-check">
          <input type="checkbox" data-testid="rules-desktop-apps" checked={draft.desktopApps} onChange={(e) => set("desktopApps", e.target.checked)} /> Record which desktop apps I use
        </label>
        {draft.desktopApps && (
          <>
            <label className="vs-cie-check">
              <input type="radio" name="rules-appdetail" data-testid="rules-detail-kind" checked={draft.appDetail === "kind"} onChange={() => set("appDetail", "kind")} /> App type only (spreadsheet, mail, other)
            </label>
            <label className="vs-cie-check">
              <input type="radio" name="rules-appdetail" data-testid="rules-detail-program" checked={draft.appDetail === "program"} onChange={() => set("appDetail", "program")} /> Program names too (for example sap); never window titles or file names
            </label>
            <div className="vs-cr-editor">
              <span className="vs-cr-label">Skip these kinds of app</span>
              <div className="vs-cr-kinds">
                {info.appKinds.map((k) => (
                  <label key={k} className="vs-cie-check">
                    <input type="checkbox" data-testid={`rules-kind-${k}`} checked={draft.skipAppKinds.includes(k)} onChange={(e) => toggle("skipAppKinds", k, e.target.checked)} /> {k}
                  </label>
                ))}
              </div>
            </div>
            <ChipEditor id="denyapps" label="Never record these programs" placeholder="sap" values={draft.denyApps} onChange={(v) => set("denyApps", v)} clean={(v) => v.trim().toLowerCase()} check={(n) => checkList("denyApps", n)} />
          </>
        )}
      </fieldset>

      <div className="vs-cr-group" data-testid="rules-seen">
        <strong>Seen so far</strong>
        {info.seen.length === 0 ? (
          <p className="vs-home-dim">Nothing recorded yet.</p>
        ) : (
          <ul className="vs-cr-seen">
            {info.seen.map((s) => (
              <li key={s.tool} data-testid="rules-seen-item" data-tool={s.tool}>
                <span className="mono vs-cr-seen-name">{s.tool}</span>
                <span className="vs-home-dim">{s.count} event{s.count === 1 ? "" : "s"}</span>
                <button type="button" className="vs-btn-ghost vs-btn" data-testid="rules-seen-stop" disabled={blocked(s.tool)} aria-label={`Stop recording ${s.tool}`} onClick={() => stop(s.tool)}>
                  {blocked(s.tool) ? "Will stop" : "Stop recording"}
                </button>
              </li>
            ))}
          </ul>
        )}
      </div>

      {err && <p role="alert" className="vs-cie-err" data-testid="rules-error">{err}</p>}
      {note && <p role="status" className="vs-cie-roi" data-testid="rules-note">{note}</p>}
      <div className="vs-cie-actions">
        <button type="button" className="vs-btn" data-testid="rules-save" disabled={busy || !dirty} onClick={() => void save()}>Save</button>
        <button type="button" className="vs-btn-ghost vs-btn" data-testid="rules-reset" disabled={busy || !dirty} onClick={() => setDraft(saved)}>Undo changes</button>
      </div>
      <p className="vs-home-dim">The recorder never takes screenshots, reads the screen, window titles, file names or what you type.</p>
    </section>
  );
}
