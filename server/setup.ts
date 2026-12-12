/**
 * server/setup.ts — S7: the first-run setup wizard's server side.
 *
 *   GET  /api/setup/status[?cli=1]  SetupStatus: finished or not, plus where
 *        each step stands, read from the LIVE config (provider configured and
 *        tested, prices loaded, budget set, roots other than the repo folder,
 *        vault set, CLIs). `cli=1` also runs each agent CLI's own login check
 *        (a few process spawns), so the plain call used at page load stays cheap.
 *   POST /api/setup/complete  {}    marks the wizard finished (writes
 *        `completedAt`); answers the new status.
 *   POST /api/setup/safety    {}    records that the user chose a safety
 *        level on the wizard's step 5 (writes `safetyChosenAt`).
 *
 * Every wizard step saves through the routes that already exist (POST
 * /api/config, /api/providers/test, /api/usage/prices/*, /api/usage/budget,
 * PUT /api/config/roots, /api/config/home, /api/cli/:id). The only new state
 * is <home>/setup.json (0600, atomic write, never in config.json):
 *
 *   { completedAt?: ISO string, tested?: { <provider>: { at, fp } } }
 *
 * `tested` is written by recordTest() after a SUCCESSFUL /providers/test:
 * `fp` is a sha256 of the provider's non-secret fields (type, region,
 * profile, role, endpoint, base URL, CLI) plus whether a key was present, so
 * a later change to those fields shows the provider as untested again. No key
 * (nor a hash of one) is stored. A missing or unreadable file reads as "not
 * finished, nothing tested", so a damaged file can only re-open the wizard.
 * The file is in the agent tools' protected list (index.ts), like devices.json.
 */
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import type { Router } from "express";
import { z } from "zod/v3";
import { CLI_IDS, type CliId, type Config, type ProviderConfig, type SetupStatus } from "../shared/types.js";
import { writeFileAtomic } from "./fs-guard.js";
import { providerConfigOf } from "./providers/registry.js";

/** setup.json is a few hundred bytes; anything far bigger is not ours. */
const SETUP_MAX_BYTES = 64 * 1024;

const SetupFileSchema = z.object({
  completedAt: z.string().max(64).optional(),
  tested: z.record(z.object({ at: z.string().max(64), fp: z.string().regex(/^[0-9a-f]{64}$/) })).optional(),
  // The five-step wizard (2026-12-12). Both are absent in a file an older
  // Studio wrote, which still reads fine.
  /** When the user chose a safety level on the wizard's step 5. */
  safetyChosenAt: z.string().max(64).optional(),
  /** Which wizard wrote `completedAt`: 2 = the five-step one; absent = the older one. */
  wizard: z.number().int().min(1).max(99).optional(),
});
export type SetupFile = z.infer<typeof SetupFileSchema>;

/** The wizard version POST /setup/complete records. */
export const SETUP_WIZARD_VERSION = 2;

/** The approval mode Studio ships with; any other can only be the user's choice. */
const SHIPPED_APPROVAL_MODE = "ask";

/**
 * Whether the user chose the safety level. The explicit flag first. A setup
 * finished by the older wizard (no `wizard` field) counts as chosen, as it
 * did before the flag existed, so the Home bar does not come back for those
 * users. A mode other than the shipped one counts too.
 */
export function safetyChosen(f: SetupFile, approvalDefault: string): boolean {
  if (typeof f.safetyChosenAt === "string") return true;
  if (typeof f.completedAt === "string" && f.wizard === undefined) return true;
  return approvalDefault !== SHIPPED_APPROVAL_MODE;
}

/** The body POST /setup/complete and POST /setup/safety accept: nothing. */
const CompleteBodySchema = z.object({}).strict();

/** sha256 over the non-secret fields of a provider, plus whether it had a key. */
export function providerFingerprint(p: ProviderConfig): string {
  const fields = {
    type: p.type,
    cli: p.cli ?? null,
    region: p.region?.trim() || null,
    profile: p.profile?.trim() || null,
    roleArn: p.roleArn?.trim() || null,
    endpoint: p.endpoint?.trim() || null,
    baseURL: p.baseURL?.trim() || null,
    hasKey: Boolean(p.apiKey),
  };
  return crypto.createHash("sha256").update(JSON.stringify(fields)).digest("hex");
}

/** A CLI's probe result, as much of it as the status needs. */
export interface CliProbe {
  id: CliId;
  installed: boolean;
  auth: "ok" | "login-needed" | "unknown";
}

export interface SetupDeps {
  /** The live in-memory config (read on every request). */
  config: Config;
  /** <home>/setup.json. */
  file: string;
  /** The folder a relative root (the shipped "." default) resolves against. Default: process.cwd(). */
  repoDir?: string;
  /** Run every CLI's own install/login check (cli module status()). Absent = never probed. */
  probeClis?: () => Promise<CliProbe[]>;
  now?: () => Date;
  log?: (msg: string) => void;
}

export function createSetup(deps: SetupDeps) {
  const { config, file } = deps;
  const log = deps.log ?? (() => {});
  const now = deps.now ?? (() => new Date());
  const repoDir = path.resolve(deps.repoDir ?? process.cwd());

  /** The stored file; {} when missing, too big or not ours (logged, never thrown). */
  function read(): SetupFile {
    let raw: string;
    try {
      const st = fs.statSync(file);
      if (!st.isFile() || st.size > SETUP_MAX_BYTES) {
        log("[setup] setup.json is not a small regular file; treating setup as not finished");
        return {};
      }
      raw = fs.readFileSync(file, "utf8");
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code !== "ENOENT") log(`[setup] setup.json could not be read (${(err as NodeJS.ErrnoException).code ?? "error"})`);
      return {};
    }
    try {
      const parsed = SetupFileSchema.safeParse(JSON.parse(raw));
      if (parsed.success) return parsed.data;
    } catch {
      /* not JSON: fall through */
    }
    log("[setup] setup.json is not valid; treating setup as not finished");
    return {};
  }

  function write(next: SetupFile): void {
    const dir = path.dirname(file);
    fs.mkdirSync(dir, { recursive: true });
    writeFileAtomic(dir, path.basename(file), JSON.stringify(next, null, 2) + "\n", 0o600);
  }

  /** Remember that `name` passed a connection test with settings `p` (the tested draft). */
  function recordTest(name: string, p: ProviderConfig): void {
    try {
      const cur = read();
      write({ ...cur, tested: { ...(cur.tested ?? {}), [name]: { at: now().toISOString(), fp: providerFingerprint(p) } } });
    } catch (err) {
      // A test result that cannot be remembered only means the step shows as untested.
      log(`[setup] could not record the provider test (${(err as NodeJS.ErrnoException).code ?? "error"})`);
    }
  }

  /** True when the roots are only the folder Studio ships with (the "." default, resolved). */
  function rootsAreRepoDefault(): boolean {
    const resolved = [...new Set(config.workspaceRoots.map((r) => path.resolve(repoDir, r)))];
    return resolved.length === 1 && resolved[0] === repoDir;
  }

  async function status(opts: { probeCli?: boolean } = {}): Promise<SetupStatus> {
    const f = read();
    const name = config.defaultProvider;
    const pc = providerConfigOf(config, name);
    const tested = pc !== undefined && pc.type !== "mock" && f.tested?.[name]?.fp === providerFingerprint(pc);
    const priceCount = Object.keys(config.modelPrices).length;
    const custom = !rootsAreRepoDefault();
    const brainRoots = config.brain?.roots.length ?? 0;
    const chosen = safetyChosen(f, config.approvalDefault);
    const chat = CLI_IDS.filter((id) => config.cliTools[id]?.chatEnabled === true);
    let checked = false;
    let loggedIn: CliId[] = [];
    if (opts.probeCli && deps.probeClis) {
      try {
        loggedIn = (await deps.probeClis()).filter((c) => c.installed && c.auth === "ok").map((c) => c.id);
        checked = true;
      } catch (err) {
        log(`[setup] the CLI check failed: ${(err as Error).message}`);
      }
    }
    return {
      complete: typeof f.completedAt === "string",
      completedAt: f.completedAt ?? null,
      steps: {
        provider: { name, type: pc?.type ?? null, configured: pc !== undefined, tested, done: pc !== undefined && tested },
        prices: { count: priceCount, done: priceCount > 0 },
        budget: { mode: config.budget.mode, monthlyUsd: config.budget.monthlyUsd, done: config.budget.mode !== "off" },
        folders: { roots: config.workspaceRoots.length, custom, brain: brainRoots, done: custom || brainRoots > 0 },
        safety: { chosen, done: chosen },
        vault: { set: config.vault !== undefined, done: config.vault !== undefined },
        cli: { checked, loggedIn, chat, done: loggedIn.length > 0 },
      },
    };
  }

  function registerApiRoutes(api: Router): void {
    api.get("/setup/status", async (req, res) => {
      try {
        res.json(await status({ probeCli: req.query.cli === "1" }));
      } catch (err) {
        res.status(500).json({ error: (err as Error).message });
      }
    });

    api.post("/setup/complete", async (req, res) => {
      const parsed = CompleteBodySchema.safeParse(req.body ?? {});
      if (!parsed.success) return void res.status(400).json({ error: "this route takes an empty JSON object" });
      try {
        const cur = read();
        // A setup the older wizard finished counted its safety level as chosen.
        // Finishing again must not take that away, so it is written down as
        // the explicit flag before `wizard` marks the file as the new kind.
        const carried = typeof cur.completedAt === "string" && cur.wizard === undefined && cur.safetyChosenAt === undefined ? { safetyChosenAt: cur.completedAt } : {};
        write({ ...cur, ...carried, completedAt: now().toISOString(), wizard: SETUP_WIZARD_VERSION });
      } catch (err) {
        return void res.status(500).json({ error: `could not save setup.json (${(err as NodeJS.ErrnoException).code ?? "error"})` });
      }
      log("[setup] the setup wizard was finished");
      res.json(await status());
    });

    // The wizard's step 5: the user pressed Next on a safety level. The mode
    // itself is saved through POST /api/config; this only records the choice.
    api.post("/setup/safety", async (req, res) => {
      const parsed = CompleteBodySchema.safeParse(req.body ?? {});
      if (!parsed.success) return void res.status(400).json({ error: "this route takes an empty JSON object" });
      try {
        write({ ...read(), safetyChosenAt: now().toISOString() });
      } catch (err) {
        return void res.status(500).json({ error: `could not save setup.json (${(err as NodeJS.ErrnoException).code ?? "error"})` });
      }
      log("[setup] a safety level was chosen in the setup wizard");
      res.json(await status());
    });
  }

  return { status, recordTest, read, registerApiRoutes };
}

export type Setup = ReturnType<typeof createSetup>;
