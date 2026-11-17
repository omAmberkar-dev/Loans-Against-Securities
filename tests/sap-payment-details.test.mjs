import test from "node:test";
import assert from "node:assert/strict";
import { startFakeSap } from "./helpers/fake-sap.mjs";
import { loadServices } from "../server/integrations/sap/client.mjs";
import { buildPaymentDetail, ensurePaymentDetails, paymentDetailsConfig, PAYMENT_DETAIL_SET } from "../server/integrations/sap/payment-details.mjs";

/*
 * A drawdown deal's payment details on the checker's Approve (human, 2026-11-17: as deal
 * 9990/70000069, whose TBB1 credited the borrower and whose F110 payment is 2000000227). Against a
 * fake gateway: no call here reaches SAP.
 */
let n = 0;
async function gateway(options, fn) {
  const fake = await startFakeSap(options);
  try {
    await fn({ fake, service: { ...fake.service, key: `paydet-test-${++n}`, timeoutMs: 2000, defaults: loadServices().get("trmDealItem").defaults } });
  } finally {
    await fake.close();
  }
}

test("config: 9990 gets deal 70000069's details; a company code without them gets none", () => {
  const d = loadServices().get("trmDealItem").defaults;
  assert.deepEqual(paymentDetailsConfig(d, "9990"), { houseBank: "HDF00", accountId: "INR01", paymentMethod: "T", currency: "INR" });
  assert.equal(paymentDetailsConfig(d, "1000"), null);
  assert.throws(() => paymentDetailsConfig({ PaymentDetails: { 9990: { HouseBank: "HDF00" } } }, "9990"), /lacks AccountId, PaymentMethod, Currency/);
});

test("body: as SAP holds deal 70000069's details (VTBZV), payer the borrower", () => {
  const c = paymentDetailsConfig(loadServices().get("trmDealItem").defaults, "9990");
  assert.deepEqual(buildPaymentDetail("9990", "80000013", "-", "700000762", c), {
    CompanyCode: "9990",
    FinancialTransaction: "80000013",
    Direction: "-",
    EffectiveDate: "00000000",
    FlowType: "",
    PaymentCurrency: "INR",
    HouseBank: "HDF00",
    AccountId: "INR01",
    PaymentActivity: true,
    PaymentRequest: false,
    Payer: "700000762",
    PayerTransaction: "700000762",
    PaymentMethod: "T",
  });
});

test("ensure: both directions created when the deal has none; only the missing one on a second Approve", async () => {
  let existing = [];
  await gateway(
    {
      sets: { [PAYMENT_DETAIL_SET]: () => ({ status: 200, body: { value: existing } }) },
      respond: (payload) => ({ status: 201, body: payload }),
    },
    async ({ fake, service }) => {
      assert.deepEqual(await ensurePaymentDetails(service, "9990", "80000013", "700000762"), { created: ["+", "-"] });
      assert.deepEqual(fake.state.requests.map((r) => [r.method, r.payload.Direction]), [["POST", "+"], ["POST", "-"]]);
      existing = [{ Direction: "+" }];
      assert.deepEqual(await ensurePaymentDetails(service, "9990", "80000013", "700000762"), { created: ["-"] });
      existing = [{ Direction: "+" }, { Direction: "-" }];
      assert.deepEqual(await ensurePaymentDetails(service, "9990", "80000013", "700000762"), { created: [] });
      assert.equal(fake.state.requests.length, 3, "never posted twice");
    },
  );
});

test("ensure: SAP's refusal names the deal; no config means nothing is sent", async () => {
  await gateway(
    {
      sets: { [PAYMENT_DETAIL_SET]: () => ({ status: 200, body: { value: [] } }) },
      respond: () => ({ status: 400, body: { error: { message: "House bank HDF00 does not exist" } } }),
    },
    async ({ service }) => {
      await assert.rejects(ensurePaymentDetails(service, "9990", "80000013", "700000762"), /Payment details \(incoming\) could not be set on deal 80000013: House bank HDF00 does not exist/);
      assert.deepEqual(await ensurePaymentDetails({ ...service, defaults: {} }, "9990", "80000013", "700000762"), { created: [], skipped: true });
    },
  );
});
