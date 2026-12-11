/**
 * web/src/pages/Userscripts.tsx — the Userscripts hub (wave 3, #9).
 *
 * One row per installable script, grouped: the bundled Vault Capture sensor,
 * your own scripts (<home>/userscripts/registry.json), and scripts accepted
 * builds made. Each row shows the version, the sites it runs on (@match) and
 * any problem, and offers:
 *   - Install: a plain link to the .user.js URL, which Tampermonkey (or a
 *     similar extension) intercepts and opens its install screen for;
 *   - Copy script: the script text, for extensions that cannot fetch it
 *     (the URL needs this browser's sign-in cookie);
 *   - How to install (package E): three plain steps and the full @match list.
 * Package E also adds Export pack / Import pack (PackTools) for sharing your
 * scripts: the import is always a dry run first.
 * The action column wraps under the text on narrow screens rather than
 * being clipped. Script text is never rendered as HTML.
 */
import { useEffect, useRef, useState } from "react";
import type { UserscriptInfo, UserscriptPackImportResult } from "@shared/types";
import { api } from "../api/client";
import { copyText } from "../lib/clipboard";
import { SectionIntro } from "../components/SectionIntro";
import { SensorInstallLink } from "../components/SensorInstallLink";
import { matchLabel } from "../lib/capture";

const GROUPS: { origin: UserscriptInfo["origin"]; title: string; empty: string }[] = [
  { origin: "bundled", title: "Ships with Vault Studio", empty: "" },
  { origin: "build", title: "Built for you", empty: "When you accept a build that adds a userscript with real @match lines, it appears here." },
  { origin: "registry", title: "Your scripts", empty: "List your own scripts in userscripts/registry.json in your data home: [{\"id\", \"name\", \"file\"}]." },
];

const TAMPERMONKEY_URL = "https://www.tampermonkey.net/";

/**
 * Package E: Export pack (downloads your registry + build scripts as JSON;
 * never the bundled sensor) and Import pack (pick a file; a dry run shows
 * what would be imported, skipped and warned about; nothing is written until
 * you click Import). "Replace scripts with the same id" re-runs the dry run.
 */
function PackTools({ onImported }: { onImported: () => void }) {
  const fileInput = useRef<HTMLInputElement>(null);
  const [status, setStatus] = useState<{ ok: boolean; text: string } | undefined>();
  const [preview, setPreview] = useState<{ doc: unknown; replace: boolean; result: UserscriptPackImportResult } | undefined>();

  async function doExport(): Promise<void> {
    setStatus(undefined);
    try {
      const pack = await api.exportUserscriptPack();
      const blob = new Blob([JSON.stringify(pack, null, 2)], { type: "application/json" });
      const url = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = url;
      a.download = `vault-studio-userscripts-${pack.exportedAt.slice(0, 10)}.pack.json`;
      a.click();
      URL.revokeObjectURL(url);
      setStatus({ ok: true, text: `Exported ${pack.scripts.length} script(s). The capture sensor is never included.` });
    } catch (e) {
      setStatus({ ok: false, text: e instanceof Error ? e.message : String(e) });
    }
  }

  async function dryRun(doc: unknown, replace: boolean): Promise<void> {
    try {
      const result = await api.importUserscriptPack(doc, { dryRun: true, replace });
      setPreview({ doc, replace, result });
    } catch (e) {
      // A server 400 (not a pack, too many scripts) or 409 (registry.json unreadable) lands here.
      setPreview(undefined);
      setStatus({ ok: false, text: e instanceof Error ? e.message : String(e) });
    }
  }

  async function onFile(e: React.ChangeEvent<HTMLInputElement>): Promise<void> {
    const file = e.target.files?.[0];
    e.target.value = ""; // allow re-selecting the same file
    if (!file) return;
    setStatus(undefined);
    setPreview(undefined);
    let doc: unknown;
    try {
      doc = JSON.parse(await file.text());
    } catch {
      setStatus({ ok: false, text: "That file is not JSON. Pick a .pack.json exported from Vault Studio." });
      return;
    }
    await dryRun(doc, false);
  }

  async function confirmImport(): Promise<void> {
    if (!preview) return;
    try {
      const r = await api.importUserscriptPack(preview.doc, { dryRun: false, replace: preview.replace });
      setPreview(undefined);
      setStatus({ ok: true, text: `Imported ${r.imported.length} script(s), skipped ${r.skipped.length}. Click Install on each to add it to your browser.` });
      onImported();
    } catch (e) {
      setStatus({ ok: false, text: e instanceof Error ? e.message : String(e) });
    }
  }

  const r = preview?.result;
  return (
    <div className="vs-us-pack" data-testid="userscripts-pack">
      <div className="vs-us-pack-buttons">
        <button type="button" className="vs-btn-ghost vs-btn" data-testid="userscripts-export" onClick={() => void doExport()}>Export pack</button>
        <button type="button" className="vs-btn-ghost vs-btn" data-testid="userscripts-import" onClick={() => fileInput.current?.click()}>Import pack</button>
        <input ref={fileInput} type="file" accept="application/json,.json" data-testid="userscripts-import-file" style={{ display: "none" }} onChange={(e) => void onFile(e)} />
      </div>
      {status && (
        <p role={status.ok ? "status" : "alert"} data-testid="userscripts-pack-status" className={status.ok ? "vs-home-dim" : "vs-brief-warn"}>{status.text}</p>
      )}
      {r && (
        <div className="vs-card vs-us-pack-preview" data-testid="userscripts-pack-preview">
          <p>
            <strong>Dry run:</strong> {r.imported.length} would be imported{r.replaced.length > 0 ? ` (${r.replaced.length} replacing yours)` : ""}, {r.skipped.length} skipped. Nothing is written yet.
          </p>
          {r.skipped.length > 0 && (
            <ul aria-label="Skipped">
              {r.skipped.map((s) => (
                <li key={s.id}><span className="mono">{s.id}</span>: {s.reason}</li>
              ))}
            </ul>
          )}
          {r.warnings.length > 0 && (
            <ul aria-label="Warnings" className="vs-brief-warn">
              {r.warnings.map((w) => <li key={w}>{w}</li>)}
            </ul>
          )}
          <label className="vs-home-dim">
            <input type="checkbox" data-testid="userscripts-pack-replace" checked={preview.replace} onChange={(e) => void dryRun(preview.doc, e.target.checked)} />{" "}
            Replace scripts with the same id
          </label>
          <div className="vs-us-pack-buttons">
            <button type="button" className="vs-btn" data-testid="userscripts-pack-confirm" disabled={r.imported.length === 0} onClick={() => void confirmImport()}>
              Import {r.imported.length}
            </button>
            <button type="button" className="vs-btn-ghost vs-btn" onClick={() => setPreview(undefined)}>Cancel</button>
          </div>
        </div>
      )}
    </div>
  );
}

/** Package E: the three plain install steps, and every site the header names (full @match lines). */
function HowToInstall({ s }: { s: UserscriptInfo }) {
  return (
    <details className="vs-us-howto" data-testid="userscript-howto">
      <summary>How to install</summary>
      <ol>
        <li>
          Install the{" "}
          <a href={TAMPERMONKEY_URL} target="_blank" rel="noopener noreferrer">Tampermonkey</a>{" "}
          browser extension (once per browser).
        </li>
        <li>Click <strong>Install</strong> on this row, then <strong>Install</strong> again on the Tampermonkey screen that opens.</li>
        <li>Open one of the sites below and check the Tampermonkey icon in your toolbar shows <strong>1</strong>: the script is running there.</li>
      </ol>
      {s.matches.length > 0 ? (
        <ul className="vs-us-howto-sites" aria-label="Sites it runs on">
          {s.matches.map((m) => (
            <li key={m} className="mono">{m}</li>
          ))}
        </ul>
      ) : (
        <p className="vs-home-dim">Its header names no sites, so Tampermonkey would not run it anywhere.</p>
      )}
    </details>
  );
}

export function Row({ s, desktopApp = false }: { s: UserscriptInfo; desktopApp?: boolean }) {
  const [copied, setCopied] = useState<string | undefined>();
  // The capture sensor has to run in the browser the user works in: it gets
  // an install link for any browser. In the desktop app the window's own
  // Install would put it in a private profile that never records, so it is
  // not offered there.
  const sensor = s.id === "vault-capture";
  const directInstall = !(sensor && desktopApp);
  async function copyScript(): Promise<void> {
    // Review 2 (MINOR 5): the sensor's secret is stored only as a hash, so a
    // copy cannot reuse the one already installed here: fetching it gives
    // this browser's install a NEW secret. Say so first; Cancel fetches nothing.
    if (
      s.id === "vault-capture" &&
      !window.confirm(
        "Copying the sensor gives this browser's install a new capture secret. A copy already installed in this browser stops sending until you replace it with the copied script. Continue?",
      )
    ) {
      return;
    }
    try {
      const text = await api.fetchUserscript(s.href);
      const ok = await copyText(text);
      setCopied(ok ? (s.id === "vault-capture" ? "Copied. Replace the installed copy with it; the old one stops sending." : "Copied") : "Copy failed");
    } catch (e) {
      setCopied(e instanceof Error ? e.message : String(e));
    }
  }
  return (
    <li className="vs-card vs-us-row" data-testid="userscript-row" data-script-id={s.id} data-origin={s.origin}>
      <div className="vs-us-main">
        <div className="vs-us-title">
          <strong>{s.name}</strong>
          {s.version && <span className="vs-chip mono">v{s.version}</span>}
          {!s.exists && <span className="vs-chip vs-chip-warn" data-testid="userscript-missing">not available</span>}
        </div>
        {s.description && <p className="vs-us-desc">{s.description}</p>}
        {s.matches.length > 0 && (
          <div className="vs-us-matches" aria-label="Runs on">
            <span className="vs-home-dim">Runs on</span>
            {s.matches.map((m) => (
              <span key={m} className="vs-chip mono" title={m}>{matchLabel(m)}</span>
            ))}
          </div>
        )}
        {s.problem && <p className="vs-brief-warn vs-us-problem">{s.problem}</p>}
        {s.origin === "build" && s.buildId && (
          <p className="vs-home-dim vs-us-meta">
            From build <span className="mono">{s.buildId}</span>
            {s.registeredAt ? ` · added ${new Date(s.registeredAt).toLocaleDateString()}` : ""}
            {s.lastServedAt ? ` · last fetched ${new Date(s.lastServedAt).toLocaleDateString()}` : ""}
          </p>
        )}
        {copied && <p role="status" className="vs-home-dim vs-us-meta">{copied}</p>}
        {sensor && s.exists && (
          <div className="vs-us-meta" data-testid="userscript-sensor-link">
            <p className="vs-home-dim">
              {desktopApp
                ? "Install it in the browser you work in, not in this window: this window is a private browser profile and records nothing."
                : "Working in more than one browser, or in a browser that is not signed in here? Make an install link and open it in each one."}
            </p>
            <SensorInstallLink desktopApp={desktopApp} primary={desktopApp} />
          </div>
        )}
        <HowToInstall s={s} />
      </div>
      <div className="vs-us-actions">
        {directInstall && (s.exists ? (
          // Fix A: open in a new tab. Without target the install navigates the
          // current window, which in the desktop app window (no address bar,
          // no back button) strands the user on raw script text.
          <a className="vs-btn" href={s.href} target="_blank" rel="noopener noreferrer" data-testid="userscript-install">
            Install
          </a>
        ) : (
          <span className="vs-btn vs-btn-disabled" aria-disabled="true">Install</span>
        ))}
        <button type="button" className="vs-btn-ghost vs-btn" disabled={!s.exists} data-testid="userscript-copy" onClick={() => void copyScript()}>
          Copy script
        </button>
      </div>
    </li>
  );
}

/**
 * Fix A: a short, always-visible note. The desktop app window (server/
 * desktop-browser.ts opens Edge/Chrome with `--app` and a dedicated profile)
 * has no address bar and no Tampermonkey, so Install cannot reach the
 * extension there — Copy script is the way in. There is no client signal for
 * desktop mode, so the note is shown to everyone rather than only in that
 * window.
 */
export function InstallNote() {
  return (
    <p className="vs-home-dim" role="note" data-testid="userscripts-desktop-note">
      Installing needs a normal browser window with a userscript manager (Tampermonkey, Violentmonkey, Greasemonkey, or Userscripts on Safari). The desktop app window is a private profile with no extension: for Vault Capture use <strong>Install in your browser</strong>; for other scripts use <strong>Copy script</strong>, then in your manager create a new script, paste it and save.
    </p>
  );
}

export function Userscripts() {
  const [scripts, setScripts] = useState<UserscriptInfo[] | undefined>();
  const [desktopApp, setDesktopApp] = useState(false);
  const [err, setErr] = useState<string | undefined>();
  const load = (): void => {
    api
      .userscriptsInfo()
      .then((r) => { setScripts(r.scripts); setDesktopApp(r.desktopApp === true); setErr(undefined); })
      .catch((e: unknown) => setErr(e instanceof Error ? e.message : String(e)));
  };
  useEffect(load, []);

  return (
    <section aria-label="Userscripts" data-testid="userscripts-view" className="vs-scroll vs-page">
      <header className="vs-page-head">
        <div>
          <h2>Userscripts</h2>
          <p className="vs-home-dim" data-testid="userscripts-intro">A userscript is a small piece of JavaScript your browser runs on the sites it names, to add buttons, shortcuts or data to pages you already use.</p>
          <p className="vs-home-dim">Click Install with Tampermonkey (or a similar extension) enabled; it opens its own install screen. Installing again updates a script in place.</p>
        </div>
        <span className="vs-topbar-spacer" />
        <button type="button" className="vs-btn-ghost vs-btn" onClick={load} data-testid="userscripts-refresh">Refresh</button>
      </header>
      <SectionIntro view="userscripts" />
      <PackTools onImported={load} />
      <InstallNote />
      {err && <div role="alert" className="vs-brief-warn">{err}</div>}
      {scripts &&
        GROUPS.map((g) => {
          const rows = scripts.filter((s) => s.origin === g.origin);
          if (rows.length === 0 && !g.empty) return null;
          return (
            <section key={g.origin} aria-label={g.title} data-testid={`userscripts-group-${g.origin}`}>
              <h3 className="vs-brief-col-head">{g.title} <span className="vs-home-dim mono">{rows.length}</span></h3>
              {rows.length === 0 ? (
                <p className="vs-home-dim">{g.empty}</p>
              ) : (
                <ul className="vs-us-list">
                  {rows.map((s) => (
                    <Row key={s.id} s={s} desktopApp={desktopApp} />
                  ))}
                </ul>
              )}
            </section>
          );
        })}
      <p className="vs-home-dim vs-us-foot">
        Each download of Vault Capture carries its own capture secret, which can only add capture events. Revoke them all from the CI Engine view.
      </p>
    </section>
  );
}
