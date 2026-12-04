/**
 * lib/categories.mjs â€” spending categories, the built-in Australian merchant rules,
 * merchant-name clean-up and the categoriser.
 *
 * A rule is { pattern, category, sign? }: the pattern must appear in the description as
 * whole words (so "RENT" never matches "CURRENT"). `sign` limits it to money "in" or "out".
 * Your own rules (data.rules) are checked before the built-in ones; the first match wins,
 * and within the built-in list more specific patterns come first (UBER EATS before UBER).
 */
import { titleCase } from "./util.mjs";

/** kind: expense (counts as spending), income, or transfer (left out of both). */
export const CATEGORIES = [
  { id: "groceries", name: "Groceries", group: "Food", kind: "expense", color: "#22c55e" },
  { id: "eating-out", name: "Eating out & takeaway", group: "Food", kind: "expense", color: "#f97316" },
  { id: "alcohol", name: "Alcohol", group: "Food", kind: "expense", color: "#c084fc" },
  { id: "rent-mortgage", name: "Rent & mortgage", group: "Home", kind: "expense", color: "#0ea5e9" },
  { id: "utilities", name: "Utilities", group: "Home", kind: "expense", color: "#eab308" },
  { id: "internet-phone", name: "Internet & phone", group: "Home", kind: "expense", color: "#06b6d4" },
  { id: "home", name: "Home & garden", group: "Home", kind: "expense", color: "#84cc16" },
  { id: "insurance", name: "Insurance", group: "Home", kind: "expense", color: "#64748b" },
  { id: "fuel", name: "Fuel", group: "Transport", kind: "expense", color: "#ef4444" },
  { id: "public-transport", name: "Public transport", group: "Transport", kind: "expense", color: "#3b82f6" },
  { id: "rideshare", name: "Taxis & rideshare", group: "Transport", kind: "expense", color: "#6366f1" },
  { id: "parking-tolls", name: "Parking & tolls", group: "Transport", kind: "expense", color: "#a78bfa" },
  { id: "car", name: "Car costs", group: "Transport", kind: "expense", color: "#f43f5e" },
  { id: "medical", name: "Health & pharmacy", group: "Health", kind: "expense", color: "#14b8a6" },
  { id: "health-insurance", name: "Health insurance", group: "Health", kind: "expense", color: "#0d9488" },
  { id: "fitness", name: "Fitness", group: "Health", kind: "expense", color: "#10b981" },
  { id: "shopping", name: "Shopping", group: "Lifestyle", kind: "expense", color: "#ec4899" },
  { id: "personal-care", name: "Personal care", group: "Lifestyle", kind: "expense", color: "#d946ef" },
  { id: "entertainment", name: "Entertainment", group: "Lifestyle", kind: "expense", color: "#f59e0b" },
  { id: "subscriptions", name: "Subscriptions", group: "Lifestyle", kind: "expense", color: "#8b5cf6" },
  { id: "travel", name: "Travel", group: "Lifestyle", kind: "expense", color: "#0284c7" },
  { id: "gambling", name: "Gambling & lotto", group: "Lifestyle", kind: "expense", color: "#b91c1c" },
  { id: "education", name: "Education & childcare", group: "Family", kind: "expense", color: "#7c3aed" },
  { id: "pets", name: "Pets", group: "Family", kind: "expense", color: "#ca8a04" },
  { id: "gifts", name: "Gifts & donations", group: "Family", kind: "expense", color: "#db2777" },
  { id: "fees", name: "Fees & interest", group: "Financial", kind: "expense", color: "#dc2626" },
  { id: "cash", name: "Cash withdrawals", group: "Financial", kind: "expense", color: "#78716c" },
  { id: "government", name: "Tax & government", group: "Financial", kind: "expense", color: "#475569" },
  { id: "other", name: "Other spending", group: "Other", kind: "expense", color: "#94a3b8" },
  { id: "salary", name: "Salary & wages", group: "Income", kind: "income", color: "#16a34a" },
  { id: "interest", name: "Interest earned", group: "Income", kind: "income", color: "#059669" },
  { id: "refunds", name: "Refunds", group: "Income", kind: "income", color: "#65a30d" },
  { id: "benefits", name: "Government payments", group: "Income", kind: "income", color: "#0891b2" },
  { id: "other-income", name: "Other income", group: "Income", kind: "income", color: "#4ade80" },
  { id: "transfers", name: "Transfers", group: "Transfers", kind: "transfer", color: "#9ca3af" },
  { id: "card-payments", name: "Credit card payments", group: "Transfers", kind: "transfer", color: "#a3a3a3" },
  { id: "savings", name: "Savings & investments", group: "Transfers", kind: "transfer", color: "#7dd3fc" },
];

export const CATEGORY_BY_ID = new Map(CATEGORIES.map((c) => [c.id, c]));

export function categoryKind(id) {
  return CATEGORY_BY_ID.get(id)?.kind ?? "expense";
}

const r = (category, sign, ...patterns) => patterns.map((pattern) => ({ pattern, category, ...(sign ? { sign } : {}) }));

/** Built-in rules, most specific first. Australian merchants, including WA ones. */
export const DEFAULT_RULES = [
  // Transfers and card payments first: they must never count as spending or income.
  ...r("card-payments", null, "CREDIT CARD PAYMENT", "CARD PAYMENT", "PAYMENT RECEIVED THANK YOU", "PAYMENT THANK YOU", "PAYMENT - THANK YOU", "AMEX PAYMENT", "AMERICAN EXPRESS PAYMENT", "MASTERCARD PAYMENT", "VISA PAYMENT", "BPAY PAYMENT RECEIVED", "COLES MASTERCARD", "COLES CREDIT CARD", "WOOLWORTHS MASTERCARD", "WOOLWORTHS CREDIT CARD", "QANTAS MONEY", "VIRGIN MONEY"),
  ...r("savings", null, "COMMSEC", "SELFWEALTH", "PEARLER", "STAKE", "SUPERHERO", "SPACESHIP", "RAIZ", "VANGUARD", "AUSSIE SUPER", "AUSTRALIANSUPER", "HOSTPLUS", "REST SUPER", "UNISUPER", "BETASHARES", "QUICK SAVE", "ROUND UP", "ROUND-UP", "SAVER"),
  // Own-account transfer phrases that are specific enough to win over merchant words.
  ...r("transfers", null, "COVER FROM", "COVER TO", "INTERNAL TRANSFER"),
  // Income
  ...r("salary", "in", "SALARY", "PAYROLL", "WAGES", "WAGE", "NET PAY", "PAY SLIP"),
  ...r("interest", "in", "CREDIT INTEREST", "BONUS INTEREST", "INTEREST PAID", "INTEREST EARNED", "INTEREST CREDIT", "INTEREST"),
  ...r("benefits", "in", "CENTRELINK", "SERVICES AUSTRALIA", "FAMILY TAX BENEFIT", "CHILD CARE SUBSIDY", "DVA"),
  ...r("refunds", "in", "REFUND", "REVERSAL", "CASHBACK", "CASH BACK", "CHARGEBACK", "MEDICARE BENEFIT", "MEDICARE", "ATO", "AUSTRALIAN TAXATION"),
  // Fees and cash
  ...r("fees", "out", "INTEREST CHARGED", "DEBIT INTEREST", "INTEREST ON PURCHASES", "INTEREST ON CASH", "INTEREST"),
  ...r("fees", null, "ACCOUNT FEE", "MONTHLY FEE", "ANNUAL FEE", "LATE PAYMENT FEE", "LATE FEE", "OVERDRAWN FEE", "DISHONOUR FEE", "INTERNATIONAL TRANSACTION FEE", "INTL TRANSACTION FEE", "FOREIGN TRANSACTION FEE", "FOREIGN CURRENCY CONVERSION FEE", "CASH ADVANCE FEE", "ATM FEE"),
  ...r("cash", null, "ATM", "CASH OUT", "CASH WITHDRAWAL", "WITHDRAWAL ATM", "CARDLESS CASH"),
  // Specific before general (COLES EXPRESS before COLES, UBER EATS before UBER, ...)
  ...r("fuel", null, "COLES EXPRESS", "REDDY EXPRESS", "WOOLWORTHS PETROL", "WOOLWORTHS FUEL", "EG FUEL", "EG AUSTRALIA", "AMPOL", "CALTEX", "BP", "SHELL", "7-ELEVEN", "7 ELEVEN", "PUMA ENERGY", "UNITED PETROLEUM", "LIBERTY OIL", "METRO PETROLEUM", "VIVA ENERGY", "GULL", "OTR", "MOBIL", "FUEL"),
  ...r("insurance", null, "WOOLWORTHS INSURANCE", "COLES INSURANCE", "AAMI", "ALLIANZ", "NRMA", "BUDGET DIRECT", "YOUI", "GIO", "QBE", "SUNCORP INSURANCE", "RACV", "RACQ", "RAA", "RAC INSURANCE", "TAL", "AIA", "ZURICH", "MLC LIFE", "INSURANCE"),
  ...r("eating-out", null, "UBER EATS", "UBER *EATS", "UBEREATS", "MENULOG", "DOORDASH", "DELIVEROO", "MCDONALDS", "MCDONALD'S", "MCDONALD", "KFC", "HUNGRY JACKS", "HUNGRY JACK'S", "SUBWAY", "DOMINOS", "DOMINO'S", "PIZZA HUT", "RED ROOSTER", "CHICKEN TREAT", "GUZMAN Y GOMEZ", "GYG", "ZAMBRERO", "NANDOS", "NANDO'S", "OPORTO", "GRILL'D", "GRILLD", "SUSHI", "STARBUCKS", "GLORIA JEANS", "MUFFIN BREAK", "BOOST JUICE", "BETTY'S BURGERS", "HOGS BREATH", "SCHNITZ", "CAFE", "COFFEE", "ESPRESSO", "BAKERY", "RESTAURANT", "BISTRO", "BURGER", "PIZZA", "KEBAB", "THAI", "TAVERN"),
  ...r("groceries", null, "WOOLWORTHS", "WOOLIES", "COLES", "ALDI", "IGA", "FOODWORKS", "HARRIS FARM", "SPUDSHED", "FOODLAND", "DRAKES", "COSTCO", "FRESH PROVISIONS", "BAKERS DELIGHT", "HELLOFRESH", "MARLEY SPOON", "SUPERMARKET", "BUTCHER", "FRUIT", "GROCER"),
  ...r("alcohol", null, "DAN MURPHY", "DAN MURPHYS", "DAN MURPHY'S", "BWS", "LIQUORLAND", "LIQUOR BARONS", "FIRST CHOICE LIQUOR", "VINTAGE CELLARS", "CELLARBRATIONS", "BOTTLEMART", "THIRSTY CAMEL", "LIQUOR"),
  ...r("public-transport", null, "TRANSPERTH", "SMARTRIDER", "OPAL", "MYKI", "TRANSLINK", "GO CARD", "ADELAIDE METRO", "TRANSPORT FOR NSW", "TFNSW", "TRANSPORT CANBERRA", "METRO TASMANIA", "PTV"),
  ...r("rideshare", null, "UBER TRIP", "UBER", "DIDI", "OLA", "SWAN TAXIS", "13CABS", "13 CABS", "SILVER TOP", "INGOGO", "SHEBAH", "TAXI"),
  ...r("parking-tolls", null, "WILSON PARKING", "SECURE PARKING", "CARE PARK", "EASYPARK", "EASY PARK", "CELLOPARK", "LINKT", "E-TOLL", "ETOLL", "CITYLINK", "EASTLINK", "PARKING", "TOLL"),
  ...r("car", null, "DEPARTMENT OF TRANSPORT", "DEPT OF TRANSPORT", "VICROADS", "SERVICE NSW", "TMR", "REPCO", "SUPERCHEAP AUTO", "AUTOBARN", "BOB JANE", "BEAUREPAIRES", "ULTRA TUNE", "MIDAS", "MYCAR", "CAR WASH", "RAC", "REGO", "MECHANIC", "TYRES"),
  ...r("utilities", null, "SYNERGY", "ALINTA", "ORIGIN ENERGY", "ORIGIN", "AGL", "ENERGYAUSTRALIA", "ENERGY AUSTRALIA", "RED ENERGY", "MOMENTUM ENERGY", "SIMPLY ENERGY", "POWERSHOP", "AMBER ELECTRIC", "GLOBIRD", "LUMO", "HORIZON POWER", "KLEENHEAT", "ATCO GAS", "WATER CORP", "WATER CORPORATION", "SYDNEY WATER", "YARRA VALLEY WATER", "SA WATER", "URBAN UTILITIES", "ENERGY", "ELECTRICITY", "WATER"),
  ...r("internet-phone", null, "TELSTRA", "OPTUS", "VODAFONE", "TPG", "IINET", "AUSSIE BROADBAND", "AUSSIE BB", "DODO", "BELONG", "BOOST MOBILE", "AMAYSIM", "LYCAMOBILE", "SUPERLOOP", "EXETEL", "SPINTEL", "LEAPTEL", "FELIX MOBILE", "NBN"),
  ...r("subscriptions", null, "NETFLIX", "SPOTIFY", "DISNEY PLUS", "DISNEY+", "DISNEYPLUS", "STAN.COM.AU", "STAN", "BINGE", "KAYO", "FOXTEL", "PARAMOUNT", "YOUTUBE PREMIUM", "YOUTUBE", "APPLE.COM/BILL", "APPLE.COM", "ITUNES", "GOOGLE PLAY", "GOOGLE ONE", "MICROSOFT", "XBOX", "PLAYSTATION", "NINTENDO", "AUDIBLE", "KINDLE", "AMAZON PRIME", "PRIME VIDEO", "ADOBE", "DROPBOX", "CHATGPT", "OPENAI", "CLAUDE.AI", "ANTHROPIC", "PATREON", "CANVA", "CRUNCHYROLL", "DUOLINGO", "SUBSCRIPTION"),
  ...r("health-insurance", null, "MEDIBANK", "BUPA", "HCF", "HBF", "NIB", "AHM", "AUSTRALIAN UNITY", "GMHBA", "TEACHERS HEALTH", "DEFENCE HEALTH", "WESTFUND", "CBHS", "PEOPLECARE"),
  ...r("medical", null, "CHEMIST WAREHOUSE", "PRICELINE", "TERRY WHITE", "TERRYWHITE", "AMCAL", "PHARMACY", "CHEMIST", "MEDICAL", "DENTAL", "DENTIST", "PATHOLOGY", "CLINIC", "HOSPITAL", "PHYSIO", "PHYSIOTHERAPY", "OPTOMETRIST", "SPECSAVERS", "OPSM", "HOTDOC", "DOCTOR"),
  ...r("fitness", null, "ANYTIME FITNESS", "JETTS", "SNAP FITNESS", "F45", "FITNESS FIRST", "GOODLIFE", "PLUS FITNESS", "REVO FITNESS", "CRUNCH FITNESS", "ORANGETHEORY", "CLASSPASS", "STRAVA", "GYM", "YOGA", "PILATES", "FITNESS"),
  ...r("home", null, "BUNNINGS", "IKEA", "MITRE 10", "HOME HARDWARE", "TOTAL TOOLS", "FANTASTIC FURNITURE", "AMART", "SNOOZE", "PILLOW TALK", "SPOTLIGHT", "ADAIRS", "BED BATH", "TEMPLE & WEBSTER", "NURSERY", "HARDWARE"),
  ...r("pets", null, "PETBARN", "PETSTOCK", "PET CIRCLE", "MY PET WAREHOUSE", "GREENCROSS", "VETERINARY", "VET", "PET"),
  ...r("personal-care", null, "MECCA", "SEPHORA", "LASER CLINICS", "JUST CUTS", "HAIRHOUSE", "ADORE BEAUTY", "LUSH", "BARBER", "HAIR", "SALON", "NAILS", "BEAUTY"),
  ...r("gambling", null, "LOTTERYWEST", "THE LOTT", "LOTTERIES", "LOTTO", "TAB", "TABTOUCH", "SPORTSBET", "LADBROKES", "BET365", "POINTSBET", "NEDS", "UNIBET", "CASINO"),
  ...r("entertainment", null, "HOYTS", "EVENT CINEMAS", "VILLAGE CINEMAS", "READING CINEMAS", "PALACE CINEMAS", "LUNA PALACE", "TICKETEK", "TICKETMASTER", "MOSHTIX", "OZTIX", "EVENTBRITE", "TIMEZONE", "INTENCITY", "BOWLING", "STEAM", "STEAMPOWERED", "EPIC GAMES", "CINEMA", "THEATRE"),
  ...r("travel", null, "QANTAS", "VIRGIN AUSTRALIA", "VIRGIN AUST", "JETSTAR", "REX AIRLINES", "AIR NEW ZEALAND", "SINGAPORE AIRLINES", "EMIRATES", "AIRASIA", "SCOOT", "AIRBNB", "BOOKING.COM", "EXPEDIA", "HOTELS.COM", "WOTIF", "AGODA", "WEBJET", "FLIGHT CENTRE", "TRIP.COM", "HERTZ", "AVIS", "BUDGET RENT", "EUROPCAR", "THRIFTY", "SIXT", "MOTEL", "RESORT"),
  ...r("education", null, "CHILDCARE", "CHILD CARE", "EARLY LEARNING", "GOODSTART", "KINDY", "SCHOOL", "UNIVERSITY", "TAFE", "UDEMY", "COURSERA", "TUITION"),
  ...r("gifts", null, "RED CROSS", "SALVATION ARMY", "SALVOS", "WORLD VISION", "UNICEF", "RSPCA", "GOFUNDME", "OXFAM", "CANCER COUNCIL", "SMITH FAMILY", "DONATION", "CHARITY"),
  ...r("government", null, "AUSTRALIAN TAXATION OFFICE", "ATO", "COUNCIL RATES", "CITY OF", "SHIRE OF", "REVENUE NSW", "FINES ENFORCEMENT", "INFRINGEMENT", "STATE REVENUE", "FINES"),
  ...r("rent-mortgage", null, "HOME LOAN", "LOAN REPAYMENT", "MORTGAGE", "REAL ESTATE", "PROPERTY MANAGEMENT", "RAY WHITE", "LJ HOOKER", "HARCOURTS", "MCGRATH", "BELLE PROPERTY", "BARRY PLANT", "FIRST NATIONAL", "STRATA", "BODY CORPORATE", "RENT"),
  ...r("shopping", null, "KMART", "TARGET", "BIG W", "MYER", "DAVID JONES", "JB HI-FI", "JB HI FI", "JBHIFI", "HARVEY NORMAN", "THE GOOD GUYS", "OFFICEWORKS", "AMAZON", "AMZN", "EBAY", "CATCH.COM", "THE ICONIC", "ASOS", "SHEIN", "TEMU", "UNIQLO", "COTTON ON", "H&M", "ZARA", "REBEL", "BCF", "ANACONDA", "BEST & LESS", "LOWES", "RIVERS", "UNIVERSAL STORE", "PETER ALEXANDER", "COUNTRY ROAD", "TK MAXX", "DUSK", "TYPO", "SMIGGLE", "AFTERPAY", "ZIP PAY", "PAYPAL"),
  // Last: generic words that only decide when nothing more specific matched, so
  // "Transfer to Ray White" stays rent and "Transfer to J Smith" is a transfer.
  ...r("transfers", null, "TRANSFER TO", "TRANSFER FROM", "FAST TRANSFER", "INTERNET TRANSFER", "NETBANK TRANSFER", "ONLINE TRANSFER", "FUNDS TRANSFER", "TFR", "XFER", "TRANSFER"),
  ...r("fees", null, "FEE", "FEES", "CHARGE"),
];

/** Up Bank's own category ids mapped onto these categories. */
export const UP_CATEGORY_MAP = {
  groceries: "groceries",
  "restaurants-and-cafes": "eating-out",
  takeaway: "eating-out",
  "pubs-and-bars": "alcohol",
  booze: "alcohol",
  "lottery-and-gambling": "gambling",
  "events-and-gigs": "entertainment",
  hobbies: "entertainment",
  "games-and-software": "entertainment",
  "apps-games-and-software": "entertainment",
  "tv-and-music": "subscriptions",
  "news-magazines-and-books": "subscriptions",
  "holidays-and-travel": "travel",
  "rent-and-mortgage": "rent-mortgage",
  utilities: "utilities",
  internet: "internet-phone",
  "mobile-phone": "internet-phone",
  "home-insurance-and-rates": "insurance",
  "home-maintenance-and-improvements": "home",
  "homeware-and-appliances": "home",
  pets: "pets",
  "clothing-and-accessories": "shopping",
  technology: "shopping",
  "education-and-student-loans": "education",
  "fitness-and-wellbeing": "fitness",
  "gifts-and-charity": "gifts",
  "hair-and-beauty": "personal-care",
  "health-and-medical": "medical",
  investments: "savings",
  "car-insurance-and-maintenance": "car",
  "car-repayments": "car",
  fuel: "fuel",
  parking: "parking-tolls",
  "toll-roads": "parking-tolls",
  "public-transport": "public-transport",
  "taxis-and-share-cars": "rideshare",
};

const tokenise = (s) => s.split(/[^A-Z0-9]+/).filter(Boolean);
const escapeRe = (s) => s.replace(/[.*+?^${}()|[\]\\/]/g, "\\$&");

/**
 * A compiled rule list: every rule gets a whole-word regex and is indexed by its first word,
 * so categorising a description only tests the few rules whose first word it contains.
 */
export function compileRules(rules) {
  const byToken = new Map();
  rules.forEach((rule, index) => {
    const pattern = String(rule.pattern ?? "").toUpperCase().trim();
    const first = tokenise(pattern)[0];
    if (!first || !CATEGORY_BY_ID.has(rule.category)) return;
    const re = new RegExp(`(?:^|[^A-Z0-9])${escapeRe(pattern)}(?=$|[^A-Z0-9])`);
    const entry = { index, pattern, category: rule.category, sign: rule.sign, re };
    if (!byToken.has(first)) byToken.set(first, []);
    byToken.get(first).push(entry);
  });
  return byToken;
}

/** The first matching rule for a description and amount, or undefined. */
export function matchRule(compiled, description, amountCents) {
  const text = ` ${String(description).toUpperCase().replace(/\s+/g, " ")} `;
  let best;
  for (const token of new Set(tokenise(text))) {
    const list = compiled.get(token);
    if (!list) continue;
    for (const rule of list) {
      if (best && rule.index >= best.index) continue;
      if (rule.sign === "in" && amountCents < 0) continue;
      if (rule.sign === "out" && amountCents > 0) continue;
      if (rule.re.test(text)) best = rule;
    }
  }
  return best;
}

const DEFAULT_COMPILED = compileRules(DEFAULT_RULES);

/** True when a built-in rule says this description is a shop or bill (somewhere money goes out). */
export function looksLikeSpending(description) {
  const hit = matchRule(DEFAULT_COMPILED, description, -1);
  return Boolean(hit) && categoryKind(hit.category) === "expense" && hit.category !== "fees" && hit.category !== "other";
}

/** A bank's own category text (a CSV "Category" column) mapped onto these categories, or undefined. */
const BANK_HINTS = [
  [/grocer|supermarket/i, "groceries"],
  [/dining|restaurant|takeaway|take away|cafe|fast food|food (&|and) drink/i, "eating-out"],
  [/alcohol|liquor|bars?\b|pubs?\b/i, "alcohol"],
  [/fuel|petrol/i, "fuel"],
  [/public transport|transit/i, "public-transport"],
  [/taxi|rideshare|ride share/i, "rideshare"],
  [/parking|toll/i, "parking-tolls"],
  [/car|vehicle|automotive/i, "car"],
  [/utilit|electric|gas\b|water/i, "utilities"],
  [/internet|phone|mobile|telco/i, "internet-phone"],
  [/health insurance/i, "health-insurance"],
  [/insurance/i, "insurance"],
  [/health|medical|pharmac/i, "medical"],
  [/fitness|gym|sport/i, "fitness"],
  [/subscription|streaming/i, "subscriptions"],
  [/entertainment|leisure|recreation/i, "entertainment"],
  [/travel|holiday|accommodation|airline/i, "travel"],
  [/gambling|lotter/i, "gambling"],
  [/education|childcare|school/i, "education"],
  [/pet/i, "pets"],
  [/gift|charit|donation/i, "gifts"],
  [/fee|interest charged|bank charges/i, "fees"],
  [/cash/i, "cash"],
  [/tax|government/i, "government"],
  [/rent|mortgage|home loan|housing/i, "rent-mortgage"],
  [/home|garden|household|hardware/i, "home"],
  [/beauty|personal care|hair/i, "personal-care"],
  [/shopping|retail|clothing|electronics|department/i, "shopping"],
  [/salary|wage|payroll|income/i, "salary"],
  [/transfer/i, "transfers"],
  [/invest|saving/i, "savings"],
];

export function bankHintCategory(text) {
  const s = String(text ?? "").trim();
  if (!s || /^(other|uncategori[sz]ed|general|misc)/i.test(s)) return undefined;
  for (const [re, id] of BANK_HINTS) if (re.test(s)) return id;
  return undefined;
}

function fitsSign(category, amountCents) {
  const kind = categoryKind(category);
  if (kind === "income") return amountCents > 0;
  return true;
}

/**
 * Category for a transaction, first match wins: your own rules, then a trusted bank category
 * (Up's own categories), then the built-in merchant rules, then a bank's CSV category text,
 * then "Other". A refund from a shop stays in that shop's category and lowers its spending.
 */
export function categorise(description, amountCents, { userCompiled, bankCategory, bankHint } = {}) {
  const own = userCompiled ? matchRule(userCompiled, description, amountCents) : undefined;
  if (own) return { category: own.category, source: "rule" };
  if (bankCategory && CATEGORY_BY_ID.has(bankCategory) && fitsSign(bankCategory, amountCents)) return { category: bankCategory, source: "bank" };
  const builtIn = matchRule(DEFAULT_COMPILED, description, amountCents);
  if (builtIn && fitsSign(builtIn.category, amountCents)) return { category: builtIn.category, source: "auto" };
  const hint = bankHintCategory(bankHint);
  if (hint && fitsSign(hint, amountCents)) return { category: hint, source: "bank" };
  return { category: amountCents > 0 ? "other-income" : "other", source: "auto" };
}

const STATES = new Set(["WA", "NSW", "VIC", "QLD", "SA", "NT", "ACT", "TAS"]);
const NOISE_PHRASES = [
  /\bVALUE DATE:?\s*\d{1,2}\/\d{1,2}\/\d{2,4}/g,
  /\bCARD\s+(?:XX|X|\*+|NO\.?\s*)?\d{3,}\b/g,
  /\b(?:XX+|\*{2,})\d{2,}\b/g,
  /\b(?:VISA|MASTERCARD|EFTPOS|DEBIT CARD|CREDIT CARD)\s+(?:DEBIT\s+)?(?:PURCHASE|PURCH|AUTHORISATION|AUTHORIZATION)\b/g,
  /\b(?:PURCHASE AUTHORISATION|POS AUTHORISATION|POS PURCHASE|EFTPOS PURCHASE|EFTPOS|TAP AND PAY|APPLE PAY|GOOGLE PAY|CONTACTLESS|PENDING)\b/g,
  /\b(?:DIRECT DEBIT|DIRECT CREDIT|DEPOSIT|PURCHASE|PAYMENT TO|PAYMENT FROM)\b/g,
  /\bAUS?\b(?=\s*$)/g,
  /\bAUSTRALIA\b(?=\s*$)/g,
];
const PREFIXES = /^(?:SQ|SP|ZLR|PP|TST|SMP|SUMUP|LS|IZ|GOOGLE|PAYPAL|ZIP|DD|POS|AUTH)\s*\*\s*/;

/** A stable merchant key from a raw description: "WOOLWORTHS 4321 PERTH WA AUS Card xx1234" -> "WOOLWORTHS". */
export function merchantKey(description) {
  let s = ` ${String(description ?? "").toUpperCase()} `;
  for (const re of NOISE_PHRASES) s = s.replace(re, " ");
  s = s.replace(/\s+/g, " ").trim().replace(PREFIXES, "");
  let words = s
    .split(" ")
    .map((w) => w.replace(/^[^A-Z0-9&']+|[^A-Z0-9&'+]+$/g, ""))
    .filter((w) => w && !/\d{4,}/.test(w) && !/^\d{1,3}$/.test(w) && !/^#\d+/.test(w) && !/^\d{1,2}\/\d{1,2}(\/\d{2,4})?$/.test(w));
  // "... COTTESLOE WA" -> drop the state and, when there is a name left, the suburb before it.
  const stateAt = words.findIndex((w, i) => i > 0 && STATES.has(w));
  if (stateAt > 0) words = words.slice(0, stateAt > 1 ? stateAt - 1 : stateAt);
  const joined = words.join(" ");
  const known = matchRule(DEFAULT_COMPILED, joined, -1);
  // "KMART AUSTRALIA SALARY" is pay, not the shop: never fold income or transfers into a shop name.
  const asIncome = matchRule(DEFAULT_COMPILED, joined, 1);
  const incomeLike = asIncome && categoryKind(asIncome.category) !== "expense";
  if (!incomeLike && known && known.category !== "transfers" && known.category !== "fees" && known.pattern.length >= 3 && joined.startsWith(known.pattern)) {
    return known.pattern;
  }
  return words.slice(0, 4).join(" ") || String(description ?? "").toUpperCase().trim().slice(0, 40) || "UNKNOWN";
}

export function merchantLabel(key) {
  return titleCase(key);
}
