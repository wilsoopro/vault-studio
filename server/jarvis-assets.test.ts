/**
 * server/jarvis-assets.test.ts — the optional JARVIS HUD backdrop: nothing by
 * default, the user's own file from <home>/jarvis when present, and only the
 * three allow-listed names.
 */
import fs from "node:fs";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { startHarness, type Harness } from "./wave4-testing.js";
import { jarvisBackdropManifest } from "./jarvis-assets.js";

let h: Harness | undefined;
afterEach(async () => {
  await h?.close();
  h = undefined;
});

const get = (hh: Harness, p: string, token = true): Promise<Response> => fetch(`${hh.base}${p}`, token ? { headers: { "x-vault-token": hh.token } } : {});

describe("GET /api/assets/jarvis", () => {
  it("reports nothing on a fresh home, then serves the user's own backdrop with the listed type", async () => {
    h = await startHarness("vs-jarvis-assets-");
    expect(await (await get(h, "/api/assets/jarvis")).json()).toEqual({ webm: false, mp4: false, poster: false });
    expect((await get(h, "/api/assets/jarvis/backdrop.mp4")).status).toBe(404);

    const dir = path.join(h.home, "jarvis");
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, "backdrop.mp4"), Buffer.from([0, 0, 0, 0x18, 0x66, 0x74, 0x79, 0x70]));
    fs.writeFileSync(path.join(dir, "backdrop.jpg"), Buffer.from([0xff, 0xd8, 0xff, 0xe0]));
    expect(await (await get(h, "/api/assets/jarvis")).json()).toEqual({ webm: false, mp4: true, poster: true });

    const res = await get(h, "/api/assets/jarvis/backdrop.mp4");
    expect(res.status).toBe(200);
    expect(res.headers.get("content-type")).toBe("video/mp4");
    expect(res.headers.get("x-content-type-options")).toBe("nosniff");
    expect(Buffer.from(await res.arrayBuffer()).subarray(4, 8).toString("latin1")).toBe("ftyp");
  });

  it("serves only the allow-listed names, and nothing without the token", async () => {
    h = await startHarness("vs-jarvis-assets-");
    const dir = path.join(h.home, "jarvis");
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, "backdrop.mp4"), "x");
    fs.writeFileSync(path.join(dir, "actions.json"), JSON.stringify({ intents: [] }));
    fs.writeFileSync(path.join(dir, "log.jsonl"), "{}\n");
    for (const p of ["actions.json", "log.jsonl", "..%2Ftoken", "%2e%2e%2Fconfig.json", "BACKDROP.MP4", "backdrop.mp4%00.jpg"]) {
      expect((await get(h, `/api/assets/jarvis/${p}`)).status, p).toBe(404);
    }
    expect((await get(h, "/api/assets/jarvis/backdrop.mp4", false)).status).toBe(401);
    expect((await get(h, "/api/assets/jarvis", false)).status).toBe(401);
  });

  it("a folder standing in for the file is not a backdrop", () => {
    const tmp = fs.mkdtempSync(path.join(fs.realpathSync(process.env.TEMP ?? process.env.TMPDIR ?? "/tmp"), "vs-jarvis-dir-"));
    try {
      fs.mkdirSync(path.join(tmp, "backdrop.webm"));
      expect(jarvisBackdropManifest(tmp)).toEqual({ webm: false, mp4: false, poster: false });
      expect(jarvisBackdropManifest(path.join(tmp, "missing"))).toEqual({ webm: false, mp4: false, poster: false });
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });
});
