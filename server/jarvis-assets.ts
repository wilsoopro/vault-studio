/**
 * server/jarvis-assets.ts — the optional JARVIS HUD backdrop.
 *
 * Nothing ships in the repo: the HUD draws its own navy field and glow. A
 * user who wants moving art behind it drops their own file into
 * `<home>/jarvis/` as `backdrop.webm`, `backdrop.mp4` and/or `backdrop.jpg`.
 * GET /api/assets/jarvis reports which exist (the HUD shows the video, the
 * still when motion is reduced, or nothing), and GET /api/assets/jarvis/:file
 * streams one.
 *
 * Security decisions (the same as the intro video, server/intro-assets.ts):
 *  - only the exact names in JARVIS_BACKDROP_FILES are served; the request
 *    name is a Map key, never joined onto a path from user input;
 *  - the file must be a regular file (no symlink) whose realpath is inside
 *    `<home>/jarvis`;
 *  - the Content-Type comes from this table, with nosniff;
 *  - the art is the user's own and stays in the data home: it is never
 *    copied into the repo, an export or a build.
 */
import type { Router } from "express";
import { allowListedFile } from "./fs-guard.js";

export const JARVIS_BACKDROP_FILES: ReadonlyMap<string, string> = new Map([
  ["backdrop.webm", "video/webm"],
  ["backdrop.mp4", "video/mp4"],
  ["backdrop.jpg", "image/jpeg"],
]);

export interface JarvisBackdropManifest {
  webm: boolean;
  mp4: boolean;
  poster: boolean;
}

export function jarvisBackdropManifest(jarvisDir: string): JarvisBackdropManifest {
  const has = (name: string): boolean => allowListedFile(jarvisDir, name, JARVIS_BACKDROP_FILES) !== undefined;
  return { webm: has("backdrop.webm"), mp4: has("backdrop.mp4"), poster: has("backdrop.jpg") };
}

/** Mount the two routes on the (token-gated) /api router. */
export function registerJarvisAssetRoutes(api: Router, jarvisDir: string): void {
  api.get("/assets/jarvis", (_req, res) => {
    res.json(jarvisBackdropManifest(jarvisDir));
  });
  api.get("/assets/jarvis/:file", (req, res) => {
    const name = req.params.file;
    const file = allowListedFile(jarvisDir, name, JARVIS_BACKDROP_FILES);
    const type = JARVIS_BACKDROP_FILES.get(name);
    if (!file || !type) {
      res.status(404).json({ error: "no such backdrop" });
      return;
    }
    res.setHeader("X-Content-Type-Options", "nosniff");
    res.setHeader("Cache-Control", "private, max-age=3600");
    // dotfiles "allow": the default home is a dot-folder (see intro-assets.ts).
    res.sendFile(file, { headers: { "Content-Type": type }, dotfiles: "allow" }, (err) => {
      if (err && !res.headersSent) res.status(404).json({ error: "no such backdrop" });
    });
  });
}
