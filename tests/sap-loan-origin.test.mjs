import test from "node:test";
import assert from "node:assert/strict";
import { keyOf, linesOf, originOf, readOriginFromSap, recordOriginInSap, rowOf, splitKey } from "../server/integrations/sap/loan-origin.mjs";

/*
 * The loan application origin in SAP (integrations/sap/loan-origin.mjs: T050 and T051) against injected fakes: the record the rest of
 * LAS uses goes to the row and comes back the same, nothing the file kept is lost (free-form collateral objects, lines, other fields
 * ride in the remarks JSON), a first record is a POST and a later one a PATCH with the row's ETag, and the lines are replaced.
 */
const service = { key: "lasReq" };
const origin = () => ({
  portalId: "00000123",
  submittedAt: "2026-11-27T09:00:00.000Z",
  purpose: "Working capital",
  collateral: [{ productType: "EQ", securityId: "INE001A01036", quantity: 100, note: "pledged earlier" }, { label: "free text, no product" }],
  remarks: "Please process soon",
  requestedAmount: 5000000.5,
  tenureMonths: 12,
  lines: [{ x: 1 }],
});

test("keys: the store's key splits into company code and an 8-digit serial, and back", () => {
  assert.deepEqual(splitKey("9990-10000265"), { companyCode: "9990", srNo: "10000265" });
  assert.deepEqual(splitKey("9990-265"), { companyCode: "9990", srNo: "00000265" });
  assert.equal(keyOf({ company_code: "9990", sr_no: "00000265" }), "9990-265");
  assert.throws(() => splitKey("nonsense"), /not a loan application key/);
});

test("the origin goes to the T050 row and comes back unchanged, free-form fields included", () => {
  const row = rowOf("9990-10000265", origin());
  assert.deepEqual(
    [row.company_code, row.sr_no, row.customer_id, row.requested_amount, row.tenure_months, row.currency, row.pushback_status, row.pushback_round],
    ["9990", "10000265", "00000123", "5000000.5", 12, "INR", "", 0],
  );
  assert.deepEqual(originOf(row), origin());
});

test("the form, the customer's start date and penal interest have their own columns, as the migrated row holds them", () => {
  const o = { ...origin(), form: "las-proposal", startDate: "2026-11-21", penalInterest: 18 };
  const row = rowOf("9990-10000265", o);
  assert.deepEqual([row.form, row.start_date_cust, row.penal_interest_cust], ["las-proposal", "2026-11-21", 18]);
  assert.deepEqual(originOf(row), o);
  // Nothing set: no date, 0 interest, and none of the three come back.
  const plain = originOf(rowOf("9990-10000265", origin()));
  assert.ok(!("form" in plain) && !("startDate" in plain) && !("penalInterest" in plain));
});

test("the pushback summary is kept on the row and read back as { status, round }; a resubmission time too", () => {
  const o = { ...origin(), resubmittedAt: "2026-11-28T00:00:00.000Z", pushback: { status: "Returned to Customer", round: 2, remarks: "kept in T024, not here", history: [] } };
  const row = rowOf("9990-10000265", o);
  assert.equal(row.pushback_status, "Returned to Customer");
  assert.equal(row.pushback_round, 2);
  const back = originOf(row);
  assert.deepEqual(back.pushback, { status: "Returned to Customer", round: 2 });
  assert.equal(back.resubmittedAt, "2026-11-28T00:00:00.000Z");
});

test("a tenure of none is 0 in SAP and null again; a remarks value that is not JSON is read as plain remarks", () => {
  assert.equal(originOf(rowOf("9990-1", { ...origin(), tenureMonths: null })).tenureMonths, null);
  assert.equal(originOf({ customer_id: "7", remarks: "old plain text" }).remarks, "old plain text");
});

test("T051 lines: only collateral objects that name a product or a security", () => {
  assert.deepEqual(linesOf(origin()), [{ product_type: "EQ", security_id: "INE001A01036", quantity: "100" }]);
  assert.deepEqual(linesOf({ collateral: "not a list" }), []);
});

test("a first record is a POST, a later one a PATCH with the ETag; the old lines are deleted and the new ones posted", async () => {
  const calls = [];
  let held = false;
  const deps = {
    readAll: async () => [{ line_no: "001", "@odata.etag": 'W/"L1"' }],
    request: async (_s, method, path, _q, body, headers) => {
      calls.push({ method, path, body, headers });
      if (method === "GET") return held ? { status: 200, body: { "@odata.etag": 'W/"H1"' } } : { status: 404, body: {} };
      return { status: method === "DELETE" ? 204 : 201, body: {} };
    },
  };
  await recordOriginInSap(service, "9990-10000265", origin(), deps);
  assert.deepEqual(calls.map((c) => c.method), ["GET", "POST", "DELETE", "POST"]);
  assert.equal(calls[1].path, "LasLoanOrigin");
  assert.equal(calls[3].body.line_no, "001");
  calls.length = 0;
  held = true;
  await recordOriginInSap(service, "9990-10000265", origin(), deps);
  assert.deepEqual(calls.map((c) => c.method), ["GET", "PATCH", "DELETE", "POST"]);
  assert.equal(calls[1].headers["If-Match"], 'W/"H1"');
  assert.ok(!("company_code" in calls[1].body), "the key is not in a PATCH body");
  assert.equal(calls[2].path, "LasLoanOriginLine(company_code='9990',sr_no='10000265',line_no='001')");
});

test("a refused write is a 502 with SAP's words; an unreachable SAP is a 503", async () => {
  const refusing = (status) => ({ request: async (_s, method) => (method === "GET" ? { status: 404, body: {} } : { status, body: { error: { message: { value: "No way" } } } }), readAll: async () => [] });
  await assert.rejects(recordOriginInSap(service, "9990-1", origin(), refusing(400)), (e) => e.status === 502 && /No way/.test(e.message));
  await assert.rejects(recordOriginInSap(service, "9990-1", origin(), refusing(502)), (e) => e.status === 503);
});

test("reading one origin: 404 is undefined", async () => {
  assert.equal(await readOriginFromSap(service, "9990-1", { request: async () => ({ status: 404, body: {} }) }), undefined);
  const row = rowOf("9990-1", origin());
  assert.deepEqual(await readOriginFromSap(service, "9990-1", { request: async () => ({ status: 200, body: row }) }), origin());
});
