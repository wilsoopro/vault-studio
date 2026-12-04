/**
 * server/intro-assets.test.ts — the bundled default intro and the rule that a
 * user's own video in <home>/intro replaces it as a whole.
 */
import { describe, it, expect, afterEach } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { introManifest, introAssetPath } from "./intro-assets.js";

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const bundled = path.join(repoRoot, "assets", "intro");
const temps: string[] = [];
const tmp = (): string => { const d = fs.mkdtempSync(path.join(os.tmpdir(), "vs-intro-")); temps.push(d); return d; };
afterEach(() => { while (temps.length) fs.rmSync(temps.pop()!, { recursive: true, force: true }); });

describe("bundled intro video", () => {
  it("ships webm, mp4 and poster", () => {
    for (const f of ["vault-open.webm", "vault-open.mp4", "vault-open-poster.jpg"]) {
      expect(introAssetPath(bundled, f), f).toBeDefined();
    }
  });
  it("is used when the user folder is missing or empty", () => {
    expect(introManifest(path.join(tmp(), "intro"), bundled)).toEqual({ webm: true, mp4: true, poster: true });
  });
  it("is not used without a bundled dir (hermetic default)", () => {
    expect(introManifest(path.join(tmp(), "intro"))).toEqual({ webm: false, mp4: false, poster: false });
  });
  it("is replaced as a whole by the user's own video", () => {
    const dir = path.join(tmp(), "intro");
    fs.mkdirSync(dir);
    fs.writeFileSync(path.join(dir, "vault-open.mp4"), "x");
    expect(introManifest(dir, bundled)).toEqual({ webm: false, mp4: true, poster: false });
  });
  it("a user poster alone does not replace the bundled video", () => {
    const dir = path.join(tmp(), "intro");
    fs.mkdirSync(dir);
    fs.writeFileSync(path.join(dir, "vault-open-poster.jpg"), "x");
    expect(introManifest(dir, bundled)).toEqual({ webm: true, mp4: true, poster: true });
  });
});
