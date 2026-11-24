import test from "node:test";
import assert from "node:assert/strict";
import { existsSync, mkdtempSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { PORTAL_LOGO_BASE64 } from "../server/integrations/portal-logo.mjs";
import { tmpdir } from "node:os";

/*
 * Daily collateral shortfall monitoring (human, 2026-11-03; integrations/collateral-monitor.mjs,
 * services/collateral-monitoring.mjs, services/shortfall-email.mjs): the exposure from SAP's T008
 * dues (customer-finance.mjs, the portal's "outstanding"), the TPI-pledged lines at FSDB's price,
 * LTV once, the event and its notices, the store, the lock and the screen's masking. SAP, TPI,
 * FSDB and the mailer are stubs; the store is a temporary directory. Nothing live is called and
 * no email leaves (MAIL_TRANSPORT=json, example.test addresses only).
 */
process.env.MAIL_TRANSPORT = "json";
const dir = mkdtempSync(join(tmpdir(), "las-csm-"));
process.env.COLLATERAL_MONITOR_STORE = join(dir, "screen-store.json");

const { workspaceFromSap } = await import("../server/workspace/sap-workspace.mjs");
const { bookFromSap, completedRun, runCollateralMonitoring, scheduleCheck } = await import("../server/integrations/collateral-monitor.mjs");
const { EMAILS_OFF, eventView, monitoringConfig } = await import("../server/services/collateral-monitoring.mjs");
const { SHORTFALL_SUBJECT, shortfallEmail, shortfallEmailMissing } = await import("../server/services/shortfall-email.mjs");
const { readStore, writeStore } = await import("../server/workspace/collateral-monitoring-store.mjs");
const { clearFsdbCache, fsdbRates } = await import("../server/integrations/fsdb-rates.mjs");
const { sendMail } = await import("../server/integrations/mailer.mjs");
const { getCollateralMonitoring } = await import("../server/controllers/collateral-monitoring.controller.mjs");

// 03-11-2026 19:00 IST: after the 18:30 run time.
const NOW = Date.parse("2026-11-03T13:30:00Z");
const HDFC = "INE040A01034",
  RIL = "INE002A01018",
  ICICI = "INE090A01021";

/* SAP's rows: one approved sanction (SrNo 42, Sanction No 100442) with two collateral lines. */
const sanction = (srNo, sanctionNo, partner, name, lines) => ({
  CompanyCode: "1000",
  SrNo: srNo,
  Status: "02",
  CustomerCode: partner,
  CustomerName: name,
  CustomerType: "Corporate",
  LoanType: "LAS",
  RequestedAmount: "1000000.00",
  Currency: "INR",
  StartDate: "2026-09-01",
  EndDate: "2099-08-31",
  SanctionNo: sanctionNo,
  CreatedDate: "2026-08-25",
  CreatedTime: "10:00:00",
  ChangedDate: "2026-08-28",
  ChangedTime: "11:00:00",
  _Collateral: lines.map(([Security, Quantity, LtvPct]) => ({ Security, Quantity: String(Quantity), CollateralValue: "1000.00", LtvPct, MaxLoanAmount: "999999.00" })),
});
const drawdown = (srNo, sanctionNo, deal) => ({
  CompanyCode: "1000",
  SrNo: srNo,
  SanctionNo: sanctionNo,
  DrawdownAmount: "500000.00",
  StartDate: "2026-09-01",
  EndDate: "2099-02-28",
  ProductType: "LAS",
  InterestRate: "9.25",
  TransactionNo: deal,
  Status: "",
  CreatedDate: "2026-09-01",
  CreatedTime: "09:00:00",
  ChangedDate: "2026-09-02",
});
const due = (partner, deal, flow, date, amount, paid = 0) => ({
  Zbukrs: "1000",
  Zcustomer: partner,
  ZdisburseRfha: deal,
  ZpayDate: date,
  ZdueDate: date,
  Zflow: flow,
  ZflowDesc: flow === "1200" ? "Interest" : "Final repayment",
  ZtransFlow: `${flow}${date}`,
  Zamt: String(amount),
  ZaAmt: String(paid),
});
// The master's LTV for 400007 is 70: the sanction line's own 50 wins. 400008's line has none: the master's 40.
const SECURITIES = [
  { securityClass: "400007", isin: HDFC, ltvPercent: 70, longName: "HDFC BANK LTD" },
  { securityClass: "400008", isin: RIL, ltvPercent: 40, longName: "RELIANCE INDUSTRIES LTD" },
  { securityClass: "400009", isin: ICICI, ltvPercent: 50, longName: "ICICI BANK LTD" },
  { securityClass: "400010", isin: "INE999X01010", ltvPercent: 50, longName: "UNTRACKED LTD" },
];
const LINES = [
  ["400007", 1000, "50"],
  ["400008", 200, ""],
];

/* A book: sanction 42 of partner 100440, drawdown 70000001, principal 5,00,000 due 2027 and
   interest 5,000 due 15-10-2026 (counts) and 5,000 due 30-11-2026 (not yet). */
function book({ lines = LINES, principalPaid = 0, extra = [] } = {}) {
  return ({ date }) => {
    const sanctions = [sanction("42", "100442", "100440", "Osprey Security Solutions", lines), ...extra.map((x) => x.sanction)];
    const drawdowns = [drawdown("7001", "100442", "70000001"), ...extra.map((x) => x.drawdown)];
    const s = workspaceFromSap({ applications: sanctions, drawdowns, securities: SECURITIES });
    const dues = [
      due("100440", "70000001", "1120", "2027-01-01", 500000, principalPaid),
      due("100440", "70000001", "1200", "2026-10-15", 5000),
      due("100440", "70000001", "1200", "2026-11-30", 5000),
      ...extra.flatMap((x) => x.dues),
    ];
    return bookFromSap({ s, securities: SECURITIES, dues, date });
  };
}
/* TPI's list (LAS's mapping of it): each line Pledged unless said. */
const record = (srNo, lines, status = "02") => ({
  companyCode: "1000",
  sanctionNo: srNo,
  customerNo: "100440",
  customerName: "Osprey",
  lines: lines.map(([security, quantity]) => ({ security, quantity, isin: "", ltv: 99, maxLoanAmount: 1, status, statusDesc: "" })),
});
const tpi = (records = [record("42", LINES)]) => async () => ({ records, truncated: false });
const tpiDown = async () => {
  throw new Error("TPI's collateral pledging API could not be reached (ECONNREFUSED).");
};
/* FSDB's prices by ISIN. */
const priced = (map) => async (isins) => ({
  rates: isins.filter((i) => map[i] != null).map((isin) => ({ isin, price: map[isin], time: "2026-11-03T09:55:00Z", timeIst: "2026-11-03 15:25:00", valuationDate: "2026-11-03", source: "FSDB" })),
  unavailable: isins.filter((i) => map[i] == null).map((isin) => ({ isin, error: `Valuation unavailable for ${isin}: FSDB does not track this ISIN.` })),
});
// HDFC 1,000 → 10,00,000 × 50% = 5,00,000; RIL 1,200 → 2,40,000 × 40% = 96,000. Eligible 5,96,000.
const COVERED = { [HDFC]: 1000, [RIL]: 1200, [ICICI]: 1000 };
// HDFC 800 → 8,00,000 × 50% = 4,00,000; + 96,000 = 4,96,000 against 5,05,000: shortfall 9,000.
const SHORT = { [HDFC]: 800, [RIL]: 1200, [ICICI]: 1000 };
const CONFIG = { email: { companyName: "Test Finance Ltd", contactDetails: "las.support@example.test · 1800 000 000" } };

/* A mailbox stub, and the deps of a run on a fresh store. */
function harness({ config = CONFIG, emails = "on", email = "finance@osprey.example.test" } = {}) {
  const sent = [];
  const file = join(mkdtempSync(join(dir, "run-")), "collateral-monitoring.json");
  const deps = {
    file,
    now: () => NOW,
    config: monitoringConfig(config),
    env: { COLLATERAL_MONITOR_EMAILS: emails },
    transportReady: () => true,
    readBook: book(),
    readPledging: tpi(),
    prices: priced(SHORT),
    emailOf: async () => ({ email }),
    send: async (m) => {
      sent.push(m);
      return { messageId: `<m${sent.length}@test>` };
    },
  };
  const run = (options = {}, more = {}) => runCollateralMonitoring({ trigger: "scheduler", ...options }, { ...deps, ...more });
  return { deps, sent, file, run, store: () => readStore(file) };
}

test("collateral sufficient: no event, no email, the run completed", async () => {
  const h = harness();
  const { run } = await h.run({}, { prices: priced(COVERED) });
  assert.equal(run.status, "Completed");
  assert.deepEqual([run.counts.loans, run.counts.sufficient, run.counts.shortfall], [1, 1, 0]);
  assert.deepEqual(h.store().events, []);
  assert.equal(h.sent.length, 0);
});

test("a shortfall opens an event: several pledged securities aggregated, LTV applied once, the Initial notice accepted", async () => {
  const h = harness();
  const { run } = await h.run();
  const [e] = h.store().events;
  assert.equal(run.counts.shortfall, 1);
  assert.deepEqual(
    [e.customerNo, e.customerName, e.sanctionNo, e.srNo, e.outstanding, e.outstandingPrincipal, e.currentValue, e.eligibleValue, e.shortfall, e.valuationDate, e.monitoringDate],
    ["100440", "Osprey Security Solutions", "100442", "42", 505000, 500000, 1040000, 496000, 9000, "2026-11-03", "2026-11-03"],
  );
  // Line 1: the sanction line's 50% (not the master's 70%, not TPI's 99%); line 2: the master's 40%.
  assert.deepEqual(
    e.lines.map((l) => [l.security, l.isin, l.quantity, l.price, l.value, l.ltvPercent, l.ltvSource, l.eligible]),
    [
      ["400007", HDFC, 1000, 800, 800000, 50, "Sanction line", 400000],
      ["400008", RIL, 200, 1200, 240000, 40, "Collateral master", 96000],
    ],
  );
  assert.equal(e.lines[0].priceTimeIst, "2026-11-03 15:25:00");
  assert.deepEqual(e.drawdowns, [{ srNo: "7001", deal: "70000001", status: "Approved" }]);
  assert.equal(e.status, "Notified");
  assert.equal(e.notifications.length, 1);
  assert.deepEqual([e.notifications[0].type, e.notifications[0].status, e.notifications[0].messageId, e.notifications[0].recipient], ["Initial", "Accepted by mail server", "<m1@test>", "finance@osprey.example.test"]);
  assert.ok(e.initialNotifiedAt && e.initialNotifiedAt === e.lastNotifiedAt);
  assert.equal(h.sent.length, 1);
  assert.equal(h.sent[0].to, "finance@osprey.example.test");
  assert.equal(h.sent[0].subject, SHORTFALL_SUBJECT);
  assert.match(h.sent[0].text, /Outstanding Loan Amount: ₹5,05,000\.00\nCurrent Eligible Collateral Value: ₹4,96,000\.00\nCollateral Shortfall: ₹9,000\.00\nValuation Date: 03-11-2026/);
  assert.equal(e.history.length, 1);
  assert.ok(h.store().audit.some((a) => a.action === "collateralShortfallOpened" && a.entity === e.id));
});

test("a partial repayment lowers the shortfall on the same event, with no second Initial notice", async () => {
  const h = harness();
  const low = priced({ ...SHORT, [HDFC]: 700 }); // 3,50,000 + 96,000 = 4,46,000: shortfall 59,000
  await h.run({ date: "2026-11-01" }, { prices: low });
  await h.run({ date: "2026-11-02" }, { prices: low, readBook: book({ principalPaid: 30000 }) });
  const [e, ...others] = h.store().events;
  assert.equal(others.length, 0);
  assert.deepEqual(e.history.map((x) => [x.date, x.outstanding, x.shortfall, x.change]), [
    ["2026-11-02", 475000, 29000, -30000],
    ["2026-11-01", 505000, 59000, null],
  ]);
  assert.equal(e.shortfall, 29000);
  assert.equal(h.sent.length, 1);
});

test("added pledged collateral resolves the event; a later shortfall opens a new one", async () => {
  const h = harness();
  await h.run({ date: "2026-11-01" });
  const more = [...LINES, ["400009", 100, "50"]]; // + 1,00,000 × 50% = 50,000: eligible 5,46,000
  const { run } = await h.run({ date: "2026-11-02" }, { readBook: book({ lines: more }), readPledging: tpi([record("42", more)]) });
  let [e] = h.store().events;
  assert.equal(run.results[0].outcome, "Resolved");
  assert.deepEqual([e.status, e.resolvedOn, e.resolution, e.shortfall, e.eligibleValue], ["Resolved", "2026-11-02", "Collateral cover restored", 0, 546000]);
  await h.run({ date: "2026-11-03" }, { prices: priced({ ...SHORT, [HDFC]: 500 }), readBook: book({ lines: more }), readPledging: tpi([record("42", more)]) });
  const events = h.store().events;
  assert.equal(events.length, 2);
  assert.deepEqual(events.map((x) => x.status), ["Notified", "Resolved"]);
  assert.equal(events[0].openedOn, "2026-11-03");
  assert.equal(h.sent.length, 2, "each episode has its own Initial notice");
});

test("a persisting shortfall sends no duplicate Initial notice; a Reminder after the interval (3 days)", async () => {
  const h = harness();
  await h.run({ date: "2026-10-30" });
  await h.run({ date: "2026-11-01" });
  assert.equal(h.sent.length, 1, "2 days: no reminder yet");
  await h.run({ date: "2026-11-02" });
  const [e] = h.store().events;
  assert.deepEqual(e.notifications.map((n) => [n.type, n.status, n.monitoringDate]), [
    ["Reminder", "Accepted by mail server", "2026-11-02"],
    ["Initial", "Accepted by mail server", "2026-10-30"],
  ]);
  assert.equal(e.initialNotifiedAt, e.notifications[1].attemptAt);
  assert.equal(e.lastNotifiedOn, "2026-11-02");
  assert.equal(h.sent.length, 2);
  await h.run({ date: "2026-11-03" });
  assert.equal(h.sent.length, 2, "the next reminder is due 3 days after this one");
});

test("an increased shortfall is recorded; escalated only once a threshold is set", async () => {
  const h = harness();
  await h.run({ date: "2026-11-01" });
  await h.run({ date: "2026-11-02" }, { prices: priced({ ...SHORT, [HDFC]: 700 }) });
  let [e] = h.store().events;
  assert.equal(e.history[0].change, 50000);
  assert.equal(h.sent.length, 1, "no threshold: no escalation");
  await h.run({ date: "2026-11-03" }, { prices: priced({ ...SHORT, [HDFC]: 600 }), config: monitoringConfig({ ...CONFIG, escalation: { minIncreasePercent: 100 } }) });
  [e] = h.store().events;
  assert.equal(e.notifications[0].type, "Escalation");
  assert.equal(e.notifiedShortfall, 109000);
  assert.equal(h.sent.length, 2);
});

test("FSDB down, or a security FSDB does not track: Monitoring Failed, never a zero and never an email", async () => {
  // FSDB itself, stubbed at its fetch: the real fsdb-rates mapping answers 502.
  const cfg = join(dir, "market.json");
  writeFileSync(cfg, JSON.stringify({ FSDB: { url: "https://fsdb.test/api/rates", codeEnv: "FSDB_TEST_CODE", timeoutMs: 1000 } }));
  process.env.MARKET_DATA_SERVICES_CONFIG = cfg;
  process.env.FSDB_TEST_CODE = "test-key";
  clearFsdbCache();
  const down = (isins, o) => fsdbRates(isins, { ...o, fetch: async () => ({ status: 503, json: async () => ({ error: "maintenance" }) }) });
  const h = harness();
  const { run } = await h.run({}, { prices: down });
  const [e] = h.store().events;
  assert.equal(run.status, "Completed with failures");
  assert.match(run.errors.join(" "), /^FSDB: FSDB refused the market price request \(HTTP 503\)/);
  assert.deepEqual([e.status, e.shortfall, e.eligibleValue], ["Monitoring Failed", null, null]);
  assert.match(e.failure, /FSDB market prices could not be read/);
  assert.equal(e.lines[0].price, null);
  assert.deepEqual([e.notifications.length, h.sent.length], [0, 0]);
  // The next day FSDB answers: the same episode, now a shortfall, notified.
  const today = (day) => ({ data: [HDFC, RIL].map((isin, i) => ({ isin, symbol: ["HDFCBANK", "RELIANCE"][i], rates: [{ time: `${day}T09:55:00Z`, timeIst: `${day} 15:25:00`, price: [800, 1200][i] }] })) });
  const up = (isins, o) => fsdbRates(isins, { ...o, fetch: async (url) => ({ status: 200, json: async () => today(new URL(url).searchParams.get("from")) }) });
  await h.run({ force: true }, { prices: up });
  const [after] = h.store().events;
  assert.deepEqual([after.status, after.shortfall, after.lines[0].priceTimeIst], ["Notified", 9000, "2026-11-03 15:25:00"]);
  // An ISIN FSDB does not track: that loan cannot be valued.
  const g = harness();
  const lines = [...LINES, ["400010", 10, "50"]];
  await g.run({}, { readBook: book({ lines }), readPledging: tpi([record("42", lines)]), prices: priced(SHORT) });
  assert.match(g.store().events[0].failure, /Valuation unavailable for INE999X01010/);
  assert.equal(g.sent.length, 0);
});

test("TPI down, or no Pledged record: Monitoring Failed, no email; Initiated lines are not valued", async () => {
  const h = harness();
  const { run } = await h.run({}, { readPledging: tpiDown });
  const [e] = h.store().events;
  assert.equal(e.status, "Monitoring Failed");
  assert.match(e.failure, /TPI's collateral pledging could not be read/);
  assert.match(run.errors[0], /^TPI: /);
  assert.equal(h.sent.length, 0);
  const g = harness();
  await g.run({}, { readPledging: tpi([]) });
  assert.match(g.store().events[0].failure, /TPI holds no pledging record for Request Id 42/);
  // Changed after pledging (TPI pledged 900 of 400007, the sanction says 1000): not valued.
  const c = harness();
  await c.run({}, { readPledging: tpi([record("42", [["400007", 900], ["400008", 200]])]) });
  assert.match(c.store().events[0].failure, /^Collateral changed after pledging/);
  // One line still Initiated: only the Pledged one counts (4,00,000 against 5,05,000).
  const i = harness();
  const mixed = record("42", LINES);
  mixed.lines[1].status = "01";
  await i.run({}, { readPledging: tpi([mixed]) });
  const [m] = i.store().events;
  assert.deepEqual([m.status, m.eligibleValue, m.shortfall, m.lines.length], ["Notified", 400000, 105000, 1]);
});

test("an email the mail server refuses is recorded Failed, and sent on Run now", async () => {
  const h = harness();
  let refuse = true;
  const send = async (m) => {
    if (refuse) throw new Error('The email "Action Required" could not be sent (ECONNECTION connect ECONNREFUSED).');
    h.sent.push(m);
    return { messageId: "<retry@test>" };
  };
  await h.run({}, { send });
  let [e] = h.store().events;
  assert.deepEqual([e.status, e.notifications[0].status, e.initialNotifiedAt], ["Pending", "Failed", ""]);
  assert.match(e.notifications[0].error, /ECONNREFUSED/);
  refuse = false;
  await h.run({ trigger: "manual", force: true }, { send });
  [e] = h.store().events;
  assert.deepEqual(e.notifications.map((n) => [n.type, n.status]), [
    ["Initial", "Accepted by mail server"],
    ["Initial", "Failed"],
  ]);
  assert.equal(e.status, "Notified");
  assert.equal(h.sent.length, 1);
});

test("the scheduled run twice on one day: the second is skipped; Run now again sends nothing owed twice", async () => {
  const h = harness();
  await h.run();
  const second = await h.run();
  assert.equal(second.skipped, true);
  assert.match(second.reason, /already completed/);
  assert.equal(h.store().runs.length, 1);
  await h.run({ trigger: "manual", force: true });
  const s = h.store();
  assert.deepEqual([s.runs.length, s.events.length, s.events[0].notifications.length, h.sent.length], [2, 1, 1, 1]);
  assert.ok(completedRun(s, "2026-11-03"));
});

test("concurrent runs are locked: in this process, and across processes by the lock file", async () => {
  const h = harness();
  let release;
  const slow = (args) => new Promise((r) => (release = () => r(book()(args))));
  const first = h.run({}, { readBook: slow });
  await new Promise((r) => setTimeout(r, 20));
  await assert.rejects(h.run({ force: true }), (e) => e.status === 409 && /already under way/.test(e.message));
  release();
  await first;
  // The CLI (another process) holds the lock: refused; a stale lock is taken over.
  const g = harness();
  writeFileSync(`${g.file}.lock`, JSON.stringify({ owner: "cli by cli", at: new Date(NOW - 60000).toISOString() }));
  await assert.rejects(g.run(), (e) => e.status === 409 && /cli by cli/.test(e.message));
  writeFileSync(`${g.file}.lock`, JSON.stringify({ owner: "cli by cli", at: new Date(NOW - 2 * 3600000).toISOString() }));
  const { run } = await g.run();
  assert.equal(run.status, "Completed");
  assert.ok(!existsSync(`${g.file}.lock`), "released");
});

test("several loans are processed independently: one cannot be valued, one throws, the others go on", async () => {
  const other = (srNo, sanctionNo, partner, deal, security, qty) => ({
    sanction: sanction(srNo, sanctionNo, partner, `Customer ${partner}`, [[security, qty, "50"]]),
    drawdown: drawdown(`8${srNo}`, sanctionNo, deal),
    dues: [due(partner, deal, "1120", "2027-01-01", 100000)],
  });
  // 43: covered (ICICI 500 × 1,000 × 50% = 2,50,000 ≥ 1,00,000); 44: FSDB does not track its security.
  const extra = [other("43", "100443", "100500", "70000002", "400009", 500), other("44", "100444", "100600", "70000003", "400010", 10)];
  const records = [record("42", LINES), record("43", [["400009", 500]]), record("44", [["400010", 10]])];
  const base = book({ extra });
  const readBook = async (args) => {
    const b = base(args);
    // A loan whose data is broken: its own failure only.
    const broken = Object.defineProperty({ ...b.loans[0], key: "1000/99", srNo: "99" }, "proposal", { get: () => { throw new Error("a broken SAP row"); } });
    return { ...b, loans: [broken, ...b.loans] };
  };
  const h = harness();
  const { run } = await h.run({}, { readBook, readPledging: tpi(records) });
  assert.deepEqual(run.results.map((r) => [r.srNo, r.outcome]), [
    ["99", "Error"],
    ["42", "Shortfall"],
    ["43", "Sufficient"],
    ["44", "Monitoring Failed"],
  ]);
  assert.equal(run.status, "Completed with failures");
  assert.equal(h.sent.length, 1);
  assert.deepEqual(h.store().events.map((e) => [e.srNo, e.status]).sort(), [["42", "Notified"], ["44", "Monitoring Failed"]]);
});

test("no valid registered email: the event is flagged and nothing is sent", async () => {
  const h = harness({ email: "" });
  await h.run();
  const [e] = h.store().events;
  assert.equal(e.status, "Pending");
  assert.match(e.emailIssue, /SAP holds no email address for customer 100440/);
  assert.deepEqual([e.notifications[0].status, e.initialNotifiedAt], ["Not sent", ""]);
  assert.match(e.notifications[0].reason, /no email address/);
  const g = harness({ email: "not-an-address" });
  await g.run();
  assert.match(g.store().events[0].emailIssue, /not a valid address/);
  assert.equal(h.sent.length + g.sent.length, 0);
});

test("customer emails disabled: recorded Not sent, which does not count as notified; switched on, the Initial notice goes", async () => {
  const h = harness({ emails: "" });
  await h.run();
  await h.run({ trigger: "manual", force: true });
  let [e] = h.store().events;
  assert.equal(e.status, "Pending");
  assert.equal(e.notifications.length, 1, "the same reason the same day is kept once");
  assert.deepEqual([e.notifications[0].type, e.notifications[0].status, e.notifications[0].reason], ["Initial", "Not sent", EMAILS_OFF]);
  assert.equal(h.sent.length, 0);
  await h.run({ trigger: "manual", force: true }, { env: { COLLATERAL_MONITOR_EMAILS: "on" } });
  [e] = h.store().events;
  assert.deepEqual([e.status, e.notifications[0].type, e.notifications[0].status], ["Notified", "Initial", "Accepted by mail server"]);
  assert.equal(h.sent.length, 1);
});

test("a company name missing from the config blocks the send", async () => {
  const h = harness({ config: { email: { companyName: "", contactDetails: "las.support@example.test" } } });
  await h.run();
  const [e] = h.store().events;
  assert.equal(e.notifications[0].status, "Not sent");
  assert.match(e.notifications[0].reason, /the company name \(email\.companyName\) is not set in config\/collateral-monitoring\.json/);
  assert.equal(h.sent.length, 0);
});

test("the notice: the user's text with every placeholder filled, HTML and plain text; a missing field refused", () => {
  const d = {
    customerName: "Osprey <Security> Solutions",
    customerNo: "100440",
    sanctionNo: "100442",
    outstanding: 1234567.8,
    eligibleValue: 1000000,
    shortfall: 234567.8,
    valuationDate: "2026-11-03",
    companyName: "Test Finance Ltd",
    contactDetails: "las.support@example.test\n1800 000 000",
  };
  const m = shortfallEmail(d);
  assert.equal(m.subject, "Action Required: Collateral Shortfall in Your Loan Account");
  for (const s of [
    "Dear Osprey <Security> Solutions,",
    "We wish to inform you that, following our periodic valuation of the securities pledged against your Loans Against Securities (LAS) facility, the current market value of your pledged securities has declined. As a result, the eligible collateral value is currently insufficient to adequately cover the outstanding loan exposure in your account.",
    "Loan Account Details\nCustomer Name: Osprey <Security> Solutions\nCustomer Number: 100440\nSanction Number: 100442\nOutstanding Loan Amount: ₹12,34,567.80\nCurrent Eligible Collateral Value: ₹10,00,000.00\nCollateral Shortfall: ₹2,34,567.80\nValuation Date: 03-11-2026",
    "Action Required\nTo regularize your loan account and restore the required collateral coverage, we request you to take one of the following actions:",
    "1. Pledge Additional Securities — Provide additional eligible securities to cover the collateral shortfall.",
    "2. Repay the Outstanding Amount — Make a repayment towards your loan account to reduce the outstanding exposure and restore the required collateral coverage.",
    "3. Authorize Sale of Pledged Securities — Provide the necessary authorization for the sale of eligible pledged securities, subject to the applicable terms, conditions and approval requirements.",
    "We request you to take the necessary action within the applicable timeframe communicated under your loan agreement.",
    "Please note that continued collateral insufficiency may result in further action in accordance with the terms and conditions of your loan agreement.",
    "For assistance or clarification, please contact our LAS support team.",
    "Regards,\nLoans Against Securities Team\nTest Finance Ltd\nlas.support@example.test\n1800 000 000",
  ])
    assert.ok(m.text.includes(s), `text has: ${s.slice(0, 50)}`);
  assert.ok(!/\[|\]/.test(m.text), "no placeholder left");
  assert.match(m.html, /Dear Osprey &lt;Security&gt; Solutions,/);
  assert.match(m.html, /₹2,34,567\.80/);
  assert.match(m.html, /Test Finance Ltd<br>las\.support@example\.test<br>1800 000 000/);
  assert.match(m.html, /cid:las-logo/);
  assert.deepEqual(shortfallEmailMissing({ ...d, sanctionNo: "", shortfall: 0, contactDetails: " " }), ["Sanction Number", "Collateral Shortfall", "Contact Details"]);
  assert.throws(() => shortfallEmail({ ...d, valuationDate: "" }), (e) => e.status === 422 && /Valuation Date/.test(e.message));
});

test("through the real mailer (JSON transport): accepted with its message id; nothing leaves", async () => {
  const h = harness();
  await h.run({}, { send: sendMail });
  const [n] = h.store().events[0].notifications;
  assert.equal(n.status, "Accepted by mail server");
  assert.ok(n.messageId.length > 3, n.messageId);
});

test("the scheduler: not before the run time, once a day, a failed or source-failed run retried later", () => {
  const cfg = monitoringConfig({});
  const at = (ist) => Date.parse(`2026-11-03T${ist}:00+05:30`);
  const run = (status, startedAt, errors = []) => ({ dateKey: "2026-11-03", status, startedAt: new Date(startedAt).toISOString(), errors });
  assert.equal(scheduleCheck({ runs: [] }, cfg, at("18:29")), "before the run time");
  assert.equal(scheduleCheck({ runs: [] }, cfg, at("18:30")), "run");
  assert.equal(scheduleCheck({ runs: [] }, cfg, at("23:10")), "run", "the catch-up after a late start");
  assert.equal(scheduleCheck({ runs: [run("Completed", at("18:30"))] }, cfg, at("19:00")), "already done today");
  assert.equal(scheduleCheck({ runs: [run("Failed", at("18:30"))] }, cfg, at("18:45")), "waiting to retry a failed run");
  assert.equal(scheduleCheck({ runs: [run("Failed", at("18:30"))] }, cfg, at("19:01")), "run");
  assert.equal(scheduleCheck({ runs: [run("Completed with failures", at("18:30"), ["TPI: down"])] }, cfg, at("19:01")), "run");
  assert.deepEqual([cfg.scheduler.runTimeIst, cfg.reminderDays, cfg.escalation], ["18:30", 3, { minIncreaseAmount: null, minIncreasePercent: null }]);
  // The shipped config: the provisional defaults, the footer blank, escalation off.
  const shipped = monitoringConfig(JSON.parse(readFileSync(new URL("../config/collateral-monitoring.json", import.meta.url), "utf8")));
  assert.deepEqual([shipped.scheduler.runTimeIst, shipped.reminderDays, shipped.companyName, shipped.contactDetails, shipped.escalation.minIncreasePercent], ["18:30", 3, "", "", null]);
});

test("SAP unreadable: the run fails as a whole and no event changes", async () => {
  const h = harness();
  await h.run({ date: "2026-11-02" });
  const before = h.store().events;
  const { run } = await h.run({}, { readBook: async () => Promise.reject(new Error("Could not read SAP (VPN down).")) });
  assert.equal(run.status, "Failed");
  assert.match(run.errors[0], /VPN down/);
  assert.deepEqual(h.store().events, before);
});

test("the store: written whole and atomically, a corrupt one refused and kept", async () => {
  const file = join(mkdtempSync(join(dir, "store-")), "s.json");
  await writeStore({ events: [{ id: "A" }], runs: [], audit: [] }, file);
  assert.deepEqual(readStore(file).events, [{ id: "A" }]);
  assert.deepEqual(readdirSync(join(file, "..")), ["s.json"], "no temporary file left");
  writeFileSync(file, "{ not json");
  assert.throws(() => readStore(file), (e) => e.status === 500 && /nothing was overwritten/.test(e.message));
  assert.equal(readFileSync(file, "utf8"), "{ not json");
});

test("the screen: a maker sees the events with the address masked, a checker in full; operations is refused", async () => {
  const h = harness();
  await h.run({}, { file: process.env.COLLATERAL_MONITOR_STORE });
  const call = async (role) => {
    const res = { writeHead: (s) => (res.status = s), end: (b) => (res.body = JSON.parse(b)) };
    await getCollateralMonitoring({ res, user: { username: role, role } });
    return res;
  };
  const maker = await call("maker");
  assert.equal(maker.status, 200);
  assert.equal(maker.body.canRun, false);
  assert.equal(maker.body.events[0].notifications[0].recipient, "f***@osprey.example.test");
  assert.match(maker.body.exposureNote, /needs business confirmation/);
  const checker = await call("checker");
  assert.deepEqual([checker.body.canRun, checker.body.events[0].recipient.email], [true, "finance@osprey.example.test"]);
  await assert.rejects(call("operations"), (e) => e.status === 403);
  assert.equal(eventView({ recipient: null, notifications: [] }, { fullEmail: false }).recipient, null);
});

/* A portal customer (PORTAL-<id> on its business partner, human 2026-11-16) finds the shortfall
   notice in the portal's Notification Center too: the very notice the email carries (its subject, its HTML, the files
   attached to it), keyed by the event, the notice type and the day, told once. The notice is owed whenever the shortfall
   is (2026-11-21), so it is told even when the email cannot go out, and it is the same notice then. */
test("a portal customer's shortfall notice is the email's own, told to the portal once", async () => {
  const collect = () => {
    const told = [];
    return { told, pushPortal: async (mail, notice, copy) => (told.push({ mail, notice, copy }), { pushed: true }) };
  };
  const customer = { emailOf: async () => ({ email: "finance@osprey.example.test", externalId: "PORTAL-84" }) };
  const quiet = collect();
  const off = harness({ emails: "off" });
  await off.run({}, { ...customer, pushPortal: quiet.pushPortal });
  assert.equal(off.sent.length, 0, "emails off: nothing sent");
  assert.equal(quiet.told.length, 1, "but the shortfall is still told to the portal");
  assert.ok(quiet.told[0].copy.body.includes("Collateral Shortfall"), "with the notice the email would have carried");

  const { told, pushPortal } = collect();
  const h = harness();
  await h.run({}, { ...customer, pushPortal });
  await h.run({ force: true }, { ...customer, pushPortal });
  assert.equal(h.sent.length, 1);
  assert.equal(told.length, 1, "Run now again sends nothing more, so tells nothing more");
  const [e] = h.store().events;
  const { mail, notice, copy } = told[0];
  assert.deepEqual(notice, { type: "collateral", source_key: `collateral-shortfall:${e.id}:${e.notifications[0].type}:2026-11-03`, sanction_no: "100442", sent_by: "LAS" });
  assert.deepEqual([mail.subject, mail.externalId], [h.sent[0].subject, "PORTAL-84"]);
  // The same document: the portal's body is the sent email's HTML, its inline logo (cid:, which only an email can show) carried as a data: image.
  assert.equal(copy.body, h.sent[0].html.replace(/src="cid:las-logo"/g, (m) => `src="data:image/png;base64,${PORTAL_LOGO_BASE64}"`).replace(/<img[^>]*src="cid:[^"]*"[^>]*>/g, ""));
  assert.match(copy.body, /src="data:image\/png;base64,/);
  assert.doesNotMatch(copy.body, /cid:/);
  assert.deepEqual(copy.pdfs, (h.sent[0].attachments || []).filter((a) => !a.cid && a.contentType === "application/pdf" && a.content), "and the files attached to it, as emailed");
  assert.match(copy.summary, /Sanction 100442/);
});
