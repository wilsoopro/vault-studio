/**
 * lib/analytics.mjs â€” every number on the dashboard, computed from the decrypted data on this
 * computer. Spending = money out in spending categories, less refunds in those categories.
 * Income = money in, in income categories. Transfers between your own accounts, card payments
 * and money moved to savings or investments count as neither.
 */
import { CATEGORIES, CATEGORY_BY_ID, categoryKind, merchantLabel } from "./categories.mjs";
import { addDays, addMonths, dayDiff, daysInMonth, localDate, median, monthOf } from "./util.mjs";
import { LIABILITY_TYPES } from "./store.mjs";

const FREQUENCIES = [
  { id: "weekly", label: "Weekly", days: 7, min: 5, max: 9 },
  { id: "fortnightly", label: "Fortnightly", days: 14, min: 12, max: 17 },
  { id: "monthly", label: "Monthly", days: 30.44, min: 26, max: 35 },
  { id: "quarterly", label: "Quarterly", days: 91.3, min: 84, max: 98 },
  { id: "yearly", label: "Yearly", days: 365.25, min: 350, max: 380 },
];
const BILL_CATEGORIES = new Set(["utilities", "internet-phone", "insurance", "health-insurance", "rent-mortgage", "subscriptions", "fitness", "education", "government", "car"]);
/** Habits rather than commitments: a weekly shop is not a "regular payment". */
const EVERYDAY_CATEGORIES = new Set(["groceries", "eating-out", "alcohol", "fuel", "public-transport", "rideshare", "parking-tolls", "cash"]);
const DUPLICATE_CATEGORIES = new Set(["subscriptions", "shopping", "entertainment", "utilities", "internet-phone", "insurance", "health-insurance", "travel", "other", "home"]);

const money = (cents) => {
  const v = Math.abs(cents) / 100;
  return `$${v.toLocaleString("en-AU", { minimumFractionDigits: v < 100 && v % 1 ? 2 : 0, maximumFractionDigits: v < 100 && v % 1 ? 2 : 0 })}`;
};
const pct = (x) => `${Math.round(x * 100)}%`;

function visibleTransactions(data) {
  const shown = new Set(data.accounts.filter((a) => !a.hidden).map((a) => a.id));
  return data.transactions.filter((t) => shown.has(t.accountId) && !t.pending);
}

function monthTotals(txs) {
  const months = new Map();
  for (const t of txs) {
    const m = monthOf(t.date);
    if (!months.has(m)) months.set(m, { income: 0, spending: 0, transfersIn: 0, transfersOut: 0, saved: 0, byCategory: new Map() });
    const row = months.get(m);
    const kind = categoryKind(t.category);
    if (kind === "income") row.income += t.amount;
    else if (kind === "expense") {
      row.spending -= t.amount;
      row.byCategory.set(t.category, (row.byCategory.get(t.category) ?? 0) - t.amount);
    } else {
      if (t.amount > 0) row.transfersIn += t.amount;
      else row.transfersOut -= t.amount;
      if (t.category === "savings") row.saved -= t.amount;
    }
  }
  return months;
}

/** Average of up to `n` months before `month` that have data (empty months before your first import do not count). */
function averageBefore(months, month, n, pick, firstMonth) {
  const vals = [];
  for (let i = 1; i <= n; i++) {
    const m = addMonths(month, -i);
    if (firstMonth && m < firstMonth) break;
    const row = months.get(m);
    vals.push(row ? pick(row) : 0);
  }
  return vals.length ? vals.reduce((a, b) => a + b, 0) / vals.length : null;
}

function cumulative(txs, month) {
  const days = daysInMonth(month);
  const perDay = new Array(days).fill(0);
  for (const t of txs) {
    if (!t.date.startsWith(month) || categoryKind(t.category) !== "expense") continue;
    perDay[Number(t.date.slice(8, 10)) - 1] -= t.amount;
  }
  let run = 0;
  return perDay.map((v) => (run += v));
}

/** Payments (and pay) that repeat on a schedule with a steady amount. */
export function findRecurring(txs, today) {
  const since = addDays(today, -730);
  const groups = new Map();
  for (const t of txs) {
    if (t.date < since) continue;
    const kind = categoryKind(t.category);
    if (kind === "transfer" || EVERYDAY_CATEGORIES.has(t.category)) continue;
    const key = `${t.merchant}|${t.amount < 0 ? "out" : "in"}`;
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(t);
  }
  const out = [];
  for (const [key, list] of groups) {
    if (list.length < 2) continue;
    // One occurrence per day (two charges on the same day are summed).
    const byDay = new Map();
    for (const t of list) byDay.set(t.date, (byDay.get(t.date) ?? 0) + t.amount);
    const days = [...byDay.keys()].sort();
    if (days.length < 2) continue;
    const gaps = days.slice(1).map((d, i) => dayDiff(days[i], d));
    const gap = median(gaps);
    const freq = FREQUENCIES.find((f) => gap >= f.min && gap <= f.max);
    if (!freq) continue;
    if (days.length < (freq.id === "yearly" ? 2 : 3)) continue;
    const regular = gaps.filter((g) => g >= freq.min * 0.85 && g <= freq.max * 1.15).length / gaps.length;
    if (regular < 0.7) continue;
    const amounts = days.map((d) => Math.abs(byDay.get(d)));
    const typical = median(amounts);
    const recent = amounts.slice(-6);
    const steady = recent.filter((a) => Math.abs(a - typical) <= Math.max(typical * 0.2, 100)).length / recent.length;
    const category = list[list.length - 1].category;
    if (steady < 0.7 && !BILL_CATEGORIES.has(category)) continue;
    const last = days[days.length - 1];
    const next = addDays(last, Math.round(freq.days));
    // Stopped: no charge for more than 1.5 periods.
    if (dayDiff(last, today) > freq.days * 1.5 + 7) continue;
    const direction = key.endsWith("|in") ? "in" : "out";
    out.push({
      merchant: merchantLabel(list[0].merchant),
      merchantKey: list[0].merchant,
      category,
      direction,
      amount: Math.round(typical),
      frequency: freq.id,
      frequencyLabel: freq.label,
      monthly: Math.round((typical * 30.44) / freq.days),
      lastDate: last,
      nextDate: next,
      count: days.length,
      subscription: category === "subscriptions" || (direction === "out" && freq.days >= 28 && steady >= 0.9 && ["entertainment", "other", "shopping"].includes(category)),
    });
  }
  return out.sort((a, b) => b.monthly - a.monthly);
}

function findUnusual(txs, today) {
  const from = addDays(today, -45);
  const firstDate = txs.reduce((m, t) => (m && m < t.date ? m : t.date), "");
  const sorted = [...txs].sort((a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : 0));
  const history = new Map();
  const flagged = [];
  const recentByKey = new Map();
  for (const t of sorted) {
    const kind = categoryKind(t.category);
    const prior = history.get(t.merchant) ?? [];
    if (t.date >= from && t.date <= today && kind === "expense" && t.amount < 0) {
      const amt = -t.amount;
      const typical = prior.length ? median(prior) : 0;
      if (prior.length >= 4 && amt > typical * 2.5 && amt - typical >= 3000) {
        flagged.push({ tx: t, reason: `${(amt / Math.max(1, typical)).toFixed(1)}Ã— your usual ${money(typical)} here` });
      } else if (prior.length === 0 && amt >= 25000 && dayDiff(firstDate, t.date) >= 90) {
        flagged.push({ tx: t, reason: "First payment to this merchant" });
      }
      const dk = `${t.merchant}|${t.amount}`;
      const prev = recentByKey.get(dk);
      if (prev && dayDiff(prev.date, t.date) <= 1 && amt >= 2000 && DUPLICATE_CATEGORIES.has(t.category)) {
        flagged.push({ tx: t, reason: "Same amount charged twice in a row" });
      }
      recentByKey.set(dk, t);
    }
    if (t.amount < 0) {
      prior.push(-t.amount);
      history.set(t.merchant, prior);
    }
  }
  const seen = new Set();
  return flagged
    .filter((f) => !seen.has(f.tx.id) && seen.add(f.tx.id))
    .sort((a, b) => (a.tx.date < b.tx.date ? 1 : -1))
    .slice(0, 8)
    .map((f) => ({ id: f.tx.id, date: f.tx.date, merchant: merchantLabel(f.tx.merchant), description: f.tx.description, amount: f.tx.amount, category: f.tx.category, reason: f.reason }));
}

/**
 * Where the current month is heading, per category: what is already spent, plus the regular
 * payments still due before the month ends, plus your usual day-to-day spending (the last
 * three months, without the regular payments) for the days left. Lumpy payments such as rent
 * on the 1st or a one-off purchase are counted once, never multiplied out.
 */
function projectMonth(txs, month, asOf, recurring, firstMonth) {
  const dim = daysInMonth(month);
  const monthEnd = `${month}-${String(dim).padStart(2, "0")}`;
  const elapsed = Number(asOf.slice(8, 10));
  const remaining = Math.max(0, dim - elapsed);
  const regular = recurring.filter((r) => r.direction === "out");
  const regularKeys = new Set(regular.map((r) => r.merchantKey));
  const histMonths = [];
  for (let i = 1; i <= 3; i++) {
    const m = addMonths(month, -i);
    if (firstMonth && m < firstMonth) break;
    histMonths.push(m);
  }
  const histSet = new Set(histMonths);
  const histDays = histMonths.reduce((s, m) => s + daysInMonth(m), 0);
  const spent = new Map();
  const variableNow = new Map();
  const hist = new Map();
  const add = (map, k, v) => map.set(k, (map.get(k) ?? 0) + v);
  for (const t of txs) {
    if (categoryKind(t.category) !== "expense") continue;
    const m = monthOf(t.date);
    if (m === month && t.date <= asOf) {
      add(spent, t.category, -t.amount);
      if (!regularKeys.has(t.merchant)) add(variableNow, t.category, -t.amount);
    } else if (histSet.has(m) && !regularKeys.has(t.merchant)) add(hist, t.category, -t.amount);
  }
  const due = new Map();
  let incomeDue = 0;
  for (const r of recurring) {
    const step = Math.round(FREQUENCIES.find((f) => f.id === r.frequency)?.days ?? 30.44);
    for (let d = r.nextDate, n = 0; d <= monthEnd && n < 10; d = addDays(d, step), n++) {
      if (d <= asOf) continue;
      if (r.direction === "out") add(due, r.category, r.amount);
      else incomeDue += r.amount;
    }
  }
  const byCategory = new Map();
  let total = 0;
  for (const c of new Set([...spent.keys(), ...hist.keys(), ...due.keys()])) {
    const rate = histDays > 0 ? (hist.get(c) ?? 0) / histDays : elapsed > 0 ? (variableNow.get(c) ?? 0) / elapsed : 0;
    const so = spent.get(c) ?? 0;
    const p = Math.max(so, Math.round(so + (due.get(c) ?? 0) + Math.max(0, rate) * remaining));
    byCategory.set(c, p);
    total += p;
  }
  return { total, byCategory, incomeDue, monthEnd, reliable: histDays > 0 || elapsed >= 7 };
}

/** An account's balance at the end of a date, worked back (or forward) from its last known balance. */
function balanceSeries(account, txs, monthEnds) {
  if (!Number.isInteger(account.balance) || !account.balanceDate) return null;
  const own = txs.filter((t) => t.accountId === account.id).sort((a, b) => (a.date < b.date ? -1 : 1));
  return monthEnds.map((end) => {
    let b = account.balance;
    if (end < account.balanceDate) {
      for (const t of own) if (t.date > end && t.date <= account.balanceDate) b -= t.amount;
    } else {
      for (const t of own) if (t.date > account.balanceDate && t.date <= end) b += t.amount;
    }
    return b;
  });
}

function accountBalance(a) {
  if (!Number.isInteger(a.balance)) return null;
  return a.balance;
}

/**
 * The dashboard for one month (default: this month, or the latest month with data).
 * @param {object} data decrypted data
 * @param {{ month?: string, today?: string }} opts
 */
export function analyse(data, opts = {}) {
  const today = opts.today ?? localDate();
  const txs = visibleTransactions(data);
  const dates = txs.map((t) => t.date).sort();
  const first = dates[0];
  const last = dates[dates.length - 1];
  const thisMonth = monthOf(today);
  const months = monthTotals(txs);
  let month = typeof opts.month === "string" && /^\d{4}-\d{2}$/.test(opts.month) ? opts.month : thisMonth;
  if (!opts.month && !months.has(thisMonth) && last) month = monthOf(last);
  const firstMonth = first ? monthOf(first) : undefined;
  const row = months.get(month) ?? { income: 0, spending: 0, transfersIn: 0, transfersOut: 0, saved: 0, byCategory: new Map() };
  const isCurrent = month === thisMonth;
  const dim = daysInMonth(month);
  const dayOfMonth = isCurrent ? Number(today.slice(8, 10)) : dim;

  const avgSpending = averageBefore(months, month, 3, (r) => r.spending, firstMonth);
  const avgIncome = averageBefore(months, month, 3, (r) => r.income, firstMonth);
  const prev = months.get(addMonths(month, -1));

  // 12 months of income and spending, ending at the chosen month.
  const series = [];
  for (let i = 11; i >= 0; i--) {
    const m = addMonths(month, -i);
    const r = months.get(m);
    series.push({ month: m, income: r?.income ?? 0, spending: r?.spending ?? 0, net: (r?.income ?? 0) - (r?.spending ?? 0) });
  }

  // Categories this month, with a 3-month average and the budget.
  const categories = [];
  for (const c of CATEGORIES.filter((x) => x.kind === "expense")) {
    const spent = row.byCategory.get(c.id) ?? 0;
    const avg = averageBefore(months, month, 3, (r) => r.byCategory.get(c.id) ?? 0, firstMonth) ?? 0;
    const budget = data.budgets[c.id] ?? 0;
    if (spent <= 0 && budget <= 0 && avg <= 0) continue;
    categories.push({ id: c.id, name: c.name, color: c.color, group: c.group, spent, avg: Math.round(avg), budget });
  }
  categories.sort((a, b) => b.spent - a.spent);
  const totalSpent = Math.max(0, row.spending);

  // Regular payments. With an old export, judge "still active" from the newest data, not from today.
  const ref = last && last < today ? last : today;
  const recurring = findRecurring(txs, ref);
  const proj = isCurrent ? projectMonth(txs, month, today, recurring, firstMonth) : null;

  // Budgets.
  const budgets = categories
    .filter((c) => c.budget > 0)
    .map((c) => {
      const projected = proj ? proj.byCategory.get(c.id) ?? c.spent : c.spent;
      const status = c.spent > c.budget ? "over" : isCurrent && projected > c.budget * 1.05 ? "warn" : "ok";
      return { id: c.id, name: c.name, color: c.color, budget: c.budget, spent: c.spent, remaining: c.budget - c.spent, pct: c.budget ? c.spent / c.budget : 0, projected, status };
    })
    .sort((a, b) => b.pct - a.pct);
  const budgetTotal = budgets.reduce((s, b) => s + b.budget, 0);
  const budgetSpent = budgets.reduce((s, b) => s + Math.max(0, b.spent), 0);

  // Merchants this month.
  const merchants = new Map();
  for (const t of txs) {
    if (!t.date.startsWith(month) || categoryKind(t.category) !== "expense") continue;
    const m = merchants.get(t.merchant) ?? { key: t.merchant, merchant: merchantLabel(t.merchant), category: t.category, total: 0, count: 0 };
    m.total -= t.amount;
    m.count++;
    merchants.set(t.merchant, m);
  }
  const topMerchants = [...merchants.values()].filter((m) => m.total > 0).sort((a, b) => b.total - a.total).slice(0, 8);

  const outgoing = recurring.filter((r) => r.direction === "out");
  const subscriptions = outgoing.filter((r) => r.subscription);
  const upcoming = outgoing
    .filter((r) => r.nextDate >= addDays(today, -3) && r.nextDate <= addDays(today, 30))
    .sort((a, b) => (a.nextDate < b.nextDate ? -1 : 1))
    .slice(0, 10);

  // Net worth now and at each month end.
  const shownAccounts = data.accounts.filter((a) => !a.hidden && a.includeInNetWorth);
  let assets = 0;
  let debts = 0;
  for (const a of shownAccounts) {
    const b = accountBalance(a);
    if (b === null) continue;
    if (b >= 0 && !LIABILITY_TYPES.has(a.type)) assets += b;
    else debts += b < 0 ? -b : b;
  }
  const monthEnds = series.map((s) => (s.month === thisMonth ? today : `${s.month}-${String(daysInMonth(s.month)).padStart(2, "0")}`));
  const worth = monthEnds.map(() => 0);
  let worthKnown = false;
  for (const a of shownAccounts) {
    const s = balanceSeries(a, txs, monthEnds);
    if (!s) continue;
    worthKnown = true;
    s.forEach((b, i) => {
      worth[i] += LIABILITY_TYPES.has(a.type) && b > 0 ? -b : b;
    });
  }
  const netWorthSeries = worthKnown ? series.map((s, i) => ({ month: s.month, value: s.month > thisMonth ? null : worth[i] })) : [];

  const kpis = {
    spending: totalSpent,
    spendingAvg: avgSpending === null ? null : Math.round(avgSpending),
    spendingPrev: prev ? prev.spending : null,
    income: row.income,
    incomeAvg: avgIncome === null ? null : Math.round(avgIncome),
    net: row.income - row.spending,
    savingsRate: row.income > 0 ? (row.income - row.spending) / row.income : null,
    movedToSavings: row.saved,
    netWorth: assets - debts,
    assets,
    debts,
    // The current month's likely end: spent so far + regular payments still due + usual day-to-day spending.
    projectedSpending: proj && proj.reliable && dayOfMonth < dim ? proj.total : null,
    projectedIncome: proj && proj.reliable && dayOfMonth < dim ? row.income + proj.incomeDue : null,
  };
  kpis.projectedNet = kpis.projectedSpending !== null ? kpis.projectedIncome - kpis.projectedSpending : null;

  const insights = [];
  const forecasting = kpis.projectedSpending !== null;
  if (kpis.spendingAvg && kpis.spendingAvg > 0 && totalSpent > 0 && (!isCurrent || forecasting)) {
    const basis = forecasting ? kpis.projectedSpending : totalSpent;
    const diff = basis / kpis.spendingAvg - 1;
    const lead = forecasting ? `This month is heading for about ${money(basis)} of spending,` : `Spending was ${money(basis)},`;
    if (Math.abs(diff) >= 0.05) insights.push({ tone: diff > 0 ? "warn" : "ok", text: `${lead} ${pct(Math.abs(diff))} ${diff > 0 ? "more" : "less"} than your 3-month average of ${money(kpis.spendingAvg)}.` });
    else insights.push({ tone: "ok", text: `${lead} close to your 3-month average of ${money(kpis.spendingAvg)}.` });
  }
  const over = budgets.filter((b) => b.status === "over");
  const atRisk = budgets.filter((b) => b.status === "warn");
  if (over.length) insights.push({ tone: "bad", text: `Over budget: ${over.slice(0, 3).map((b) => `${b.name} by ${money(b.spent - b.budget)}`).join(", ")}${over.length > 3 ? ` and ${over.length - 3} more` : ""}.` });
  else if (atRisk.length) insights.push({ tone: "warn", text: `On pace to go over: ${atRisk.slice(0, 3).map((b) => b.name).join(", ")}.` });
  else if (budgets.length && isCurrent) insights.push({ tone: "ok", text: `All budgets on track, with ${money(Math.max(0, budgetTotal - budgetSpent))} left and ${dim - dayOfMonth} day${dim - dayOfMonth === 1 ? "" : "s"} to go.` });
  if (categories[0] && categories[0].spent > 0) {
    const c = categories[0];
    // Compare like with like: the month's likely end for this category against its usual month.
    const basis = forecasting ? proj.byCategory.get(c.id) ?? c.spent : c.spent;
    const change = c.avg > 0 ? basis / c.avg - 1 : null;
    const vs = change === null ? "" : Math.abs(change) < 0.05 ? ", about the same as usual" : `, ${pct(Math.abs(change))} ${change > 0 ? "more" : "less"} than usual${forecasting ? " on current pace" : ""}`;
    insights.push({ tone: "info", text: `Biggest spend${isCurrent ? " so far" : ""}: ${c.name}, ${money(c.spent)}${vs}.` });
  }
  if (forecasting) {
    const net = kpis.projectedNet;
    const pays = proj.incomeDue > 0 ? `, counting ${money(proj.incomeDue)} of regular income still due` : "";
    if (net >= 0) insights.push({ tone: "ok", text: `On current pace you'll keep about ${money(net)} this month${pays}.` });
    else insights.push({ tone: "bad", text: `On current pace you'll spend about ${money(-net)} more than comes in this month${pays}.` });
  } else if (kpis.savingsRate !== null) {
    if (kpis.net >= 0) insights.push({ tone: "ok", text: `You kept ${pct(kpis.savingsRate)} of your income${isCurrent ? " so far this month" : ""} (${money(kpis.net)}).` });
    else insights.push({ tone: "bad", text: `You spent ${money(-kpis.net)} more than came in${isCurrent ? " so far this month" : ""}.` });
  }
  if (subscriptions.length) {
    const m = subscriptions.reduce((s, r) => s + r.monthly, 0);
    insights.push({ tone: "info", text: `${subscriptions.length} subscription${subscriptions.length === 1 ? "" : "s"} cost about ${money(m)} a month (${money(m * 12)} a year).` });
  }
  const dueSoon = upcoming.filter((u) => u.nextDate <= addDays(today, 14));
  if (dueSoon.length) insights.push({ tone: "info", text: `${money(dueSoon.reduce((s, u) => s + u.amount, 0))} of regular payments due in the next 14 days.` });
  if (last && dayDiff(last, today) > 10) insights.push({ tone: "warn", text: `Your newest transaction is from ${last}. Import a fresh export to bring this up to date.` });

  const monthsAvailable = [];
  if (firstMonth) for (let m = firstMonth; m <= thisMonth; m = addMonths(m, 1)) monthsAvailable.push(m);

  return {
    month,
    today,
    isCurrent,
    dayOfMonth,
    daysInMonth: dim,
    kpis,
    series,
    categories,
    totalSpent,
    budgets,
    budgetTotal,
    budgetSpent,
    cumulative: { current: cumulative(txs, month), previous: cumulative(txs, addMonths(month, -1)), previousMonth: addMonths(month, -1) },
    topMerchants,
    recurring: recurring.slice(0, 20),
    recurringMonthlyOut: outgoing.reduce((s, r) => s + r.monthly, 0),
    subscriptions,
    upcoming,
    unusual: findUnusual(txs, ref),
    netWorthSeries,
    insights: insights.slice(0, 6),
    coverage: { first: first ?? null, last: last ?? null, transactions: txs.length },
    monthsAvailable,
  };
}

/** The Home card line. */
export function homeSummary(data, today = localDate()) {
  const a = analyse(data, { today, month: monthOf(today) });
  if (a.coverage.transactions === 0) return { state: "warn", headline: "No accounts yet", detail: "Open Money and connect a bank." };
  if (a.budgetTotal > 0) {
    const over = a.budgets.filter((b) => b.status === "over").length;
    return {
      state: over ? "warn" : "ok",
      headline: `Spent ${money(a.totalSpent)} of ${money(a.budgetTotal)} budget`,
      detail: over ? `${over} categor${over === 1 ? "y is" : "ies are"} over budget this month.` : `Income ${money(a.kpis.income)} this month. Locks itself after ${data.settings.autoLockMinutes} min idle.`,
    };
  }
  return { state: "ok", headline: `Spent ${money(a.totalSpent)} this month`, detail: `Income ${money(a.kpis.income)}. Set budgets in Money to track them here.` };
}

export function categoryList() {
  return CATEGORIES.map((c) => ({ ...c }));
}

export { CATEGORY_BY_ID };
