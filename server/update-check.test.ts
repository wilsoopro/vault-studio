import http from "node:http";
import type { AddressInfo } from "node:net";
import { afterEach, describe, expect, it } from "vitest";
import { checkManifest, MAX_MANIFEST_BYTES, newerVersion } from "./update-check.js";

describe("newerVersion", () => {
  it.each([
    ["0.2.0", "0.1.0", true],
    ["0.1.0", "0.1.0", false],
    ["0.1.10", "0.1.9", true],
    ["v1.0", "0.9.9", true],
    ["0.1.0", "0.2.0", false],
  ])("%s vs %s", (a, b, want) => expect(newerVersion(a, b)).toBe(want));
});

describe("checkManifest", () => {
  const MANIFEST_URL = "https://updates.example.test/manifest.json";
  const DOWNLOAD_URL = "https://updates.example.test/app.zip";
  /** A stand-in for fetch that answers with `body`; no network is touched. */
  const answering = (body: string, init: ResponseInit = {}): typeof fetch => async () => new Response(body, init);

  it("reports a newer version with its link, notes and date", async () => {
    const fetchImpl = answering(JSON.stringify({ version: "0.3.0", downloadUrl: DOWNLOAD_URL, notes: "Fixes.", date: "2026-01-02" }));

    const answer = await checkManifest(MANIFEST_URL, "0.2.0", fetchImpl);

    expect(answer).toEqual({ latest: "0.3.0", available: true, downloadUrl: DOWNLOAD_URL, notes: "Fixes.", date: "2026-01-02" });
  });

  it("says nothing is available when the manifest names the running version", async () => {
    const fetchImpl = answering(JSON.stringify({ version: "0.2.0", downloadUrl: DOWNLOAD_URL }));

    const answer = await checkManifest(MANIFEST_URL, "0.2.0", fetchImpl);

    expect(answer).toEqual({ latest: "0.2.0", available: false, downloadUrl: DOWNLOAD_URL });
  });

  it("cuts an overlong version, date and notes text", async () => {
    const fetchImpl = answering(JSON.stringify({ version: `9.${"1".repeat(500)}`, downloadUrl: DOWNLOAD_URL, date: "d".repeat(500), notes: "n".repeat(5000) }));

    const answer = await checkManifest(MANIFEST_URL, "0.2.0", fetchImpl);

    expect({ latest: answer.latest.length, date: answer.date?.length, notes: answer.notes?.length }).toEqual({ latest: 64, date: 40, notes: 2000 });
  });

  it("refuses a body larger than the cap, whatever its declared length", async () => {
    const fetchImpl = answering(JSON.stringify({ version: "0.3.0", downloadUrl: DOWNLOAD_URL, notes: "n".repeat(MAX_MANIFEST_BYTES) }));

    await expect(checkManifest(MANIFEST_URL, "0.2.0", fetchImpl)).rejects.toThrow("the update file is too large");
  });

  it("refuses on the declared length alone, before reading the body", async () => {
    const fetchImpl = answering("{}", { headers: { "content-length": String(MAX_MANIFEST_BYTES + 1) } });

    await expect(checkManifest(MANIFEST_URL, "0.2.0", fetchImpl)).rejects.toThrow("the update file is too large");
  });

  it.each([
    ["is not JSON", "<html>"],
    ["is JSON null", "null"],
    ["has no version", JSON.stringify({ downloadUrl: DOWNLOAD_URL })],
    ["has a download link that is not https", JSON.stringify({ version: "0.3.0", downloadUrl: "http://updates.example.test/app.zip" })],
  ])("refuses a manifest that %s", async (_name, body) => {
    await expect(checkManifest(MANIFEST_URL, "0.2.0", answering(body))).rejects.toThrow("the update file is not in the expected format");
  });

  it("reports the status when the update server answers with an error", async () => {
    await expect(checkManifest(MANIFEST_URL, "0.2.0", answering("no", { status: 503 }))).rejects.toThrow("the update server answered 503");
  });

  describe("against a real loopback server", () => {
    let server: http.Server | undefined;
    afterEach(async () => {
      await new Promise<void>((resolve) => (server ? server.close(() => resolve()) : resolve()));
      server = undefined;
    });

    it("does not follow a redirect: the second address is never asked", async () => {
      const asked: string[] = [];
      server = http.createServer((req, res) => {
        asked.push(req.url ?? "");
        if (req.url === "/manifest.json") res.writeHead(302, { location: "/elsewhere.json" }).end();
        else res.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify({ version: "9.9.9", downloadUrl: DOWNLOAD_URL }));
      });
      await new Promise<void>((resolve) => server!.listen(0, "127.0.0.1", resolve));
      const port = (server.address() as AddressInfo).port;

      await expect(checkManifest(`http://127.0.0.1:${port}/manifest.json`, "0.2.0")).rejects.toThrow(/redirect/i);
      expect(asked).toEqual(["/manifest.json"]);
    });
  });
});
