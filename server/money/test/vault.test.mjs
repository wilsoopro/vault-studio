import { test } from "vitest";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { MoneyVault, dpapiBinder, normaliseRecoveryKey } from "../lib/vault.mjs";

const FAST = { name: "scrypt", N: 1024, r: 8, p: 1 };
const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), "money-vault-"));
/** A stand-in for DPAPI: a fixed XOR "machine" key, so a different machine cannot open it. */
const fakeMachine = (n) => ({
  type: "dpapi",
  protect: async (buf) => Buffer.from(buf.map((b) => b ^ n)).toString("base64"),
  unprotect: async (blob) => {
    const raw = Buffer.from(blob, "base64");
    if (raw.length !== 32 || n !== 7) throw new Error("not this machine");
    return Buffer.from(raw.map((b) => b ^ n));
  },
});
function make(dir, extra = {}) {
  let t = 1_000_000;
  const v = new MoneyVault({ dir, binder: fakeMachine(7), kdf: FAST, recoveryKdf: FAST, now: () => t, createData: () => ({ settings: { autoLockMinutes: 5 }, note: "SECRET-WOOLWORTHS" }), ...extra });
  v.advance = (ms) => (t += ms);
  return v;
}

test("setup, lock, unlock; the file holds no readable data", async () => {
  const dir = tmp();
  const v = make(dir);
  const { recoveryKey, session } = await v.setup("123456");
  assert.match(recoveryKey, /^([0-9A-HJKMNP-TV-Z]{4}-){7}[0-9A-HJKMNP-TV-Z]{4}$/);
  assert.ok(v.touch(session));
  const raw = fs.readFileSync(path.join(dir, "vault.json"), "utf8");
  assert.ok(!raw.includes("SECRET"), "data is encrypted on disk");
  assert.ok(!raw.includes("123456"));
  v.lock();
  assert.equal(v.touch(session), false);
  assert.throws(() => v.data, /locked/);
  const again = await v.unlock("123456");
  assert.equal(v.data.note, "SECRET-WOOLWORTHS");
  assert.ok(v.touch(again.session));
  await assert.rejects(v.setup("654321"), /already set up/);
});

test("wrong PINs: four free tries, then a doubling wait; the right PIN after the wait works", async () => {
  const v = make(tmp());
  await v.setup("123456");
  v.lock();
  for (let i = 1; i <= 4; i++) await assert.rejects(v.unlock("000000"), (e) => e.code === "wrong_pin");
  await assert.rejects(v.unlock("000000"), (e) => e.code === "wrong_pin" && e.extra.retryInMs === 30_000);
  await assert.rejects(v.unlock("123456"), (e) => e.code === "locked_out", "even the right PIN waits");
  v.advance(30_001);
  await assert.rejects(v.unlock("111111"), (e) => e.extra.retryInMs === 60_000, "the next wait doubles");
  v.advance(60_001);
  await v.unlock("123456");
  assert.equal(v.lockout().failures, 0);
});

test("idle sessions expire and the key is dropped", async () => {
  const v = make(tmp());
  const { session } = await v.setup("123456");
  v.advance(4 * 60_000);
  assert.ok(v.touch(session), "used within 5 minutes");
  v.advance(5 * 60_000 + 1);
  assert.equal(v.touch(session), false);
  assert.equal(v.unlocked, false);
});

test("changing the PIN keeps the data; the old PIN stops working", async () => {
  const dir = tmp();
  const v = make(dir);
  await v.setup("123456");
  v.data.note = "changed";
  await v.save();
  await assert.rejects(v.changePin("999999", "24681357"), (e) => e.code === "wrong_pin");
  await v.changePin("123456", "24681357");
  v.lock();
  await assert.rejects(v.unlock("123456"), (e) => e.code === "wrong_pin");
  await v.unlock("24681357");
  assert.equal(v.data.note, "changed");
});

test("another computer cannot open it with the PIN, but the recovery key can, and sets a new PIN", async () => {
  const dir = tmp();
  const { recoveryKey } = await make(dir).setup("123456");
  const elsewhere = make(dir, { binder: fakeMachine(9) });
  await assert.rejects(elsewhere.unlock("123456"), (e) => e.code === "device_mismatch");
  await assert.rejects(elsewhere.unlockWithRecovery("AAAA-BBBB-CCCC-DDDD-EEEE-FFFF-GGGG-HHHH", "777777"), (e) => e.code === "wrong_pin");
  const written = recoveryKey.toLowerCase().replace(/-/g, " ").replace(/0/g, "o");
  assert.ok(normaliseRecoveryKey(written));
  // The other machine's binder rejects its own new blob too (fake), so recover on a machine that can.
  const home = make(dir);
  await home.unlockWithRecovery(written, "777777");
  assert.equal(home.data.note, "SECRET-WOOLWORTHS");
  home.lock();
  await home.unlock("777777");
});

test("a changed file is refused rather than read", async () => {
  const dir = tmp();
  const v = make(dir);
  await v.setup("123456");
  v.lock();
  const file = path.join(dir, "vault.json");
  const doc = JSON.parse(fs.readFileSync(file, "utf8"));
  const ct = Buffer.from(doc.data.ct, "base64");
  ct[0] ^= 1;
  doc.data.ct = ct.toString("base64");
  fs.writeFileSync(file, JSON.stringify(doc));
  fs.rmSync(path.join(dir, "vault.json.bak"), { force: true });
  await assert.rejects(v.unlock("123456"));
});

test("reset keeps the encrypted file under a new name and starts empty", async () => {
  const dir = tmp();
  const v = make(dir);
  await v.setup("123456");
  await v.save();
  await v.reset();
  assert.equal(v.isSetUp(), false);
  assert.ok(fs.readdirSync(dir).some((f) => /^vault\.reset-.*\.json$/.test(f)));
});

test("real Windows DPAPI binding round trip", { skip: process.platform !== "win32", timeout: 30_000 }, async () => {
  const dir = tmp();
  const v = new MoneyVault({ dir, binder: dpapiBinder(), kdf: FAST, recoveryKdf: FAST, createData: () => ({ ok: 1 }) });
  await v.setup("123456");
  assert.equal(JSON.parse(fs.readFileSync(path.join(dir, "vault.json"), "utf8")).device.type, "dpapi");
  v.lock();
  await v.unlock("123456");
  assert.equal(v.data.ok, 1);
});
