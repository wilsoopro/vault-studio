import { test } from "vitest";
import assert from "node:assert/strict";
import { addAccount, createEmptyData, deleteRule, importTransactions, queryTransactions, removeAccount, setBudgets, setCategory } from "../lib/store.mjs";
import { analyse, findRecurring, homeSummary } from "../lib/analytics.mjs";
import { addDays } from "../lib/util.mjs";

const tx = (date, amountCents, description, extra = {}) => ({ date, amountCents, description, ...extra });

test("re-importing an overlapping export skips what is already there, but keeps genuine same-day repeats", () => {
  const d = createEmptyData();
  const a = addAccount(d, { institution: "cba", name: "Everyday", type: "transaction" });
  const first = [tx("2026-11-01", -450, "BLUE DUCK CAFE"), tx("2026-11-01", -450, "BLUE DUCK CAFE"), tx("2026-11-02", -6430, "WOOLWORTHS 4321")];
  assert.deepEqual(pick(importTransactions(d, a.id, first)), { added: 3, duplicates: 0 });
  const overlap = [tx("2026-11-01", -450, "BLUE DUCK CAFE"), tx("2026-11-01", -450, "BLUE DUCK CAFE"), tx("2026-11-01", -450, "BLUE DUCK CAFE"), tx("2026-11-02", -6430, "WOOLWORTHS 4321"), tx("2026-11-03", -1599, "NETFLIX.COM")];
  assert.deepEqual(pick(importTransactions(d, a.id, overlap)), { added: 2, duplicates: 3 }, "a third coffee that day and Netflix are new");
  assert.equal(d.transactions.length, 5);
  const b = addAccount(d, { institution: "anz", name: "Other bank" });
  assert.equal(importTransactions(d, b.id, [tx("2026-11-02", -6430, "WOOLWORTHS 4321")]).added, 1, "same row in another account is not a duplicate");
});

test("OFX transaction ids decide duplicates when present", () => {
  const d = createEmptyData();
  const a = addAccount(d, { institution: "cba", name: "Everyday" });
  importTransactions(d, a.id, [tx("2026-11-01", -450, "CAFE", { fitid: "X1" })]);
  const r = importTransactions(d, a.id, [tx("2026-11-01", -450, "CAFE", { fitid: "X1" }), tx("2026-11-01", -450, "CAFE", { fitid: "X2" })]);
  assert.deepEqual(pick(r), { added: 1, duplicates: 1 });
});

test("changing a category can save a rule that re-files every past transaction from that merchant", () => {
  const d = createEmptyData();
  const a = addAccount(d, { institution: "cba", name: "Everyday" });
  importTransactions(d, a.id, [tx("2026-11-01", -2000, "SQ *MAGIC PLACE FREMANTLE WA"), tx("2026-11-08", -2500, "SQ *MAGIC PLACE FREMANTLE WA"), tx("2026-11-09", -900, "SOMEWHERE ELSE")]);
  assert.ok(d.transactions.every((t) => t.category === "other"));
  const target = d.transactions[0];
  const r = setCategory(d, [target.id], "entertainment", { applyToSimilar: true });
  assert.equal(r.updated, 2);
  assert.equal(d.rules.length, 1);
  assert.equal(d.rules[0].pattern, "MAGIC PLACE");
  assert.deepEqual(d.transactions.map((t) => t.category), ["entertainment", "entertainment", "other"]);
  // A later import follows the rule.
  importTransactions(d, a.id, [tx("2026-11-15", -3000, "SQ *MAGIC PLACE FREMANTLE WA")]);
  assert.equal(d.transactions.at(-1).category, "entertainment");
  deleteRule(d, d.rules[0].id);
  assert.equal(d.transactions[1].category, "other", "deleting the rule re-files what it filed");
  assert.equal(d.transactions[0].category, "entertainment", "the one you changed by hand stays");
});

test("pay from a company that is also a shop stays separate from purchases there", async () => {
  const { merchantKey } = await import("../lib/categories.mjs");
  assert.equal(merchantKey("Direct Credit 401234 KMART AUSTRALIA SALARY"), "KMART AUSTRALIA SALARY");
  assert.equal(merchantKey("KMART BURWOOD AU"), "KMART");
  const d = createEmptyData();
  const a = addAccount(d, { institution: "cba", name: "Everyday" });
  importTransactions(d, a.id, [tx("2026-11-01", 312400, "KMART AU PAYMENT"), tx("2026-11-02", -4599, "KMART AU PAYMENT"), tx("2026-11-15", 312400, "KMART AU PAYMENT")]);
  const pay = d.transactions[0];
  setCategory(d, [pay.id], "salary", { applyToSimilar: true });
  assert.equal(d.rules[0].sign, "in");
  assert.deepEqual(d.transactions.map((t) => t.category), ["salary", "shopping", "salary"], "the purchase is not re-filed as pay");
  importTransactions(d, a.id, [tx("2026-11-20", -1999, "KMART AU PAYMENT")]);
  assert.equal(d.transactions.at(-1).category, "shopping", "nor is a new one");
});

test("an unexplained amount mirroring a transfer in another account becomes the other half", () => {
  const d = createEmptyData();
  const a = addAccount(d, { institution: "cba", name: "Everyday" });
  const s = addAccount(d, { institution: "ing", name: "Savings", type: "savings" });
  importTransactions(d, a.id, [tx("2026-11-05", -100000, "Transfer to ING Savings")]);
  importTransactions(d, s.id, [tx("2026-11-06", 100000, "DEPOSIT JAMES W")]);
  assert.equal(d.transactions[1].category, "transfers");
});

test("search filters by text, amount, account and direction", () => {
  const d = createEmptyData();
  const a = addAccount(d, { institution: "cba", name: "Everyday" });
  importTransactions(d, a.id, [tx("2026-11-01", -6430, "WOOLWORTHS 4321"), tx("2026-11-02", 265000, "SALARY ACME"), tx("2026-10-02", -1599, "NETFLIX.COM")]);
  assert.equal(queryTransactions(d, { q: "wool" }).total, 1);
  assert.equal(queryTransactions(d, { q: "64.30" }).total, 1);
  assert.equal(queryTransactions(d, { direction: "in" }).total, 1);
  const nov = queryTransactions(d, { month: "2026-11" });
  assert.equal(nov.total, 2);
  assert.equal(nov.items[0].date, "2026-11-02", "newest first");
  assert.equal(nov.sumOut, 6430);
  removeAccount(d, a.id);
  assert.equal(d.transactions.length, 0);
});

/** Four months of a made-up household, ending 12 Nov 2026. */
function household() {
  const d = createEmptyData();
  const a = addAccount(d, { institution: "cba", name: "Everyday" });
  const rows = [];
  for (const m of ["2026-08", "2026-09", "2026-10", "2026-11"]) {
    rows.push(tx(`${m}-03`, -1599, "NETFLIX.COM MELBOURNE"));
    rows.push(tx(`${m}-05`, -7500, "TELSTRA DIRECT DEBIT"));
    for (const day of ["02", "09", "16", "23"]) if (m !== "2026-11" || day <= "09") rows.push(tx(`${m}-${day}`, -15000, "WOOLWORTHS 4321 PERTH"));
  }
  let pay = "2026-08-06";
  while (pay <= "2026-11-12") {
    rows.push(tx(pay, 265000, "Direct Credit 123456 ACME PTY LTD SALARY"));
    pay = addDays(pay, 14);
  }
  rows.push(tx("2026-11-10", -29999, "NEW TELLY SHOP PERTH"));
  rows.push(tx("2026-11-11", -4999, "SPOTIFY P123 SYDNEY"));
  rows.push(tx("2026-11-11", -4999, "SPOTIFY P123 SYDNEY"));
  importTransactions(d, a.id, rows, { balanceCents: 500000, balanceDate: "2026-11-12" });
  return { d, a };
}

test("the dashboard: totals, averages, budgets with a month-end projection, net worth", () => {
  const { d } = household();
  setBudgets(d, { groceries: 50000, subscriptions: 2000, salary: 100 });
  assert.equal(d.budgets.salary, undefined, "income categories cannot have a budget");
  const r = analyse(d, { today: "2026-11-12" });
  assert.equal(r.month, "2026-11");
  assert.equal(r.kpis.income, 265000, "fortnightly from 6 Aug: the only November pay so far is on the 12th");
  const groceries = r.categories.find((c) => c.id === "groceries");
  assert.equal(groceries.spent, 30000);
  assert.equal(groceries.avg, 60000, "average of Aug-Oct, four shops a month");
  const gb = r.budgets.find((b) => b.id === "groceries");
  // $300 so far + the usual day-to-day rate (Aug-Oct: $1,800 over 92 days) for the 18 days left.
  assert.equal(gb.projected, Math.round(30000 + (180000 / 92) * 18));
  assert.equal(gb.status, "warn", "on pace to go over $500");
  // Spending forecast: one-offs counted once, the Telstra and Netflix bills already paid, pay still due counted.
  assert.ok(r.kpis.projectedSpending > r.kpis.spending && r.kpis.projectedSpending < r.kpis.spending + 50000, String(r.kpis.projectedSpending));
  assert.equal(r.kpis.projectedIncome, 265000 * 2, "the pay due on the 26th is counted");
  assert.equal(r.kpis.projectedNet, r.kpis.projectedIncome - r.kpis.projectedSpending);
  const sb = r.budgets.find((b) => b.id === "subscriptions");
  assert.equal(sb.status, "over");
  assert.equal(r.kpis.netWorth, 500000);
  assert.equal(r.netWorthSeries.length, 12);
  assert.equal(r.netWorthSeries.at(-1).value, 500000);
  assert.ok(r.insights.length >= 3);
  assert.equal(r.series.length, 12);
  assert.equal(r.cumulative.current.length, 30);
});

test("regular payments and pay are found with their schedule", () => {
  const { d } = household();
  const rec = findRecurring(d.transactions, "2026-11-12");
  const netflix = rec.find((x) => x.merchantKey === "NETFLIX");
  assert.ok(netflix, "Netflix monthly");
  assert.equal(netflix.frequency, "monthly");
  assert.equal(netflix.subscription, true);
  assert.equal(netflix.nextDate, "2026-12-03");
  const pay = rec.find((x) => x.direction === "in");
  assert.equal(pay.frequency, "fortnightly");
  assert.equal(pay.amount, 265000);
});

test("unusual activity: a double charge and a big first-time purchase", () => {
  const { d } = household();
  const r = analyse(d, { today: "2026-11-12" });
  const reasons = r.unusual.map((u) => `${u.merchant}: ${u.reason}`);
  assert.ok(reasons.some((x) => /Spotify.*twice/i.test(x)), reasons.join(" | "));
  assert.ok(reasons.some((x) => /New Telly Shop.*First/i.test(x)), reasons.join(" | "));
});

test("the Home card line", () => {
  const { d } = household();
  setBudgets(d, { groceries: 50000 });
  const s = homeSummary(d, "2026-11-12");
  assert.equal(s.state, "ok");
  assert.match(s.headline, /^Spent \$\d[\d,]* of \$500 budget$/);
});

function pick(r) {
  return { added: r.added, duplicates: r.duplicates };
}
