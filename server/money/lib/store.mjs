/**
 * lib/store.mjs — operations on the decrypted data: accounts, imports (with duplicate
 * detection), categories and rules, budgets, settings and the Up sync merge.
 * Every amount is integer cents. Nothing here touches the disk; plugin.mjs saves through
 * the vault after each change.
 */
import { CATEGORY_BY_ID, categoryKind, categorise, compileRules, merchantKey } from "./categories.mjs";
import { cleanText, newId, UserError } from "./util.mjs";

export const ACCOUNT_TYPES = ["transaction", "savings", "offset", "credit", "loan", "investment", "super", "property", "vehicle", "other"];
export const LIABILITY_TYPES = new Set(["credit", "loan"]);
const MAX_TRANSACTIONS = 200_000;

export function createEmptyData() {
  return { version: 1, settings: { autoLockMinutes: 5 }, accounts: [], transactions: [], imports: [], rules: [], budgets: {}, connections: {} };
}

/** Fill in anything an older or partial file lacks. */
export function normaliseData(d) {
  const base = createEmptyData();
  const out = { ...base, ...(d && typeof d === "object" ? d : {}) };
  for (const k of ["accounts", "transactions", "imports", "rules"]) if (!Array.isArray(out[k])) out[k] = [];
  if (!out.budgets || typeof out.budgets !== "object") out.budgets = {};
  if (!out.connections || typeof out.connections !== "object") out.connections = {};
  out.settings = { ...base.settings, ...(out.settings ?? {}) };
  return out;
}

function userCompiled(data) {
  return compileRules(data.rules);
}

function assignCategory(tx, compiled) {
  const c = categorise(tx.description, tx.amount, { userCompiled: compiled, bankCategory: tx.bankCategory, bankHint: tx.bankHint });
  tx.category = c.category;
  tx.categorySource = c.source;
}

export function findAccount(data, id) {
  const a = data.accounts.find((x) => x.id === id);
  if (!a) throw new UserError(404, "no_account", "That account no longer exists.");
  return a;
}

function checkType(type) {
  return ACCOUNT_TYPES.includes(type) ? type : "transaction";
}

export function addAccount(data, { institution, name, type, number, source, upId, balanceCents, balanceDate }) {
  const account = {
    id: newId(),
    institution: cleanText(institution || "other", 40),
    name: cleanText(name, 60) || "Account",
    type: checkType(type),
    number: String(number ?? "").replace(/\D/g, "").slice(-4),
    source: source === "up" || source === "manual" ? source : "file",
    balance: Number.isInteger(balanceCents) ? balanceCents : null,
    balanceDate: balanceDate ?? null,
    includeInNetWorth: true,
    hidden: false,
    createdAt: new Date().toISOString(),
    lastImportAt: null,
  };
  if (upId) account.upId = String(upId).slice(0, 80);
  data.accounts.push(account);
  return account;
}

export function updateAccount(data, id, patch = {}) {
  const a = findAccount(data, id);
  if (typeof patch.name === "string" && cleanText(patch.name, 60)) a.name = cleanText(patch.name, 60);
  if (typeof patch.type === "string") a.type = checkType(patch.type);
  if (typeof patch.includeInNetWorth === "boolean") a.includeInNetWorth = patch.includeInNetWorth;
  if (typeof patch.hidden === "boolean") a.hidden = patch.hidden;
  if (patch.balanceCents === null) {
    a.balance = null;
    a.balanceDate = null;
  } else if (Number.isInteger(patch.balanceCents) && Math.abs(patch.balanceCents) < 1e13) {
    a.balance = patch.balanceCents;
    a.balanceDate = new Date().toISOString().slice(0, 10);
  }
  return a;
}

export function removeAccount(data, id) {
  findAccount(data, id);
  data.accounts = data.accounts.filter((a) => a.id !== id);
  const before = data.transactions.length;
  data.transactions = data.transactions.filter((t) => t.accountId !== id);
  data.imports = data.imports.filter((i) => i.accountId !== id);
  if (data.connections.up?.accountIds) data.connections.up.accountIds = data.connections.up.accountIds.filter((x) => x !== id);
  return { removedTransactions: before - data.transactions.length };
}

const dupKey = (t) => `${t.date}|${t.amount}|${String(t.description).toUpperCase().replace(/[^A-Z0-9]+/g, "")}`;

/**
 * Add parsed transactions to one account. A transaction already there (same OFX id, or the
 * same date, amount and description) is skipped. Two identical rows in one file (two $4.50
 * coffees on the same day) both count: only the number beyond what is already stored is added.
 */
export function importTransactions(data, accountId, parsed, meta = {}) {
  const account = findAccount(data, accountId);
  if (data.transactions.length + parsed.length > MAX_TRANSACTIONS) throw new UserError(413, "too_many", "That would go past 200,000 transactions. Remove an old account first.");
  const existing = data.transactions.filter((t) => t.accountId === accountId);
  const fitids = new Set(existing.filter((t) => t.fitid).map((t) => t.fitid));
  const have = new Map();
  for (const t of existing) have.set(dupKey(t), (have.get(dupKey(t)) ?? 0) + 1);
  const seen = new Map();
  const compiled = userCompiled(data);
  const importId = newId();
  let added = 0;
  let duplicates = 0;
  for (const p of parsed) {
    const tx = {
      id: newId(),
      accountId,
      date: p.date,
      amount: p.amountCents,
      description: cleanText(p.description, 300) || "(no description)",
      importId,
    };
    if (p.fitid) {
      if (fitids.has(p.fitid)) {
        duplicates++;
        continue;
      }
      fitids.add(p.fitid);
      tx.fitid = p.fitid;
    } else {
      const k = dupKey(tx);
      const n = (seen.get(k) ?? 0) + 1;
      seen.set(k, n);
      if (n <= (have.get(k) ?? 0)) {
        duplicates++;
        continue;
      }
    }
    if (Number.isInteger(p.balanceCents)) tx.balance = p.balanceCents;
    if (p.bankHint) tx.bankHint = cleanText(p.bankHint, 60);
    tx.merchant = merchantKey(p.merchantHint || tx.description);
    assignCategory(tx, compiled);
    data.transactions.push(tx);
    added++;
  }
  // Balance: the newest one the file reported, unless a newer one is already known.
  if (Number.isInteger(meta.balanceCents) && meta.balanceDate && (!account.balanceDate || meta.balanceDate >= account.balanceDate)) {
    account.balance = meta.balanceCents;
    account.balanceDate = meta.balanceDate;
  }
  account.lastImportAt = new Date().toISOString();
  data.imports.push({ id: importId, at: account.lastImportAt, accountId, fileName: cleanText(meta.fileName, 120), format: meta.format ?? "", added, duplicates, dateFrom: meta.dateFrom ?? null, dateTo: meta.dateTo ?? null });
  if (data.imports.length > 500) data.imports.splice(0, data.imports.length - 500);
  linkTransfers(data);
  return { importId, added, duplicates };
}

/**
 * An unexplained amount in one account that mirrors a transfer in another account within two
 * days (same amount, opposite sign) is the other half of that transfer.
 */
export function linkTransfers(data) {
  const byAmount = new Map();
  for (const t of data.transactions) {
    if (t.pending) continue;
    const k = Math.abs(t.amount);
    if (!byAmount.has(k)) byAmount.set(k, []);
    byAmount.get(k).push(t);
  }
  for (const list of byAmount.values()) {
    if (list.length < 2) continue;
    for (const t of list) {
      if (t.categorySource === "user" || (t.category !== "other" && t.category !== "other-income")) continue;
      const mate = list.find((o) => o !== t && o.accountId !== t.accountId && o.amount === -t.amount && categoryKind(o.category) === "transfer" && Math.abs(Date.parse(o.date) - Date.parse(t.date)) <= 2 * 86_400_000);
      if (mate) {
        t.category = mate.category;
        t.categorySource = "pair";
      }
    }
  }
}

/** Re-apply rules to everything you did not set by hand. */
export function recategoriseAll(data) {
  const compiled = userCompiled(data);
  for (const t of data.transactions) if (t.categorySource !== "user") assignCategory(t, compiled);
  linkTransfers(data);
}

export function checkCategory(id) {
  if (!CATEGORY_BY_ID.has(id)) throw new UserError(400, "bad_category", "Unknown category.");
  return id;
}

/**
 * Set the category of some transactions. With applyToSimilar, also saves a rule for the first
 * one's merchant so every past and future transaction from that merchant follows.
 */
export function setCategory(data, ids, category, { applyToSimilar = false } = {}) {
  checkCategory(category);
  const wanted = new Set(Array.isArray(ids) ? ids.slice(0, 5000).map(String) : []);
  const hits = data.transactions.filter((t) => wanted.has(t.id));
  if (hits.length === 0) throw new UserError(404, "no_transactions", "Those transactions no longer exist.");
  for (const t of hits) {
    t.category = category;
    t.categorySource = "user";
  }
  let rule;
  let updated = hits.length;
  if (applyToSimilar) {
    const pattern = hits[0].merchant;
    if (pattern && pattern.length >= 2 && pattern !== "UNKNOWN") {
      // The rule only covers money going the same way as the transaction it came from, so a
      // rule made on a pay credit can never re-file purchases at a shop with a similar name.
      const sign = hits[0].amount > 0 ? "in" : "out";
      const sameWay = (t) => (sign === "in" ? t.amount > 0 : t.amount <= 0);
      data.rules = data.rules.filter((r) => !(r.pattern === pattern && (r.sign ?? sign) === sign));
      rule = { id: newId(), pattern, category, sign, createdAt: new Date().toISOString() };
      data.rules.unshift(rule);
      const compiled = compileRules([rule]);
      for (const t of data.transactions) {
        if (t.categorySource === "user" || wanted.has(t.id) || !sameWay(t)) continue;
        if (t.merchant === pattern || categorise(t.description, t.amount, { userCompiled: compiled }).source === "rule") {
          t.category = category;
          t.categorySource = "rule";
          updated++;
        }
      }
    }
  }
  return { updated, rule };
}

export function deleteRule(data, id) {
  const before = data.rules.length;
  data.rules = data.rules.filter((r) => r.id !== id);
  if (data.rules.length === before) throw new UserError(404, "no_rule", "That rule no longer exists.");
  recategoriseAll(data);
}

export function setBudgets(data, budgets) {
  if (!budgets || typeof budgets !== "object") throw new UserError(400, "bad_budgets", "Budgets must be a list of amounts.");
  const next = { ...data.budgets };
  for (const [id, cents] of Object.entries(budgets).slice(0, 100)) {
    if (!CATEGORY_BY_ID.has(id) || categoryKind(id) !== "expense") continue;
    if (cents === null || cents === 0) delete next[id];
    else if (Number.isInteger(cents) && cents > 0 && cents <= 100_000_000) next[id] = cents;
    else throw new UserError(400, "bad_budget", "Each budget must be between $0 and $1,000,000.");
  }
  data.budgets = next;
}

export function updateSettings(data, patch = {}) {
  if (patch.autoLockMinutes !== undefined) {
    const m = Number(patch.autoLockMinutes);
    if (!Number.isInteger(m) || m < 1 || m > 60) throw new UserError(400, "bad_setting", "Auto-lock must be 1 to 60 minutes.");
    data.settings.autoLockMinutes = m;
  }
}

/** Search and filter transactions, newest first. */
export function queryTransactions(data, opts = {}) {
  const q = cleanText(opts.q ?? "", 80).toUpperCase();
  const visible = new Set(data.accounts.filter((a) => !a.hidden || a.id === opts.accountId).map((a) => a.id));
  let list = data.transactions.filter((t) => visible.has(t.accountId));
  if (opts.accountId) list = list.filter((t) => t.accountId === opts.accountId);
  if (opts.category) list = list.filter((t) => t.category === opts.category);
  if (typeof opts.month === "string" && /^\d{4}-\d{2}$/.test(opts.month)) list = list.filter((t) => t.date.startsWith(opts.month));
  if (opts.direction === "in") list = list.filter((t) => t.amount > 0);
  if (opts.direction === "out") list = list.filter((t) => t.amount < 0);
  if (q) {
    const amountQ = Number.parseFloat(q.replace(/[$,]/g, ""));
    list = list.filter((t) => t.description.toUpperCase().includes(q) || (Number.isFinite(amountQ) && Math.abs(Math.abs(t.amount) - Math.round(amountQ * 100)) < 1));
  }
  list.sort((a, b) => (a.date < b.date ? 1 : a.date > b.date ? -1 : 0));
  const total = list.length;
  const sumIn = list.reduce((s, t) => s + (t.amount > 0 ? t.amount : 0), 0);
  const sumOut = list.reduce((s, t) => s + (t.amount < 0 ? -t.amount : 0), 0);
  const offset = Math.max(0, Number.parseInt(opts.offset, 10) || 0);
  const limit = Math.min(500, Math.max(1, Number.parseInt(opts.limit, 10) || 100));
  return { total, sumIn, sumOut, items: list.slice(offset, offset + limit) };
}

// ---------------------------------------------------------------- Up

/** Merge one Up sync: accounts by Up id, transactions by Up id (held ones update when they settle). */
export function mergeUp(data, { accounts, transactions, since }) {
  const conn = (data.connections.up ??= {});
  const ours = new Map(data.accounts.filter((a) => a.upId).map((a) => [a.upId, a]));
  for (const u of accounts) {
    let a = ours.get(u.upId);
    if (!a) {
      a = addAccount(data, { institution: "up", name: u.name, type: u.type, source: "up", upId: u.upId });
      ours.set(u.upId, a);
    }
    a.balance = u.balanceCents;
    a.balanceDate = new Date().toISOString().slice(0, 10);
    a.lastImportAt = new Date().toISOString();
  }
  conn.accountIds = [...ours.values()].map((a) => a.id);
  const byExt = new Map(data.transactions.filter((t) => t.extId?.startsWith("up:")).map((t) => [t.extId, t]));
  const compiled = userCompiled(data);
  const fetched = new Set();
  let added = 0;
  let updated = 0;
  for (const u of transactions) {
    const account = ours.get(u.upAccountId);
    if (!account) continue;
    fetched.add(u.extId);
    const existing = byExt.get(u.extId);
    const fields = { date: u.date, amount: u.amountCents, description: cleanText(u.description, 300) || "(no description)", pending: u.pending === true };
    if (existing) {
      const changed = existing.date !== fields.date || existing.amount !== fields.amount || existing.description !== fields.description || Boolean(existing.pending) !== fields.pending;
      Object.assign(existing, fields);
      if (!fields.pending) delete existing.pending;
      if (changed) {
        existing.merchant = merchantKey(existing.description);
        if (existing.categorySource !== "user") {
          existing.bankCategory = u.bankCategory;
          assignCategory(existing, compiled);
        }
        updated++;
      }
      continue;
    }
    const tx = { id: newId(), accountId: account.id, extId: u.extId, ...fields };
    if (!tx.pending) delete tx.pending;
    if (u.bankCategory) tx.bankCategory = u.bankCategory;
    tx.merchant = merchantKey(tx.description);
    assignCategory(tx, compiled);
    data.transactions.push(tx);
    byExt.set(tx.extId, tx);
    added++;
  }
  // A held transaction Up no longer lists (inside the window just fetched) was cancelled.
  let removed = 0;
  data.transactions = data.transactions.filter((t) => {
    if (!t.pending || !t.extId?.startsWith("up:") || fetched.has(t.extId)) return true;
    if (since && t.date < since.slice(0, 10)) return true;
    removed++;
    return false;
  });
  conn.lastSync = new Date().toISOString();
  linkTransfers(data);
  return { added, updated, removed, accounts: accounts.length };
}
