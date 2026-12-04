/**
 * server/licence.ts — offline licence keys, a trial clock and the update check.
 *
 * Licence key = base64url(JSON payload) + "." + base64url(Ed25519 signature).
 * The seller signs keys with a private key that never ships
 * (scripts/licence-tool.mjs); the app holds only the public key
 * (shared/licence-public-key.ts), so a key cannot be forged from the app.
 *
 * Nothing here blocks the app: the state is shown in Settings and on Home.
 * Whether an expired trial should limit anything is a product decision.
 *
 * Updates: GET compares VERSION.txt with a JSON manifest at the URL in
 * <project>/updates.json ({"manifestUrl": "https://..."}). It only reports a
 * newer version and its download link; it never downloads or installs.
 */
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import type { Request, Response, Router } from "express";
import { LICENCE_PUBLIC_KEY_PEM } from "../shared/licence-public-key.js";

export const TRIAL_DAYS = 14;
const DAY_MS = 86_400_000;

export interface LicencePayload {
  /** Who it is for (shown in Settings). */
  name: string;
  email?: string;
  plan?: string;
  /** ISO date; absent = never expires. */
  expires?: string;
  issued?: string;
}

export type LicenceState =
  | { state: "licensed"; holder: string; plan?: string; expires?: string }
  | { state: "trial"; daysLeft: number }
  | { state: "trial-ended" }
  | { state: "expired"; holder: string; expires: string }
  | { state: "invalid"; reason: string };

const b64url = (b: Buffer) => b.toString("base64url");

/** Verify a key against a public key. Returns the payload or the reason it is refused. */
export function verifyLicenceKey(key: string, publicKeyPem: string = LICENCE_PUBLIC_KEY_PEM): { ok: true; payload: LicencePayload } | { ok: false; reason: string } {
  const trimmed = key.trim();
  if (trimmed.length > 4096) return { ok: false, reason: "That key is too long." };
  const [body, sig, extra] = trimmed.split(".");
  if (!body || !sig || extra !== undefined) return { ok: false, reason: "That doesn't look like a Vault Studio licence key." };
  let valid = false;
  try {
    valid = crypto.verify(null, Buffer.from(body, "base64url"), crypto.createPublicKey(publicKeyPem), Buffer.from(sig, "base64url"));
  } catch {
    valid = false;
  }
  if (!valid) return { ok: false, reason: "This key isn't valid. Check you copied all of it." };
  let payload: LicencePayload;
  try {
    payload = JSON.parse(Buffer.from(body, "base64url").toString("utf8")) as LicencePayload;
  } catch {
    return { ok: false, reason: "This key isn't valid." };
  }
  if (typeof payload.name !== "string" || !payload.name) return { ok: false, reason: "This key isn't valid." };
  return { ok: true, payload };
}

/** Sign a payload (used by scripts/licence-tool.mjs and tests; never called by the app). */
export function signLicence(payload: LicencePayload, privateKeyPem: string): string {
  const body = Buffer.from(JSON.stringify(payload), "utf8");
  const sig = crypto.sign(null, body, crypto.createPrivateKey(privateKeyPem));
  return `${b64url(body)}.${b64url(sig)}`;
}

export interface LicenceFiles {
  keyFile: string;
  trialFile: string;
}

export function licenceFiles(dataHome: string): LicenceFiles {
  return { keyFile: path.join(dataHome, "licence.key"), trialFile: path.join(dataHome, "trial-start") };
}

/** When the trial started (written on first call). */
export function trialStart(files: LicenceFiles, now: number = Date.now()): number {
  try {
    const n = Number(fs.readFileSync(files.trialFile, "utf8").trim());
    if (Number.isFinite(n) && n > 0 && n <= now) return n;
  } catch {
    /* first run */
  }
  try {
    fs.writeFileSync(files.trialFile, String(now));
  } catch {
    /* read-only data home: the trial restarts each launch */
  }
  return now;
}

export function licenceStatus(files: LicenceFiles, now: number = Date.now(), publicKeyPem?: string): LicenceState {
  let key: string | undefined;
  try {
    key = fs.readFileSync(files.keyFile, "utf8");
  } catch {
    key = undefined;
  }
  if (key) {
    const v = verifyLicenceKey(key, publicKeyPem);
    if (!v.ok) return { state: "invalid", reason: v.reason };
    const p = v.payload;
    if (p.expires && Date.parse(p.expires) < now) return { state: "expired", holder: p.name, expires: p.expires };
    return { state: "licensed", holder: p.name, ...(p.plan ? { plan: p.plan } : {}), ...(p.expires ? { expires: p.expires } : {}) };
  }
  const left = TRIAL_DAYS - Math.floor((now - trialStart(files, now)) / DAY_MS);
  return left > 0 ? { state: "trial", daysLeft: left } : { state: "trial-ended" };
}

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

export function registerLicenceRoutes(api: Router, deps: { dataHome: string; projectRoot: string; appVersion: string }): void {
  const files = licenceFiles(deps.dataHome);

  api.get("/licence", (_req: Request, res: Response) => {
    res.json({ licence: licenceStatus(files), trialDays: TRIAL_DAYS });
  });

  api.post("/licence", (req: Request, res: Response) => {
    const key = req.body && typeof req.body === "object" ? (req.body as Record<string, unknown>)["key"] : undefined;
    if (typeof key !== "string" || !key.trim()) {
      res.status(400).json({ error: "Paste your licence key." });
      return;
    }
    const v = verifyLicenceKey(key);
    if (!v.ok) {
      res.status(400).json({ error: v.reason });
      return;
    }
    fs.writeFileSync(files.keyFile, key.trim(), { mode: 0o600 });
    res.json({ licence: licenceStatus(files) });
  });

  api.delete("/licence", (_req: Request, res: Response) => {
    fs.rmSync(files.keyFile, { force: true });
    res.json({ licence: licenceStatus(files) });
  });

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
