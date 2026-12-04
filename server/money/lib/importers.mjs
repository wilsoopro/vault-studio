/**
 * lib/importers.mjs — read a bank export (CSV, OFX/QFX or QIF) from any Australian bank.
 *
 * CSV has no standard, so the reader works out the columns itself:
 *   - a header row is recognised by its words (Date, Description/Narrative/Details, Amount,
 *     Debit/Credit, Balance, Category...), even after a few lines of account details;
 *   - a file with no header (CommBank, ANZ) is read by content: the date column, the text
 *     column and the number columns; a running balance column is told apart from the amount
 *     because each balance equals the previous one plus the amount;
 *   - when there is a running balance, it also proves which way the signs go (money out
 *     must lower the balance) and the order of the rows;
 *   - when it cannot tell, it says so (needsMapping) and the app asks you to pick columns.
 * OFX and QIF are standard formats and are read field by field.
 *
 * Output never contains a full account number: only the last 4 digits are kept.
 */
import { looksLikeSpending } from "./categories.mjs";
import { cleanText, detectDateOrder, parseAmountToCents, parseDate } from "./util.mjs";

const MAX_ROWS = 100_000;

export function detectFormat(fileName, text) {
  const head = String(text).slice(0, 4000);
  if (/OFXHEADER|<OFX>/i.test(head)) return "ofx";
  if (/^\s*!(Type|Account|Option)/im.test(head)) return "qif";
  const ext = String(fileName ?? "").toLowerCase().split(".").pop();
  if (ext === "ofx" || ext === "qfx") return "ofx";
  if (ext === "qif") return "qif";
  return "csv";
}

export function last4(raw) {
  const digits = String(raw ?? "").replace(/\D/g, "");
  return digits.length >= 4 ? digits.slice(-4) : digits || "";
}

/** Bank hint from a BSB (first three digits). Only a hint: you choose the bank when importing. */
const BSB_PREFIX = [
  [/^06/, "cba"],
  [/^(03|73)/, "westpac"],
  [/^08/, "nab"],
  [/^01/, "anz"],
  [/^(11|33)/, "stgeorge"],
  [/^10/, "banksa"],
  [/^19/, "bankofmelbourne"],
  [/^30/, "bankwest"],
  [/^18/, "macquarie"],
  [/^63/, "bendigo"],
  [/^12/, "boq"],
  [/^48/, "suncorp"],
  [/^923/, "ing"],
];
export function bankFromBsb(raw) {
  const d = String(raw ?? "").replace(/\D/g, "");
  if (d.length < 3) return undefined;
  for (const [re, id] of BSB_PREFIX) if (re.test(d)) return id;
  return undefined;
}

// ---------------------------------------------------------------- CSV parsing

/** RFC 4180 CSV (quotes, doubled quotes, CRLF), any one-character delimiter. */
export function parseCsv(text, delimiter = ",") {
  const rows = [];
  let row = [];
  let field = "";
  let inQuotes = false;
  let quoted = false;
  const s = String(text);
  for (let i = 0; i < s.length; i++) {
    const ch = s[i];
    if (inQuotes) {
      if (ch === '"') {
        if (s[i + 1] === '"') {
          field += '"';
          i++;
        } else inQuotes = false;
      } else field += ch;
      continue;
    }
    if (ch === '"' && field.trim() === "" && !quoted) {
      inQuotes = true;
      quoted = true;
      field = "";
      continue;
    }
    if (ch === delimiter) {
      row.push(field);
      field = "";
      quoted = false;
      continue;
    }
    if (ch === "\r" || ch === "\n") {
      if (ch === "\r" && s[i + 1] === "\n") i++;
      row.push(field);
      rows.push(row);
      row = [];
      field = "";
      quoted = false;
      if (rows.length > MAX_ROWS + 50) break;
      continue;
    }
    field += ch;
  }
  if (field !== "" || row.length > 0) {
    row.push(field);
    rows.push(row);
  }
  return rows.map((r) => r.map((c) => c.trim())).filter((r) => r.some((c) => c !== ""));
}

function detectDelimiter(text) {
  const sample = String(text).split(/\r?\n/).filter((l) => l.trim()).slice(0, 25).join("\n");
  let best = { d: ",", score: 0 };
  for (const d of [",", ";", "\t", "|"]) {
    const rows = parseCsv(sample, d);
    if (rows.length === 0) continue;
    const counts = new Map();
    for (const r of rows) counts.set(r.length, (counts.get(r.length) ?? 0) + 1);
    const [cols, n] = [...counts.entries()].sort((a, b) => b[1] - a[1] || b[0] - a[0])[0];
    if (cols < 2) continue;
    const score = (n / rows.length) * Math.min(cols, 12);
    if (score > best.score) best = { d, score };
  }
  return best.d;
}

const norm = (h) => String(h ?? "").toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();

const HEADER_ROLES = {
  date: ["date", "transaction date", "trans date", "txn date", "posted date", "date posted", "posting date", "booking date", "effective date", "date of transaction", "value date", "processed on", "processed date", "created", "completed date", "started date"],
  amount: ["amount", "transaction amount", "amount aud", "aud amount", "amount in aud", "net amount", "value", "amt", "gross"],
  debit: ["debit", "debit amount", "debits", "debit aud", "withdrawal", "withdrawals", "withdrawal amount", "money out", "paid out", "out", "spent", "payments"],
  credit: ["credit", "credit amount", "credits", "credit aud", "deposit", "deposits", "deposit amount", "money in", "paid in", "in", "received"],
  balance: ["balance", "running balance", "account balance", "closing balance", "balance aud", "available balance"],
  description: ["description", "narrative", "transaction details", "details", "particulars", "transaction description", "transaction", "narration", "long description", "original description", "description 1"],
  merchant: ["merchant name", "merchant", "payee", "payee name", "counterparty", "other party", "name"],
  extra: ["memo", "reference", "notes", "description 2", "extra description", "message", "transaction type", "type"],
  category: ["category", "categories", "subcategory", "spending category", "transaction category"],
  account: ["account", "account number", "bank account", "account no", "acc number", "account name", "bsb account"],
  status: ["status", "state", "transaction status"],
};
const SIGN_VALUE = /^(dr|cr|debit|credit|d|c|withdrawal|deposit|\+|-)$/i;

function roleOf(header) {
  const h = norm(header);
  if (!h) return undefined;
  for (const [role, names] of Object.entries(HEADER_ROLES)) {
    const at = names.indexOf(h);
    if (at >= 0) return { role, rank: at };
  }
  if (/\bbalance\b/.test(h)) return { role: "balance", rank: 50 };
  if (/\bdate\b/.test(h)) return { role: "date", rank: 50 };
  if (/\b(debit|withdrawal)s?\b/.test(h)) return { role: "debit", rank: 50 };
  if (/\b(credit|deposit)s?\b/.test(h)) return { role: "credit", rank: 50 };
  if (/\bamount\b/.test(h)) return { role: "amount", rank: 50 };
  if (/\b(description|narrative|details)\b/.test(h)) return { role: "description", rank: 50 };
  if (/\bcategor/.test(h)) return { role: "category", rank: 50 };
  return undefined;
}

function looksLikeHeader(row) {
  let roles = 0;
  let values = 0;
  for (const cell of row) {
    if (roleOf(cell)) roles++;
    if (parseDate(cell) || parseAmountToCents(cell) !== null) values++;
  }
  return roles >= 2 && values === 0;
}

/** Column roles from a header row. */
function rolesFromHeader(header, dataRows) {
  const best = {};
  const descriptionCols = [];
  const merchantCols = [];
  const extraCols = [];
  header.forEach((cell, idx) => {
    const r = roleOf(cell);
    if (!r) return;
    if (r.role === "description") return void descriptionCols.push(idx);
    if (r.role === "merchant") return void merchantCols.push(idx);
    if (r.role === "extra") return void extraCols.push(idx);
    if (!best[r.role] || r.rank < best[r.role].rank) best[r.role] = { idx, rank: r.rank };
  });
  const m = {
    hasHeader: true,
    date: best.date?.idx ?? null,
    amount: best.amount?.idx ?? null,
    debit: best.debit?.idx ?? null,
    credit: best.credit?.idx ?? null,
    balance: best.balance?.idx ?? null,
    category: best.category?.idx ?? null,
    account: best.account?.idx ?? null,
    status: best.status?.idx ?? null,
    type: null,
    merchant: merchantCols[0] ?? null,
    description: [...descriptionCols],
  };
  // A "Type" column of DR/CR is a sign; one of words (Purchase, Transfer) is more description.
  for (const idx of extraCols) {
    const vals = dataRows.slice(0, 50).map((r) => r[idx] ?? "").filter(Boolean);
    if (vals.length && vals.every((v) => SIGN_VALUE.test(v))) m.type = idx;
    else m.description.push(idx);
  }
  if (m.description.length === 0 && merchantCols.length) m.description.push(...merchantCols);
  if (m.description.length === 0) {
    // No named text column: use the longest text column that has no other role.
    const used = new Set([m.date, m.amount, m.debit, m.credit, m.balance, m.category, m.account, m.status, m.type].filter((v) => v !== null));
    const text = textColumns(dataRows).filter((i) => !used.has(i));
    if (text.length) m.description.push(text[0]);
  }
  if (m.amount !== null && m.debit !== null && m.credit !== null) {
    m.amount = null; // separate Debit/Credit columns are clearer than an "Amount" summary
  }
  return m;
}

/** Text columns, longest average first. */
function textColumns(rows) {
  const n = Math.max(...rows.slice(0, 60).map((r) => r.length), 0);
  const out = [];
  for (let c = 0; c < n; c++) {
    const vals = rows.slice(0, 60).map((r) => r[c] ?? "").filter(Boolean);
    if (vals.length === 0) continue;
    const textual = vals.filter((v) => parseAmountToCents(v) === null && !parseDate(v)).length / vals.length;
    if (textual < 0.8) continue;
    const avg = vals.reduce((a, v) => a + v.length, 0) / vals.length;
    out.push({ c, avg });
  }
  return out.sort((a, b) => b.avg - a.avg).map((x) => x.c);
}

/** How well a balance column follows an amount column, in each row order and sign. */
function balanceFit(amounts, balances) {
  let n = 0;
  const hit = { newest: 0, oldest: 0, newestFlip: 0, oldestFlip: 0 };
  for (let i = 0; i + 1 < amounts.length; i++) {
    const a0 = amounts[i];
    const a1 = amounts[i + 1];
    const b0 = balances[i];
    const b1 = balances[i + 1];
    if (a0 === null || a1 === null || b0 === null || b1 === null) continue;
    n++;
    if (Math.abs(b0 - (b1 + a0)) <= 1) hit.newest++;
    if (Math.abs(b0 - (b1 - a0)) <= 1) hit.newestFlip++;
    if (Math.abs(b1 - (b0 + a1)) <= 1) hit.oldest++;
    if (Math.abs(b1 - (b0 - a1)) <= 1) hit.oldestFlip++;
  }
  if (n === 0) return null;
  const [key, count] = Object.entries(hit).sort((a, b) => b[1] - a[1])[0];
  return { rate: count / n, flip: key.endsWith("Flip"), newestFirst: key.startsWith("newest"), pairs: n };
}

/**
 * Make money out negative. Evidence, strongest first: purchases at known shops and billers
 * (always money out), then a running balance (money in raises it). When the amounts follow
 * the balance the wrong way round, the balance is an amount owed (a card or loan shown as a
 * positive number) and is stored as a negative balance. `userFlip` (the app's "Swap money in
 * and out" box) turns the final answer around.
 */
export function decideSigns(txs, userFlip = false) {
  const shops = txs.filter((t) => looksLikeSpending(t.description));
  const shopsPositive = shops.length ? shops.filter((t) => t.amountCents > 0).length / shops.length : null;
  const hasBalance = txs.some((t) => t.balanceCents !== undefined);
  const fit = hasBalance ? balanceFit(txs.map((t) => t.amountCents), txs.map((t) => t.balanceCents ?? null)) : null;
  const balanceOk = Boolean(fit && fit.rate >= 0.6);
  // Strong: plenty of shop purchases, nearly all one way. Weak: a few, all one way.
  const strong = shops.length >= 5 && (shopsPositive > 0.8 || shopsPositive < 0.2);
  const weak = shops.length >= 2 && (shopsPositive === 1 || shopsPositive === 0);
  let flip = false;
  let check = "none";
  let note = "";
  if (strong || (weak && (!balanceOk || fit.flip !== (shopsPositive === 1)))) {
    // Shops decide; a balance that disagrees is an amount owed shown as a positive number.
    flip = shopsPositive > 0.5;
    check = balanceOk ? "balance" : "merchants";
    if (flip) note = "Purchases were shown as positive amounts in this file, so money in and out were swapped.";
  } else if (balanceOk) {
    flip = fit.flip;
    check = "balance";
    if (flip) note = "Money in and out were the other way round in this file (checked against the running balance), so they were swapped.";
  } else {
    const positive = txs.length ? txs.filter((t) => t.amountCents > 0).length / txs.length : 0;
    if (txs.length >= 10 && positive > 0.85) note = "Most amounts are money in. If purchases show as money in (common for credit cards), tick “Swap money in and out”.";
  }
  if (userFlip) flip = !flip;
  if (flip) for (const t of txs) t.amountCents = -t.amountCents;
  const owedBalance = balanceOk && fit.flip !== flip;
  if (owedBalance) for (const t of txs) if (t.balanceCents !== undefined) t.balanceCents = -t.balanceCents;
  return { check, flipped: flip, newestFirst: balanceOk ? fit.newestFirst : undefined, owedBalance, note: userFlip ? "" : note };
}

/** Column roles for a file with no header row. */
function rolesFromContent(rows) {
  const sample = rows.slice(0, 200);
  const n = Math.max(...sample.map((r) => r.length), 0);
  const stats = [];
  for (let c = 0; c < n; c++) {
    const vals = sample.map((r) => r[c] ?? "");
    const filled = vals.filter((v) => v !== "");
    const dates = filled.filter((v) => parseDate(v)).length;
    const nums = filled.filter((v) => parseAmountToCents(v) !== null && !parseDate(v)).length;
    stats.push({ c, filled: filled.length, dateRate: filled.length ? dates / filled.length : 0, numRate: filled.length ? nums / filled.length : 0, fillRate: filled.length / Math.max(1, vals.length) });
  }
  const dateCol = stats.find((s) => s.dateRate >= 0.9 && s.fillRate >= 0.9);
  const numCols = stats.filter((s) => s !== dateCol && s.numRate >= 0.9 && s.filled > 0).map((s) => s.c);
  const text = textColumns(sample).filter((c) => c !== dateCol?.c && !numCols.includes(c));
  const m = { hasHeader: false, date: dateCol?.c ?? null, amount: null, debit: null, credit: null, balance: null, category: null, account: null, status: null, type: null, merchant: null, description: text.slice(0, 1) };
  const col = (c) => sample.map((r) => parseAmountToCents(r[c] ?? ""));
  const full = numCols.filter((c) => stats[c].fillRate >= 0.95);
  const partial = numCols.filter((c) => stats[c].fillRate < 0.95);
  // Two partly-filled columns that take turns are Debit and Credit.
  if (partial.length >= 2) {
    const [a, b] = partial;
    const alternate = sample.filter((r) => (r[a] ?? "") !== "" !== ((r[b] ?? "") !== "")).length / sample.length;
    if (alternate >= 0.9) {
      const countA = sample.filter((r) => (r[a] ?? "") !== "").length;
      const countB = sample.filter((r) => (r[b] ?? "") !== "").length;
      m.debit = countA >= countB ? a : b;
      m.credit = m.debit === a ? b : a;
      if (full.length) m.balance = full[full.length - 1];
      return m;
    }
  }
  if (full.length === 1) m.amount = full[0];
  else if (full.length >= 2) {
    // Find the pair whose second column is the running balance of the first.
    let best = null;
    for (const a of full) {
      for (const b of full) {
        if (a === b) continue;
        const fit = balanceFit(col(a), col(b));
        if (fit && (!best || fit.rate > best.rate)) best = { a, b, rate: fit.rate };
      }
    }
    if (best && best.rate >= 0.6) {
      m.amount = best.a;
      m.balance = best.b;
    } else {
      m.amount = full[0];
    }
  }
  return m;
}

function signFromType(v) {
  if (/^(dr|debit|d|withdrawal|-)$/i.test(v)) return -1;
  if (/^(cr|credit|c|deposit|\+)$/i.test(v)) return 1;
  return 0;
}

function rowAmount(row, m) {
  if (m.amount !== null) {
    let a = parseAmountToCents(row[m.amount] ?? "");
    if (a === null) return null;
    if (m.type !== null) {
      const s = signFromType(row[m.type] ?? "");
      if (s !== 0) a = s * Math.abs(a);
    }
    return a;
  }
  if (m.debit !== null || m.credit !== null) {
    const d = m.debit !== null ? parseAmountToCents(row[m.debit] ?? "") : null;
    const c = m.credit !== null ? parseAmountToCents(row[m.credit] ?? "") : null;
    if (d === null && c === null) return null;
    return (c !== null ? Math.abs(c) : 0) - (d !== null ? Math.abs(d) : 0);
  }
  return null;
}

function describe(row, m) {
  const parts = [];
  for (const idx of [m.merchant, ...m.description]) {
    if (idx === null || idx === undefined) continue;
    const v = cleanText(row[idx] ?? "", 200);
    if (!v) continue;
    const upper = v.toUpperCase();
    if (parts.some((p) => p.toUpperCase().includes(upper))) continue;
    for (let i = parts.length - 1; i >= 0; i--) if (upper.includes(parts[i].toUpperCase())) parts.splice(i, 1);
    parts.push(v);
  }
  return parts.join(" · ").slice(0, 300);
}

/** Validate a column mapping chosen in the app. */
function checkedMapping(raw, width) {
  const idx = (v) => (Number.isInteger(v) && v >= 0 && v < width ? v : null);
  const m = {
    hasHeader: raw.hasHeader === true,
    date: idx(raw.date),
    amount: idx(raw.amount),
    debit: idx(raw.debit),
    credit: idx(raw.credit),
    balance: idx(raw.balance),
    category: idx(raw.category),
    account: null,
    status: null,
    type: null,
    merchant: null,
    description: Array.isArray(raw.description) ? raw.description.map(idx).filter((v) => v !== null).slice(0, 4) : [],
  };
  return m;
}

function parseCsvFile(text, opts) {
  const warnings = [];
  const delimiter = detectDelimiter(text);
  const rows = parseCsv(text, delimiter);
  if (rows.length === 0) return { format: "csv", accounts: [], warnings: ["The file is empty."], needsMapping: false };
  if (rows.length > MAX_ROWS) warnings.push(`Only the first ${MAX_ROWS.toLocaleString("en-AU")} rows were read.`);
  // Account details some banks print above the table.
  let headerAt = -1;
  for (let i = 0; i < Math.min(rows.length, 15); i++) {
    if (looksLikeHeader(rows[i])) {
      headerAt = i;
      break;
    }
  }
  const preamble = headerAt > 0 ? rows.slice(0, headerAt) : [];
  let accountNumber = "";
  for (const r of preamble) {
    const line = r.join(" ");
    const m = line.match(/(?:account(?: number| no\.?)?|acc(?:ount)? no\.?|bsb)\s*[:#]?\s*([\d][\d\s-]{3,})/i);
    if (m) accountNumber = m[1];
  }
  const header = headerAt >= 0 ? rows[headerAt] : null;
  let data = (headerAt >= 0 ? rows.slice(headerAt + 1) : rows).slice(0, MAX_ROWS);
  const width = Math.max(...data.slice(0, 200).map((r) => r.length), header?.length ?? 0);
  let m = opts.mapping ? checkedMapping(opts.mapping, width) : header ? rolesFromHeader(header, data) : rolesFromContent(data);
  if (opts.mapping && m.hasHeader && headerAt < 0 && data.length) data = data.slice(1);
  const columns = (header ?? data[0] ?? []).map((h, i) => (header ? cleanText(h, 60) || `Column ${i + 1}` : `Column ${i + 1}`));
  const sampleRows = data.slice(0, 8).map((r) => columns.map((_c, i) => cleanText(r[i] ?? "", 80)));
  const needs = m.date === null || (m.amount === null && m.debit === null && m.credit === null) || m.description.length === 0;
  const base = { format: "csv", delimiter, columns, sampleRows, mapping: m };
  if (needs) return { ...base, accounts: [], warnings: [...warnings, "Choose which columns hold the date, description and amount."], needsMapping: true };

  const dateOrder = opts.mapping?.dateOrder === "mdy" || opts.mapping?.dateOrder === "dmy" ? opts.mapping.dateOrder : detectDateOrder(data.slice(0, 500).map((r) => r[m.date] ?? ""));
  const parsed = [];
  let skipped = 0;
  let pending = 0;
  for (const r of data) {
    const date = parseDate(r[m.date] ?? "", dateOrder);
    const amountCents = rowAmount(r, m);
    if (!date || amountCents === null) {
      skipped++;
      continue;
    }
    if (m.status !== null && /pending|authori[sz]/i.test(r[m.status] ?? "")) {
      pending++;
      continue;
    }
    const description = describe(r, m) || "(no description)";
    if (m.status === null && /^PENDING\b/i.test(description)) {
      pending++;
      continue;
    }
    const tx = { date, amountCents, description };
    if (m.merchant !== null && r[m.merchant]) tx.merchantHint = cleanText(r[m.merchant], 80);
    if (m.balance !== null) {
      const b = parseAmountToCents(r[m.balance] ?? "");
      if (b !== null) tx.balanceCents = b;
    }
    if (m.category !== null && r[m.category]) tx.bankHint = cleanText(r[m.category], 60);
    tx.accountRaw = m.account !== null ? String(r[m.account] ?? "") : "";
    parsed.push(tx);
  }
  if (skipped > 0) warnings.push(`${skipped} row${skipped === 1 ? "" : "s"} without a readable date and amount ${skipped === 1 ? "was" : "were"} skipped (titles, totals or blank lines).`);
  if (pending > 0) warnings.push(`${pending} pending transaction${pending === 1 ? " was" : "s were"} left out; import again after ${pending === 1 ? "it settles" : "they settle"}.`);
  if (parsed.length === 0) return { ...base, dateOrder, accounts: [], warnings: [...warnings, "No transactions could be read. Check the columns below."], needsMapping: true };

  // Group by an account column when the file holds several accounts.
  const groups = new Map();
  for (const tx of parsed) {
    const key = last4(tx.accountRaw) || last4(accountNumber) || "";
    if (!groups.has(key)) groups.set(key, { raw: tx.accountRaw || accountNumber, txs: [] });
    groups.get(key).txs.push(tx);
    delete tx.accountRaw;
  }
  const accounts = [];
  for (const [key, g] of groups) {
    const txs = g.txs;
    const decided = decideSigns(txs, opts.flip === true);
    if (decided.note) warnings.push(decided.note);
    let balanceCents;
    let balanceDate;
    if (txs.some((t) => t.balanceCents !== undefined)) {
      const newestFirst = decided.newestFirst ?? txs[0].date >= txs[txs.length - 1].date;
      const withBal = txs.filter((t) => t.balanceCents !== undefined);
      const latest = newestFirst ? withBal[0] : withBal[withBal.length - 1];
      balanceCents = latest.balanceCents;
      balanceDate = latest.date;
    }
    accounts.push({ key, number: key, bank: bankFromBsb(g.raw), type: decided.owedBalance ? "credit" : undefined, balanceCents, balanceDate, signCheck: decided.check, transactions: txs });
  }
  return { ...base, dateOrder, accounts, warnings, needsMapping: false };
}

// ---------------------------------------------------------------- OFX

function decodeEntities(s) {
  return s
    .replace(/&lt;/gi, "<")
    .replace(/&gt;/gi, ">")
    .replace(/&quot;/gi, '"')
    .replace(/&apos;/gi, "'")
    .replace(/&#(\d+);/g, (_m, d) => String.fromCodePoint(Number(d)))
    .replace(/&amp;/gi, "&");
}

function tag(block, name) {
  const m = block.match(new RegExp(`<${name}>\\s*([^<\\r\\n]*)`, "i"));
  return m ? decodeEntities(m[1].trim()) : "";
}

function ofxDate(v) {
  const m = String(v).match(/^(\d{4})(\d{2})(\d{2})/);
  return m ? parseDate(`${m[1]}-${m[2]}-${m[3]}`) : null;
}

const OFX_TYPE_HINT = { INT: "interest", DIV: "interest", FEE: "fee", SRVCHG: "fee", ATM: "cash", XFER: "transfer", CASH: "cash" };

function parseOfx(text, opts) {
  const warnings = [];
  const body = String(text);
  const org = tag(body, "ORG");
  const statements = [];
  const re = /<(STMTRS|CCSTMTRS)>([\s\S]*?)(?:<\/\1>|(?=<(?:STMTRS|CCSTMTRS)>)|$)/gi;
  let m;
  while ((m = re.exec(body))) statements.push({ credit: m[1].toUpperCase() === "CCSTMTRS", block: m[2] });
  if (statements.length === 0) statements.push({ credit: /<CCACCTFROM>/i.test(body), block: body });
  const accounts = [];
  for (const st of statements) {
    const from = st.block.match(/<(BANKACCTFROM|CCACCTFROM)>([\s\S]*?)(?:<\/\1>|<BANKTRANLIST>|<\/?STMTTRN>)/i)?.[2] ?? st.block;
    const acct = tag(from, "ACCTID");
    const bsb = tag(from, "BANKID") + tag(from, "BRANCHID");
    const acctType = tag(from, "ACCTTYPE").toUpperCase();
    const type = st.credit ? "credit" : acctType === "SAVINGS" || acctType === "MONEYMRKT" ? "savings" : acctType === "CREDITLINE" ? "loan" : "transaction";
    const txs = [];
    const chunks = st.block.split(/<STMTTRN>/i).slice(1);
    for (const raw of chunks) {
      const chunk = raw.split(/<\/STMTTRN>|<\/BANKTRANLIST>/i)[0];
      const date = ofxDate(tag(chunk, "DTPOSTED") || tag(chunk, "DTUSER"));
      const amountCents = parseAmountToCents(tag(chunk, "TRNAMT"));
      if (!date || amountCents === null) continue;
      const name = cleanText(tag(chunk, "NAME"), 120);
      const memo = cleanText(tag(chunk, "MEMO"), 200);
      let description = name;
      if (memo && !name) description = memo;
      else if (memo && memo.toUpperCase().includes(name.toUpperCase())) description = memo;
      else if (memo && !name.toUpperCase().includes(memo.toUpperCase())) description = `${name} · ${memo}`;
      const tx = { date, amountCents, description: description || "(no description)" };
      const fitid = tag(chunk, "FITID");
      if (fitid) tx.fitid = fitid.slice(0, 120);
      const hint = OFX_TYPE_HINT[tag(chunk, "TRNTYPE").toUpperCase()];
      if (hint) tx.bankHint = hint === "interest" ? (amountCents > 0 ? "interest earned" : "interest charged") : hint;
      txs.push(tx);
    }
    const ledger = st.block.match(/<LEDGERBAL>([\s\S]*?)(?:<\/LEDGERBAL>|$)/i)?.[1];
    let balanceCents = ledger ? parseAmountToCents(tag(ledger, "BALAMT")) ?? undefined : undefined;
    const balanceDate = ledger ? ofxDate(tag(ledger, "DTASOF")) ?? undefined : undefined;
    if (txs.length === 0 && balanceCents === undefined) continue;
    const decided = decideSigns(txs, opts.flip === true);
    if (decided.note) warnings.push(decided.note);
    // A file that shows purchases as positive shows the amount owed as positive too.
    if (decided.flipped && decided.check === "merchants" && opts.flip !== true && balanceCents !== undefined) balanceCents = -balanceCents;
    accounts.push({ key: last4(acct), number: last4(acct), bank: bankFromBsb(bsb) ?? bankFromOrg(org), type, balanceCents, balanceDate, signCheck: decided.check === "none" ? "standard" : decided.check, transactions: txs });
  }
  if (accounts.length === 0) warnings.push("No transactions were found in this OFX file.");
  return { format: "ofx", accounts, warnings, needsMapping: false, org: cleanText(org, 60) };
}

function bankFromOrg(org) {
  const o = String(org ?? "").toUpperCase();
  if (/\bCBA\b|COMMONWEALTH|COMMBANK/.test(o)) return "cba";
  if (/WESTPAC|\bWBC\b/.test(o)) return "westpac";
  if (/\bNAB\b|NATIONAL AUSTRALIA/.test(o)) return "nab";
  if (/\bANZ\b/.test(o)) return "anz";
  if (/\bING\b/.test(o)) return "ing";
  if (/MACQUARIE/.test(o)) return "macquarie";
  if (/BANKWEST/.test(o)) return "bankwest";
  if (/ST\.? ?GEORGE/.test(o)) return "stgeorge";
  if (/BENDIGO/.test(o)) return "bendigo";
  if (/SUNCORP/.test(o)) return "suncorp";
  if (/AMERICAN EXPRESS|AMEX/.test(o)) return "amex";
  return undefined;
}

// ---------------------------------------------------------------- QIF

function parseQif(text, opts) {
  const warnings = [];
  const lines = String(text).split(/\r?\n/);
  const records = [];
  let cur = {};
  let type = "Bank";
  let accountName = "";
  let inAccountBlock = false;
  for (const raw of lines) {
    const line = raw.trimEnd();
    if (!line) continue;
    if (line.startsWith("!")) {
      const head = line.toLowerCase();
      if (head.startsWith("!type:")) {
        type = line.slice(6).trim();
        inAccountBlock = false;
      } else if (head.startsWith("!account")) inAccountBlock = true;
      continue;
    }
    const code = line[0];
    const value = line.slice(1).trim();
    if (inAccountBlock) {
      if (code === "N") accountName = value;
      if (code === "^") inAccountBlock = false;
      continue;
    }
    if (code === "^") {
      if (Object.keys(cur).length) records.push({ ...cur, type, accountName });
      cur = {};
      continue;
    }
    if (code === "D") cur.D = value;
    else if (code === "T" || code === "U") cur.T = cur.T ?? value;
    else if (code === "P") cur.P = value;
    else if (code === "M") cur.M = value;
    else if (code === "L") cur.L = value;
    else if (code === "N") cur.N = value;
  }
  if (Object.keys(cur).length) records.push({ ...cur, type, accountName });
  const order = opts.mapping?.dateOrder === "mdy" ? "mdy" : detectDateOrder(records.map((r) => r.D ?? ""));
  const txs = [];
  let skipped = 0;
  for (const r of records) {
    const date = parseDate(r.D ?? "", order);
    const amountCents = parseAmountToCents(r.T ?? "");
    if (!date || amountCents === null) {
      skipped++;
      continue;
    }
    const p = cleanText(r.P ?? "", 160);
    const mm = cleanText(r.M ?? "", 160);
    const description = p && mm && !p.toUpperCase().includes(mm.toUpperCase()) ? `${p} · ${mm}` : p || mm || "(no description)";
    const tx = { date, amountCents, description };
    if (r.L && !r.L.startsWith("[")) tx.bankHint = cleanText(r.L, 60);
    txs.push(tx);
  }
  if (skipped) warnings.push(`${skipped} record${skipped === 1 ? "" : "s"} without a readable date and amount ${skipped === 1 ? "was" : "were"} skipped.`);
  const t = (records[0]?.type ?? "Bank").toLowerCase();
  const accType = t.includes("ccard") ? "credit" : t.includes("oth l") ? "loan" : "transaction";
  const decided = decideSigns(txs, opts.flip === true);
  if (decided.note) warnings.push(decided.note);
  const accounts = txs.length ? [{ key: "", number: "", bank: undefined, type: accType, name: cleanText(records[0]?.accountName ?? "", 60) || undefined, signCheck: decided.check === "none" ? "standard" : decided.check, transactions: txs }] : [];
  if (!accounts.length) warnings.push("No transactions were found in this QIF file.");
  return { format: "qif", dateOrder: order, accounts, warnings, needsMapping: false };
}

/**
 * Read one export. `opts.mapping` overrides CSV column detection; `opts.flip` swaps money in
 * and out. Returns { format, accounts: [{ key, number, bank?, type?, balanceCents?, balanceDate?,
 * signCheck, transactions: [{ date, amountCents, description, ... }] }], warnings, needsMapping }.
 */
export function parseExport(fileName, text, opts = {}) {
  const clean = String(text ?? "").replace(/^\uFEFF/, "");
  const format = detectFormat(fileName, clean);
  const out = format === "ofx" ? parseOfx(clean, opts) : format === "qif" ? parseQif(clean, opts) : parseCsvFile(clean, opts);
  for (const a of out.accounts) {
    const dates = a.transactions.map((t) => t.date).sort();
    a.count = a.transactions.length;
    a.dateFrom = dates[0];
    a.dateTo = dates[dates.length - 1];
    a.moneyIn = a.transactions.reduce((s, t) => s + (t.amountCents > 0 ? t.amountCents : 0), 0);
    a.moneyOut = a.transactions.reduce((s, t) => s + (t.amountCents < 0 ? -t.amountCents : 0), 0);
  }
  return out;
}
