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

/** A manifest is a few short fields: anything larger is not one, and is not read into memory. */
export const MAX_MANIFEST_BYTES = 64 * 1024;
const MAX_VERSION_CHARS = 64;
const MAX_DATE_CHARS = 40;
const MAX_NOTES_CHARS = 2000;

/** fetch's Response; the bare name in this file is Express's. */
type FetchResponse = globalThis.Response;

/** The response body as text, refused once it passes `maxBytes` (the rest is never read). */
async function readCappedText(r: FetchResponse, maxBytes: number): Promise<string> {
  const tooLarge = new Error("the update file is too large");
  if (Number(r.headers.get("content-length") ?? 0) > maxBytes) throw tooLarge;
  if (!r.body) return "";
  const reader = r.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.byteLength;
    if (total > maxBytes) {
      await reader.cancel();
      throw tooLarge;
    }
    chunks.push(value);
  }
  return Buffer.concat(chunks).toString("utf8");
}

export interface UpdateAnswer {
  latest: string;
  available: boolean;
  downloadUrl: string;
  notes?: string;
  date?: string;
}

/**
 * Fetch the manifest and say whether it names a newer version. A redirect is
 * an error: the https address in updates.json is the only one ever contacted,
 * so the answer cannot be moved to plain http or to a local address.
 */
export async function checkManifest(manifestUrl: string, appVersion: string, fetchImpl: typeof fetch = fetch): Promise<UpdateAnswer> {
  let r: FetchResponse;
  try {
    r = await fetchImpl(manifestUrl, { signal: AbortSignal.timeout(10_000), redirect: "error" });
  } catch (err) {
    // Node reports a refused redirect as a bare "fetch failed"; the cause says more.
    const cause = (err as { cause?: { message?: string } }).cause?.message;
    throw new Error(cause ? `${(err as Error).message} (${cause})` : (err as Error).message);
  }
  if (!r.ok) throw new Error(`the update server answered ${r.status}`);
  const badFormat = new Error("the update file is not in the expected format");
  let m: Partial<UpdateManifest> | null;
  try {
    m = JSON.parse(await readCappedText(r, MAX_MANIFEST_BYTES)) as Partial<UpdateManifest> | null;
  } catch (err) {
    throw err instanceof SyntaxError ? badFormat : err;
  }
  if (!m || typeof m.version !== "string" || typeof m.downloadUrl !== "string" || !/^https:\/\//i.test(m.downloadUrl)) throw badFormat;
  const latest = m.version.slice(0, MAX_VERSION_CHARS);
  return {
    latest,
    available: newerVersion(latest, appVersion),
    downloadUrl: m.downloadUrl,
    ...(typeof m.notes === "string" ? { notes: m.notes.slice(0, MAX_NOTES_CHARS) } : {}),
    ...(typeof m.date === "string" ? { date: m.date.slice(0, MAX_DATE_CHARS) } : {}),
  };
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
      res.json({ ...base, configured: true, ...(await checkManifest(manifestUrl, deps.appVersion)) });
    } catch (err) {
      res.json({ ...base, configured: true, error: `Couldn't check for updates: ${(err as Error).message}` });
    }
  });
}
