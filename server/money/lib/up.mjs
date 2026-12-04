/**
 * lib/up.mjs — read-only client for Up Bank's official personal API
 * (https://developer.up.com.au, "personal use only", beta).
 *
 * Only GET requests are made, only to https://api.up.com.au/api/v1, with the Personal Access
 * Token in the Authorization header. Pagination follows Up's own `links.next` URLs, and only
 * when they point back at the same API, so the token can never be sent anywhere else.
 */
import { UP_CATEGORY_MAP } from "./categories.mjs";
import { UserError } from "./util.mjs";

export const UP_BASE = "https://api.up.com.au/api/v1";
const TOKEN_RE = /^up:[A-Za-z]{2,20}:[A-Za-z0-9._~+/=-]{16,512}$/;
const MAX_PAGES = 400;

export function checkUpToken(token) {
  const t = String(token ?? "").trim();
  if (!TOKEN_RE.test(t)) throw new UserError(400, "up_token_format", "That doesn't look like an Up Personal Access Token (it starts with up:yak:).");
  return t;
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function upGet(token, url, fetchImpl) {
  if (!url.startsWith(`${UP_BASE}/`)) throw new Error("refusing a URL outside the Up API");
  for (let attempt = 0; attempt < 4; attempt++) {
    let res;
    try {
      res = await fetchImpl(url, { method: "GET", headers: { Authorization: `Bearer ${token}`, Accept: "application/json" }, redirect: "error", signal: AbortSignal.timeout(20_000) });
    } catch {
      throw new UserError(502, "up_unreachable", "Could not reach Up. Check your internet connection and try again.");
    }
    if (res.status === 429) {
      await sleep(1000 * 2 ** attempt);
      continue;
    }
    if (res.status === 401) throw new UserError(401, "up_token", "Up did not accept that token. Create a new Personal Access Token and connect again.");
    if (!res.ok) throw new UserError(502, "up_error", `Up returned an error (${res.status}). Try again later.`);
    try {
      return await res.json();
    } catch {
      throw new UserError(502, "up_error", "Up sent a reply Money could not read.");
    }
  }
  throw new UserError(503, "up_busy", "Up is limiting requests right now. Try again in a minute.");
}

async function getAll(token, firstUrl, fetchImpl) {
  const out = [];
  let url = firstUrl;
  for (let page = 0; url && page < MAX_PAGES; page++) {
    const body = await upGet(token, url, fetchImpl);
    if (Array.isArray(body?.data)) out.push(...body.data);
    const next = body?.links?.next;
    url = typeof next === "string" && next.startsWith(`${UP_BASE}/`) ? next : null;
  }
  return out;
}

export async function upPing(token, fetchImpl = fetch) {
  const body = await upGet(token, `${UP_BASE}/util/ping`, fetchImpl);
  return { ok: Boolean(body?.meta?.id) };
}

const ACCOUNT_TYPE = { TRANSACTIONAL: "transaction", SAVER: "savings", HOME_LOAN: "loan" };

export function mapUpAccount(a) {
  const attr = a?.attributes ?? {};
  return {
    upId: String(a?.id ?? ""),
    name: `${String(attr.displayName ?? "Up account").slice(0, 50)}${attr.ownershipType === "JOINT" ? " (2Up)" : ""}`,
    type: ACCOUNT_TYPE[attr.accountType] ?? "transaction",
    balanceCents: Number.isInteger(attr.balance?.valueInBaseUnits) ? attr.balance.valueInBaseUnits : 0,
  };
}

export function mapUpTransaction(t) {
  const attr = t?.attributes ?? {};
  const rel = t?.relationships ?? {};
  const when = String(attr.settledAt ?? attr.createdAt ?? "");
  const date = /^\d{4}-\d{2}-\d{2}/.test(when) ? when.slice(0, 10) : null;
  const amountCents = attr.amount?.valueInBaseUnits;
  if (!date || !Number.isInteger(amountCents)) return null;
  const message = attr.message ? ` · ${attr.message}` : "";
  const catId = rel.category?.data?.id;
  let bankCategory = catId ? UP_CATEGORY_MAP[catId] : undefined;
  if (rel.transferAccount?.data?.id) bankCategory = /round ?up/i.test(attr.description ?? "") ? "savings" : "transfers";
  return {
    extId: `up:${t.id}`,
    upAccountId: String(rel.account?.data?.id ?? ""),
    date,
    amountCents,
    description: `${attr.description ?? attr.rawText ?? "Up transaction"}${message}`.slice(0, 300),
    pending: attr.status === "HELD",
    bankCategory,
  };
}

/** Every account, and transactions since `since` (ISO date-time) or all of them. */
export async function upFetch(token, { since, fetchImpl = fetch } = {}) {
  const accounts = (await getAll(token, `${UP_BASE}/accounts?page%5Bsize%5D=100`, fetchImpl)).map(mapUpAccount).filter((a) => a.upId);
  let txUrl = `${UP_BASE}/transactions?page%5Bsize%5D=100`;
  if (since) txUrl += `&filter%5Bsince%5D=${encodeURIComponent(since)}`;
  const transactions = (await getAll(token, txUrl, fetchImpl)).map(mapUpTransaction).filter(Boolean);
  return { accounts, transactions };
}
