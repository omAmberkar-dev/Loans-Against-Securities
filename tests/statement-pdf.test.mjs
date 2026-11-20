import test from "node:test";
import assert from "node:assert/strict";
import { buildStatement } from "../server/services/account-statement.mjs";
import { statementFileName, statementPdf, tenureText } from "../src/pages/reports/statementPdf.js";

const policy = { paidOutCategories: ["10"], principalCategories: ["11", "12", "13"], interestCategories: ["20"] };
const CATS = { 1100: "10", 1110: "11", 1200: "20", 1901: "30" };
const flow = (Zflow, date, Zamt, extra = {}) => ({ Zbukrs: "9990", ZdisburseRfha: "0000000011", Zflow, ZflowDesc: { 1100: "Disbursement", 1110: "Principal repayment", 1200: "Interest", 1901: "Processing fee" }[Zflow], ZpayDate: date, ZdueDate: date, Zamt, ZaAmt: 0, ZtransFlow: "1", ...extra });
const account = { deals: ["11"], companyCode: "9990", sanctionNo: "100118", customerName: "ACME IND", customerNo: "700000764", drawdowns: 1, sanctioned: 150e7, disbursed: 100e7, rate: 8, rateType: "Floating", tenureMonths: 120, endDate: "2036-03-31", repaymentFrequency: "Quarterly", currency: "INR" };
const monthly = (n) => Array.from({ length: n }, (_, i) => flow("1200", `${2026 + Math.floor((i + 3) / 12)}-${String(((i + 3) % 12) + 1).padStart(2, "0")}-28`, 1e6 + i));
const make = (n) =>
  buildStatement({
    flows: [flow("1100", "2026-04-01", -100e7), ...monthly(n)],
    receipts: [],
    query: { from: "2026-04-01", to: "2030-12-31" },
    categoryOf: (t) => CATS[t] || "",
    policy,
    account,
  });
const text = (bytes) => Buffer.from(bytes).toString("latin1");

test("the statement PDF is a PDF that carries the account, the entries and the summaries", () => {
  const r = make(6);
  const bytes = statementPdf(r);
  const s = text(bytes);
  assert.ok(s.startsWith("%PDF-1.4"));
  assert.ok(s.trimEnd().endsWith("%%EOF"));
  for (const want of ["Statement of Account", "ACME IND", "Loan Account No.", "Sanctioned Amount", "10 Years", "Opening balance", "Loan disbursement", "Closing balance", "Outstanding Summary", "Repayment Summary", "Page 1 of 1"])
    assert.ok(s.includes(want), `missing ${want}`);
  assert.match(s, /MediaBox \[0 0 841\.89 595\.28\]/, "landscape A4");
});

test("a long statement runs over pages, each numbered of the total, with its summaries last", () => {
  const r = make(90);
  const s = text(statementPdf(r));
  const pages = (s.match(/\/Type \/Page /g) || []).length;
  assert.ok(pages >= 3, `pages ${pages}`);
  assert.ok(s.includes(`Page ${pages} of ${pages}`));
  assert.equal((s.match(/Outstanding Summary/g) || []).length, 1, "summaries once");
  assert.ok(s.indexOf("Outstanding Summary") > s.lastIndexOf("Closing balance") - 1);
});

test("crores shows the amounts in crores, and the file is named by facility and period", () => {
  const r = make(3);
  assert.ok(text(statementPdf(r, { unit: "crores" })).includes("INR crores"));
  assert.equal(statementFileName(r), "Statement_of_Account_100118_2026-04-01_to_2030-12-31.pdf");
});

test("tenure reads in months under a year and in years and months from one", () => {
  assert.deepEqual([6, 12, 18, 120, 0].map(tenureText), ["6 Months", "1 Year", "1 Year 6 Months", "10 Years", "-"]);
});
