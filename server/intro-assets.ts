/**
 * server/intro-assets.ts — the opening-intro video (wave 1, #1).
 *
 * The built-in "vault opening" video ships in `<repo>/assets/intro/`
 * (rendered by scripts/make-intro-video.mjs). A user's own video in
 * `<home>/intro/` replaces it as a whole. GET /api/assets/intro reports which
 * assets exist (the web overlay picks the video or its CSS-only fallback from
 * this), and GET /api/assets/intro/:file streams one of them.
 *
 * Security decisions:
 *  - only the exact names in INTRO_FILES are served: the request name is a
 *    Map key, never joined onto a path from user input, so there is no
 *    traversal to get wrong;
 *  - the bundled folder is a fixed server-side path, never from a request;
 *  - each file must be a REGULAR file (lstat: a symlink is refused, even to
 *    somewhere inside the home) whose realpath is inside its intro folder;
 *  - the Content-Type comes from this table, not from the file, and nosniff
 *    is set. Range requests (video seeking) are handled by res.sendFile.
 */
import path from "node:path";
import type { Router } from "express";
import { isWithin, lstatOrUndefined, realpathOrUndefined } from "./fs-guard.js";

export const INTRO_FILES: ReadonlyMap<string, string> = new Map([
  ["vault-open.webm", "video/webm"],
  ["vault-open.mp4", "video/mp4"],
  ["vault-open-poster.jpg", "image/jpeg"],
]);

export interface IntroManifest {
  webm: boolean;
  mp4: boolean;
  poster: boolean;
}

/** The checked absolute path of an allow-listed intro asset, or undefined. */
export function introAssetPath(introDir: string, name: string): string | undefined {
  if (!INTRO_FILES.has(name)) return undefined;
  const dirStat = lstatOrUndefined(introDir);
  if (!dirStat || dirStat.isSymbolicLink() || !dirStat.isDirectory()) return undefined;
  const file = path.join(introDir, name);
  const st = lstatOrUndefined(file);
  if (!st || st.isSymbolicLink() || !st.isFile()) return undefined;
  const realDir = realpathOrUndefined(introDir);
  const realFile = realpathOrUndefined(file);
  if (!realDir || !realFile || !isWithin(realFile, realDir)) return undefined;
  return realFile;
}

/** The user's own video set wins as a whole; otherwise the bundled default in <repo>/assets/intro (same checks). */
function activeIntroDir(introDir: string, bundledDir?: string): string {
  const userHasVideo = introAssetPath(introDir, "vault-open.webm") !== undefined || introAssetPath(introDir, "vault-open.mp4") !== undefined;
  return userHasVideo || !bundledDir ? introDir : bundledDir;
}
export function introManifest(userDir: string, bundledDir?: string): IntroManifest {
  const introDir = activeIntroDir(userDir, bundledDir);
  return {
    webm: introAssetPath(introDir, "vault-open.webm") !== undefined,
    mp4: introAssetPath(introDir, "vault-open.mp4") !== undefined,
    poster: introAssetPath(introDir, "vault-open-poster.jpg") !== undefined,
  };
}

/** Mount the two routes on the (token-gated) /api router. */
export function registerIntroAssetRoutes(api: Router, introDir: string, bundledDir?: string): void {
  api.get("/assets/intro", (_req, res) => {
    res.json(introManifest(introDir, bundledDir));
  });
  api.get("/assets/intro/:file", (req, res) => {
    const name = req.params.file;
    const file = introAssetPath(activeIntroDir(introDir, bundledDir), name);
    const type = INTRO_FILES.get(name);
    if (!file || !type) {
      res.status(404).json({ error: "no such intro asset" });
      return;
    }
    res.setHeader("X-Content-Type-Options", "nosniff");
    res.setHeader("Cache-Control", "private, max-age=3600");
    // `headers` (not res.type()) so the exact allow-listed type is sent with no charset suffix.
    // dotfiles "allow": the default home is ~/.vault-studio, a dot-folder, and
    // `send` would otherwise refuse the whole path. The name allowlist and the
    // realpath check above are the guard, not this option.
    res.sendFile(file, { headers: { "Content-Type": type }, dotfiles: "allow" }, (err) => {
      if (err && !res.headersSent) res.status(404).json({ error: "no such intro asset" });
    });
  });
}
