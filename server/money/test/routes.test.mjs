import { test } from "vitest";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createMoney } from "../plugin.mjs";
import { UP_BASE } from "../lib/up.mjs";

const FAST = { name: "scrypt", N: 1024, r: 8, p: 1 };

/** The plugin mounted on a stand-in router, called the way Studio's bridge calls it. */
function harness(opts = {}) {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), "money-routes-"));
  const money = createMoney({ home, binder: { type: "none" }, kdf: FAST, recoveryKdf: FAST, today: () => "2026-11-12", ...opts });
  const routes = new Map();
  money.mount({ post: (p, fn) => routes.set(p, fn) });
  let session = null;
  async function call(p, body = {}, req = {}) {
    const handler = routes.get(p);
    assert.ok(handler, `route ${p}`);
    const res = {
      statusCode: 200,
      headers: {},
      locals: { auth: req.auth ?? { kind: "master" } },
      setHeader(k, v) { this.headers[k.toLowerCase()] = v; },
      status(c) { this.statusCode = c; return this; },
      json(b) { this.body = b; return this; },
    };
    await handler({ socket: { remoteAddress: req.remote ?? "127.0.0.1" }, headers: { host: req.host ?? "127.0.0.1:5480", origin: req.origin ?? "http://127.0.0.1:5480" }, body: { session, ...body } }, res);
    return res;
  }
  return { home, money, call, setSession: (s) => (session = s), stop: () => money._test.stop() };
}

const COMMBANK = ['12/11/2026,"-64.30","WOOLWORTHS 4321 PERTH WA AUS Card xx1234","+2410.20"', '11/11/2026,"-15.99","NETFLIX.COM MELBOURNE AU AUS Card xx1234","+2474.50"', '10/11/2026,"+2650.00","Direct Credit 123456 ACME PTY LTD SALARY","+2490.49"'].join("\n");

test("first run, import a CommBank file, see it on the dashboard and the Home card", async () => {
  const h = harness();
  try {
    let r = await h.call("/status", { probe: "money" });
    assert.deepEqual([r.statusCode, r.body.setUp, r.body.bridgeBody, r.body.sessionValid], [200, false, true, false]);
    assert.equal((await h.call("/dashboard")).statusCode, 401, "nothing without a session");
    r = await h.call("/setup", { pin: "12345" });
    assert.equal(r.statusCode, 400, "PIN too short");
    r = await h.call("/setup", { pin: "123456" });
    assert.equal(r.statusCode, 200);
    assert.ok(r.body.recoveryKey);
    h.setSession(r.body.session);
    r = await h.call("/import/preview", { fileName: "CSVData.csv", text: COMMBANK, bank: "cba" });
    assert.equal(r.statusCode, 200, JSON.stringify(r.body));
    assert.equal(r.body.accounts[0].count, 3);
    assert.equal(r.body.accounts[0].signCheck, "balance");
    assert.equal(r.body.accounts[0].suggestedName, "CommBank Account");
    const previewId = r.body.previewId;
    r = await h.call("/import/commit", { previewId, bank: "cba", targets: [{ key: "", name: "Everyday", type: "transaction" }] });
    assert.deepEqual(r.body.results.map((x) => [x.added, x.duplicates]), [[3, 0]]);
    r = await h.call("/import/commit", { previewId, bank: "cba", targets: [{ key: "" }] });
    assert.equal(r.statusCode, 410, "a preview is used once");
    r = await h.call("/dashboard");
    assert.equal(r.body.accounts.length, 1);
    assert.equal(r.body.accounts[0].balance, 241020);
    assert.equal(r.body.kpis.income, 265000);
    assert.equal(r.body.kpis.spending, 6430 + 1599);
    assert.equal(r.body.connections.up.connected, false);
    // Re-import the same file into the same account: nothing new.
    r = await h.call("/import/preview", { fileName: "CSVData.csv", text: COMMBANK, bank: "cba" });
    const match = r.body.accounts[0].match;
    assert.ok(match, "the existing CommBank account is offered");
    r = await h.call("/import/commit", { previewId: r.body.previewId, bank: "cba", targets: [{ key: "", accountId: match }] });
    assert.deepEqual(r.body.results.map((x) => [x.added, x.duplicates]), [[0, 3]]);
    // Home card: amounts while unlocked and no phone is paired...
    assert.match(h.money.summary().headline, /^Spent \$80/);
    // ...hidden when a phone is paired, and gone when locked.
    fs.writeFileSync(path.join(h.home, "devices.json"), JSON.stringify({ version: 1, keyCheck: "x", devices: [{ id: "p" }] }));
    assert.equal(h.money.summary().headline, "Unlocked");
    await h.call("/lock");
    assert.equal(h.money.summary().headline, "Locked");
    assert.equal(h.money._test.previews.size, 0, "previews (plaintext) are dropped on lock");
  } finally {
    h.stop();
  }
});

test("phones, other devices and other hosts are refused before anything runs", async () => {
  const h = harness();
  try {
    for (const req of [{ auth: { kind: "device", deviceId: "phone" } }, { remote: "192.168.1.20" }, { host: "vault.example.com" }, { origin: "https://evil.example" }]) {
      const r = await h.call("/setup", { pin: "123456" }, req);
      assert.equal(r.statusCode, 403, JSON.stringify(req));
      assert.equal(r.body.error, "this_computer_only");
    }
    assert.equal(h.money._test.vault.isSetUp(), false, "the refused setup did nothing");
  } finally {
    h.stop();
  }
});

test("a missing PIN (an old Studio that drops request bodies) is not counted as a wrong try", async () => {
  const h = harness();
  try {
    await h.call("/setup", { pin: "123456" });
    await h.call("/lock");
    for (let i = 0; i < 8; i++) assert.equal((await h.call("/unlock", {})).statusCode, 400);
    assert.equal(h.money._test.vault.lockout().failures, 0);
    const r = await h.call("/unlock", { pin: "999999" });
    assert.equal(r.statusCode, 401);
    assert.match(r.body.message, /3 more tries/);
  } finally {
    h.stop();
  }
});

test("Up: token checked, accounts and pages read, the token never follows a link off Up", async () => {
  const seen = [];
  const pages = {
    [`${UP_BASE}/util/ping`]: { meta: { id: "c1", statusEmoji: "⚡" } },
    [`${UP_BASE}/accounts?page%5Bsize%5D=100`]: { data: [{ id: "acc1", attributes: { displayName: "Spending", accountType: "TRANSACTIONAL", ownershipType: "INDIVIDUAL", balance: { valueInBaseUnits: 123456 } } }], links: { next: null } },
    [`${UP_BASE}/transactions?page%5Bsize%5D=100`]: {
      data: [
        { id: "t1", attributes: { status: "SETTLED", description: "Woolworths", amount: { valueInBaseUnits: -4520 }, settledAt: "2026-11-10T10:00:00+08:00", createdAt: "2026-11-10T09:00:00+08:00" }, relationships: { account: { data: { id: "acc1" } }, transferAccount: { data: null }, category: { data: { id: "groceries" } } } },
      ],
      links: { next: `${UP_BASE}/transactions?page%5Bafter%5D=t1` },
    },
    [`${UP_BASE}/transactions?page%5Bafter%5D=t1`]: {
      data: [{ id: "t2", attributes: { status: "HELD", description: "Transfer to Saver", amount: { valueInBaseUnits: -10000 }, settledAt: null, createdAt: "2026-11-11T09:00:00+08:00" }, relationships: { account: { data: { id: "acc1" } }, transferAccount: { data: { id: "acc2" } }, category: { data: null } } }],
      links: { next: "https://evil.example/steal" },
    },
  };
  const fetchImpl = async (url, init) => {
    seen.push(url);
    assert.equal(init.headers.Authorization, "Bearer up:yak:abcdefghijklmnopqrstuvwxyz");
    const body = pages[url];
    return { status: body ? 200 : 404, ok: Boolean(body), json: async () => body };
  };
  const h = harness({ fetchImpl });
  try {
    h.setSession((await h.call("/setup", { pin: "123456" })).body.session);
    let r = await h.call("/up/connect", { token: "not a token" });
    assert.equal(r.statusCode, 400);
    r = await h.call("/up/connect", { token: "up:yak:abcdefghijklmnopqrstuvwxyz" });
    assert.equal(r.statusCode, 200, JSON.stringify(r.body));
    assert.deepEqual([r.body.accounts, r.body.added], [1, 2]);
    assert.ok(seen.every((u) => u.startsWith(UP_BASE)), "never left the Up API");
    r = await h.call("/dashboard");
    const acc = r.body.accounts[0];
    assert.deepEqual([acc.institution, acc.balance, acc.source], ["up", 123456, "up"]);
    r = await h.call("/transactions", {});
    const byDesc = Object.fromEntries(r.body.items.map((t) => [t.description, t]));
    assert.equal(byDesc.Woolworths.category, "groceries", "Up's own category is used");
    assert.equal(byDesc.Woolworths.pending, false);
    assert.equal(byDesc["Transfer to Saver"].category, "transfers", "Up marks it as a transfer between accounts");
    assert.equal(byDesc["Transfer to Saver"].pending, true, "held: listed as pending");
    r = await h.call("/dashboard");
    assert.equal(r.body.kpis.spending, 4520, "pending amounts are left out of the totals");
  } finally {
    h.stop();
  }
});
