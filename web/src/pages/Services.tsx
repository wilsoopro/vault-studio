/**
 * web/src/pages/Services.tsx — Services (wave 6, #19): the local companion
 * apps listed in <home>/services.json, each with an online dot (a 127.0.0.1
 * port probe on the server), an Open link, and Start / Stop / log for those
 * with a launcher.
 *
 * The Open link is the URL the SERVER built (always http(s)://127.0.0.1:…),
 * opened with rel=noopener. Start shows the exact argv it will run before a
 * confirm-flagged entry is started; the server re-checks everything (argv
 * only, denylist, argv rule, cwd) on every Start. Log output is plain text.
 *
 * S3: Add / Edit / Remove replace hand-editing services.json. The form sends
 * the launcher as an argv array (one argument per line, never split on
 * spaces); the server checks the entry exactly as Start would before it
 * writes the file, and says why when it refuses. Remove asks first.
 *
 * Edition 3 (package C): the old Overview tile grammar — status dot, name,
 * `:port` chip, description, Start / Stop / Restart / Open (Open only while
 * the port answers) — grouped Running / Available / Not available here. An
 * entry whose `platforms` exclude this host (the server's hostPlatform) shows
 * a "Windows only" badge and "Windows only — open the Vault on your Windows
 * laptop." instead of a Start button, so it never errors.
 */
import { useCallback, useEffect, useId, useRef, useState, type FormEvent, type ReactNode } from "react";
import type { ServiceView } from "@shared/types";
import { api } from "../api/client";
import { SectionIntro } from "../components/SectionIntro";
import { ConfirmDialog } from "../components/ops";
import { serviceState, type ServiceState } from "../lib/wave6";
import { serviceEntryFromForm, serviceFormFromEntry, type ServiceForm } from "../lib/editors";
import { groupServices, onlyLabel, onlyNote, osLabel, serviceGroup, SERVICE_GROUP_LABEL } from "../lib/services-view";

const STATE_LABEL: Record<ServiceState, string> = { online: "Online", offline: "Offline", starting: "Starting…", blocked: "Not on this OS", invalid: "Invalid entry" };
const STATE_CHIP: Record<ServiceState, string> = { online: "vs-chip vs-chip-ok", offline: "vs-chip", starting: "vs-chip vs-chip-warn", blocked: "vs-chip", invalid: "vs-chip vs-chip-danger" };
const POLL_MS = 15_000;

function Tile({ s, onChange, onEdit, onRemove }: { s: ServiceView; onChange: () => void; onEdit: () => void; onRemove: () => void }) {
  const [busy, setBusy] = useState(false);
  const [confirming, setConfirming] = useState(false);
  const [restartConfirming, setRestartConfirming] = useState(false);
  const [msg, setMsg] = useState<string | undefined>();
  const [log, setLog] = useState<string | undefined>();
  const state = serviceState(s);

  async function start(confirm: boolean): Promise<void> {
    setBusy(true);
    setMsg(undefined);
    try {
      const r = await api.startService(s.id, confirm);
      setConfirming(false);
      // Wait (bounded) for the port to come up, refreshing the list as it does.
      const until = Date.now() + r.startTimeoutSec * 1000;
      for (;;) {
        await new Promise((res) => setTimeout(res, 1000));
        const list = await api.listServices();
        const now = list.services.find((x) => x.id === s.id);
        onChange();
        if (now?.online) break;
        if (Date.now() > until || (now && !now.running)) {
          setMsg(now && !now.running ? `It stopped (exit ${now.exitCode ?? "by a signal"}). See the log.` : `Not up after ${r.startTimeoutSec} s. See the log.`);
          break;
        }
      }
    } catch (e) {
      setMsg(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  }

  async function stop(): Promise<void> {
    setBusy(true);
    try {
      await api.stopService(s.id);
      setTimeout(onChange, 800);
    } catch (e) {
      setMsg(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  }

  /** Edition 3: Restart = Stop, wait (bounded) until the launch has ended, then Start. */
  async function restart(): Promise<void> {
    setBusy(true);
    setMsg(undefined);
    try {
      await api.stopService(s.id);
      const until = Date.now() + 10_000;
      for (;;) {
        await new Promise((res) => setTimeout(res, 500));
        const now = (await api.listServices()).services.find((x) => x.id === s.id);
        if (!now?.running && !now?.online) break;
        if (Date.now() > until) {
          setMsg("It did not stop within 10 s, so it was not started again.");
          onChange();
          setBusy(false);
          return;
        }
      }
    } catch (e) {
      setMsg(e instanceof Error ? e.message : String(e));
      setBusy(false);
      return;
    }
    // start() re-checks everything on the server and clears busy itself.
    await start(true);
  }

  async function toggleLog(): Promise<void> {
    if (log !== undefined) {
      setLog(undefined);
      return;
    }
    try {
      const r = await api.serviceLog(s.id);
      setLog(r.output || "(no output from a launch here yet)");
    } catch (e) {
      setLog(e instanceof Error ? e.message : String(e));
    }
  }

  // Edition 3: the old Overview tile grammar — dot, name, :port chip, description,
  // Start / Stop / Restart / Open, and the "Windows only" badge + sentence.
  const elsewhere = state === "blocked";
  return (
    <li className="vs-card vs-svc-tile" data-testid="service-tile" data-id={s.id} data-state={state} data-group={serviceGroup(s)}>
      <div className="vs-svc-head">
        <span className={`vs-svc-dot vs-svc-dot-${state}`} aria-hidden="true" />
        <h3>{s.label}</h3>
        {s.port > 0 && <span className="vs-chip mono vs-svc-port" data-testid="service-port" title={`Probed on 127.0.0.1:${s.port}`}>:{s.port}</span>}
        {elsewhere ? (
          <span className="vs-chip vs-chip-warn" data-testid="service-only">{onlyLabel(s.platforms)}</span>
        ) : (
          <span className={STATE_CHIP[state]} data-testid="service-state">{STATE_LABEL[state]}</span>
        )}
      </div>
      {s.description && <p className="vs-home-dim vs-svc-meta">{s.description}</p>}
      {elsewhere && <p className="vs-svc-only-note" data-testid="service-only-note">{onlyNote(s.platforms)}</p>}
      {elsewhere && s.portAnsweredElsewhere && (
        <p className="vs-home-dim vs-svc-meta" data-testid="service-port-taken">A different program answers on :{s.port} here.</p>
      )}
      {s.problem && <p className="vs-health-err" role="alert">{s.problem}</p>}
      {s.launchable && <p className="vs-svc-argv mono" title="What Start runs (no shell)">{s.argv.join(" ")}</p>}
      <div className="vs-svc-actions">
        {s.launchable && !s.online && !s.running && !s.platformBlocked && !s.problem && (
          s.confirm && !confirming ? (
            <button type="button" className="vs-btn" disabled={busy} data-testid="service-start" onClick={() => setConfirming(true)}>Start</button>
          ) : confirming ? (
            <>
              <button type="button" className="vs-btn" disabled={busy} data-testid="service-start-confirm" onClick={() => void start(true)}>Start it</button>
              <button type="button" className="vs-btn-ghost vs-btn" onClick={() => setConfirming(false)}>Cancel</button>
            </>
          ) : (
            <button type="button" className="vs-btn" disabled={busy} data-testid="service-start" onClick={() => void start(false)}>{busy ? "Starting…" : "Start"}</button>
          )
        )}
        {s.running && (
          <button type="button" className="vs-btn-ghost vs-btn" disabled={busy} data-testid="service-stop" onClick={() => void stop()}>Stop</button>
        )}
        {/* Edition 3: Restart, for a launch started here (a confirm-flagged entry asks first). */}
        {s.running && !s.platformBlocked && !s.problem && (
          s.confirm && !restartConfirming ? (
            <button type="button" className="vs-btn-ghost vs-btn" disabled={busy} data-testid="service-restart" onClick={() => setRestartConfirming(true)}>Restart</button>
          ) : restartConfirming ? (
            <>
              <button type="button" className="vs-btn" disabled={busy} data-testid="service-restart-confirm" onClick={() => { setRestartConfirming(false); void restart(); }}>Restart it</button>
              <button type="button" className="vs-btn-ghost vs-btn" onClick={() => setRestartConfirming(false)}>Cancel</button>
            </>
          ) : (
            <button type="button" className="vs-btn-ghost vs-btn" disabled={busy} data-testid="service-restart" onClick={() => void restart()}>Restart</button>
          )
        )}
        {/* Edition 3: Open only while it answers on its port. */}
        {s.url && s.online && !s.problem && (
          <a className="vs-btn-ghost vs-btn" href={s.url} target="_blank" rel="noopener noreferrer" data-testid="service-open">Open</a>
        )}
        {s.launchable && (
          <button type="button" className="vs-btn-ghost vs-btn" data-testid="service-log" aria-expanded={log !== undefined} onClick={() => void toggleLog()}>
            {log !== undefined ? "Hide log" : "Log"}
          </button>
        )}
        {/* S3: edit / remove the entry (an invalid one can only be removed). */}
        {!s.problem && (
          <button type="button" className="vs-btn-ghost vs-btn" data-testid="service-edit" onClick={onEdit}>Edit</button>
        )}
        {s.id && !s.running && (
          <button type="button" className="vs-btn-ghost vs-btn" data-testid="service-remove" onClick={onRemove}>Remove</button>
        )}
      </div>
      {msg && <p className="vs-home-dim" role="status">{msg}</p>}
      {log !== undefined && <pre className="vs-svc-log" data-testid="service-log-text">{log}</pre>}
    </li>
  );
}

/** S3: the Add / Edit form. Edit loads the entry as saved (argv redacted; an argument left as shown keeps its value). */
function ServiceEditor({ editId, onSaved, onCancel }: { editId?: string; onSaved: (text: string) => void; onCancel: () => void }) {
  const ids = { id: useId(), label: useId(), port: useId(), scheme: useId(), path: useId(), desc: useId(), argv: useId(), cwd: useId(), wait: useId(), confirm: useId() };
  const [form, setForm] = useState<ServiceForm | undefined>(editId ? undefined : serviceFormFromEntry());
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | undefined>();
  useEffect(() => {
    if (!editId) return;
    api.getServiceEntry(editId).then((e) => setForm(serviceFormFromEntry(e))).catch((e: unknown) => setErr(e instanceof Error ? e.message : String(e)));
  }, [editId]);
  const set = <K extends keyof ServiceForm>(k: K, v: ServiceForm[K]) => setForm((f) => (f ? { ...f, [k]: v } : f));

  async function submit(e: FormEvent) {
    e.preventDefault();
    if (!form) return;
    const r = serviceEntryFromForm(form);
    if ("error" in r) {
      setErr(r.error);
      return;
    }
    setBusy(true);
    setErr(undefined);
    try {
      if (editId) {
        const { id: _id, ...rest } = r.entry;
        await api.updateService(editId, rest);
      } else {
        await api.createService(r.entry);
      }
      onSaved(`${editId ? "Saved" : "Added"} "${r.entry.label ?? r.entry.id}".`);
    } catch (e2) {
      setErr(e2 instanceof Error ? e2.message : String(e2));
    } finally {
      setBusy(false);
    }
  }

  const field = (id: string, label: string, control: ReactNode) => (
    <div className="vs-svc-field">
      <label htmlFor={id}>{label}</label>
      {control}
    </div>
  );
  return (
    <form className="vs-card vs-svc-editor" data-testid="service-editor" aria-label={editId ? `Edit ${editId}` : "Add service"} onSubmit={(e) => void submit(e)}>
      <h3>{editId ? `Edit ${editId}` : "Add service"}</h3>
      {!form && !err && <p className="vs-home-dim">Loading…</p>}
      {form && (
        <>
          <div className="vs-svc-form-grid">
            {field(ids.id, "Id (letters, digits, dashes)", <input id={ids.id} className="vs-input mono" data-testid="service-form-id" value={form.id} readOnly={Boolean(editId)} onChange={(e) => set("id", e.target.value)} />)}
            {field(ids.label, "Label", <input id={ids.label} className="vs-input" data-testid="service-form-label" maxLength={80} value={form.label} onChange={(e) => set("label", e.target.value)} />)}
            {field(ids.port, "Port on 127.0.0.1", <input id={ids.port} className="vs-input mono" inputMode="numeric" data-testid="service-form-port" value={form.port} onChange={(e) => set("port", e.target.value)} />)}
            {field(ids.scheme, "Scheme", (
              <select id={ids.scheme} className="vs-select" value={form.scheme} onChange={(e) => set("scheme", e.target.value as ServiceForm["scheme"])}>
                <option value="http">http</option>
                <option value="https">https</option>
              </select>
            ))}
            {field(ids.path, "Open path (optional, e.g. /app)", <input id={ids.path} className="vs-input mono" value={form.path} onChange={(e) => set("path", e.target.value)} />)}
            {field(ids.cwd, "Working folder (optional, inside a workspace root)", <input id={ids.cwd} className="vs-input mono" data-testid="service-form-cwd" value={form.cwd} onChange={(e) => set("cwd", e.target.value)} />)}
          </div>
          {field(ids.desc, "Description (optional)", <input id={ids.desc} className="vs-input" maxLength={500} value={form.description} onChange={(e) => set("description", e.target.value)} />)}
          {field(ids.argv, "Start command (optional; one argument per line, never a shell command)", (
            <textarea id={ids.argv} className="vs-textarea mono" rows={4} data-testid="service-form-argv" placeholder={"npm\nrun\ndev"} value={form.argv} onChange={(e) => set("argv", e.target.value)} />
          ))}
          <div className="vs-svc-form-grid">
            {field(ids.wait, "Wait for the port after Start (seconds, default 20)", <input id={ids.wait} className="vs-input mono" inputMode="numeric" value={form.startTimeoutSec} onChange={(e) => set("startTimeoutSec", e.target.value)} />)}
            <div className="vs-svc-field vs-svc-check">
              <input id={ids.confirm} type="checkbox" checked={form.confirm} onChange={(e) => set("confirm", e.target.checked)} />
              <label htmlFor={ids.confirm}>Ask before it starts</label>
            </div>
          </div>
        </>
      )}
      <div className="vs-svc-actions">
        <button type="submit" className="vs-btn" data-testid="service-form-save" disabled={busy || !form}>{busy ? "Saving…" : editId ? "Save" : "Add service"}</button>
        <button type="button" className="vs-btn-ghost vs-btn" data-testid="service-form-cancel" onClick={onCancel}>Cancel</button>
      </div>
      {err && <p className="vs-health-err" role="alert" data-testid="service-form-error">{err}</p>}
    </form>
  );
}

export function Services() {
  const [services, setServices] = useState<ServiceView[] | undefined>();
  /** Edition 3: the server's process.platform, for the "Not available here" note. */
  const [hostPlatform, setHostPlatform] = useState<string | undefined>();
  const [fileErr, setFileErr] = useState<string | undefined>();
  const [err, setErr] = useState<string | undefined>();
  // S3: the editor ("add", or the id being edited), the pending Remove, and the last editor message.
  const [editing, setEditing] = useState<{ id?: string } | undefined>();
  const [removing, setRemoving] = useState<ServiceView | undefined>();
  const [note, setNote] = useState<{ ok: boolean; text: string } | undefined>();
  const live = useRef(true);

  const load = useCallback(() => {
    api
      .listServices()
      .then((r) => {
        if (!live.current) return;
        setServices(r.services);
        setHostPlatform(r.hostPlatform);
        setFileErr(r.error);
        setErr(undefined);
      })
      .catch((e: unknown) => live.current && setErr(e instanceof Error ? e.message : String(e)));
  }, []);

  useEffect(() => {
    live.current = true;
    load();
    const t = setInterval(load, POLL_MS);
    return () => {
      live.current = false;
      clearInterval(t);
    };
  }, [load]);

  const up = services?.filter((s) => s.online).length ?? 0;

  async function remove(s: ServiceView): Promise<void> {
    setRemoving(undefined);
    try {
      await api.deleteService(s.id);
      setNote({ ok: true, text: `Removed "${s.label}".` });
      load();
    } catch (e) {
      setNote({ ok: false, text: e instanceof Error ? e.message : String(e) });
    }
  }

  return (
    <section aria-label="Services" data-testid="services-view" className="vs-scroll vs-page">
      <header className="vs-page-head">
        <div>
          <h2>Services</h2>
          <p className="vs-home-dim">{services ? `${up} of ${services.length} online on this computer${hostPlatform ? ` (${osLabel(hostPlatform)})` : ""}.` : "Checking…"}</p>
        </div>
        <span className="vs-topbar-spacer" />
        <button type="button" className="vs-btn" data-testid="services-add" disabled={editing !== undefined && !editing.id} onClick={() => { setEditing({}); setNote(undefined); }}>Add service</button>
        <button type="button" className="vs-btn-ghost vs-btn" data-testid="services-refresh" onClick={load}>Refresh</button>
      </header>
      <SectionIntro view="services" />
      {err && <div role="alert" className="vs-brief-warn">{err}</div>}
      {fileErr && <div role="alert" className="vs-brief-warn" data-testid="services-file-error">{fileErr}</div>}
      {editing && (
        <ServiceEditor
          key={editing.id ?? "(new)"}
          {...(editing.id ? { editId: editing.id } : {})}
          onSaved={(text) => { setEditing(undefined); setNote({ ok: true, text }); load(); }}
          onCancel={() => setEditing(undefined)}
        />
      )}
      {note && <p role="status" data-testid="services-note" className={note.ok ? "vs-home-dim" : "vs-health-err"}>{note.text}</p>}
      {services && services.length === 0 && !fileErr && !editing && (
        // Package F (§7 fix 8): a quiet note, not a dashed box with a bordered <pre> inside it.
        <div className="vs-empty-quiet" data-testid="services-empty">
          <p>No services yet. Use Add service to list a local app; it is saved in <span className="mono">$VAULT_STUDIO_HOME/services.json</span>, like this:</p>
          <pre className="vs-svc-example">{`[
  { "id": "notes-app", "label": "Notes app", "port": 3000,
    "argv": ["npm", "run", "dev"], "cwd": "notes-app" }
]`}</pre>
          <p>Each one is probed on 127.0.0.1 only. A launcher is an argv list, never a shell command.</p>
        </div>
      )}
      {services && services.length > 0 && groupServices(services).filter((g) => g.services.length > 0).map((g) => (
        // Edition 3: Running / Available / Not available here.
        <section key={g.group} className="vs-svc-group" data-testid={`services-group-${g.group}`} aria-labelledby={`svc-group-${g.group}`}>
          <h3 id={`svc-group-${g.group}`} className="vs-svc-group-title">
            {SERVICE_GROUP_LABEL[g.group]} <span className="vs-home-dim">{g.services.length}</span>
          </h3>
          {g.group === "elsewhere" && (
            <p className="vs-home-dim vs-svc-group-note">These need another operating system. This computer runs {osLabel(hostPlatform ?? "")}, and probes reach 127.0.0.1 only, so an app on another computer never shows as online here.</p>
          )}
          <ul className="vs-svc-grid">
            {g.services.map((s, i) => (
              <Tile key={`${s.id}-${i}`} s={s} onChange={load} onEdit={() => { setEditing({ id: s.id }); setNote(undefined); }} onRemove={() => setRemoving(s)} />
            ))}
          </ul>
        </section>
      ))}
      <ConfirmDialog
        open={removing !== undefined}
        testId="service-remove-confirm"
        title={`Remove "${removing?.label ?? ""}"?`}
        confirmLabel="Remove"
        tone="danger"
        onConfirm={() => removing && void remove(removing)}
        onCancel={() => setRemoving(undefined)}
      >
        It is taken out of services.json. The app itself, its folder and anything it is running are not touched.
      </ConfirmDialog>
    </section>
  );
}
