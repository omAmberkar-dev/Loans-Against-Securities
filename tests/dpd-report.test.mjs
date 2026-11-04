import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { FINAL_RUN, buildDpdReport, classify, dpdQuery } from "../server/services/dpd-report.mjs";
import { getDpdReport } from "../server/controllers/report.controller.mjs";

/*
 * The DPD / Ageing Report (human, 2026-10-15): the SAP prototype ZFS_LMSDEMO_R009's logic
 * (FORM build_final) on ZFS_LAS_WEB_T008: each disbursement's days past due as of the key
 * date, its classification from config/dpd-policy.json (the prototype's T010 bands), its
 * overdue principal and interest, and its outstanding principal.
 */
const policy = JSON.parse(readFileSync(new URL("../config/dpd-policy.json", import.meta.url), "utf8"));
// ZFS_SD_TRMMASTER FlowType → FlowCategory, as SAP holds them.
const CATEGORY = { 1106: "10", 1200: "20", 1120: "12", 1110: "11", 1901: "90" };
const categoryOf = (t) => CATEGORY[t] || "";
const NAMES = { 700000121: "Acme Infra Limited", 700000122: "Bharat Metals" };
const nameOf = (c) => NAMES[c] || "";
/* A T008 row in SAP's shape (amounts in rupees). */
const flow = (o) => ({
  Zbukrs: "1000",
  Zcustomer: "0700000121",
  ZsanctionNo: "",
  ZdisburseRfha: "70000010",
  Zflow: "1200",
  ZdueDate: "2026-09-30",
  ZpayDate: "2026-09-30",
  Zamt: 0,
  ZaAmt: 0,
  ZaFull: false,
  ZrecDate: null,
  ...o,
});
const query = (o = {}) => dpdQuery({ keyDate: "2026-10-15", testRun: "true", ...o });
const report = (flows, q = {}) => buildDpdReport({ flows, query: query(q), policy, categoryOf, nameOf, sanctionOf: (d) => (d === "70000011" ? "100353" : "") });
const at = (d) => ({ ZdueDate: d, ZpayDate: d });

/* Five disbursements, key date 15-10-2026:
     70000010  Acme    interest 30-09 part paid (600.25 left), principal due 2027 → DPD 15, SMA-0
     70000011  Bharat  everything paid before the key date → DPD 0, Standard
     70000012  Acme    interest 30-06 unpaid; principal 31-07 paid in full on 20-10, after the key
                       date, so unpaid then; a fee 01-07 unpaid, which counts for nothing → DPD
                       from 30-06: 107, NPA. (The prototype, looking at the latest due on or
                       before the key date only, would have said 76 from 31-07.)
     70000013  Acme    interest due on the key date itself: not yet overdue → DPD 0, Standard
     70000014  Acme    first due after the key date → not listed */
const FLOWS = [
  flow({ Zflow: "1106", ...at("2026-01-01"), Zamt: 100000 }),
  flow({ Zflow: "1200", Zamt: 1000.5, ZaAmt: 400.25 }),
  flow({ Zflow: "1120", ...at("2027-01-01"), Zamt: 100000 }),
  flow({ ZdisburseRfha: "70000011", Zcustomer: "0700000122", Zflow: "1106", ...at("2026-02-01"), Zamt: 50000 }),
  flow({ ZdisburseRfha: "70000011", Zcustomer: "0700000122", Zflow: "1200", Zamt: 300, ZaAmt: 300, ZaFull: true, ZrecDate: "2026-09-28" }),
  flow({ ZdisburseRfha: "70000011", Zcustomer: "0700000122", Zflow: "1110", ...at("2026-08-31"), Zamt: 50000, ZaAmt: 50000, ZaFull: true, ZrecDate: "2026-08-31" }),
  flow({ ZdisburseRfha: "70000012", ZsanctionNo: "100360", Zflow: "1106", ...at("2026-03-01"), Zamt: 20000 }),
  flow({ ZdisburseRfha: "70000012", ZsanctionNo: "100360", Zflow: "1901", ...at("2026-07-01"), Zamt: 500 }),
  flow({ ZdisburseRfha: "70000012", ZsanctionNo: "100360", Zflow: "1200", ...at("2026-06-30"), Zamt: 250 }),
  flow({ ZdisburseRfha: "70000012", ZsanctionNo: "100360", Zflow: "1110", ...at("2026-07-31"), Zamt: 5000, ZaAmt: 5000, ZaFull: true, ZrecDate: "2026-10-20" }),
  flow({ ZdisburseRfha: "70000012", ZsanctionNo: "100360", Zflow: "1120", ...at("2027-03-01"), Zamt: 15000 }),
  flow({ ZdisburseRfha: "70000013", Zflow: "1106", ...at("2026-09-01"), Zamt: 9000 }),
  flow({ ZdisburseRfha: "70000013", Zflow: "1200", ...at("2026-10-15"), Zamt: 900 }),
  flow({ ZdisburseRfha: "70000013", Zflow: "1120", ...at("2027-09-01"), Zamt: 9000 }),
  flow({ ZdisburseRfha: "70000014", Zflow: "1106", ...at("2026-10-01"), Zamt: 7000 }),
  flow({ ZdisburseRfha: "70000014", Zflow: "1200", ...at("2026-10-31"), Zamt: 70 }),
];

test("the selection: Key Date mandatory; Customer No. and Disbursement No. one SAP number each, kept as typed", () => {
  // Each is one identifier, kept as typed: leading zeros stay.
  assert.deepEqual(dpdQuery({ keyDate: "2026-10-15", customer: " 0700000121 ", disbursement: " 0070000012 ", testRun: "true" }), {
    keyDate: "2026-10-15",
    customer: "0700000121",
    disbursement: "0070000012",
    testRun: true,
  });
  // The prototype's ranges and amount unit are not a filter here.
  assert.deepEqual(Object.keys(dpdQuery({ keyDate: "2026-10-15", custFrom: "1", custTo: "2", loanFrom: "3", unit: "1" })), ["keyDate", "customer", "disbursement", "testRun"]);
  assert.equal(dpdQuery({ keyDate: "2026-10-15" }).testRun, false);
  const refused = (q) => {
    try {
      dpdQuery(q);
    } catch (e) {
      return [e.status, e.message];
    }
    return null;
  };
  assert.deepEqual(refused({}), [400, "Key Date is mandatory."]);
  assert.deepEqual(refused({ keyDate: "15-10-2026" }), [400, "Key Date is mandatory."]);
  assert.deepEqual(refused({ keyDate: "2026-10-15", customer: "700-121" }), [400, "Customer No. must be letters and digits only, at most 10."]);
  assert.deepEqual(refused({ keyDate: "2026-10-15", customer: "07000001210" }), [400, "Customer No. must be letters and digits only, at most 10."]);
  assert.deepEqual(refused({ keyDate: "2026-10-15", disbursement: "7000-0012" }), [400, "Disbursement No. must be letters and digits only, at most 13."]);
  assert.deepEqual(refused({ keyDate: "2026-10-15", disbursement: "00000000700000" }), [400, "Disbursement No. must be letters and digits only, at most 13."]);
  assert.deepEqual(refused({ keyDate: "", customer: "7 1", disbursement: "70000010-1" }), [
    400,
    "Key Date is mandatory. Customer No. must be letters and digits only, at most 10. Disbursement No. must be letters and digits only, at most 13.",
  ]);
});

test("classification: the bands of config (the prototype's T010), DAYS_FROM ≤ DPD ≤ DAYS_TO, the last match winning", () => {
  assert.equal(policy.source, "RBI SMA / NPA (human, 2026-10-15)");
  const of = (dpd) => classify(dpd, policy.bands);
  assert.deepEqual([0, 1, 30, 31, 60, 61, 90, 91, 400].map(of), ["Standard", "SMA-0", "SMA-0", "SMA-1", "SMA-1", "SMA-2", "SMA-2", "NPA", "NPA"]);
  // Bands come from the config: a different set applies without a code change, as T010's rows would.
  const t010 = [
    { label: "Standard", daysFrom: 0, daysTo: 0 },
    { label: "Doubtful-1", daysFrom: 366, daysTo: 730 },
    { label: "Doubtful-2", daysFrom: 731, daysTo: 1095 },
  ];
  assert.deepEqual(
    [0, 400, 800].map((d) => classify(d, t010)),
    ["Standard", "Doubtful-1", "Doubtful-2"],
  );
  // A DPD no band covers is left unclassified, as the prototype leaves ZASSET_DESC blank.
  assert.equal(classify(45, t010), "");
  // Overlapping bands: the last wins, as the prototype's LOOP leaves it.
  assert.equal(
    classify(10, [
      { label: "A", daysFrom: 0, daysTo: 30 },
      { label: "B", daysFrom: 5, daysTo: 15 },
    ]),
    "B",
  );
});

test("the report: listed once the first due has come; DPD from the oldest due unpaid on the key date; overdue principal and interest; outstanding principal", () => {
  const r = report(FLOWS);
  assert.equal(r.keyDate, "2026-10-15");
  assert.deepEqual(
    r.rows.map((x) => [x.customerNo, x.customerName, x.disbursementNo, x.sanctionNo, x.oldestDueDate, x.dpd, x.classification, x.principal, x.overduePrincipal, x.interest]),
    [
      ["700000121", "Acme Infra Limited", "70000010", "", "2026-09-30", 15, "SMA-0", 100000, 0, 600.25],
      // Paid after the key date: unpaid then, so overdue; the fee counts for nothing; DPD from the oldest, 30-06.
      ["700000121", "Acme Infra Limited", "70000012", "100360", "2026-06-30", 107, "NPA", 20000, 5000, 250],
      // Due on the key date: not overdue yet.
      ["700000121", "Acme Infra Limited", "70000013", "", "", 0, "Standard", 9000, 0, 0],
      ["700000122", "Bharat Metals", "70000011", "100353", "", 0, "Standard", 0, 0, 0],
    ],
  );
  // The analysis is the rows summed: per band in the policy's order, and in total.
  assert.deepEqual(
    r.analysis.byClass.map((c) => [c.classification, c.range, c.accounts, c.principal, c.overduePrincipal, c.interest]),
    [
      ["Standard", "0", 2, 9000, 0, 0],
      ["SMA-0", "1–30", 1, 100000, 0, 600.25],
      ["SMA-1", "31–60", 0, 0, 0, 0],
      ["SMA-2", "61–90", 0, 0, 0, 0],
      ["NPA", "Above 90", 1, 20000, 5000, 250],
    ],
  );
  // No penal rate is given here: no DPD amount, never a 0 (tests/dpd-charges.test.mjs has them).
  assert.deepEqual(r.analysis.total, { accounts: 4, principal: 129000, overduePrincipal: 5000, interest: 850.25, overdueAmount: 5850.25, overdueAccounts: 2, maxDpd: 107, penalMonth: null, penalToDate: null, penalMissing: 4 });
  const sum = (k) => r.analysis.byClass.reduce((s, c) => s + c[k], 0);
  assert.deepEqual(
    [sum("accounts"), sum("principal"), sum("overduePrincipal"), sum("interest")],
    [r.rows.length, r.analysis.total.principal, r.analysis.total.overduePrincipal, r.analysis.total.interest],
  );
  // SAP leaves Zcurr blank: INR.
  assert.deepEqual(r.currencies, ["INR"]);
});

test("the report: a payment counts from its receipt date; a later key date ages the same dues; a past one lists nothing not yet due", () => {
  const disbursement = (keyDate, deal) => report(FLOWS, { keyDate }).rows.find((x) => x.disbursementNo === deal);
  // 70000012's principal of 31-07 was received on 20-10: unpaid until then, paid from that day.
  assert.deepEqual([disbursement("2026-10-19", "70000012").overduePrincipal, disbursement("2026-10-20", "70000012").overduePrincipal], [5000, 0]);
  // A part payment with no receipt date counts as SAP holds it now.
  assert.equal(disbursement("2026-10-01", "70000010").interest, 600.25);
  const later = report(FLOWS, { keyDate: "2027-03-31" });
  assert.deepEqual(
    later.rows.map((x) => [x.disbursementNo, x.dpd, x.classification, x.overduePrincipal, x.interest]),
    [
      ["70000010", 182, "NPA", 100000, 600.25],
      ["70000012", 274, "NPA", 15000, 250],
      ["70000013", 167, "NPA", 0, 900],
      // Its first due (31-10-2026) has come by now.
      ["70000014", 151, "NPA", 0, 70],
      ["70000011", 0, "Standard", 0, 0],
    ],
  );
  assert.deepEqual(report(FLOWS, { keyDate: "2025-12-31" }).rows, []);
});

test("the report: one Customer No. and one Disbursement No. (each as SAP matches it), alone or together", () => {
  const disbursements = (q) => report(FLOWS, q).rows.map((x) => x.disbursementNo);
  // Both blank: every disbursement.
  assert.deepEqual(disbursements({}), ["70000010", "70000012", "70000013", "70000011"]);
  // Customer No. only: SAP's number with or without its leading zeros is the same customer; another number is not.
  assert.deepEqual(disbursements({ customer: "0700000122" }), ["70000011"]);
  assert.deepEqual(disbursements({ customer: "700000122" }), ["70000011"]);
  assert.deepEqual(disbursements({ customer: "700000121" }), ["70000010", "70000012", "70000013"]);
  assert.deepEqual(disbursements({ customer: "70000012" }), [], "a prefix is not a match");
  assert.deepEqual(disbursements({ customer: "7000001210" }), []);
  // Disbursement No. only: T008's ZdisburseRfha, leading zeros or not.
  assert.deepEqual(disbursements({ disbursement: "70000012" }), ["70000012"]);
  assert.deepEqual(disbursements({ disbursement: "0070000012" }), ["70000012"]);
  assert.deepEqual(disbursements({ disbursement: "7000001" }), [], "a prefix is not a match");
  // Both: the disbursement, only if it is that customer's.
  assert.deepEqual(disbursements({ customer: "700000121", disbursement: "70000012" }), ["70000012"]);
  assert.deepEqual(disbursements({ customer: "700000122", disbursement: "70000012" }), []);
  // A disbursement SAP holds padded is found by the number as typed either way.
  const padded = FLOWS.map((f) => (f.ZdisburseRfha === "70000011" ? { ...f, ZdisburseRfha: "0000070000011" } : f));
  assert.deepEqual(
    report(padded, { disbursement: "70000011" }).rows.map((x) => x.disbursementNo),
    ["70000011"],
  );
  // The analysis is of the selection only.
  const one = report(FLOWS, { customer: "700000121" });
  assert.deepEqual([one.analysis.total.accounts, one.analysis.total.principal, one.analysis.total.interest], [3, 129000, 850.25]);
  const single = report(FLOWS, { disbursement: "70000012" });
  assert.deepEqual(
    [single.analysis.total.accounts, single.analysis.total.overduePrincipal, single.analysis.byClass.find((c) => c.classification === "NPA").accounts],
    [1, 5000, 1],
  );
  // Nothing matches: no rows, an analysis of zeros.
  const none = report(FLOWS, { disbursement: "80000000" });
  assert.deepEqual(
    [none.rows.length, none.analysis.total, none.currencies],
    [0, { accounts: 0, principal: 0, overduePrincipal: 0, interest: 0, overdueAmount: 0, overdueAccounts: 0, maxDpd: 0, penalMonth: null, penalToDate: null, penalMissing: 0 }, []],
  );
});

test("the report: a DPD no band covers is listed unclassified, and the analysis still adds up", () => {
  const gappy = {
    ...policy,
    bands: [
      { label: "Standard", daysFrom: 0, daysTo: 0 },
      { label: "Overdue", daysFrom: 100, daysTo: null },
    ],
  };
  const r = buildDpdReport({ flows: FLOWS, query: query(), policy: gappy, categoryOf, nameOf });
  assert.deepEqual(
    r.rows.map((x) => [x.disbursementNo, x.dpd, x.classification]),
    [
      ["70000010", 15, ""],
      ["70000012", 107, "Overdue"],
      ["70000013", 0, "Standard"],
      ["70000011", 0, "Standard"],
    ],
  );
  assert.deepEqual(
    r.analysis.byClass.map((c) => [c.classification, c.accounts]),
    [
      ["Standard", 2],
      ["Overdue", 1],
      ["", 1],
    ],
  );
});

test("the report: each disbursement's currency, and every currency the report holds", () => {
  const r = report(FLOWS.map((f) => (f.ZdisburseRfha === "70000011" ? { ...f, Zcurr: "usd" } : f)));
  assert.deepEqual(r.currencies, ["INR", "USD"]);
  assert.deepEqual(
    r.rows.map((x) => [x.disbursementNo, x.currency]),
    [
      ["70000010", "INR"],
      ["70000012", "INR"],
      ["70000013", "INR"],
      ["70000011", "USD"],
    ],
  );
});

test("the report: each row lists its overdue dues, read-only, for the penal charges; nothing else changes", () => {
  const r = report(FLOWS);
  const dues = (deal) => r.rows.find((x) => x.disbursementNo === deal).dues;
  // Principal and interest only, dated strictly before the key date, oldest first; the
  // disbursement (1106) and the fee (1901) are neither.
  assert.deepEqual(dues("70000012"), [
    { dueDate: "2026-06-30", payDate: "2026-06-30", flowType: "1200", kind: "interest", instalment: "", amount: 250, paid: 0 },
    // Paid in full (ZaFull) after the key date: all of it is recorded as paid now.
    { dueDate: "2026-07-31", payDate: "2026-07-31", flowType: "1110", kind: "principal", instalment: "", amount: 5000, paid: 5000 },
  ]);
  assert.deepEqual(dues("70000010").map((d) => [d.flowType, d.amount, d.paid]), [["1200", 1000.5, 400.25]]);
  // A due on the key date is not overdue: not listed.
  assert.deepEqual(dues("70000013"), []);
});

test("GET /api/reports/dpd refuses a bad selection, and a final run, before reading SAP", async () => {
  const ask = (q) => getDpdReport({ res: null, url: new URL(`http://localhost/api/reports/dpd?${q}`) });
  await assert.rejects(
    ask("keyDate=&customer=70-01&testRun=true"),
    (e) => e.status === 400 && /^Key Date is mandatory\. Customer No\. must be letters and digits only/.test(e.message),
  );
  // A final run would have to save the classification in SAP, which LAS cannot: refused, nothing read.
  await assert.rejects(ask("keyDate=2026-10-15&testRun=false"), (e) => e.status === 501 && e.message === FINAL_RUN);
  await assert.rejects(ask("keyDate=2026-10-15"), (e) => e.status === 501, "Test Run must be asked for");
});
