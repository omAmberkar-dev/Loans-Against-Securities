import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { startFakeSap } from "./helpers/fake-sap.mjs";
import { buildSaleDealPayload, createSaleDeal } from "../server/integrations/sap/security-deal.mjs";
import { sapService } from "../server/integrations/sap/customer.mjs";

/*
 * The sale that closes a facility (human, 2026-11-17): a TRM SecurityDeal of the SaleTransactionType (200) per
 * collateral line, at the units and price of its purchase deal as SAP holds it, so the position nets to zero.
 */
const P = { companyCode: "9990", partner: "0700000709", currency: "INR", sapSrNo: "10000201" };
const L = { securityClass: "400118", productType: "23C", entitySet: "Stock", quantity: 1000, unitValue: 1339.9, value: 1339900, transaction: "71000077" };
const DEFAULTS = { TransactionType: "100", SaleTransactionType: "200", SecuritiesAccount: "1000", ValuationClass: "3", ValuationClassBy: { Stock: "7" } };
// What SAP holds of the purchase: its price is what counts, not the line's current value.
const PURCHASE = { CompanyCode: "9990", FinancialTransaction: "71000077", ProductType: "23C", NumberOfUnits: 1000, Price: 1300, PaymentAmount: 1300000, SecuritiesAccount: "1000", ValuationClass: "7" };

test("the sale mirrors the purchase: type 200, its units, its price, today's dates", () => {
  const body = buildSaleDealPayload(P, L, PURCHASE, DEFAULTS, "2026-11-17");
  assert.equal(body.TransactionType, "200");
  assert.deepEqual([body.CompanyCode, body.Partner, body.SecurityClass, body.ProductType, body.SecuritiesAccount, body.ValuationClass], ["9990", "0700000709", "400118", "23C", "1000", "7"]);
  assert.deepEqual([body.NumberOfUnits, body.Price, body.PaymentAmount], [1000, 1300, 1300000]);
  assert.deepEqual([body.ContractDate, body.PositionValueDate, body.CalculationDate, body.PaymentDate], Array(4).fill("2026-11-17"));
  assert.deepEqual([body.PriceUnit, body.PaymentCurrency], ["INR", "INR"]);
  // A purchase that does not give its amount: units x price.
  assert.equal(buildSaleDealPayload(P, L, { ...PURCHASE, PaymentAmount: undefined }, DEFAULTS, "2026-11-17").PaymentAmount, 1300000);
});

function config(fake, defaults = DEFAULTS) {
  const file = path.join(mkdtempSync(path.join(tmpdir(), "las-closure-sale-")), "sap-services.json");
  writeFileSync(
    file,
    JSON.stringify({
      auth: { a: { kind: "basic", user: "test", passwordEnv: "SAP_DS4_100_NIIF_PASSWORD" } },
      services: { trmSecDeal: { kind: "odata", auth: "a", client: "100", tlsVerify: false, timeoutMs: 300, base: fake.base, defaults } },
    }),
  );
  return file;
}
const withPurchase = (row) =>
  new Proxy({}, { get: (t, k) => (typeof k === "string" && k.startsWith("SecurityDeal(") && row ? () => ({ status: 200, body: row }) : undefined) });

async function live(fn, { sets, respond, defaults } = {}) {
  process.env.SAP_DS4_100_NIIF_PASSWORD = "FourthSignal@0508";
  const fake = await startFakeSap({ respond, sets });
  try {
    await fn(fake, sapService("trmSecDeal", config(fake, defaults)));
  } finally {
    await fake.close();
  }
}

test("createSaleDeal reads the purchase back, then posts the sale and answers its number", async () => {
  await live(
    async (fake, service) => {
      const deal = await createSaleDeal(P, L, "71000077", service, "2026-11-17");
      assert.equal(deal.number, "71009100");
      const [post] = fake.state.requests.filter((r) => r.method === "POST");
      assert.ok(post.path.endsWith("/SecurityDeal"));
      assert.equal(post.payload.TransactionType, "200");
      assert.equal(post.payload.Price, 1300, "the purchase's price, not the line's 1,339.90");
    },
    { sets: withPurchase(PURCHASE), respond: (payload) => ({ status: 201, body: { ...payload, FinancialTransaction: "71009100" } }) },
  );
});

test("createSaleDeal refuses in words: no sale type, no purchase deal, or a refusal from SAP", async () => {
  await live(
    async (fake, service) => {
      await assert.rejects(createSaleDeal(P, L, "71000077", service, "2026-11-17"), /no default SaleTransactionType/);
      assert.equal(fake.state.requests?.length || 0, 0, "nothing written");
    },
    { sets: withPurchase(PURCHASE), defaults: { TransactionType: "100", SecuritiesAccount: "1000" } },
  );
  await live(
    async (fake, service) => {
      await assert.rejects(createSaleDeal(P, L, "71000077", service, "2026-11-17"), /Purchase deal 71000077 of security class 400118 was not found/);
      assert.equal((fake.state.requests || []).filter((r) => r.method === "POST").length, 0, "no sale without a purchase");
    },
    { sets: { "SecurityDeal(CompanyCode='9990',FinancialTransaction='71000077')": () => ({ status: 404, body: {} }) } },
  );
  await live(
    async (_fake, service) => {
      await assert.rejects(createSaleDeal(P, L, "71000077", service, "2026-11-17"), /Fill out all required entry fields/);
    },
    { sets: withPurchase(PURCHASE), respond: () => ({ status: 400, body: { error: { message: "Fill out all required entry fields" } } }) },
  );
});
