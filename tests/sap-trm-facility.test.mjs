import test from "node:test";
import assert from "node:assert/strict";
import { startFakeSap } from "./helpers/fake-sap.mjs";
import { facilityKeyOf, readTrmFacility } from "../server/integrations/sap/trm-facility.mjs";

/*
 * The Facility No / Sanction No pop-up's read (server/integrations/sap/trm-facility.mjs): the
 * Facility set of ZFS_SD_TRMFAC by its key, the number as given, then zero-padded as SAP
 * keeps it.
 */
const key = (n) => `Facility(CompanyCode='9990',FinancialTransaction='${n}')`;
const ROW = {
  CompanyCode: "9990", FinancialTransaction: "0000070000004", ProductType: "23A", TransactionType: "100", Partner: "700000461",
  ContractDate: "2026-10-09", StartTerm: "2026-10-09", EndTerm: "2027-10-08", Currency: "INR", CreditLineValidFrom: "2026-10-09",
  CreditLineAmount: 50000000, CreditLineCount: 1, ValuationClass: "006", Portfolio: "", ActiveStatus: "1", ActivityCategory: "10",
};

async function withSap(sets, fn) {
  const sap = await startFakeSap({ sets });
  try {
    await fn({ ...sap.service, key: "trmFac" });
  } finally {
    await sap.close();
  }
}
const missing = { status: 404, body: { error: { message: "Not found" } } };

test("a facility is read by its number, then zero-padded, and shown in LAS's names", async () => {
  await withSap({ [key("70000004")]: missing, [key("0000070000004")]: { status: 200, body: ROW } }, async (service) => {
    const { facility } = await readTrmFacility(service, { companyCode: "9990", facility: "70000004" });
    assert.equal(facility.facility, "0000070000004");
    assert.equal(facility.partner, "700000461");
    assert.equal(facility.creditLineAmount, 50000000);
    assert.equal(facility.endTerm, "2027-10-08");
  });
});

test("a facility SAP does not hold says so; a bad number is refused before SAP is asked", async () => {
  await withSap({ [key("70000099")]: missing, [key("0000070000099")]: missing }, async (service) => {
    await assert.rejects(readTrmFacility(service, { companyCode: "9990", facility: "70000099" }), /was not found in SAP/);
  });
  assert.throws(() => facilityKeyOf({ companyCode: "9990", facility: "70'1" }), /valid facility number/);
  assert.throws(() => facilityKeyOf({ companyCode: "", facility: "70000004" }), /valid company code/);
});

test("the facility's Other Flows: its TreasuryFlow rows with flow type names and posting status text; a refused read leaves the facility", async () => {
  const fee = { CompanyCode: "9990", FinancialTransaction: "0000070000004", FinancialInstrumentActivity: "2", FinTransFlowNumber: "1", FinTransFlowCategory: "90", FinTransFlowType: "1901", FinTransFlowPaytAmt: 100, FinTransFlowPaytAmtCrcy: "INR", FinTransFlowPaytAmtDirection: "-", FinTransFlowPaymentDate: "2026-10-29", FinTransFlowPostingStatus: "1" };
  const sets = {
    [key("70000004")]: { status: 200, body: ROW },
    TreasuryFlow: (url) => (url.searchParams.get("$filter").includes("'0000070000004'") ? { status: 200, body: { value: [fee] } } : { status: 200, body: { value: [] } }),
    FlowType: { status: 200, body: { value: [{ FlowType: "1901", FlowTypeName: "Loan: Processing Fees", FlowCategory: "90" }] } },
  };
  await withSap(sets, async (service) => {
    const read = await readTrmFacility(service, { companyCode: "9990", facility: "70000004" }, { flows: service, master: service });
    assert.equal(read.flowsError, "");
    assert.deepEqual(
      read.flows.map((f) => [f.FinTransFlowType, f.FinTransFlowTypeName, f.FinTransFlowPaytAmt, f.FinTransFlowPostingStatus, f.FinTransFlowPostingStatusName]),
      [["1901", "Loan: Processing Fees", 100, "1", "Release"]],
    );
  });
  await withSap({ [key("70000004")]: { status: 200, body: ROW }, TreasuryFlow: { status: 403, body: { error: { message: "No authorisation" } } } }, async (service) => {
    const read = await readTrmFacility(service, { companyCode: "9990", facility: "70000004" }, { flows: service });
    assert.equal(read.facility.partner, "700000461");
    assert.deepEqual([read.flows, read.flowsError], [null, "SAP refused to list the facility's flows."]);
  });
});
