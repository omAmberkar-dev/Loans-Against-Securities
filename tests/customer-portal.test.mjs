import test from "node:test";
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { startFakeSap } from "./helpers/fake-sap.mjs";

/*
 * The customer journey API (controllers/customer-portal.controller.mjs) through the real
 * request pipeline (server/app.mjs) against a stand-in SAP gateway: the portal's key is
 * required instead of a session, everything is scoped to the business partner PORTAL-<id>
 * names, another customer's document is refused, the PDFs are PDFs, and neither a remark,
 * a SAP user nor SAP's error text reaches the portal.
 */
const KEY = "test-journey-key";
let sanctionFailure = null; // { status, body } LasSanction answers instead of its rows

const sanction = (srNo, status, customer, name, extra = {}) => ({
  CompanyCode: "1000",
  SrNo: srNo,
  Status: status,
  CustomerCode: customer,
  CustomerName: name,
  CustomerType: "Corporate",
  LoanType: "LAS",
  RequestedAmount: "5000000.00",
  Currency: "INR",
  StartDate: "2026-09-01",
  EndDate: "2027-08-31",
  ProposalDate: "2026-08-25",
  PenalInterest: "2.00",
  SanctionNo: status === "02" ? `1004${srNo}` : "",
  CreatedDate: "2026-08-25",
  CreatedTime: "10:00:00",
  CreatedBy: "FS_DEV",
  ChangedDate: "2026-08-28",
  ChangedTime: "11:00:00",
  ChangedBy: "FS_DEV",
  _Collateral: [],
  ...extra,
});
const drawdown = (srNo, sanctionNo, transactionNo, status, extra = {}) => ({
  CompanyCode: "1000",
  SrNo: srNo,
  SanctionNo: sanctionNo,
  DrawdownAmount: "1000000.00",
  StartDate: "2026-09-01",
  EndDate: "2027-02-28",
  ProductType: "LAS",
  InterestCategory: "",
  InterestRate: "9.2500",
  InterestFrequency: "",
  TransactionNo: transactionNo,
  Status: status,
  CreatedDate: "2026-09-01",
  CreatedTime: "09:00:00",
  CreatedBy: "FS_DEV",
  ...extra,
});
const flow = (deal, type, category, due, posted, amount) => ({
  CompanyCode: "1000",
  FinancialTransaction: deal,
  FinancialInstrumentActivity: 2,
  FinTransFlowCreationDate: "2026-09-01",
  FinTransFlowCreationTime: "09:00:00",
  FinTransFlowNumber: `${type}${due}`,
  FinancialInstrumentProductType: "23A",
  FinTransFlowCategory: category,
  FinTransFlowType: type,
  FinTransFlowPaytAmt: amount,
  FinTransFlowPaytAmtCrcy: "INR",
  FinTransFlowPaymentDueDate: due,
  FinTransFlowPostingStatus: posted ? "2" : "0",
});

/* Customer 100440 is portal application 84; 100500 is portal application 85; 100600 is 86. */
const SANCTIONS = [
  sanction("11", "02", "100440", "Osprey Security Solutions"),
  sanction("12", "01", "100440", "Osprey Security Solutions", { CreatedDate: "2026-10-20" }),
  sanction("21", "02", "100500", "Kestrel Traders"),
  // Heron's: returned to the maker, updated and resent, not approved, and approved.
  sanction("31", "04", "100600", "Heron Fabrics", { CreatedDate: "2026-10-20", ChangedDate: "2026-10-30" }),
  sanction("32", "01", "100600", "Heron Fabrics", { CreatedDate: "2026-10-20", ChangedDate: "2026-10-29" }),
  sanction("33", "03", "100600", "Heron Fabrics", { CreatedDate: "2026-10-10", ChangedDate: "2026-10-12" }),
  sanction("34", "02", "100600", "Heron Fabrics", { CreatedDate: "2026-09-01", ChangedDate: "2026-09-03" }),
];
const DRAWDOWNS = [
  drawdown("501", "100411", "23000068", "02"),
  drawdown("502", "100411", "", "01", { CreatedDate: "2026-10-01" }),
  drawdown("503", "100411", "", "03", { Remark: "Checker: margin shortfall, internal only" }),
  drawdown("601", "100421", "23000099", "02"),
  drawdown("701", "100434", "", "04", { CreatedDate: "2026-10-25", ChangedDate: "2026-10-27", ChangedTime: "10:00:00", Remark: "Checker: wrong rate, internal" }),
  drawdown("702", "100434", "", "01", { CreatedDate: "2026-10-25", ChangedDate: "2026-10-28", ChangedTime: "10:00:00" }),
  drawdown("703", "100434", "23000077", "02", { CreatedDate: "2026-09-04", ChangedDate: "2026-09-04", ChangedTime: "12:00:00" }),
];
const FLOWS = [
  flow("23000068", "1106", "10", "2026-09-01", true, "1000000.00"),
  flow("23000068", "1200", "30", "2026-09-30", true, "7602.74"),
  flow("23000068", "1200", "30", "2099-12-31", false, "7602.74"),
  flow("23000099", "1106", "10", "2026-09-01", true, "1000000.00"),
  flow("23000099", "1200", "30", "2026-09-30", true, "7602.74"),
  flow("23000077", "1106", "10", "2026-09-05", true, "1000000.00"),
  flow("23000077", "1200", "30", "2026-10-05", true, "7602.74"),
];
const v4 = (value) => ({ status: 200, body: { value } });

const sap = await startFakeSap({
  existing: [
    { BusinessPartner: "100440", BusinessPartnerIDByExtSystem: "PORTAL-84" },
    { BusinessPartner: "100500", BusinessPartnerIDByExtSystem: "PORTAL-85" },
    { BusinessPartner: "100600", BusinessPartnerIDByExtSystem: "PORTAL-86" },
  ],
  sets: {
    LasSanction: () => sanctionFailure || v4(SANCTIONS),
    LasDrawdown: () => v4(DRAWDOWNS),
    TreasuryFlow: (url) => v4(FLOWS.filter((f) => (url.searchParams.get("$filter") || "").includes(`'${f.FinancialTransaction}'`))),
    FlowType: () =>
      v4([
        { FlowType: "1106", FlowTypeName: "Disbursement", FlowCategory: "10" },
        { FlowType: "1200", FlowTypeName: "Interest", FlowCategory: "30" },
      ]),
    ProductType: () => v4([{ ProductType: "LAS", ProductTypeName: "Loan Txn: LAS" }]),
  },
});
const dir = mkdtempSync(path.join(tmpdir(), "las-journey-"));
process.env.SAP_SERVICES_CONFIG = path.join(dir, "sap-services.json");
process.env.SAP_DS4_100_NIIF_PASSWORD = "test-sap-password";
process.env.PORTAL_JOURNEY_KEY = KEY;
const service = (name) => ({ kind: "odata", auth: "sap-ds4", client: "100", tlsVerify: false, timeoutMs: 2000, base: `${sap.base}/${name}` });
writeFileSync(
  process.env.SAP_SERVICES_CONFIG,
  JSON.stringify({
    auth: { "sap-ds4": { kind: "basic", systemId: "TEST", user: "test", passwordEnv: "SAP_DS4_100_NIIF_PASSWORD" } },
    services: {
      bp: service("bp"),
      lasSanction: service("lasSanction"),
      lasDrawdown: service("lasDrawdown"),
      trmFlowPost: service("trmFlowPost"),
      trmMaster: service("trmMaster"),
      lasAllocation: { ...service("lasAllocation"), defaults: { GstFlowTypes: { cgst: "1916", sgst: "1917", igst: "1915" } } },
    },
  }),
);
const { handleRequest } = await import("../server/app.mjs");
const las = createServer(handleRequest);
await new Promise((r) => las.listen(0, "127.0.0.1", r));
const base = `http://127.0.0.1:${las.address().port}/api/customer-portal`;
test.after(() => {
  las.close();
  sap.close();
});

const call = (path, key = KEY) => fetch(`${base}${path}`, { headers: key ? { "X-Portal-Key": key } : {} });
const journey = async (portalId) => (await call(`/journey?portalId=${portalId}`)).json();

test("the portal's key is required instead of a session", async () => {
  assert.equal((await call("/journey?portalId=84", null)).status, 401);
  const wrong = await call("/journey?portalId=84", "not-the-key");
  assert.equal(wrong.status, 401);
  assert.match((await wrong.json()).error, /X-Portal-Key/);
  assert.equal((await call("/journey?portalId=abc")).status, 400);
  // Without the key the document path is refused too, before anything is read.
  assert.equal((await call("/documents/sanction/1000-11?portalId=84", null)).status, 401);
});

test("the journey is the customer's own sanctions, drawdowns and invoices, in plain words", async () => {
  const j = await journey(84);
  assert.equal(j.onboarded, true);
  assert.equal(j.customerNo, "100440");
  assert.deepEqual(
    j.sanctions.map((s) => [s.id, s.statusLabel, s.hasDocument]),
    [
      ["1000-12", "Under review", false],
      ["1000-11", "Approved", true],
    ],
  );
  assert.deepEqual(Object.fromEntries(j.drawdowns.map((d) => [d.id, d.statusLabel])), {
    "1000-501": "Amount disbursed",
    "1000-502": "Requested",
    "1000-503": "Not approved",
  });
  assert.equal(j.invoices.length, 1);
  assert.equal(j.invoices[0].title, "Dues for Sep 2026");
  assert.equal(j.invoices[0].amount, 7602.74);
  // The number of flows behind it, as LAS's Invoicing report counts them beside the invoices and their amount.
  assert.equal(j.invoices[0].flows, 1);
  // Every sanction carries its security pledge block (customer-pledge.mjs). TPI is not read under test, so none claims a pledge it cannot prove:
  // "unknown", no dates, no securities; the journey itself is unharmed.
  for (const s of j.sanctions) assert.deepEqual(s.pledge, { state: "unknown", initiatedOn: "", pledgedOn: "", lines: [] });
  assert.deepEqual(
    j.steps.map((s) => [s.key, s.state]),
    [
      ["onboarding", "done"],
      ["application", "done"],
      ["sanction", "done"],
      ["drawdown", "done"],
      ["invoices", "done"],
    ],
  );
  // Nothing of the other customer's, and no remark or SAP user.
  const raw = JSON.stringify(j);
  assert.ok(!raw.includes("Kestrel") && !raw.includes("23000099") && !raw.includes("100421"));
  assert.ok(!raw.includes("margin shortfall") && !raw.includes("FS_DEV"));
});

const steps = (x) => x.stageHistory.map((s) => [s.key, s.on]);

test("each sanction and drawdown carries its stage and the dated steps that led there", async () => {
  const j = await journey(84);
  const sanction = Object.fromEntries(j.sanctions.map((s) => [s.id, s]));
  assert.equal(sanction["1000-12"].stage, "with_checker");
  assert.equal(sanction["1000-12"].stageLabel, "With the checker for approval");
  // Changed before it was created (SAP's stamp of an older row): no "updated" step.
  assert.deepEqual(steps(sanction["1000-12"]), [
    ["raised", "2026-10-20"],
    ["with_checker", "2026-10-20"],
  ]);
  assert.equal(sanction["1000-11"].stage, "approved");
  assert.deepEqual(steps(sanction["1000-11"]), [
    ["raised", "2026-08-25"],
    ["with_checker", "2026-08-25"],
    ["approved", "2026-08-28"],
  ]);
  assert.equal(sanction["1000-11"].stageHistory[0].label, "Raised by your relationship manager");
  const drawdown = Object.fromEntries(j.drawdowns.map((d) => [d.id, d]));
  // Approved without a change date in SAP: the step is there, undated; disbursed on the paid-out flow's date.
  assert.equal(drawdown["1000-501"].stage, "disbursed");
  assert.deepEqual(steps(drawdown["1000-501"]), [
    ["raised", "2026-09-01"],
    ["with_checker", "2026-09-01"],
    ["approved", ""],
    ["disbursed", "2026-09-01"],
  ]);
  assert.equal(drawdown["1000-502"].stage, "with_checker");
  assert.equal(drawdown["1000-503"].stage, "not_approved");
  assert.deepEqual(drawdown["1000-503"].stageHistory.at(-1), { key: "not_approved", label: "Not approved", on: "" });
});

test("returns to the maker, resubmissions and settled drawdowns show as stages, without SAP's remarks", async () => {
  const j = await journey(86);
  const sanction = Object.fromEntries(j.sanctions.map((s) => [s.id, s]));
  assert.equal(sanction["1000-31"].stage, "returned_to_maker");
  assert.equal(sanction["1000-31"].statusLabel, "Under review"); // the status the page shows is unchanged
  assert.deepEqual(steps(sanction["1000-31"]).at(-1), ["returned_to_maker", "2026-10-30"]);
  assert.deepEqual(steps(sanction["1000-32"]), [
    ["raised", "2026-10-20"],
    ["with_checker", "2026-10-20"],
    ["resubmitted", "2026-10-29"],
  ]);
  assert.equal(sanction["1000-32"].stage, "with_checker");
  assert.deepEqual([sanction["1000-33"].stage, ...steps(sanction["1000-33"]).at(-1)], ["not_approved", "not_approved", "2026-10-12"]);
  assert.deepEqual([sanction["1000-34"].stage, ...steps(sanction["1000-34"]).at(-1)], ["approved", "approved", "2026-09-03"]);
  const drawdown = Object.fromEntries(j.drawdowns.map((d) => [d.id, d]));
  assert.equal(drawdown["1000-701"].stage, "returned_to_maker");
  assert.equal(drawdown["1000-701"].statusLabel, "Requested");
  assert.deepEqual(steps(drawdown["1000-701"]).at(-1), ["returned_to_maker", "2026-10-27"]);
  assert.deepEqual(steps(drawdown["1000-702"]).at(-1), ["resubmitted", "2026-10-28"]);
  assert.equal(drawdown["1000-703"].stage, "settled");
  assert.deepEqual(steps(drawdown["1000-703"]).slice(2), [
    ["approved", "2026-09-04"],
    ["disbursed", "2026-09-05"],
    ["settled", "2026-10-05"],
  ]);
  // Only the portal's own words: no remark, SAP user or another customer's record.
  const labels = new Set([...j.sanctions, ...j.drawdowns].flatMap((x) => x.stageHistory.map((s) => s.label)));
  for (const label of labels) assert.match(label, /^(Raised by your relationship manager|Sent to the checker for approval|Updated and sent to the checker again|Returned to your relationship manager for correction|Approved|Not approved|Amount disbursed|Settled)$/);
  const raw = JSON.stringify(j);
  assert.ok(!raw.includes("wrong rate") && !raw.includes("FS_DEV") && !raw.includes("Osprey") && !raw.includes("Remark"));
});

test("a customer without a SAP business partner yet is not onboarded", async () => {
  const j = await journey(99);
  assert.equal(j.onboarded, false);
  assert.deepEqual(j.sanctions, []);
});

test("each document is the customer's PDF; another customer's or an unissued one is refused", async () => {
  const j = await journey(84);
  for (const path of ["/documents/sanction/1000-11", "/documents/drawdown/1000-501", `/documents/invoice/${j.invoices[0].id}`]) {
    const r = await call(`${path}?portalId=84`);
    assert.equal(r.status, 200, path);
    assert.equal(r.headers.get("content-type"), "application/pdf");
    assert.match(r.headers.get("content-disposition"), /^inline; filename="\w[\w.-]*\.pdf"$/);
    assert.equal(Buffer.from(await r.arrayBuffer()).subarray(0, 5).toString(), "%PDF-");
  }
  // Kestrel's sanction and drawdown exist, but not for portal customer 84.
  assert.equal((await call("/documents/sanction/1000-21?portalId=84")).status, 404);
  assert.equal((await call("/documents/drawdown/1000-601?portalId=84")).status, 404);
  assert.equal((await call("/documents/sanction/1000-21?portalId=85")).status, 200);
  // Not approved: no memo yet.
  assert.equal((await call("/documents/sanction/1000-12?portalId=84")).status, 404);
  assert.equal((await call("/documents/drawdown/1000-502?portalId=84")).status, 404);
  assert.equal((await call("/documents/receipt/1000-11?portalId=84")).status, 404);
  // Kestrel's invoice is Kestrel's alone: listed for 85, refused for 84.
  const theirs = (await journey(85)).invoices[0];
  assert.ok(theirs && !j.invoices.some((i) => i.id === theirs.id));
  assert.equal((await call(`/documents/invoice/${theirs.id}?portalId=84`)).status, 404);
  assert.equal((await call(`/documents/invoice/${theirs.id}?portalId=85`)).status, 200);
});

test("another customer's journey holds only their own rows", async () => {
  const j = await journey(85);
  assert.deepEqual(j.sanctions.map((s) => s.id), ["1000-21"]);
  assert.deepEqual(j.drawdowns.map((d) => d.id), ["1000-601"]);
  assert.ok(j.invoices.every((i) => i.drawdownNo === "23000099"));
  const raw = JSON.stringify(j);
  for (const leak of ["Osprey", "Heron", "23000068", "23000077", "100411", "100434"]) assert.ok(!raw.includes(leak), `leaked ${leak}`);
});

test("SAP's failure reaches the portal as a plain 503, without SAP's text", async (t) => {
  sanctionFailure = { status: 500, body: { error: { message: "ZFS_LAS_WEB_T001 dump in CL_SADL_GW" } } };
  t.after(() => (sanctionFailure = null));
  const errors = [];
  t.mock.method(console, "error", (m) => errors.push(m));
  const r = await call("/journey?portalId=84");
  assert.equal(r.status, 503);
  const { error } = await r.json();
  assert.ok(!error.includes("ZFS_") && !error.includes("SAP"), error);
  assert.ok(errors.some((m) => String(m).includes("CUSTOMER_PORTAL_FAILED")));
});
