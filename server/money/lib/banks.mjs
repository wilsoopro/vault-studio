/**
 * lib/banks.mjs — the "Connect a bank" directory.
 *
 * How each one connects:
 *   file    export from the bank's internet banking (OFX, QIF or CSV) and import it here.
 *           No Australian bank except Up offers customers a personal API, so this is the
 *           route that works for every bank, and nothing ever asks for your bank password.
 *   up      Up Bank's official personal API with a Personal Access Token (read-only use).
 *   manual  an account you keep up to date by hand (super, property, a car, a loan).
 * Colours are only for the initials badge; no bank logos are bundled.
 */
const GENERIC_STEPS = (name) => [
  `Log in to ${name} internet banking in a web browser.`,
  "Open the account and look for Export, Download or Transaction history.",
  "Choose OFX if it is offered (most reliable), otherwise QIF or CSV, and the dates you want.",
  "Save the file, then choose it below. Use the same format each time for an account.",
];

const b = (id, name, short, color, fg, group, extra = {}) => ({ id, name, short, color, fg, group, method: "file", formats: ["OFX", "QIF", "CSV"], ...extra });

export const BANK_GROUPS = ["Big four", "Banks", "Digital banks", "Customer-owned banks", "Cards & payments", "Other"];

export const BANKS = [
  b("cba", "CommBank", "CBA", "#FFCC00", "#111111", "Big four", {
    aka: ["Commonwealth Bank", "NetBank"],
    formats: ["CSV", "OFX", "QIF"],
    steps: [
      "Log on to NetBank in a web browser.",
      "Choose the account, then select Export. Use Advanced search to pick the dates.",
      "Choose CSV (or OFX) and select Export transactions.",
      "Choose the downloaded file below. Each account is exported separately.",
    ],
  }),
  b("westpac", "Westpac", "WBC", "#DA1710", "#FFFFFF", "Big four"),
  b("nab", "NAB", "NAB", "#C8102E", "#FFFFFF", "Big four", { aka: ["National Australia Bank"] }),
  b("anz", "ANZ", "ANZ", "#007DBA", "#FFFFFF", "Big four"),
  b("macquarie", "Macquarie Bank", "MQ", "#1A1A1A", "#FFFFFF", "Banks"),
  b("ing", "ING", "ING", "#FF6200", "#FFFFFF", "Banks"),
  b("bankwest", "Bankwest", "BW", "#F0B323", "#111111", "Banks"),
  b("stgeorge", "St.George", "STG", "#E30613", "#FFFFFF", "Banks", { aka: ["St George"] }),
  b("bankofmelbourne", "Bank of Melbourne", "BoM", "#6C2C91", "#FFFFFF", "Banks"),
  b("banksa", "BankSA", "BSA", "#0060A9", "#FFFFFF", "Banks"),
  b("bendigo", "Bendigo Bank", "BEN", "#8A1538", "#FFFFFF", "Banks"),
  b("boq", "Bank of Queensland", "BOQ", "#2E2A87", "#FFFFFF", "Banks", { aka: ["BOQ"] }),
  b("suncorp", "Suncorp Bank", "SUN", "#007A5E", "#FFFFFF", "Banks"),
  b("me", "ME Bank", "ME", "#E4007C", "#FFFFFF", "Banks"),
  b("amp", "AMP Bank", "AMP", "#00355F", "#FFFFFF", "Banks"),
  b("hsbc", "HSBC Australia", "HSBC", "#DB0011", "#FFFFFF", "Banks"),
  b("citi", "Citi", "CITI", "#056DAE", "#FFFFFF", "Banks"),
  b("rabobank", "Rabobank", "RABO", "#FD6400", "#FFFFFF", "Banks"),
  b("greatsouthern", "Great Southern Bank", "GSB", "#00A3AD", "#FFFFFF", "Banks"),
  b("judo", "Judo Bank", "JDO", "#00205B", "#FFFFFF", "Banks"),
  b("up", "Up", "UP", "#FF7A64", "#1F1F2E", "Digital banks", {
    method: "up",
    formats: ["Live sync"],
    steps: [
      "Get your Personal Access Token from api.up.com.au (or in the Up app under Data sharing).",
      "Paste it below. It is kept encrypted with the rest of your Money data.",
      "Money then reads your Up accounts and transactions. Press Sync any time to refresh.",
    ],
  }),
  b("ubank", "ubank", "ub", "#6E3CBC", "#FFFFFF", "Digital banks", { aka: ["86 400"] }),
  b("newcastle", "Newcastle Permanent", "NPB", "#005EB8", "#FFFFFF", "Customer-owned banks"),
  b("greater", "Greater Bank", "GB", "#0072CE", "#FFFFFF", "Customer-owned banks"),
  b("heritage", "Heritage Bank", "HB", "#5A2D82", "#FFFFFF", "Customer-owned banks", { aka: ["People First Bank"] }),
  b("peopleschoice", "People's Choice", "PC", "#E5007E", "#FFFFFF", "Customer-owned banks", { aka: ["People First Bank"] }),
  b("beyond", "Beyond Bank", "BYD", "#E4002B", "#FFFFFF", "Customer-owned banks"),
  b("bankaustralia", "Bank Australia", "BA", "#00A19A", "#FFFFFF", "Customer-owned banks"),
  b("teachers", "Teachers Mutual Bank", "TMB", "#1D4F91", "#FFFFFF", "Customer-owned banks"),
  b("police", "Police Bank", "PB", "#002F6C", "#FFFFFF", "Customer-owned banks"),
  b("imb", "IMB Bank", "IMB", "#00843D", "#FFFFFF", "Customer-owned banks"),
  b("hume", "Hume Bank", "HUM", "#00A651", "#FFFFFF", "Customer-owned banks"),
  b("auswide", "Auswide Bank", "AUS", "#0055A5", "#FFFFFF", "Customer-owned banks"),
  b("mystate", "MyState Bank", "MSB", "#00263E", "#FFFFFF", "Customer-owned banks"),
  b("defence", "Defence Bank", "DB", "#4B5320", "#FFFFFF", "Customer-owned banks"),
  b("pnbank", "P&N Bank", "P&N", "#6D2077", "#FFFFFF", "Customer-owned banks", { aka: ["Police & Nurses"] }),
  b("racq", "RACQ Bank", "RACQ", "#003DA5", "#FFFFFF", "Customer-owned banks"),
  b("unity", "Unity Bank", "UNI", "#E87722", "#FFFFFF", "Customer-owned banks"),
  b("amb", "Australian Military Bank", "AMB", "#2B4D24", "#FFFFFF", "Customer-owned banks"),
  b("regional", "Regional Australia Bank", "RAB", "#00807F", "#FFFFFF", "Customer-owned banks"),
  b("communityfirst", "Community First Bank", "CFB", "#E31837", "#FFFFFF", "Customer-owned banks"),
  b("qudos", "Qudos Bank", "QB", "#00539F", "#FFFFFF", "Customer-owned banks"),
  b("gateway", "Gateway Bank", "GW", "#0F4C81", "#FFFFFF", "Customer-owned banks"),
  b("summerland", "Summerland Bank", "SUM", "#F7A800", "#111111", "Customer-owned banks"),
  b("bankfirst", "Bank First", "BF", "#003C71", "#FFFFFF", "Customer-owned banks"),
  b("cusa", "Credit Union SA", "CUSA", "#00205B", "#FFFFFF", "Customer-owned banks"),
  b("amex", "American Express", "AMEX", "#016FD0", "#FFFFFF", "Cards & payments", {
    aka: ["Amex"],
    steps: [
      "Log in to American Express online in a web browser.",
      "Open your statement or recent activity and choose Download.",
      "Choose OFX, QIF or CSV (CSV shows purchases as positive, so tick “Swap money in and out” if needed).",
      "Choose the file below.",
    ],
  }),
  b("paypal", "PayPal", "PP", "#003087", "#FFFFFF", "Cards & payments", {
    formats: ["CSV"],
    steps: ["Log in to PayPal in a web browser.", "Go to Activity, then Statements or Download activity, and choose CSV.", "Choose the file below."],
  }),
  b("wise", "Wise", "WISE", "#9FE870", "#163300", "Cards & payments", { formats: ["CSV"] }),
  b("revolut", "Revolut", "REV", "#191C1F", "#FFFFFF", "Cards & payments", { formats: ["CSV"] }),
  b("other", "Another bank or credit union", "+", "#64748B", "#FFFFFF", "Other", {
    steps: [
      "Log in to your bank's internet banking in a web browser.",
      "Open the account and look for Export, Download or Transaction history.",
      "Choose OFX if offered, otherwise QIF or CSV. Any layout of CSV works: if Money can't tell the columns apart, it asks you.",
      "Choose the file below.",
    ],
  }),
  b("manual", "Manual account", "$", "#334155", "#FFFFFF", "Other", {
    method: "manual",
    formats: ["Balance only"],
    aka: ["super", "superannuation", "property", "house", "car", "loan"],
    steps: ["For things with a value but no export: super, property, a car, a loan.", "Enter the balance. Update it whenever you like; it counts towards net worth."],
  }),
];

for (const bank of BANKS) if (!bank.steps) bank.steps = GENERIC_STEPS(bank.name);

export const BANK_BY_ID = new Map(BANKS.map((x) => [x.id, x]));

export function bankName(id) {
  return BANK_BY_ID.get(id)?.name ?? "Other";
}
