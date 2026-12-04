/**
 * server/plugins/api.ts — the panel-plugin API.
 *
 * Phase 1 shipped ONLY this API plus one example panel. Wave 1 (F1) adds
 * plugins loaded from the data home (server/plugins/loader.ts), a panel page
 * per plugin and a Command Centre hook. A plugin declares an id, a title, and
 * optionally:
 *   - `mount(router)`: its own Express sub-routes under /api/plugins/:id/*;
 *   - `panel()`: the HTML the web Panels view shows in a sandboxed iframe;
 *   - `commandCentreDomains()`: cards for the Command Centre (#6).
 *
 * Wave 9 adds two more optional members:
 *   - `nav: { section: "Apps", icon?, order? }`: list the plugin in the
 *     navigation rail's Apps group (and on Home's Apps row), not only under
 *     Panels;
 *   - `summary()`: a one-line status `{ state, headline, detail? }` for its
 *     Home card. It is fetched lazily (GET /api/plugins/:id/summary), capped
 *     at 3 s; a throw, a timeout or a malformed value becomes state "error".
 *
 * The server exposes GET /api/plugins (the catalogue), GET
 * /api/plugins/:id/panel, GET /api/plugins/:id/summary and each plugin's
 * mounted routes. Routing is looked
 * up per request, so a plugin registered after router() was built (the
 * data-home loader is async) is still served.
 */
import { Router, type RequestHandler } from "express";
import { z } from "zod";
import { redactString } from "../redact.js";
import type { SlackerPreset } from "../../shared/types.js";

/** One Command Centre card a plugin contributes (wave 4 renders them). */
export const CommandCentreDomainSchema = z.object({
  id: z.string().min(1).max(64),
  title: z.string().min(1).max(120),
  tone: z.enum(["ok", "warn", "error", "info"]).default("info"),
  summary: z.string().max(500).default(""),
});
export type CommandCentreDomain = z.infer<typeof CommandCentreDomainSchema>;

/**
 * Wave 9: where a plugin appears in the navigation. "Apps" is the only
 * section; `icon` names a Phosphor icon (a plain identifier such as
 * "CurrencyBtc"; an unknown name falls back to a generic icon in the web
 * app); `order` sorts the Apps group (lower first, then by title).
 */
export const PLUGIN_ICON_RE = /^[A-Za-z][A-Za-z0-9]{0,47}$/;
export const PluginNavSchema = z.object({
  section: z.literal("Apps"),
  icon: z.string().regex(PLUGIN_ICON_RE).optional(),
  order: z.number().min(-1_000_000).max(1_000_000).optional(),
});
export type PluginNav = z.infer<typeof PluginNavSchema>;

/** Wave 9: the states a summary may report. */
export const SUMMARY_STATES = ["ok", "warn", "off", "error"] as const;
export type SummaryState = (typeof SUMMARY_STATES)[number];
export const SUMMARY_HEADLINE_MAX = 160;
export const SUMMARY_DETAIL_MAX = 500;
/** What `summary()` must return; longer text is cut, not refused. */
export const PluginSummarySchema = z.object({
  state: z.enum(SUMMARY_STATES),
  headline: z.string().trim().min(1).transform((s) => s.slice(0, SUMMARY_HEADLINE_MAX)),
  detail: z
    .string()
    .optional()
    .transform((s) => (s === undefined || s.trim() === "" ? undefined : s.trim().slice(0, SUMMARY_DETAIL_MAX))),
});
export interface PluginSummary {
  state: SummaryState;
  headline: string;
  detail?: string;
}
/** Wave 9: the cap on one summary() call. */
export const SUMMARY_TIMEOUT_MS = 3000;

/** Edition 3 (package A): one Slacker preset a plugin may offer (see PanelPlugin.slackerPresets). */
const ENV_NAME = /^[A-Za-z_][A-Za-z0-9_]{0,127}$/;
export const SlackerPresetSchema = z.object({
  id: z.string().regex(/^[a-z0-9][a-z0-9-]{0,39}$/),
  label: z.string().trim().min(1).max(80),
  description: z.string().trim().max(500).optional(),
  command: z.string().trim().min(1).max(1024).optional(),
  home: z.string().trim().min(1).max(1024).optional(),
  model: z.string().trim().max(200).optional(),
  extraArgs: z.array(z.string().max(512)).max(32).optional(),
  env: z.record(z.string().regex(ENV_NAME), z.string().max(2048)).optional(),
});
const stripUndefined = <T extends Record<string, unknown>>(o: T): T => Object.fromEntries(Object.entries(o).filter(([, v]) => v !== undefined)) as T;

export interface PanelPlugin {
  id: string;
  title: string;
  /** Attach plugin routes onto the per-plugin router (optional). */
  mount?: (router: Router) => void;
  /** The panel page HTML (optional). Served with a sandboxing CSP; see router(). */
  panel?: () => string | Promise<string>;
  /** Command Centre cards (optional). Malformed entries are dropped. */
  commandCentreDomains?: () => unknown;
  /** Wave 9: list the plugin in the navigation rail's Apps group (optional). */
  nav?: PluginNav;
  /** Wave 9: a one-line status for its Home card (optional); see PluginSummarySchema. */
  summary?: () => unknown;
  /**
   * Wave 9b: plain one-line descriptions for MCP server NAMES (as Kiro names
   * them), shown in Settings > MCP > Import from Kiro. Lets a private plugin
   * describe servers the open-source list cannot name. Returns
   * `Record<name, description>`; bad entries are dropped.
   */
  mcpDescriptions?: () => unknown;
  /**
   * Edition 3 (package A): presets for Settings > Slacker (command, state
   * folder, env NAMES with suggested values). Lets a private plugin offer
   * "use my install" without the open-source core naming it. Returns an
   * array of SlackerPreset; bad entries are dropped. A preset only fills the
   * form: nothing is saved until the user presses Save.
   */
  slackerPresets?: () => unknown;
  /** Where the plugin came from: compiled into the app, or the data home. */
  source?: "builtin" | "home";
}

/** The catalogue entry shape returned by GET /api/plugins. */
export interface PanelInfo {
  id: string;
  title: string;
  hasPanel: boolean;
  source: "builtin" | "home";
  /** Wave 9: whether GET /api/plugins/:id/summary has something to say. */
  hasSummary: boolean;
  /** Wave 9: present only for a plugin that asked to be in the Apps group. */
  nav?: PluginNav;
}

/** One plugin's contribution to GET /api/command-centre/domains. */
export interface PluginDomains {
  pluginId: string;
  domains: CommandCentreDomain[];
  error?: string;
}

/**
 * Security: the panel page runs the plugin's own script. The CSP `sandbox`
 * directive gives it an opaque origin even when the URL is opened directly
 * in a tab (the iframe's sandbox attribute only applies inside our page), so
 * it can never read the sign-in cookie's session or call /api as the user.
 * `connect-src 'none'` stops it fetching anywhere at all; it gets data only
 * through the host page's postMessage bridge (web/src/lib/plugin-bridge.ts).
 * Inline script/style are allowed because a panel is one self-contained file.
 * Review m4: `frame-ancestors 'self'` lets only Vault Studio's own pages frame
 * a panel, so another site cannot embed it.
 */
export const PANEL_CSP =
  "sandbox allow-scripts; default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; img-src data:; font-src data:; connect-src 'none'; form-action 'none'; base-uri 'none'; frame-ancestors 'self'";

const DOMAINS_TIMEOUT_MS = 2000;

export class PluginRegistry {
  private panels = new Map<string, PanelPlugin>();
  private routers = new Map<string, Router>();

  /**
   * Register a plugin. `mount` runs here, so a throwing mount is reported to
   * the caller (the loader logs it as a rejection) and nothing is registered.
   */
  register(panel: PanelPlugin): void {
    if (this.panels.has(panel.id)) throw new Error(`plugin already registered: ${panel.id}`);
    let sub: Router | undefined;
    if (panel.mount) {
      sub = Router();
      panel.mount(sub);
    }
    this.panels.set(panel.id, panel);
    if (sub) this.routers.set(panel.id, sub);
  }

  get(id: string): PanelPlugin | undefined {
    return this.panels.get(id);
  }

  list(): PanelInfo[] {
    return [...this.panels.values()].map((p) => ({
      id: p.id,
      title: p.title,
      hasPanel: Boolean(p.panel),
      source: p.source ?? "builtin",
      hasSummary: Boolean(p.summary),
      ...(p.nav ? { nav: { ...p.nav } } : {}),
    }));
  }

  /**
   * Wave 9: one plugin's summary, or undefined when the plugin is unknown or
   * has no summary hook. A hook that throws, outlives `timeoutMs` or returns
   * something that is not a summary yields state "error" (and a log line);
   * it never rejects.
   */
  async summary(id: string, timeoutMs: number = SUMMARY_TIMEOUT_MS, log: (msg: string) => void = (m) => console.warn(m)): Promise<PluginSummary | undefined> {
    const p = this.panels.get(id);
    if (!p?.summary) return undefined;
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      const raw = await Promise.race([
        Promise.resolve().then(() => p.summary!()),
        new Promise<never>((_, reject) => {
          timer = setTimeout(() => reject(new Error(`timed out after ${timeoutMs} ms`)), timeoutMs);
        }),
      ]);
      const parsed = PluginSummarySchema.safeParse(raw);
      if (!parsed.success) throw new Error("summary() did not return { state, headline, detail? }");
      const { state, headline, detail } = parsed.data;
      return detail === undefined ? { state, headline } : { state, headline, detail };
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      log(`[vault-studio] plugin ${p.id}: summary failed: ${message}`);
      return { state: "error", headline: "Status unavailable", detail: redactString(message).slice(0, SUMMARY_DETAIL_MAX) };
    } finally {
      if (timer) clearTimeout(timer);
    }
  }

  /**
   * Collect every plugin's Command Centre cards. A hook that throws, times out
   * or returns junk never breaks the others: it is reported with `error` (or
   * its bad entries are dropped) and logged.
   */
  async commandCentreDomains(log: (msg: string) => void = (m) => console.warn(m)): Promise<PluginDomains[]> {
    const out: PluginDomains[] = [];
    const withHook = [...this.panels.values()].filter((p) => p.commandCentreDomains).sort((a, b) => a.id.localeCompare(b.id));
    for (const p of withHook) {
      try {
        const raw = await Promise.race([
          Promise.resolve().then(() => p.commandCentreDomains!()),
          new Promise<never>((_, reject) => setTimeout(() => reject(new Error("timed out")), DOMAINS_TIMEOUT_MS).unref?.()),
        ]);
        const list = Array.isArray(raw) ? raw : [];
        const domains = list.flatMap((d) => {
          const parsed = CommandCentreDomainSchema.safeParse(d);
          return parsed.success ? [parsed.data] : [];
        });
        out.push({ pluginId: p.id, domains });
      } catch (err) {
        const message = err instanceof Error ? err.message : String(err);
        log(`[vault-studio] plugin ${p.id}: commandCentreDomains failed: ${message}`);
        out.push({ pluginId: p.id, domains: [], error: message });
      }
    }
    return out;
  }

  /**
   * Wave 9b: every plugin's MCP descriptions merged (plugins in id order, a
   * later plugin wins on the same name). Synchronous; a throwing hook is
   * logged and skipped. Values are trimmed to one line of at most 160 chars.
   */
  mcpDescriptions(log: (msg: string) => void = (m) => console.warn(m)): Record<string, string> {
    const out: Record<string, string> = {};
    const withHook = [...this.panels.values()].filter((p) => p.mcpDescriptions).sort((a, b) => a.id.localeCompare(b.id));
    for (const p of withHook) {
      try {
        const raw = p.mcpDescriptions!();
        if (typeof raw !== "object" || raw === null || Array.isArray(raw)) throw new Error("mcpDescriptions() must return an object of name -> description");
        for (const [name, desc] of Object.entries(raw as Record<string, unknown>)) {
          if (typeof desc !== "string" || !/^[A-Za-z0-9][A-Za-z0-9_.-]{0,119}$/.test(name)) continue;
          const line = desc.replace(/\s+/g, " ").trim().slice(0, 160);
          if (line) out[name] = line;
        }
      } catch (err) {
        log(`[vault-studio] plugin ${p.id}: mcpDescriptions failed: ${err instanceof Error ? err.message : String(err)}`);
      }
    }
    return out;
  }

  /**
   * Edition 3 (package A): every plugin's Slacker presets (plugins in id
   * order; a preset id is prefixed with its plugin's id). Synchronous; a
   * throwing hook is logged and skipped, a malformed preset dropped.
   */
  slackerPresets(log: (msg: string) => void = (m) => console.warn(m)): SlackerPreset[] {
    const out: SlackerPreset[] = [];
    const withHook = [...this.panels.values()].filter((p) => p.slackerPresets).sort((a, b) => a.id.localeCompare(b.id));
    for (const p of withHook) {
      try {
        const raw = p.slackerPresets!();
        if (!Array.isArray(raw)) throw new Error("slackerPresets() must return an array");
        for (const item of raw.slice(0, 10)) {
          const parsed = SlackerPresetSchema.safeParse(item);
          if (parsed.success) out.push({ ...stripUndefined(parsed.data), id: `${p.id}/${parsed.data.id}` } as SlackerPreset);
        }
      } catch (err) {
        log(`[vault-studio] plugin ${p.id}: slackerPresets failed: ${err instanceof Error ? err.message : String(err)}`);
      }
    }
    return out;
  }

  /** Build the Express router exposing the catalogue, panels and each plugin's routes. */
  router(): Router {
    const router = Router();
    router.get("/", (_req, res) => {
      res.json({ plugins: this.list() });
    });
    // The panel page. Registered before the plugin's own routes, so a plugin
    // cannot replace /panel with a handler that skips the sandboxing headers.
    router.get("/:id/panel", async (req, res) => {
      const panel = this.panels.get(req.params.id);
      if (!panel?.panel) {
        res.status(404).json({ error: "no such panel" });
        return;
      }
      try {
        const html = await panel.panel();
        res.setHeader("Content-Security-Policy", PANEL_CSP);
        res.setHeader("X-Content-Type-Options", "nosniff");
        res.setHeader("Cache-Control", "no-store");
        res.type("html").send(String(html));
      } catch (err) {
        console.warn(`[vault-studio] plugin ${panel.id}: panel() failed: ${(err as Error).message}`);
        res.status(500).json({ error: "the plugin's panel failed to render" });
      }
    });
    // Wave 9: the Home card's status line. Also registered before the
    // plugin's own routes, so the capped, validated answer is the only one.
    router.get("/:id/summary", async (req, res) => {
      const summary = await this.summary(req.params.id);
      if (!summary) {
        res.status(404).json({ error: "no such summary" });
        return;
      }
      res.setHeader("Cache-Control", "no-store");
      res.json(summary);
    });
    // Per-request lookup: the id is matched against the registry Map (never
    // turned into a path), so an unknown or traversal-shaped id is a 404.
    const dispatch: RequestHandler = (req, res, next) => {
      const id = req.params["id"];
      const sub = typeof id === "string" ? this.routers.get(id) : undefined;
      if (!sub) {
        res.status(404).json({ error: "no such plugin route" });
        return;
      }
      sub(req, res, next);
    };
    router.use("/:id", dispatch);
    return router;
  }
}
