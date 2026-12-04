/**
 * server/plugins/loader.ts — load panel plugins from the DATA HOME (wave 1, F1).
 *
 * Layout: `<home>/plugins/<id>/plugin.mjs`, whose default export (or named
 * `plugin` export) is a PanelPlugin without `source`. Private plugins live
 * here and never in the repo. Wave 9: `nav` and `summary` are checked here
 * too (see toPlugin).
 *
 * Security decisions (each check below cites the one it implements):
 *  S1 `<home>/plugins` must be a real directory, not a symlink: a symlinked
 *     plugins dir would turn "inside the plugins dir" into "anywhere".
 *  S2 the entry name must be a plain id (`[a-z0-9][a-z0-9-]*`): no dots, so
 *     no `..`, no hidden names, nothing that means something to a path.
 *  S3 the entry and its plugin.mjs are checked with lstat (no symlink
 *     following) and must be a real directory and a REGULAR file.
 *  S4 the realpath of plugin.mjs must be inside the realpath of the plugins
 *     dir (belt and braces against a symlinked ancestor or a race).
 *  S5 a module that declares an id must declare its own folder's id, and an
 *     id already taken (a built-in such as money) is refused before the
 *     file is imported.
 * A plugin is TRUSTED code once loaded: it runs in this process with the
 * server's privileges (it can import anything). These checks decide WHICH
 * file is loaded; they are not a sandbox for server code. Panels, the part
 * that renders in the browser, are sandboxed (see api.ts PANEL_CSP).
 *
 * Every refusal is logged as `plugin rejected: <name>: <reason>` and never
 * stops the remaining plugins from loading.
 */
import fs from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";
import type { Router } from "express";
import { isWithin, lstatOrUndefined, realpathOrUndefined } from "../fs-guard.js";
import { PluginNavSchema, type PanelPlugin, type PluginNav, type PluginRegistry } from "./api.js";

/** S2: a plain plugin id. Also the folder name. */
export const PLUGIN_ID_RE = /^[a-z0-9][a-z0-9-]{0,62}$/;

export interface LoadReport {
  loaded: string[];
  rejected: { id: string; reason: string }[];
}

/** Narrow an unknown module export into a PanelPlugin, or explain why not. */
function toPlugin(id: string, mod: Record<string, unknown>): PanelPlugin | string {
  const candidate = mod["default"] ?? mod["plugin"];
  if (typeof candidate !== "object" || candidate === null) return "plugin.mjs must export default { title, ... }";
  const rec = candidate as Record<string, unknown>;
  // S5: the declared id (when given) must be the folder's.
  if (rec["id"] !== undefined && rec["id"] !== id) return `declares id "${String(rec["id"])}" but lives in folder "${id}"`;
  const title = rec["title"];
  if (typeof title !== "string" || title.trim() === "") return "a non-empty string title is required";
  for (const fn of ["mount", "panel", "commandCentreDomains", "summary", "mcpDescriptions", "slackerPresets"]) {
    if (rec[fn] !== undefined && typeof rec[fn] !== "function") return `${fn} must be a function`;
  }
  // Wave 9: nav is data, not code: the only section is "Apps", the icon a
  // plain identifier (it becomes a lookup key in the web app, never markup).
  let nav: PluginNav | undefined;
  if (rec["nav"] !== undefined) {
    const parsed = PluginNavSchema.safeParse(rec["nav"]);
    if (!parsed.success) return 'nav must be { section: "Apps", icon?: <a plain icon name>, order?: <a number> }';
    nav = parsed.data;
  }
  const plugin: PanelPlugin = { id, title: title.trim().slice(0, 120), source: "home" };
  if (nav) plugin.nav = nav;
  const mount = rec["mount"];
  const panel = rec["panel"];
  const domains = rec["commandCentreDomains"];
  const summary = rec["summary"];
  // Call through the original object so a plugin may use `this`.
  if (typeof mount === "function") plugin.mount = (router: Router) => void mount.call(rec, router);
  if (typeof panel === "function") plugin.panel = () => Promise.resolve(panel.call(rec)).then((h) => String(h));
  if (typeof domains === "function") plugin.commandCentreDomains = () => domains.call(rec);
  if (typeof summary === "function") plugin.summary = () => summary.call(rec);
  const descriptions = rec["mcpDescriptions"];
  if (typeof descriptions === "function") plugin.mcpDescriptions = () => descriptions.call(rec);
  const slackerPresets = rec["slackerPresets"];
  if (typeof slackerPresets === "function") plugin.slackerPresets = () => slackerPresets.call(rec);
  return plugin;
}

/**
 * Load every `<pluginsDir>/<id>/plugin.mjs` into `registry`. Entries are
 * visited in name order so the catalogue order is stable. A missing plugins
 * dir is normal (nothing installed) and logs nothing.
 */
export async function loadHomePlugins(
  pluginsDir: string,
  registry: PluginRegistry,
  log: (msg: string) => void = (m) => console.warn(m),
): Promise<LoadReport> {
  const report: LoadReport = { loaded: [], rejected: [] };
  const reject = (id: string, reason: string): void => {
    report.rejected.push({ id, reason });
    log(`[vault-studio] plugin rejected: ${id}: ${reason}`);
  };

  // Review m2: an unreadable plugins folder is a logged rejection, never a throw.
  const folderUnreadable = (err: unknown): LoadReport => {
    reject(path.basename(pluginsDir), `the plugins folder could not be read (${(err as NodeJS.ErrnoException).code ?? "error"}); no plugins were loaded`);
    return report;
  };
  let dirStat: fs.Stats | undefined;
  let realDir: string | undefined;
  try {
    dirStat = lstatOrUndefined(pluginsDir);
    realDir = dirStat ? realpathOrUndefined(pluginsDir) : undefined;
  } catch (err) {
    return folderUnreadable(err);
  }
  if (!dirStat) return report;
  // S1
  if (dirStat.isSymbolicLink() || !dirStat.isDirectory()) {
    reject(path.basename(pluginsDir), "the plugins folder is a symlink or not a directory; no plugins were loaded");
    return report;
  }
  if (!realDir) return report;

  let names: string[];
  try {
    names = fs.readdirSync(pluginsDir).sort();
  } catch (err) {
    return folderUnreadable(err);
  }
  for (const name of names) {
    // S2
    if (!PLUGIN_ID_RE.test(name)) {
      reject(name, "not a plain plugin id (lower-case letters, digits and dashes only)");
      continue;
    }
    // S5: a taken id is refused before plugin.mjs is imported, so an old
    // data-home copy of a built-in (money) never runs any of its code.
    if (registry.get(name)) {
      reject(name, "an app with this id is built into Studio, so this data-home copy is not loaded");
      continue;
    }
    const entryDir = path.join(pluginsDir, name);
    const entryFile = path.join(entryDir, "plugin.mjs");
    // Review m2: an entry the server cannot read (EACCES, ELOOP, ...) is
    // rejected on its own; it must not stop the remaining plugins loading.
    let realFile: string;
    try {
      // S3
      const entryStat = lstatOrUndefined(entryDir);
      if (!entryStat || entryStat.isSymbolicLink() || !entryStat.isDirectory()) {
        reject(name, "the plugin folder is a symlink or not a directory");
        continue;
      }
      const fileStat = lstatOrUndefined(entryFile);
      if (!fileStat) {
        reject(name, "no plugin.mjs in the folder");
        continue;
      }
      if (fileStat.isSymbolicLink() || !fileStat.isFile()) {
        reject(name, "plugin.mjs is a symlink or not a regular file");
        continue;
      }
      // S4
      const real = realpathOrUndefined(entryFile);
      if (!real || !isWithin(real, realDir)) {
        reject(name, "plugin.mjs resolves outside the plugins folder");
        continue;
      }
      realFile = real;
    } catch (err) {
      const code = (err as NodeJS.ErrnoException).code ?? "error";
      reject(name, `could not be read (${code}): ${(err as Error).message}`);
      continue;
    }
    let mod: Record<string, unknown>;
    try {
      // The realpath (not the user-facing path) is what gets imported, so the
      // file that was checked is the file that runs.
      mod = (await import(/* @vite-ignore */ pathToFileURL(realFile).href)) as Record<string, unknown>;
    } catch (err) {
      reject(name, `import failed: ${(err as Error).message}`);
      continue;
    }
    const plugin = toPlugin(name, mod);
    if (typeof plugin === "string") {
      reject(name, plugin);
      continue;
    }
    // S5 (id clash) and a throwing mount() both surface from register().
    try {
      registry.register(plugin);
    } catch (err) {
      reject(name, (err as Error).message);
      continue;
    }
    report.loaded.push(name);
    log(`[vault-studio] plugin loaded: ${name}`);
  }
  return report;
}
