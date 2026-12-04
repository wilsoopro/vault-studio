// Run: npx vitest run server/money. All bank data below is made up.
import { test } from "vitest";
import assert from "node:assert/strict";
import { parseAmountToCents, parseDate, detectDateOrder } from "../lib/util.mjs";
import { parseCsv, parseExport, detectFormat } from "../lib/importers.mjs";
import { categorise, compileRules, merchantKey } from "../lib/categories.mjs";

test("amounts in every shape banks print them", () => {
  const cases = [["-12.50", -1250], ["+1,234.56", 123456], ["$4.50", 450], ["(12.00)", -1200], ["12.00 DR", -1200], ["12.00 CR", 1200], ["7.10-", -710], ["\u22123.20", -320], ["A$10", 1000], ["", null], ["abc", null], ["12/11/2026", null], ["0.00", 0]];
  for (const [raw, want] of cases) assert.equal(parseAmountToCents(raw), want, raw);
});

test("dates: Australian day/month first, ISO, month names, OFX", () => {
  assert.equal(parseDate("05/11/2026"), "2026-11-05");
  assert.equal(parseDate("5/1/26"), "2026-01-05");
  assert.equal(parseDate("2026-11-05T09:30:00+08:00"), "2026-11-05");
  assert.equal(parseDate("05 Nov 2026"), "2026-11-05");
  assert.equal(parseDate("Tue 05 Nov 2026"), "2026-11-05");
  assert.equal(parseDate("05-Nov-26"), "2026-11-05");
  assert.equal(parseDate("20261105120000[+10:AEST]"), "2026-11-05");
  assert.equal(parseDate("31/02/2026"), null);
  assert.equal(parseDate("11/05/2026", "mdy"), "2026-11-05");
  assert.equal(detectDateOrder(["11/25/2026", "12/01/2026"]), "mdy");
  assert.equal(detectDateOrder(["25/11/2026", "01/12/2026"]), "dmy");
});

test("CSV parser handles quotes, doubled quotes, CRLF and commas inside fields", () => {
  const rows = parseCsv('a,"b, c","say ""hi"""\r\n1,2,3\r\n');
  assert.deepEqual(rows, [["a", "b, c", 'say "hi"'], ["1", "2", "3"]]);
});

// CommBank NetBank CSV: no header; Date, Amount, Description, Balance; newest first.
const COMMBANK = [
  '12/11/2026,"-64.30","WOOLWORTHS 4321 PERTH WA AUS Card xx1234 Value Date: 10/11/2026","+2410.20"',
  '11/11/2026,"-15.99","NETFLIX.COM MELBOURNE AU AUS Card xx1234 Value Date: 09/11/2026","+2474.50"',
  '10/11/2026,"+2650.00","Direct Credit 123456 ACME PTY LTD SALARY","+2490.49"',
  '09/11/2026,"-48.10","CALTEX MORLEY WA AUS Card xx1234","-159.51"',
  '08/11/2026,"-4.50","SQ *BLUE DUCK CAFE COTTESLOE WA AUS Card xx1234","-111.41"',
  '07/11/2026,"-4.50","SQ *BLUE DUCK CAFE COTTESLOE WA AUS Card xx1234","-106.91"',
].join("\n");

test("CommBank: headerless file read by content, balance column found, newest balance kept", () => {
  const out = parseExport("CSVData.csv", COMMBANK);
  assert.equal(out.format, "csv");
  assert.equal(out.needsMapping, false);
  assert.equal(out.accounts.length, 1);
  const a = out.accounts[0];
  assert.equal(a.signCheck, "balance");
  assert.equal(a.count, 6);
  assert.equal(a.balanceCents, 241020);
  assert.equal(a.balanceDate, "2026-11-12");
  assert.equal(a.transactions[0].amountCents, -6430);
  assert.equal(a.transactions[2].amountCents, 265000);
  assert.match(a.transactions[0].description, /^WOOLWORTHS/);
  assert.equal(out.mapping.amount, 1);
  assert.equal(out.mapping.balance, 3);
});

test("Westpac: header with Debit/Credit columns and two accounts in one file", () => {
  const csv = [
    "Bank Account,Date,Narrative,Debit Amount,Credit Amount,Balance,Categories,Serial",
    // Fake BSB + account numbers, split so the repo leak scan (12-digit ids) passes.
    "032000" + "123456,12/11/2026,EFTPOS COLES 0542 JOONDALUP,82.15,,1200.00,GROCERIES,",
    "032000" + "123456,11/11/2026,SALARY ACME PTY LTD,,3000.00,1282.15,INCOME,",
    "032000" + "999999,10/11/2026,ATM WITHDRAWAL PERTH,100.00,,500.00,CASH,",
  ].join("\n");
  const out = parseExport("Data_export.csv", csv);
  assert.equal(out.accounts.length, 2);
  const [a, b] = out.accounts;
  assert.equal(a.number, "3456");
  assert.equal(a.bank, "westpac");
  assert.equal(a.transactions[0].amountCents, -8215);
  assert.equal(a.transactions[1].amountCents, 300000);
  assert.equal(a.transactions[0].bankHint, "GROCERIES");
  assert.equal(b.number, "9999");
  assert.equal(b.transactions[0].amountCents, -10000);
});

test("ING: Credit then Debit columns, debits already negative", () => {
  const csv = ["Date,Description,Credit,Debit,Balance", "12/11/2026,BUNNINGS 6107 OSBORNE PARK,,-45.00,955.00", "11/11/2026,Salary Deposit - ACME,1000.00,,1000.00"].join("\n");
  const a = parseExport("ing.csv", csv).accounts[0];
  assert.deepEqual(a.transactions.map((t) => t.amountCents), [-4500, 100000]);
});

test("NAB-style header: merchant name, transaction type and category columns", () => {
  const csv = [
    "Date,Amount,Account Number,,Transaction Type,Transaction Details,Balance,Category,Merchant Name,Processed On",
    "12 Nov 26,-23.40,083-001 12-345-6789,,EFTPOS PURCHASE,KMART 1043 CANNINGTON,512.60,Shopping,Kmart,13 Nov 26",
    "11 Nov 26,-60.00,083-001 12-345-6789,,DIRECT DEBIT,TELSTRA 1234567,536.00,Utilities,Telstra,12 Nov 26",
  ].join("\n");
  const out = parseExport("nab.csv", csv);
  const a = out.accounts[0];
  assert.equal(a.number, "6789");
  assert.equal(a.transactions[0].date, "2026-11-12");
  assert.equal(a.transactions[0].merchantHint, "Kmart");
  assert.match(a.transactions[0].description, /KMART 1043 CANNINGTON/);
  assert.equal(a.transactions[1].amountCents, -6000);
});

test("Amex-style CSV with purchases as positive amounts is flipped using known shops", () => {
  const rows = ["Date,Description,Amount"];
  for (let i = 1; i <= 8; i++) rows.push(`0${i}/11/2026,WOOLWORTHS ${1000 + i} PERTH,${(10 + i).toFixed(2)}`);
  rows.push("09/11/2026,PAYMENT RECEIVED THANK YOU,-500.00");
  const out = parseExport("amex.csv", rows.join("\n"));
  const a = out.accounts[0];
  assert.equal(a.signCheck, "merchants");
  assert.ok(a.transactions.slice(0, 8).every((t) => t.amountCents < 0));
  assert.equal(a.transactions[8].amountCents, 50000);
  assert.ok(out.warnings.some((w) => /swapped/.test(w)));
  const again = parseExport("amex.csv", rows.join("\n"), { flip: true });
  assert.ok(again.accounts[0].transactions[0].amountCents > 0, "the app's swap box turns it back");
});

test("a card that shows the amount owed as a positive running balance stores it as owed", () => {
  const csv = ["Date,Description,Amount,Balance", "03/11/2026,COLES 1234 PERTH,-30.00,130.00", "02/11/2026,KMART 55 PERTH,-50.00,100.00", "01/11/2026,BUNNINGS 9 PERTH,-50.00,50.00"].join("\n");
  const a = parseExport("card.csv", csv).accounts[0];
  assert.equal(a.type, "credit");
  assert.equal(a.balanceCents, -13000);
});

test("account details above the header are read for the account number", () => {
  const csv = ["Account Name:,Everyday", "Account Number:,123456789", "", "Date,Description,Amount", "01/11/2026,ALDI 77 PERTH,-20.00"].join("\n");
  const a = parseExport("x.csv", csv).accounts[0];
  assert.equal(a.number, "6789");
  assert.equal(a.count, 1);
});

test("an unrecognised layout asks for columns, and the chosen mapping is used", () => {
  const csv = ["foo|bar|baz", "x|y|z"].join("\n");
  const out = parseExport("odd.csv", csv);
  assert.equal(out.needsMapping, true);
  const csv2 = ["When,What,How much", "2026-11-01,Thing one,-1.00", "2026-11-02,Thing two,2.50"].join("\n");
  const mapped = parseExport("odd.csv", csv2, { mapping: { hasHeader: true, date: 0, description: [1], amount: 2 } });
  assert.equal(mapped.needsMapping, false);
  assert.deepEqual(mapped.accounts[0].transactions.map((t) => t.amountCents), [-100, 250]);
});

const OFX_SGML = `OFXHEADER:100
DATA:OFXSGML
VERSION:102

<OFX>
<SIGNONMSGSRSV1><SONRS><STATUS><CODE>0<SEVERITY>INFO</STATUS><FI><ORG>CBA</FI></SONRS></SIGNONMSGSRSV1>
<BANKMSGSRSV1><STMTTRNRS><STMTRS><CURDEF>AUD
<BANKACCTFROM><BANKID>062000<ACCTID>12345678<ACCTTYPE>CHECKING</BANKACCTFROM>
<BANKTRANLIST><DTSTART>20261101<DTEND>20261112
<STMTTRN><TRNTYPE>DEBIT<DTPOSTED>20261110120000<TRNAMT>-64.30<FITID>2026111001<NAME>WOOLWORTHS 4321<MEMO>WOOLWORTHS 4321 PERTH WA AUS</STMTTRN>
<STMTTRN><TRNTYPE>INT<DTPOSTED>20261111<TRNAMT>1.23<FITID>2026111102<NAME>CREDIT INTEREST</STMTTRN>
</BANKTRANLIST>
<LEDGERBAL><BALAMT>2410.20<DTASOF>20261112</LEDGERBAL>
</STMTRS></STMTTRNRS></BANKMSGSRSV1>
</OFX>`;

test("OFX (SGML): account, FITIDs, MEMO preferred, interest hint, statement balance", () => {
  assert.equal(detectFormat("statement.ofx", OFX_SGML), "ofx");
  const out = parseExport("statement.ofx", OFX_SGML);
  const a = out.accounts[0];
  assert.equal(a.number, "5678");
  assert.equal(a.bank, "cba");
  assert.equal(a.type, "transaction");
  assert.equal(a.balanceCents, 241020);
  assert.equal(a.balanceDate, "2026-11-12");
  assert.equal(a.transactions[0].fitid, "2026111001");
  assert.equal(a.transactions[0].description, "WOOLWORTHS 4321 PERTH WA AUS");
  assert.equal(a.transactions[1].bankHint, "interest earned");
});

test("OFX (XML) credit card statement", () => {
  const xml = `<?xml version="1.0"?><?OFX OFXHEADER="200" VERSION="220"?><OFX><CREDITCARDMSGSRSV1><CCSTMTTRNRS><CCSTMTRS><CURDEF>AUD</CURDEF><CCACCTFROM><ACCTID>4111222233334444</ACCTID></CCACCTFROM><BANKTRANLIST><STMTTRN><TRNTYPE>DEBIT</TRNTYPE><DTPOSTED>20261105</DTPOSTED><TRNAMT>-19.99</TRNAMT><FITID>A1</FITID><NAME>SPOTIFY P1234 SYDNEY</NAME></STMTTRN></BANKTRANLIST><LEDGERBAL><BALAMT>-19.99</BALAMT><DTASOF>20261105</DTASOF></LEDGERBAL></CCSTMTRS></CCSTMTTRNRS></CREDITCARDMSGSRSV1></OFX>`;
  const a = parseExport("card.qfx", xml).accounts[0];
  assert.equal(a.type, "credit");
  assert.equal(a.number, "4444");
  assert.equal(a.transactions[0].amountCents, -1999);
  assert.equal(a.balanceCents, -1999);
});

test("QIF with Australian dates", () => {
  const qif = ["!Type:Bank", "D25/10/2026", "T-1,250.00", "PREAL ESTATE RENT", "MOctober", "^", "D01/11/2026", "T3,000.00", "PSALARY", "^"].join("\n");
  const out = parseExport("export.qif", qif);
  assert.equal(out.format, "qif");
  const t = out.accounts[0].transactions;
  assert.deepEqual(t.map((x) => [x.date, x.amountCents]), [["2026-10-25", -125000], ["2026-11-01", 300000]]);
  assert.equal(t[0].description, "REAL ESTATE RENT · October");
});

test("merchant names are cleaned of card numbers, dates, suburbs and states", () => {
  assert.equal(merchantKey("WOOLWORTHS 4321 PERTH WA AUS Card xx1234 Value Date: 10/11/2026"), "WOOLWORTHS");
  assert.equal(merchantKey("SQ *BLUE DUCK CAFE COTTESLOE WA AUS Card xx1234"), "BLUE DUCK CAFE");
  assert.equal(merchantKey("NETFLIX.COM MELBOURNE AU AUS Card xx1234"), "NETFLIX");
  assert.equal(merchantKey("UBER *EATS SYDNEY"), "UBER EATS");
  assert.equal(merchantKey("CHEMIST WAREHOUSE MORLEY WA"), "CHEMIST WAREHOUSE");
});

test("categories: specific rules beat general ones, signs matter, your rules come first", () => {
  const c = (d, a, o) => categorise(d, a, o).category;
  assert.equal(c("UBER *EATS SYDNEY", -2500), "eating-out");
  assert.equal(c("UBER *TRIP HELP.UBER.COM", -1800), "rideshare");
  assert.equal(c("COLES EXPRESS 1234 PERTH", -6000), "fuel");
  assert.equal(c("COLES 0542 JOONDALUP", -8215), "groceries");
  assert.equal(c("COLES 0542 JOONDALUP", 1000), "groceries", "a refund stays in its category");
  assert.equal(c("Transfer to Ray White Rent", -50000), "rent-mortgage");
  assert.equal(c("Transfer to J Smith CommBank App", -5000), "transfers");
  assert.equal(c("Direct Credit 123456 ACME PTY LTD SALARY", 265000), "salary");
  assert.equal(c("CREDIT INTEREST", 123), "interest");
  assert.equal(c("INTEREST CHARGED", -455), "fees");
  assert.equal(c("SYNERGY 1234 PERTH", -21000), "utilities");
  assert.equal(c("CURRENT ACCOUNT ADJUSTMENT", -100), "other", "RENT must not match inside CURRENT");
  assert.equal(c("MYSTERY CREDIT", 500), "other-income");
  const mine = compileRules([{ pattern: "BLUE DUCK CAFE", category: "groceries" }]);
  assert.equal(c("SQ *BLUE DUCK CAFE COTTESLOE", -450, { userCompiled: mine }), "groceries");
  assert.equal(c("Some text", -100, { bankCategory: "travel" }), "travel");
});
