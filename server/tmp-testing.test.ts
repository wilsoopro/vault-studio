/** server/tmp-testing.test.ts — the temp folder helper the other tests build on. */
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import fs from "node:fs";
import os from "node:os";
import { pinRealTmpdirOnWindows, realTmpdir } from "./tmp-testing.js";

describe("realTmpdir", () => {
  it("names the same folder as os.tmpdir(), spelled as the file system does", () => {
    const real = realTmpdir();

    expect(real).toBe(fs.realpathSync.native(os.tmpdir()));
    expect(fs.statSync(real).isDirectory()).toBe(true);
  });
});

describe("pinRealTmpdirOnWindows", () => {
  let saved: Record<string, string | undefined> = {};
  beforeEach(() => {
    saved = { TEMP: process.env["TEMP"], TMP: process.env["TMP"] };
    delete process.env["TEMP"];
    delete process.env["TMP"];
  });
  afterEach(() => {
    for (const [k, v] of Object.entries(saved)) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
  });

  it("on Windows points TEMP and TMP at the real temp folder", () => {
    const real = realTmpdir();

    pinRealTmpdirOnWindows("win32");

    expect({ TEMP: process.env["TEMP"], TMP: process.env["TMP"] }).toEqual({ TEMP: real, TMP: real });
  });

  it.each(["linux", "darwin"] as const)("on %s changes nothing", (platform) => {
    pinRealTmpdirOnWindows(platform);

    expect({ TEMP: process.env["TEMP"], TMP: process.env["TMP"] }).toEqual({ TEMP: undefined, TMP: undefined });
  });
});
