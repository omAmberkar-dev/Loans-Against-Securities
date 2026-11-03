import test from "node:test";
import assert from "node:assert/strict";
import { startFakeSap } from "./helpers/fake-sap.mjs";
import { readTrmDeal } from "../server/integrations/sap/trm-deal.mjs";

/*
 * The Drawdown No pop-up's read (server/integrations/sap/trm-deal.mjs): SAP Reporting's
 * Transaction set first, else the deal built from LAS's own deal services under the
 * Transaction set's names, so the ported FTR_DISPLAY screens draw either.
 */
const INSTRUMENT = "InterestRateInstrument(CompanyCode='9990',FinancialTransaction='70000014')";
const TRANSACTION = {
  CompanyCode: "9990",
  FinancialTransaction: "0000070000014",
  FinancialInstrProductCategory: "550",
  CounterpartyName: "UTI Mutual Fund House",
  _Flow: [{ FinTransFlowType: "1100", FinTransFlowTypeName: "Loan Given: Disbursement" }],
};

async function withSap(sets, fn) {
  const sap = await startFakeSap({ sets });
  const service = (key) => ({ ...sap.service, key });
  try {
    await fn({ position: service("pos"), instrument: service("irate"), dealItem: service("item"), flows: service("flow") });
  } finally {
    await sap.close();
  }
}
const filterOf = (url) => url.searchParams.get("$filter");
const v4 = (rows) => ({ status: 200, body: { value: rows } });

test("a deal SAP Reporting's service holds comes from it, its number zero-padded when SAP keeps it so", async () => {
  const asked = [];
  const sets = {
    Transaction: (url) => {
      asked.push([filterOf(url), url.searchParams.get("$expand")]);
      return v4(/'0000070000014'/.test(filterOf(url)) ? [TRANSACTION] : []);
    },
  };
  await withSap(sets, async (services) => {
    assert.deepEqual(await readTrmDeal(services, { companyCode: "9990", deal: "70000014" }), { source: "position", deal: TRANSACTION });
  });
  assert.deepEqual(asked, [
    ["CompanyCode eq '9990' and FinancialTransaction eq '70000014'", "_Flow"],
    ["CompanyCode eq '9990' and FinancialTransaction eq '0000070000014'", "_Flow"],
  ]);
});

test("a deal it does not hold is built from InterestRateInstrument, its Condition and TreasuryFlow", async () => {
  const flow = { FinancialTransaction: "70000014", FinTransFlowType: "1100", FinTransFlowPaytAmt: 25000, FinTransFlowPaytAmtCrcy: "INR" };
  const sets = {
    Transaction: () => v4([]),
    [INSTRUMENT]: () => ({
      status: 200,
      body: {
        CompanyCode: "9990", FinancialTransaction: "70000014", ProductType: "23A", TransactionType: "100", Partner: "700000461",
        ContractDate: "2026-10-09", StartTerm: "2026-10-09", EndTerm: "2027-10-08", InterestRate: 9.25, InterestCalcMethod: "3",
        ValuationClass: "006", Facility: "70000004", ActivityCategory: "20", ActiveStatus: "1",
      },
    }),
    Condition: () => v4([
      { ConditionTypeCode: "1101" },
      { ConditionTypeCode: "1230", Frequency: "3", FrequencyUnit: "0", DueDate: "2027-01-08", CalcDate: "2027-01-08", CalcDateMonthEnd: false },
    ]),
    TreasuryFlow: (url) => {
      assert.match(url.searchParams.get("$select"), /FinTransFlowPaytAmt/);
      return v4([flow]);
    },
  };
  await withSap(sets, async (services) => {
    const { source, deal } = await readTrmDeal(services, { companyCode: "9990", deal: "70000014" });
    assert.equal(source, "las");
    assert.deepEqual(deal, {
      FinancialInstrProductCategory: "550",
      CompanyCode: "9990",
      FinancialTransaction: "70000014",
      FinancialInstrumentProductType: "23A",
      FinancialInstrTransactionType: "100",
      Counterparty: "700000461",
      ContractDate: "2026-10-09",
      TermStartDate: "2026-10-09",
      TermEndDate: "2027-10-08",
      InterestRate: 9.25,
      InterestCalculationMethod: "3",
      FinancialInstrValClassName: "006",
      TreasuryFacility: "70000004",
      ActivityCategory: "20",
      FinancialInstrumentStatus: "1",
      InterestConditionType: "1230",
      InterestFrequency: "3",
      InterestFrequencyUnit: "0",
      InterestDueDate: "2027-01-08",
      InterestCalculationDate: "2027-01-08",
      InterestDueMonthEnd: "",
      // TreasuryFlow carries no names: the flow type name comes from trmMaster (not configured here).
      _Flow: [{ ...flow, FinTransFlowTypeName: "", FinTransFlowPostingStatusName: "" }],
    });
  });
});

test("a refused Transaction set or none configured falls back; a refused flow read leaves the flows empty", async () => {
  const sets = {
    Transaction: () => ({ status: 403, body: { error: { message: "No authorization" } } }),
    [INSTRUMENT]: () => ({ status: 200, body: { CompanyCode: "9990", FinancialTransaction: "70000014" } }),
    Condition: () => v4([]),
    TreasuryFlow: () => ({ status: 500, body: { error: { message: "Dump" } } }),
  };
  await withSap(sets, async (services) => {
    for (const s of [services, { ...services, position: null }]) {
      const { source, deal } = await readTrmDeal(s, { companyCode: "9990", deal: "70000014" });
      assert.equal(source, "las");
      assert.deepEqual(deal._Flow, []);
      assert.equal(deal.InterestConditionType, undefined);
    }
  });
});

test("a deal in neither is not found; a wrong key is refused before SAP is asked", async () => {
  await withSap({ Transaction: () => v4([]), [INSTRUMENT]: () => ({ status: 404, body: { error: { message: "Not found" } } }) }, async (services) => {
    await assert.rejects(readTrmDeal(services, { companyCode: "9990", deal: "70000014" }), (e) => e.status === 404 && /70000014 in company code 9990 was not found/.test(e.message));
    await assert.rejects(readTrmDeal(services, { companyCode: "99901", deal: "70000014" }), (e) => e.status === 400 && /company code/.test(e.message));
    await assert.rejects(readTrmDeal(services, { companyCode: "9990", deal: "7000'0014" }), (e) => e.status === 400 && /transaction number/.test(e.message));
  });
});

test("SAP out of reach is said so at once, without trying the other services", async () => {
  const down = { key: "pos-down", base: "http://127.0.0.1:1", client: "100", rejectUnauthorized: false, timeoutMs: 300 };
  await assert.rejects(
    readTrmDeal({ position: down, instrument: down }, { companyCode: "9990", deal: "70000014" }),
    (e) => e.status === 503 && /could not be reached/.test(e.message),
  );
});
