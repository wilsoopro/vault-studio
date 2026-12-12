/**
 * server/update-check.ts — the update check.
 *
 * GET /api/update compares the app version with a JSON manifest at the URL in
 * <project>/updates.json ({"manifestUrl": "https://..."}). It only reports a
 * newer version and its download link; it never downloads or installs.
 */
import fs from "node:fs";
import path from "node:path";
import type { Request, Response, Router } from "express";

/** "1.2.3" or "1.2" compared numerically; a non-numeric part compares as 0. */
export function newerVersion(latest: string, current: string): boolean {
  const parts = (v: string) => v.replace(/^v/, "").split(/[.\-+]/).map((x) => Number.parseInt(x, 10) || 0);
  const a = parts(latest);
  const b = parts(current);
  for (let i = 0; i < Math.max(a.length, b.length); i++) {
    if ((a[i] ?? 0) !== (b[i] ?? 0)) return (a[i] ?? 0) > (b[i] ?? 0);
  }
  return false;
}

export interface UpdateManifest {
  version: string;
  date?: string;
  downloadUrl: string;
  notes?: string;
}

export function registerUpdateRoutes(api: Router, deps: { projectRoot: string; appVersion: string }): void {
  api.get("/update", async (_req: Request, res: Response) => {
    let manifestUrl = "";
    try {
      const cfg = JSON.parse(fs.readFileSync(path.join(deps.projectRoot, "updates.json"), "utf8")) as { manifestUrl?: unknown };
      if (typeof cfg.manifestUrl === "string") manifestUrl = cfg.manifestUrl.trim();
    } catch {
      /* no updates.json: updates not set up */
    }
    const base = { current: deps.appVersion };
    if (!/^https:\/\//i.test(manifestUrl)) {
      res.json({ ...base, configured: false });
      return;
    }
    try {
      const ctrl = AbortSignal.timeout(10_000);
      const r = await fetch(manifestUrl, { signal: ctrl, redirect: "follow" });
      if (!r.ok) throw new Error(`the update server answered ${r.status}`);
      const m = (await r.json()) as Partial<UpdateManifest>;
      if (typeof m.version !== "string" || typeof m.downloadUrl !== "string" || !/^https:\/\//i.test(m.downloadUrl)) throw new Error("the update file is not in the expected format");
      res.json({
        ...base,
        configured: true,
        latest: m.version,
        available: newerVersion(m.version, deps.appVersion),
        downloadUrl: m.downloadUrl,
        ...(typeof m.notes === "string" ? { notes: m.notes.slice(0, 2000) } : {}),
        ...(typeof m.date === "string" ? { date: m.date } : {}),
      });
    } catch (err) {
      res.json({ ...base, configured: true, error: `Couldn't check for updates: ${(err as Error).message}` });
    }
  });
}
