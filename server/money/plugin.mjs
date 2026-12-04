/**
 * Money — a private bank and budget dashboard, built into Vault Studio (docs/MONEY.md).
 *
 * Lives in server/money/ and is registered by server/index.ts through builtin.ts. It keeps its
 * data in <home>/money/ under Studio's data home (encrypted, see lib/vault.mjs). Every route is
 * POST under /api/plugins/money/*, behind Studio's own sign-in, and refuses anything that is not
 * this computer (lib/local-only.mjs): no paired phone, no other device. The panel talks to these
 * routes only through Studio's sandboxed panel bridge.
 *
 * Routes that read or change data need the session the PIN unlock returned. The Home card
 * shows amounts only while Money is unlocked on this computer and no phone is paired.
 */
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { analyse, categoryList, homeSummary } from "./lib/analytics.mjs";
import { BANK_BY_ID, BANK_GROUPS, BANKS } from "./lib/banks.mjs";
import { merchantLabel } from "./lib/categories.mjs";
import { parseExport } from "./lib/importers.mjs";
import { notFromThisComputer } from "./lib/local-only.mjs";
import {
  ACCOUNT_TYPES,
  LIABILITY_TYPES,
  addAccount,
  createEmptyData,
  deleteRule,
  findAccount,
  importTransactions,
  mergeUp,
  normaliseData,
  queryTransactions,
  removeAccount,
  setBudgets,
  setCategory,
  updateAccount,
  updateSettings,
} from "./lib/store.mjs";
import { checkUpToken, upFetch, upPing } from "./lib/up.mjs";
import { cleanText, localDate, newId, parseAmountToCents, UserError } from "./lib/util.mjs";
import { MoneyVault } from "./lib/vault.mjs";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const MAX_FILE_CHARS = 6 * 1024 * 1024;
const PREVIEW_TTL_MS = 15 * 60_000;

/** Build the app. Studio passes its data home; the other options exist for the tests. */
export function createMoney(opts = {}) {
  if (typeof opts.home !== "string" || opts.home === "") throw new Error("createMoney needs Studio's data home");
  const home = opts.home;
  const vault = new MoneyVault({ dir: path.join(home, "money"), binder: opts.binder, now: opts.now, kdf: opts.kdf, recoveryKdf: opts.recoveryKdf, createData: createEmptyData });
  const fetchImpl = opts.fetchImpl ?? globalThis.fetch;
  const today = () => (opts.today ? opts.today() : localDate());
  const previews = new Map();
  vault.onLock = () => previews.clear();

  let normalisedState = null;
  function data() {
    const st = vault.requireUnlocked();
    if (normalisedState !== st) {
      st.data = normaliseData(st.data);
      normalisedState = st;
    }
    return st.data;
  }

  function pairedDevices() {
    try {
      const raw = JSON.parse(fs.readFileSync(path.join(home, "devices.json"), "utf8"));
      return Array.isArray(raw?.devices) ? raw.devices.length : 1;
    } catch (err) {
      return err?.code === "ENOENT" ? 0 : 1;
    }
  }

  function prunePreviews() {
    const t = Date.now();
    for (const [id, p] of previews) if (t - p.at > PREVIEW_TTL_MS) previews.delete(id);
  }

  function accountsView(d) {
    const stats = new Map();
    for (const t of d.transactions) {
      const s = stats.get(t.accountId) ?? { n: 0, from: null, to: null };
      s.n++;
      if (!s.from || t.date < s.from) s.from = t.date;
      if (!s.to || t.date > s.to) s.to = t.date;
      stats.set(t.accountId, s);
    }
    return d.accounts.map((a) => {
      const s = stats.get(a.id) ?? { n: 0, from: null, to: null };
      const bank = BANK_BY_ID.get(a.institution);
      return {
        id: a.id,
        institution: a.institution,
        institutionName: bank?.name ?? "Other",
        name: a.name,
        type: a.type,
        number: a.number,
        source: a.source,
        balance: a.balance,
        balanceDate: a.balanceDate,
        liability: LIABILITY_TYPES.has(a.type),
        includeInNetWorth: a.includeInNetWorth,
        hidden: a.hidden,
        lastImportAt: a.lastImportAt,
        transactions: s.n,
        dateFrom: s.from,
        dateTo: s.to,
      };
    });
  }

  function dashboard(month) {
    const d = data();
    const a = analyse(d, { month, today: today() });
    return {
      ...a,
      accounts: accountsView(d),
      settings: d.settings,
      rules: d.rules.map((r) => ({ id: r.id, pattern: r.pattern, label: merchantLabel(r.pattern), category: r.category, sign: r.sign ?? null, createdAt: r.createdAt })),
      budgetsSet: d.budgets,
      connections: { up: d.connections.up?.token ? { connected: true, lastSync: d.connections.up.lastSync ?? null } : { connected: false } },
      imports: d.imports.slice(-15).reverse(),
      deviceBinding: vault.status().deviceBinding,
    };
  }

  function matchAccount(d, parsed, bankId) {
    const sameBank = d.accounts.filter((a) => a.source === "file" && (!bankId || a.institution === bankId));
    if (parsed.number) {
      const hit = sameBank.find((a) => a.number && a.number === parsed.number);
      if (hit) return hit.id;
    }
    return sameBank.length === 1 && !parsed.number ? sameBank[0].id : null;
  }

  function defaultAccountName(bankId, parsed) {
    const bank = BANK_BY_ID.get(bankId)?.name ?? "Bank";
    const kind = { savings: "Savings", credit: "Credit card", loan: "Loan" }[parsed.type] ?? "Account";
    return `${bank} ${kind}${parsed.number ? ` ${parsed.number}` : ""}`.slice(0, 60);
  }

  function previewView(entry) {
    const d = data();
    const p = entry.parsed;
    return {
      previewId: entry.id,
      fileName: entry.fileName,
      format: p.format,
      warnings: p.warnings,
      needsMapping: p.needsMapping,
      columns: p.columns ?? null,
      sampleRows: p.sampleRows ?? null,
      mapping: p.mapping ?? null,
      dateOrder: p.dateOrder ?? null,
      flip: entry.flip,
      accounts: p.accounts.map((a) => ({
        key: a.key,
        number: a.number,
        bank: a.bank ?? null,
        type: a.type ?? null,
        name: a.name ?? null,
        count: a.count,
        dateFrom: a.dateFrom,
        dateTo: a.dateTo,
        moneyIn: a.moneyIn,
        moneyOut: a.moneyOut,
        balance: Number.isInteger(a.balanceCents) ? a.balanceCents : null,
        signCheck: a.signCheck,
        match: matchAccount(d, a, entry.bank),
        suggestedName: defaultAccountName(entry.bank, a),
        sample: a.transactions.slice(0, 6).map((t) => ({ date: t.date, amount: t.amountCents, description: t.description })),
      })),
    };
  }

  const handlers = {
    // ---- lock and unlock (no session needed)
    "/status": { session: false, run: (b) => ({ ...vault.status(), sessionValid: vault.touch(b.session), bridgeBody: b.probe === "money", homeShowsAmounts: pairedDevices() === 0 }) },
    "/setup": {
      session: false,
      run: async (b) => {
        if (typeof b.pin !== "string") throw new UserError(400, "no_pin", "Enter a PIN.");
        return vault.setup(b.pin);
      },
    },
    "/unlock": {
      session: false,
      run: async (b) => {
        if (typeof b.pin !== "string" || b.pin === "") throw new UserError(400, "no_pin", "Enter your PIN.");
        const out = await vault.unlock(b.pin);
        data();
        return out;
      },
    },
    "/recover": {
      session: false,
      run: async (b) => {
        if (typeof b.recoveryKey !== "string" || typeof b.newPin !== "string") throw new UserError(400, "no_key", "Enter your recovery key and a new PIN.");
        const out = await vault.unlockWithRecovery(b.recoveryKey, b.newPin);
        data();
        return out;
      },
    },
    "/lock": { session: false, run: () => (vault.lock(), { ok: true }) },
    "/reset": {
      session: false,
      run: async (b) => {
        if (b.confirm !== "DELETE") throw new UserError(400, "confirm", "Type DELETE to confirm.");
        await vault.reset();
        return { ok: true };
      },
    },
    // ---- everything below needs an unlocked session
    "/touch": { run: () => ({ ok: true, autoLockMinutes: data().settings.autoLockMinutes }) },
    "/dashboard": { run: (b) => dashboard(typeof b.month === "string" ? b.month : undefined) },
    "/transactions": {
      run: (b) => {
        const d = data();
        const r = queryTransactions(d, b);
        return { ...r, items: r.items.map((t) => ({ id: t.id, accountId: t.accountId, date: t.date, amount: t.amount, description: t.description, merchant: merchantLabel(t.merchant), category: t.category, categorySource: t.categorySource, pending: t.pending === true })) };
      },
    },
    "/transactions/categorise": {
      run: async (b) => {
        const r = setCategory(data(), b.ids, String(b.category ?? ""), { applyToSimilar: b.applyToSimilar === true });
        await vault.save();
        return { updated: r.updated, rule: r.rule ? { pattern: merchantLabel(r.rule.pattern), category: r.rule.category } : null };
      },
    },
    "/import/preview": {
      run: (b) => {
        prunePreviews();
        let entry = typeof b.previewId === "string" ? previews.get(b.previewId) : undefined;
        if (!entry) {
          if (typeof b.text !== "string" || b.text.trim() === "") throw new UserError(400, "no_file", "Choose a file to import.");
          if (b.text.length > MAX_FILE_CHARS) throw new UserError(413, "too_big", "That file is too big. Export a shorter date range.");
          entry = { id: newId(), fileName: cleanText(b.fileName, 120) || "export", text: b.text, at: Date.now() };
          previews.set(entry.id, entry);
          while (previews.size > 4) previews.delete(previews.keys().next().value);
        }
        entry.bank = BANK_BY_ID.has(b.bank) ? b.bank : entry.bank ?? "other";
        entry.flip = b.flip === true;
        entry.parsed = parseExport(entry.fileName, entry.text, { mapping: b.mapping && typeof b.mapping === "object" ? b.mapping : undefined, flip: entry.flip });
        return previewView(entry);
      },
    },
    "/import/commit": {
      run: async (b) => {
        const entry = typeof b.previewId === "string" ? previews.get(b.previewId) : undefined;
        if (!entry?.parsed) throw new UserError(410, "preview_gone", "That import timed out. Choose the file again.");
        const d = data();
        const bank = BANK_BY_ID.has(b.bank) ? b.bank : entry.bank;
        const targets = Array.isArray(b.targets) ? b.targets : [];
        const results = [];
        for (const a of entry.parsed.accounts) {
          const t = targets.find((x) => x && typeof x === "object" && x.key === a.key);
          if (!t || t.skip === true) continue;
          let accountId = typeof t.accountId === "string" && t.accountId ? t.accountId : null;
          if (accountId) findAccount(d, accountId);
          else accountId = addAccount(d, { institution: bank, name: cleanText(t.name, 60) || defaultAccountName(bank, a), type: ACCOUNT_TYPES.includes(t.type) ? t.type : a.type ?? "transaction", number: a.number, source: "file" }).id;
          const r = importTransactions(d, accountId, a.transactions, { fileName: entry.fileName, format: entry.parsed.format, balanceCents: a.balanceCents, balanceDate: a.balanceDate ?? a.dateTo, dateFrom: a.dateFrom, dateTo: a.dateTo });
          results.push({ accountId, added: r.added, duplicates: r.duplicates });
        }
        if (results.length === 0) throw new UserError(400, "nothing_chosen", "Choose an account for at least one part of the file.");
        previews.delete(entry.id);
        await vault.save();
        return { results };
      },
    },
    "/accounts/manual": {
      run: async (b) => {
        const cents = parseAmountToCents(b.balance);
        if (cents === null) throw new UserError(400, "bad_amount", "Enter the value as a number, like 25000 or 1,250.50.");
        const debt = b.kind === "debt";
        const type = ACCOUNT_TYPES.includes(b.type) ? b.type : debt ? "loan" : "other";
        const name = cleanText(b.name, 60);
        if (!name) throw new UserError(400, "no_name", "Give the account a name.");
        const acc = addAccount(data(), { institution: "manual", name, type, source: "manual", balanceCents: debt ? -Math.abs(cents) : Math.abs(cents), balanceDate: today() });
        await vault.save();
        return { id: acc.id };
      },
    },
    "/accounts/update": {
      run: async (b) => {
        const d = data();
        const acc = findAccount(d, String(b.id ?? ""));
        const patch = { name: b.name, type: b.type, includeInNetWorth: b.includeInNetWorth, hidden: b.hidden };
        if (b.balance !== undefined && acc.source === "manual") {
          const cents = parseAmountToCents(b.balance);
          if (cents === null) throw new UserError(400, "bad_amount", "Enter the value as a number.");
          const liability = LIABILITY_TYPES.has(typeof b.type === "string" && ACCOUNT_TYPES.includes(b.type) ? b.type : acc.type);
          patch.balanceCents = liability ? -Math.abs(cents) : cents;
        }
        updateAccount(d, acc.id, patch);
        await vault.save();
        return { ok: true };
      },
    },
    "/accounts/remove": {
      run: async (b) => {
        const r = removeAccount(data(), String(b.id ?? ""));
        await vault.save();
        return r;
      },
    },
    "/budgets": {
      run: async (b) => {
        setBudgets(data(), b.budgets);
        await vault.save();
        return { ok: true };
      },
    },
    "/rules/delete": {
      run: async (b) => {
        deleteRule(data(), String(b.id ?? ""));
        await vault.save();
        return { ok: true };
      },
    },
    "/settings": {
      run: async (b) => {
        updateSettings(data(), { autoLockMinutes: b.autoLockMinutes });
        await vault.save();
        return { ok: true };
      },
    },
    "/pin/change": { run: (b) => vault.changePin(b.oldPin, b.newPin) },
    "/recovery/new": { run: (b) => vault.newRecovery(b.pin) },
    // ---- Up Bank
    "/up/connect": {
      run: async (b) => {
        const token = checkUpToken(b.token);
        await upPing(token, fetchImpl);
        const pulled = await upFetch(token, { fetchImpl });
        const d = data();
        const r = mergeUp(d, { ...pulled, since: null });
        d.connections.up.token = token;
        d.connections.up.connectedAt = new Date().toISOString();
        await vault.save();
        return r;
      },
    },
    "/up/sync": {
      run: async () => {
        const d = data();
        const token = d.connections.up?.token;
        if (!token) throw new UserError(409, "up_not_connected", "Up is not connected.");
        const last = d.connections.up.lastSync ? Date.parse(d.connections.up.lastSync) : NaN;
        const since = Number.isFinite(last) ? new Date(last - 14 * 86_400_000).toISOString() : undefined;
        const pulled = await upFetch(token, { since, fetchImpl });
        const r = mergeUp(d, { ...pulled, since: since ?? null });
        await vault.save();
        return r;
      },
    },
    "/up/disconnect": {
      run: async (b) => {
        const d = data();
        const ids = new Set(d.connections.up?.accountIds ?? []);
        delete d.connections.up;
        let removedTransactions = 0;
        if (b.keepData !== true) for (const id of ids) if (d.accounts.some((a) => a.id === id)) removedTransactions += removeAccount(d, id).removedTransactions;
        await vault.save();
        return { ok: true, removedTransactions };
      },
    },
  };

  function mount(router) {
    for (const [route, h] of Object.entries(handlers)) {
      router.post(route, async (req, res) => {
        res.setHeader("Cache-Control", "no-store");
        const why = notFromThisComputer(req, res.locals?.auth);
        if (why) {
          res.status(403).json({ error: "this_computer_only", message: `Money only opens on the computer running Studio. This request was refused because ${why}.` });
          return;
        }
        const body = req.body && typeof req.body === "object" && !Array.isArray(req.body) ? req.body : {};
        try {
          if (h.session !== false && !vault.touch(body.session)) throw new UserError(401, "locked", "Money is locked.");
          const out = await h.run(body);
          res.json(out ?? { ok: true });
        } catch (err) {
          if (err?.expose) {
            res.status(err.status).json({ error: err.code, message: err.message, ...(err.extra ?? {}) });
            return;
          }
          console.warn(`[money] ${route} failed: ${err?.name ?? "Error"}: ${String(err?.message ?? err).slice(0, 200)}`);
          res.status(500).json({ error: "internal", message: "Something went wrong. The details are in the Studio terminal window." });
        }
      });
    }
  }

  function panel() {
    const html = fs.readFileSync(path.join(HERE, "panel.html"), "utf8");
    const boot = { banks: BANKS, groups: BANK_GROUPS, categories: categoryList(), accountTypes: ACCOUNT_TYPES };
    return html.replace("__MONEY_BOOT__", () => JSON.stringify(boot).replace(/</g, "\\u003c"));
  }

  function summary() {
    if (!vault.isSetUp()) return { state: "off", headline: "Not set up", detail: "Open Money to choose a PIN and connect your banks." };
    if (!vault.unlocked) return { state: "off", headline: "Locked", detail: "Open Money and enter your PIN to see this month." };
    if (pairedDevices() > 0) return { state: "ok", headline: "Unlocked", detail: "Amounts stay hidden on Home while a phone is paired with Studio." };
    return homeSummary(data(), today());
  }

  const timer = setInterval(() => {
    vault.sweep();
    prunePreviews();
  }, 15_000);
  timer.unref?.();

  return {
    id: "money",
    title: "Money",
    nav: { section: "Apps", icon: "Bank", order: 5 },
    mount,
    panel,
    summary,
    stop: () => clearInterval(timer),
    _test: { vault, handlers, previews, stop: () => clearInterval(timer) },
  };
}
