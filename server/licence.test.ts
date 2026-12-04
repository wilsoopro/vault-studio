import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { licenceFiles, licenceStatus, newerVersion, signLicence, TRIAL_DAYS, verifyLicenceKey } from "./licence.js";

const { publicKey, privateKey } = crypto.generateKeyPairSync("ed25519");
const PUB = publicKey.export({ type: "spki", format: "pem" }).toString();
const PRIV = privateKey.export({ type: "pkcs8", format: "pem" }).toString();
const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), "vs-lic-"));

describe("licence keys", () => {
  it("accepts a key signed with the matching private key", () => {
    const key = signLicence({ name: "Jane", plan: "pro" }, PRIV);
    const v = verifyLicenceKey(key, PUB);
    expect(v.ok && v.payload.name).toBe("Jane");
  });

  it("refuses a tampered key, a key from another signer, and junk", () => {
    const key = signLicence({ name: "Jane" }, PRIV);
    const [body, sig] = key.split(".");
    const forged = `${Buffer.from(JSON.stringify({ name: "Mallory" })).toString("base64url")}.${sig}`;
    expect(verifyLicenceKey(forged, PUB).ok).toBe(false);
    const other = crypto.generateKeyPairSync("ed25519").privateKey.export({ type: "pkcs8", format: "pem" }).toString();
    expect(verifyLicenceKey(signLicence({ name: "Jane" }, other), PUB).ok).toBe(false);
    expect(verifyLicenceKey("hello", PUB).ok).toBe(false);
    expect(verifyLicenceKey(`${body}.${sig}.x`, PUB).ok).toBe(false);
  });
});

describe("licence status", () => {
  it("counts the trial down from first launch, then ends it", () => {
    const files = licenceFiles(tmp());
    const t0 = Date.parse("2026-10-01T00:00:00Z");
    expect(licenceStatus(files, t0, PUB)).toEqual({ state: "trial", daysLeft: TRIAL_DAYS });
    expect(licenceStatus(files, t0 + 3 * 86_400_000, PUB)).toEqual({ state: "trial", daysLeft: TRIAL_DAYS - 3 });
    expect(licenceStatus(files, t0 + TRIAL_DAYS * 86_400_000, PUB)).toEqual({ state: "trial-ended" });
  });

  it("reports licensed, expired and invalid keys", () => {
    const files = licenceFiles(tmp());
    fs.writeFileSync(files.keyFile, signLicence({ name: "Jane", expires: "2027-01-01" }, PRIV));
    expect(licenceStatus(files, Date.parse("2026-10-27"), PUB)).toMatchObject({ state: "licensed", holder: "Jane" });
    expect(licenceStatus(files, Date.parse("2027-02-01"), PUB)).toMatchObject({ state: "expired" });
    fs.writeFileSync(files.keyFile, "junk");
    expect(licenceStatus(files, Date.now(), PUB).state).toBe("invalid");
  });
});

describe("newerVersion", () => {
  it.each([
    ["0.2.0", "0.1.0", true],
    ["0.1.0", "0.1.0", false],
    ["0.1.10", "0.1.9", true],
    ["v1.0", "0.9.9", true],
    ["0.1.0", "0.2.0", false],
  ])("%s vs %s", (a, b, want) => expect(newerVersion(a, b)).toBe(want));
});
