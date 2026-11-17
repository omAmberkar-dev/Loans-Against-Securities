import test from "node:test";
import assert from "node:assert/strict";
import { startFakeSap } from "./helpers/fake-sap.mjs";
import { loadServices } from "../server/integrations/sap/client.mjs";
import {
  drawdownProductTypes,
  F110_SET,
  INITIATE_F110,
  initiatePayment,
  keyOf,
  paymentMonitorFilter,
  paymentRowOf,
  readPaymentMonitor,
  splitPayments,
} from "../server/integrations/sap/payment-monitor.mjs";
import { postInitiatePayment } from "../server/controllers/payment-monitor.controller.mjs";
import { SAP_ROUTE_KEYS } from "../server/routes/sap-paths.mjs";
import { NAV } from "../src/layout/navigation.js";

/*
 * The Payment Monitor page (human, 2026-11-17), paying LAS's drawdown disbursements with F110 over
 * ZFS_SB_F110PAYMENT_O4_API. Against a fake gateway: no call here reaches SAP.
 */
let n = 0;
async function gateway(options, fn) {
  const fake = await startFakeSap(options);
  try {
    await fn({ fake, service: { ...fake.service, key: `paymon-test-${++n}`, timeoutMs: 2000 } });
  } finally {
    await fake.close();
  }
}

/* The business's reference (2026-11-17): TBB1 9990/0600000251/2027 line 002 for deal 70000069,
   paid by F110 2000000227 in run 20261117 IN002, as the service answers it. */
const PAID = {
  CompanyCode: "9990",
  AccountingDocument: "0600000251",
  FiscalYear: "2027",
  AccountingDocumentItem: "002",
  CompanyName: "9990 - XYZ Ltd",
  FinancialTransaction: "70000069",
  Partner: "700000762",
  PartnerName: "0700000762 - Brightpath Traders",
  ProductType: "23A",
  ProductTypeText: "23A - Loan Txn: Term Loans",
  TransactionType: "100",
  TransactionTypeText: "100 - Loan Given",
  StartDate: "2026-11-13",
  EndDate: "2027-11-13",
  DueDate: "2026-11-13",
  FlowType: "MM1106-",
  FlowTypeText: "Loan: Disbursement",
  Amount: 21000.0,
  Currency: "INR",
  AccountType: "D",
  Customer: "700000762",
  Supplier: "",
  PostingDate: "2026-11-13",
  NetDueDate: "2026-11-13",
  PaymentMethod: "T",
  PaymentBlockingReason: "",
  HouseBank: "HDF00",
  ClearingDocument: "2000000227",
  ClearingFiscalYear: "2027",
  ClearingDate: "2026-11-17",
};
/* An open supplier line (23E deal 80000000, TBB1 0600000217 line 001). */
const OPEN = {
  ...PAID,
  AccountingDocument: "0600000217",
  AccountingDocumentItem: "001",
  FinancialTransaction: "80000000",
  ProductType: "23E",
  Amount: 100000.0,
  AccountType: "K",
  Customer: "",
  Supplier: "700000762",
  PaymentMethod: "",
  HouseBank: "",
  ClearingDocument: "",
  ClearingFiscalYear: "0000",
  ClearingDate: null,
};
const ID_PAID = "9990|0600000251|2027|002";
const ID_OPEN = "9990|0600000217|2027|001";

test("config: the F110 service is registered, and the page sits below Prepayment", () => {
  const s = loadServices().get("f110Payment");
  assert.match(s.base, /\/sap\/opu\/odata4\/sap\/zfs_sb_f110payment_o4_api\/srvd_a2x\/sap\/zfs_sd_f110payment\/0001$/);
  assert.equal(s.client, "100");
  assert.ok(SAP_ROUTE_KEYS.has("GET /api/sap/payment-monitor"));
  assert.ok(SAP_ROUTE_KEYS.has("POST /api/sap/payment-monitor/initiate"));
  const ids = NAV.map((x) => x[0]);
  assert.equal(ids.indexOf("paymentmonitor"), ids.indexOf("prepaymentapproval") + 1);
  assert.ok(ids.indexOf("paymentmonitor") > ids.indexOf("prepayment"));
});

test("filter: the drawdown product types of config/product-types.json, and the company code", () => {
  assert.deepEqual(drawdownProductTypes(), ["23A", "23E", "23F"]);
  assert.equal(
    paymentMonitorFilter({ companyCode: "9990" }),
    "CompanyCode eq '9990' and (ProductType eq '23A' or ProductType eq '23E' or ProductType eq '23F')",
  );
  assert.throws(() => paymentMonitorFilter({ companyCode: "99' or 1" }), /company code/);
});

test("rows: the TBB1 line and who is paid; posted means F110's payment document cleared it", () => {
  const paid = paymentRowOf(PAID);
  assert.equal(paid.id, ID_PAID);
  assert.equal(paid.partnerName, "Brightpath Traders");
  assert.deepEqual([paid.accountType, paid.account, paid.paymentMethod], ["D", "700000762", "T"]);
  assert.deepEqual([paid.clearingDocument, paid.clearingFiscalYear, paid.clearingDate, paid.posted, paid.payable], ["2000000227", "2027", "2026-11-17", true, false]);
  const open = paymentRowOf(OPEN);
  assert.deepEqual([open.accountType, open.account, open.paymentMethod], ["K", "700000762", ""], "a supplier line, method from the master record");
  assert.deepEqual([open.clearingFiscalYear, open.clearingDate, open.posted, open.payable], ["", null, false, true]);
  assert.equal(paymentRowOf({ ...OPEN, PaymentBlockingReason: "A" }).payable, false, "a payment block: F110 will not pay");
  // DS4 sends the document and line without leading zeros (ALPHA, 2026-11-17); the id takes them back.
  assert.equal(paymentRowOf({ ...OPEN, AccountingDocument: "600000217", AccountingDocumentItem: "1" }).id, ID_OPEN);
  const { toPost, posted } = splitPayments([paid, open]);
  assert.deepEqual([toPost.map((r) => r.id), posted.map((r) => r.id)], [[ID_OPEN], [ID_PAID]]);
});

test("read: one filtered GET of F110Payment, split by tab", async () => {
  let asked;
  await gateway(
    {
      sets: {
        [F110_SET]: (url) => {
          asked = url;
          return { status: 200, body: { value: [PAID, OPEN] } };
        },
      },
    },
    async ({ service }) => {
      const r = await readPaymentMonitor(service, { companyCode: "9990" });
      assert.equal(asked.searchParams.get("$filter"), "CompanyCode eq '9990' and (ProductType eq '23A' or ProductType eq '23E' or ProductType eq '23F')");
      assert.match(asked.searchParams.get("$select"), /ClearingDocument/);
      assert.deepEqual(r.toPost.map((x) => x.id), [ID_OPEN]);
      assert.deepEqual(r.posted.map((x) => x.id), [ID_PAID]);
    },
  );
});

test("key: the row id is SAP's four-field key, checked before anything is sent", () => {
  assert.equal(keyOf(ID_OPEN), "CompanyCode='9990',AccountingDocument='0600000217',FiscalYear='2027',AccountingDocumentItem='001'");
  assert.throws(() => keyOf("9990|600000217|2027|1"), /Select a line to pay/);
  assert.throws(() => keyOf("9990|0600000217|2027|001') or ('1"), /Select a line to pay/);
});

test("Initiate payment: InitiateF110Payment per line in turn; the first refusal stops the rest", async () => {
  const lines = [ID_OPEN, "9990|0600000220|2027|001", "9990|0600000221|2027|001"];
  let k = 0;
  await gateway(
    {
      respond: () =>
        ++k === 2
          ? { status: 400, body: { error: { code: "ZFS_TRM_MSG/185", message: "F110 proposal 17.11.2026 LS002 did not propose item 600000220/1 (2027); see F110 exceptions" } } }
          : { status: 200, body: { ...OPEN, ClearingDocument: "2000000300" } },
    },
    async ({ fake, service }) => {
      await assert.rejects(initiatePayment(service, { ids: lines }), (e) => /^1 of 3 lines were sent to F110, then: SAP did not pay: F110 proposal .* did not propose/.test(e.message));
      assert.equal(fake.state.requests.length, 2, "the third line is not sent after a refusal");
      const [first] = fake.state.requests;
      assert.equal(first.method, "POST");
      assert.ok(first.path.endsWith(`/${F110_SET}(CompanyCode='9990',AccountingDocument='0600000217',FiscalYear='2027',AccountingDocumentItem='001')/${INITIATE_F110}`), first.path);
      assert.deepEqual(first.payload, {});
    },
  );
  await gateway({ respond: () => ({ status: 200, body: { ...OPEN, ClearingDocument: "2000000300" } }) }, async ({ service }) => {
    const r = await initiatePayment(service, { ids: [ID_OPEN] });
    assert.equal(r.row.clearingDocument, "2000000300");
    assert.equal(r.row.posted, true);
  });
  await assert.rejects(initiatePayment({}, { ids: [ID_OPEN, ID_OPEN] }), /selected twice/);
  await assert.rejects(initiatePayment({}, { ids: [] }), /Select a line to pay/);
});

test("Initiate payment: a lost answer is reported as maybe-paid and not retried", async () => {
  await gateway({ respond: () => ({ status: 504, body: { error: { message: "Gateway timeout" } } }) }, async ({ fake, service }) => {
    await assert.rejects(initiatePayment(service, { ids: [ID_OPEN] }), (e) => e.status === 503 && /may or may not have paid/.test(e.message));
    assert.equal(fake.state.requests.length, 1);
  });
});

test("Initiate payment is the checker's: a maker is refused before SAP is called", async () => {
  await assert.rejects(postInitiatePayment({ req: null, res: null, user: { role: "maker" } }), (e) => e.status === 403);
});
