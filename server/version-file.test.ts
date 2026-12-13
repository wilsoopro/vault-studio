/**
 * server/version-file.test.ts — one version everywhere. package.json is the
 * source (the update check reads it at start); VERSION.txt is the copy people
 * read and quote in a bug report, and package-lock.json repeats it twice.
 * This fails the build when any of them is left behind by a version change.
 */
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const read = (name: string): string => fs.readFileSync(path.join(root, name), "utf8");
const version = (JSON.parse(read("package.json")) as { version: string }).version;

describe("the app version is the same in every file that states it", () => {
  it("package.json holds a plain x.y.z version", () => {
    expect(version).toMatch(/^\d+\.\d+\.\d+$/);
  });

  // Compared trimmed: a checkout that rewrote the line ending still states the same version.
  it("VERSION.txt is that version and nothing else", () => {
    expect(read("VERSION.txt").trim()).toBe(version);
  });

  it("package-lock.json states it at the root and for the root package", () => {
    const lock = JSON.parse(read("package-lock.json")) as { version: string; packages: Record<string, { version: string }> };

    expect({ root: lock.version, rootPackage: lock.packages[""]?.version }).toEqual({ root: version, rootPackage: version });
  });
});
