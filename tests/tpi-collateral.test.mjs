import test from "node:test";
import assert from "node:assert/strict";
import { applicationFromSap } from "../server/workspace/sap-workspace.mjs";
import { buildTpiCollateralRequest, tpiCollateralBody, tpiCollateralProblems } from "../server/services/tpi-collateral.mjs";
import { readCustomerDemat } from "../server/integrations/tpi-collateral.mjs";
import { RATE_SOURCE, tpiCollateralFor } from "../server/controllers/tpi-collateral.controller.mjs";
import { startFakeLasWeb } from "./helpers/fake-lasweb.mjs";

/*
 * A sanction's collateral for TPI (human, 2026-11-02): the body built from the LAS application
 * as SAP holds it (T001 + its T003 lines, the collateral master's ISIN and product type, the
 * customer's Demat ID on its LasWebTP row), its figures, the 422 naming every missing field,
 * and no Sanction No made up for an application SAP has not given one. Nothing live is called:
 * SAP is a fake. Sending it is collateral pledging's (collateral-pledging.test.mjs), with the SAP
 * SrNo as SanctionNo (2026-11-03); the "COLLATERAL" send it replaced is gone.
 */
const MASTER = {
  400007: { securityClass: "400007", productType: "23C", longName: "Bharti Airtel Eq", isin: "INE397D01024", entitySet: "Stock" },
  400012: { securityClass: "400012", productType: "23B", longName: "HDFC Liquid Fund", isin: "INF179K01VY8", entitySet: "InvestmentCertificate" },
};
const ROW = {
  CompanyCode: "9990",
  SrNo: "00000042",
  Status: "02",
  CustomerCode: "0700000461",
  CustomerName: "Osprey Security Solutions",
  CustomerType: "Organization",
  LoanType: "LAS",
  RequestedAmount: 500000,
  Currency: "INR",
  CollateralValue: 125050,
  LtvPct: 60,
  MaxLoanAmount: 75030,
  PenalInterest: 2,
  StartDate: "2026-10-01",
  EndDate: "2027-09-30",
  SanctionNo: "0000000001234",
  _Collateral: [{ LineNum: "10000034", Security: "400007", Quantity: 100, CollateralValue: 1250.5, LtvPct: 60, MaxLoanAmount: 75030, PurTransaction: "" }],
};
const app = (row = ROW) => applicationFromSap(row, { securityOf: (k) => MASTER[k] });
const DEMAT = { dematId: "1208160001234567", dpId: "12081600", boId: "1208160001234567", depository: "CDSL", requestId: "CR1A2B3C4D" };

test("the body is the user's shape, every value from the application, nothing else of it", () => {
  const { body, sanctionNoOmitted } = buildTpiCollateralRequest(app(), { dematOf: () => DEMAT.dematId });
  assert.equal(sanctionNoOmitted, false);
  assert.deepEqual(body, {
    CompanyCode: "9990",
    SanctionNo: "0000000001234",
    CustomerNo: "0700000461",
    CustomerName: "Osprey Security Solutions",
    Collateral: [
      { LineNo: "10000034", CollateralType: "23C", Security: "400007", ISIN: "INE397D01024", DematNumber: "1208160001234567", Quantity: 100, CollateralValue: 1250.5, TotalValue: 125050, LTV: 60, MaxLoanAmount: 75030 },
    ],
  });
  // None of the Sanction Maker form's other fields (dates, amounts, type, penal interest).
  assert.deepEqual(Object.keys(body), ["CompanyCode", "SanctionNo", "CustomerNo", "CustomerName", "Collateral"]);
});

test("CustomerNo is always SAP's ten-digit partner, however T001 holds it", () => {
  // T001 can hold the partner without its leading zero (700000709); TPI compares CustomerNo as
  // text and refused added collateral with 409 "already exists for a different … CustomerNo"
  // when the first pledge had sent 0700000709 (2026-11-13).
  const { body } = buildTpiCollateralRequest(app({ ...ROW, CustomerCode: "700000461" }), { dematOf: () => DEMAT.dematId });
  assert.equal(body.CustomerNo, "0700000461");
});

test("each line carries its own ISIN and demat number; by default the customer's demat on every line", () => {
  const row = {
    ...ROW,
    _Collateral: [
      { LineNum: "10000034", Security: "400007", Quantity: 10, CollateralValue: 1500, LtvPct: 50 },
      { LineNum: "10000035", Security: "400012", Quantity: 250.5, CollateralValue: 4000.25, LtvPct: 80 },
    ],
  };
  const shared = buildTpiCollateralRequest(app(row), { dematOf: () => DEMAT.dematId }).body.Collateral;
  assert.deepEqual(shared.map((l) => [l.Security, l.ISIN, l.DematNumber]), [
    ["400007", "INE397D01024", DEMAT.dematId],
    ["400012", "INF179K01VY8", DEMAT.dematId],
  ]);
  assert.deepEqual(shared.map((l) => l.CollateralType), ["23C", "23B"]);
  // dematOf is asked per line: a line-level account, when the data has one, is that line's.
  const perLine = buildTpiCollateralRequest(app(row), { dematOf: (l) => ({ 400007: "IN30012345678901", 400012: "1208160009999999" })[l.securityClass] }).body.Collateral;
  assert.deepEqual(perLine.map((l) => l.DematNumber), ["IN30012345678901", "1208160009999999"]);
});

test("TotalValue = Quantity × CollateralValue and MaxLoanAmount = TotalValue × LTV ÷ 100, to the paisa", () => {
  const row = { ...ROW, _Collateral: [{ LineNum: "1", Security: "400007", Quantity: 7, CollateralValue: 1250.456, LtvPct: 55 }, { LineNum: "2", Security: "400012", Quantity: 12.345, CollateralValue: 10.1, LtvPct: 90 }] };
  const [a, b] = buildTpiCollateralRequest(app(row), { dematOf: () => DEMAT.dematId }).body.Collateral;
  assert.deepEqual([a.CollateralValue, a.TotalValue, a.MaxLoanAmount], [1250.46, 8753.22, 4814.27]);
  assert.deepEqual([b.CollateralValue, b.TotalValue, b.MaxLoanAmount], [10.1, 124.68, 112.21]);
  // The market rate comes from rateOf (a feed, once there is one), not the line's stored figure.
  const [fed] = tpiCollateralBody(app(), { dematOf: () => "X", rateOf: () => 1300 }).Collateral;
  assert.deepEqual([fed.CollateralValue, fed.TotalValue, fed.MaxLoanAmount], [1300, 130000, 78000]);
});

test("a missing field is refused before sending: 422, naming every one", () => {
  const row = {
    ...ROW,
    CustomerName: "",
    _Collateral: [
      { LineNum: "10000034", Security: "400007", Quantity: 0, CollateralValue: null, LtvPct: 60 },
      { Security: "499999", Quantity: 5, CollateralValue: 10, LtvPct: null },
    ],
  };
  assert.throws(
    () => buildTpiCollateralRequest(app(row)),
    (e) => {
      assert.equal(e.status, 422);
      assert.deepEqual(e.missing, [
        "customer name",
        "collateral line 1 (400007): quantity, market rate",
        "collateral line 2 (499999): line number (SAP has not numbered the line), collateral type, ISIN, LTV",
      ]);
      assert.match(e.message, /^The collateral cannot be sent to TPI\. Missing or zero: customer name; collateral line 1 \(400007\): quantity, market rate; collateral line 2/);
      return true;
    },
  );
  assert.deepEqual(tpiCollateralProblems(tpiCollateralBody(app({ ...ROW, CompanyCode: "", CustomerCode: "", _Collateral: [] }))), [
    "company code, customer number",
    "collateral lines (the application has none)",
  ]);
  // TPI requires each line's LineNo (2026-11-17), SAP's LineNum; a check made before SAP has saved the lines skips it.
  const unnumbered = app({ ...ROW, _Collateral: [{ ...ROW._Collateral[0], LineNum: "" }] });
  assert.throws(() => buildTpiCollateralRequest(unnumbered, { dematOf: () => "X" }), (e) => e.status === 422 && /line number \(SAP has not numbered the line\)/.test(e.message));
  assert.equal(buildTpiCollateralRequest(unnumbered, { dematOf: () => "X", numbered: false }).body.Collateral[0].LineNo, "");
  assert.deepEqual(tpiCollateralProblems({ ...tpiCollateralBody(app(), { dematOf: () => "X" }), Collateral: [{ ...tpiCollateralBody(app(), { dematOf: () => "X" }).Collateral[0], LTV: 120 }] }), [
    "collateral line 1 (400007): LTV above 100%",
  ]);
});

test("no Sanction No is made up: an application SAP has not numbered sends none, and says so", () => {
  for (const SanctionNo of ["", "0000000000000", undefined]) {
    const { body, sanctionNoOmitted } = buildTpiCollateralRequest(app({ ...ROW, Status: "01", SanctionNo }), { dematOf: () => DEMAT.dematId });
    assert.equal(sanctionNoOmitted, true);
    assert.equal("SanctionNo" in body, false);
    assert.equal(JSON.stringify(body).includes("00000042"), false, "nor the request number in its place");
  }
});

test("the customer's demat: its LasWebTP row by BusinessPartner, either ALPHA form, newest with a Demat ID", async () => {
  const sap = await startFakeLasWeb();
  try {
    const row = (RequestID, BusinessPartner, demat_id) => ({ RequestID, BusinessPartner, demat_id, dp_id: demat_id && "12081600", bo_id: demat_id, depository: demat_id && "CDSL", __v: 1 });
    // The fake lists the newest (last pushed) first, as SAP's $orderby does.
    sap.state.rows.push(row("CR00000001", "700000461", "1208160000000001"), row("CR00000002", "700000461", DEMAT.dematId), row("CR00000003", "700000461", ""), row("CR00000009", "700000999", "1208160000000999"));
    assert.deepEqual(await readCustomerDemat(sap.service, "0700000461"), { ...DEMAT, requestId: "CR00000002", requests: ["CR00000003", "CR00000002", "CR00000001"] });
    assert.equal(await readCustomerDemat(sap.service, "0700000777"), null);
    // A CDSL account: no Demat ID but a BO ID, which is its demat number (human, 2026-11-04).
    sap.state.rows.push({ RequestID: "CR00000010", BusinessPartner: "700000715", demat_id: "", dp_id: "12081600", bo_id: "1208160000000715", depository: "CDSL", __v: 1 });
    assert.equal((await readCustomerDemat(sap.service, "700000715")).dematId, "1208160000000715");
    // A row with neither: found, its demat number blank, so the refusal can name it.
    sap.state.rows.push({ RequestID: "CR00000011", BusinessPartner: "700000716", demat_id: "", dp_id: "", bo_id: "", depository: "", __v: 1 });
    const empty = await readCustomerDemat(sap.service, "700000716");
    assert.equal(empty.dematId, "");
    assert.deepEqual(empty.requests, ["CR00000011"]);
    assert.equal(await readCustomerDemat(sap.service, ""), null);
  } finally {
    await sap.close();
  }
});

test("the request for one application: found by its SAP key, the demat read for its customer", async () => {
  const workspace = async () => ({ proposals: [app(), app({ ...ROW, SrNo: "00000043", CustomerCode: "0700000999", _Collateral: [] })] });
  const asked = [];
  const demat = async (bp) => (asked.push(bp), bp === "0700000461" ? DEMAT : null);
  const out = await tpiCollateralFor({ companyCode: "9990", srNo: "42" }, { workspace, demat });
  assert.deepEqual(asked, ["0700000461"]);
  assert.equal(out.body.Collateral[0].DematNumber, DEMAT.dematId);
  assert.deepEqual(out.sources, { rate: RATE_SOURCE, dematRequest: "CR1A2B3C4D" });
  await assert.rejects(tpiCollateralFor({ companyCode: "9990", srNo: "77" }, { workspace, demat }), (e) => e.status === 404);
  await assert.rejects(tpiCollateralFor({ companyCode: "", srNo: "42" }, { workspace, demat }), (e) => e.status === 400);
  // No demat for the customer: not needed (human, 2026-11-04), so the body goes with a blank demat number.
  for (const demat of [async () => null, async () => ({ dematId: "", requestId: "CR9", requests: ["CR9"] })]) {
    const none = await tpiCollateralFor({ companyCode: "9990", srNo: "42" }, { workspace, demat });
    assert.equal(none.body.Collateral[0].DematNumber, "");
  }
});
