import test from "node:test";
import assert from "node:assert/strict";
import { startFakeSap } from "./helpers/fake-sap.mjs";
import { loadServices } from "../server/integrations/sap/client.mjs";
import {
  drawdownProductTypes,
  INITIATE_PAYMENT,
  initiatePayment,
  paymentMonitorFilter,
  paymentRowOf,
  readPaymentMonitor,
  splitPayments,
} from "../server/integrations/sap/payment-monitor.mjs";
import { postInitiatePayment } from "../server/controllers/payment-monitor.controller.mjs";
import { SAP_ROUTE_KEYS } from "../server/routes/sap-paths.mjs";
import { NAV } from "../src/layout/navigation.js";

/*
 * The Payment Monitor page (human, 2026-11-17), after ZFS_DEMO_R010, over
 * ZFS_SB_PAYMENTMONITOR_O4_API. Against a fake gateway: no call here reaches SAP.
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

/* A row as DS4 answered it (2026-10-10, company 9800), product type made a LAS one. */
const SAP_ROW = {
  PositionGuid: "5254001f-e7a2-1fd1-a0d1-cf9d829da000",
  CompanyCode: "9990",
  CompanyName: "9990 - NIIF Infrastructure Finance",
  FinancialTransaction: "80000004",
  ActivityText: "Contract settlement",
  Partner: "9801",
  PartnerName: "0000009801 - Motherson Global Inv BV",
  ProductType: "23A",
  ProductTypeText: "23A - LAS Term Loan",
  TransactionType: "100",
  TransactionTypeText: "100 - Loan Given",
  StartDate: "2026-11-13",
  EndDate: "2027-11-13",
  DueDate: "2026-11-13",
  FlowType: "MM1106-",
  FlowTypeText: "Loan: Disbursement",
  Amount: 100000.0,
  Currency: "INR",
  AccountingDocument: "600000223",
  FiscalYear: "2026",
  PaymentRequest: "",
  PaymentDueDate: null,
  PayeeName: "",
  HouseBank: "",
  ClearingDate: null,
  ClearingDocument: "",
};

test("config: the service is registered, and the page sits below Prepayment", () => {
  const s = loadServices().get("paymentMonitor");
  assert.match(s.base, /\/sap\/opu\/odata4\/sap\/zfs_sb_paymentmonitor_o4_api\/srvd_a2x\/sap\/zfs_sd_paymentmonitor\/0001$/);
  assert.equal(s.client, "100");
  assert.ok(SAP_ROUTE_KEYS.has("GET /api/sap/payment-monitor"));
  assert.ok(SAP_ROUTE_KEYS.has("POST /api/sap/payment-monitor/initiate"));
  const ids = NAV.map((x) => x[0]);
  assert.ok(ids.indexOf("paymentmonitor") > ids.indexOf("prepayment"));
  assert.equal(ids.indexOf("paymentmonitor"), ids.indexOf("prepaymentapproval") + 1);
});

test("filter: the drawdown product types of config/product-types.json, and the company code", () => {
  assert.deepEqual(drawdownProductTypes(), ["23A", "23E", "23F"]);
  assert.equal(
    paymentMonitorFilter({ companyCode: "9990" }),
    "CompanyCode eq '9990' and (ProductType eq '23A' or ProductType eq '23E' or ProductType eq '23F')",
  );
  assert.equal(paymentMonitorFilter({}), "(ProductType eq '23A' or ProductType eq '23E' or ProductType eq '23F')");
  assert.throws(() => paymentMonitorFilter({ companyCode: "99' or 1" }), /company code/);
});

test("rows: SAP's names without their codes; posted means a clearing document (R010)", () => {
  const open = paymentRowOf(SAP_ROW);
  assert.equal(open.deal, "80000004");
  assert.equal(open.partnerName, "Motherson Global Inv BV");
  assert.equal(open.companyName, "NIIF Infrastructure Finance");
  assert.equal(open.productTypeName, "LAS Term Loan");
  assert.equal(open.amount, 100000);
  assert.equal(open.paymentDueDate, null);
  assert.equal(paymentRowOf({ ...SAP_ROW, AccountingDocument: "", FiscalYear: "0" }).fiscalYear, "", "no TRM document: no year");
  assert.equal(open.posted, false);
  assert.equal(open.payable, false, "no payment request: nothing to pay");
  const requested = paymentRowOf({ ...SAP_ROW, PaymentRequest: "0000000003" });
  assert.equal(requested.payable, true);
  const paid = paymentRowOf({ ...SAP_ROW, PositionGuid: "x", PaymentRequest: "0000000003", ClearingDocument: "1500000001", ClearingDate: "2026-11-14" });
  assert.equal(paid.posted, true);
  assert.equal(paid.payable, false);
  const { toPost, posted } = splitPayments([paid, requested, open]);
  assert.equal(toPost.length, 2);
  assert.deepEqual(posted, [paid]);
});

test("read: one filtered GET of PaymentMonitor, split by tab", async () => {
  let asked;
  const paid = { ...SAP_ROW, PositionGuid: "5254001f-e7a2-1fd1-a0d1-cf9d829da001", PaymentRequest: "3", ClearingDocument: "1500000001" };
  await gateway(
    {
      sets: {
        PaymentMonitor: (url) => {
          asked = url;
          return { status: 200, body: { value: [SAP_ROW, paid] } };
        },
      },
    },
    async ({ service }) => {
      const r = await readPaymentMonitor(service, { companyCode: "9990" });
      assert.equal(asked.searchParams.get("$filter"), "CompanyCode eq '9990' and (ProductType eq '23A' or ProductType eq '23E' or ProductType eq '23F')");
      assert.match(asked.searchParams.get("$select"), /ClearingDocument/);
      assert.deepEqual(r.productTypes, ["23A", "23E", "23F"]);
      assert.deepEqual(r.toPost.map((x) => x.id), [SAP_ROW.PositionGuid]);
      assert.deepEqual(r.posted.map((x) => x.id), [paid.PositionGuid]);
    },
  );
});

test("Initiate payment: the bound action on the flow's key; SAP's refusal is shown", async () => {
  await gateway({ respond: () => ({ status: 200, body: { ...SAP_ROW, PaymentRequest: "3", ClearingDocument: "1500000009" } }) }, async ({ fake, service }) => {
    const r = await initiatePayment(service, { id: SAP_ROW.PositionGuid });
    const [sent] = fake.state.requests;
    assert.equal(sent.method, "POST");
    assert.ok(sent.path.endsWith(`/PaymentMonitor(PositionGuid=${SAP_ROW.PositionGuid})/${INITIATE_PAYMENT}`), sent.path);
    assert.deepEqual(sent.payload, {});
    assert.equal(r.row.clearingDocument, "1500000009");
  });
  await gateway(
    { respond: () => ({ status: 400, body: { error: { code: "ZFS_TRM_MSG/112", message: "No payment request exists for this flow" } } }) },
    async ({ service }) => {
      await assert.rejects(initiatePayment(service, { id: SAP_ROW.PositionGuid }), /SAP did not start the payment: No payment request exists/);
    },
  );
  await assert.rejects(initiatePayment({}, { id: "not-a-guid" }), /Select a flow to pay/);
});

test("Initiate payment for a transaction: each selected flow in turn; the first refusal stops the rest", async () => {
  const G = ["5254001f-e7a2-1fd1-a0d1-cf9d829da00a", "5254001f-e7a2-1fd1-a0d1-cf9d829da00b", "5254001f-e7a2-1fd1-a0d1-cf9d829da00c"];
  let n = 0;
  await gateway(
    {
      respond: () =>
        ++n === 2
          ? { status: 400, body: { error: { code: "ZFS_TRM_MSG/113", message: "Flow already paid" } } }
          : { status: 200, body: { ...SAP_ROW, PositionGuid: G[n - 1], PaymentRequest: "3", ClearingDocument: "15" } },
    },
    async ({ fake, service }) => {
      await assert.rejects(initiatePayment(service, { ids: G }), (e) => /^1 of 3 flows were sent to SAP's payment run, then: SAP did not start the payment: Flow already paid$/.test(e.message));
      assert.equal(fake.state.requests.length, 2, "the third flow is not sent after a refusal");
      assert.ok(fake.state.requests[0].path.includes(G[0]) && fake.state.requests[1].path.includes(G[1]));
    },
  );
  n = 0;
  await gateway({ respond: () => ({ status: 200, body: { ...SAP_ROW, PositionGuid: G[n++], PaymentRequest: "3", ClearingDocument: "15" } }) }, async ({ service }) => {
    const r = await initiatePayment(service, { ids: G.slice(0, 2) });
    assert.deepEqual(r.rows.map((x) => x.id), G.slice(0, 2));
  });
  await assert.rejects(initiatePayment({}, { ids: [G[0], G[0]] }), /selected twice/);
  await assert.rejects(initiatePayment({}, { ids: [] }), /Select a flow to pay/);
});

test("rows carry the payment request's bank details for the payment sheet", () => {
  const r = paymentRowOf({ ...SAP_ROW, PaymentRequest: "3", HouseBank: "HDFC1", AccountId: "ACC1", PayerAccount: "1234", PayeeAccount: "9876", PayeeBankKey: "HDFC0001", PartnerBankType: "0001", PayeeBankCountry: "IN", AccountHolder: "NIIF", PayeeName: "Motherson" });
  assert.deepEqual(
    [r.houseBank, r.accountId, r.payerAccount, r.payeeAccount, r.bankKey, r.partnerBank, r.bankCountry, r.accountHolder, r.payeeName],
    ["HDFC1", "ACC1", "1234", "9876", "HDFC0001", "0001", "IN", "NIIF", "Motherson"],
  );
});

test("Initiate payment is the checker's: a maker is refused before SAP is called", async () => {
  await assert.rejects(postInitiatePayment({ req: null, res: null, user: { role: "maker" } }), (e) => e.status === 403);
});
