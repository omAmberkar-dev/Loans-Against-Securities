import test from "node:test";
import assert from "node:assert/strict";
import { fiRowsOf, headOf, lineRowsOf, readRequestsFromSap, requestOf, saveRequestsToSap } from "../server/integrations/sap/refund-requests.mjs";

/*
 * The refund requests in SAP (integrations/sap/refund-requests.mjs: T054, T055, T056) against injected fakes: the request the
 * controllers use goes to the rows and comes back the same (history, receipts, partly refunded receipts and the portal's fields
 * ride in the remarks JSON), a save writes only what changed since the read, a new request is created, and the lines and FI documents
 * are rewritten only when they changed. No SAP is called.
 */
const service = { key: "lasReq" };
const request = (extra = {}) => ({
  id: "RF-E1A28233",
  companyCode: "9990",
  asOf: "2026-11-20",
  customer: "10000201",
  customerName: "Acme Securities",
  amount: 1500.5,
  lines: [{ receiptId: "9990-123", amount: 1500.5, receipt: { srNo: "123", date: "2026-11-19", customer: "10000201", customerName: "Acme Securities", sanctionNo: "S-1", disbursementNo: "D-1", utrNo: "UTR1", amount: 250000, dues: 10000, remaining: 150050 } }],
  status: "Pending",
  requestedBy: "maker1",
  requestedAt: "2026-11-20T05:00:00.000Z",
  history: [{ at: "2026-11-20T05:00:00.000Z", by: "maker1", action: "Requested" }],
  ...extra,
});

test("a request goes to the T054 row and back unchanged: amounts, history, receipts in full and the portal's own fields", () => {
  const r = request({ source: "portal", note: "Please refund", portalId: "84", doneReceipts: ["9990-123"] });
  const row = headOf(r);
  assert.deepEqual([row.refund_req_id, row.company_code, row.as_of, row.business_partner, row.customer_id, row.amount, row.status, row.requested_by, row.done], ["RF-E1A28233", "9990", "2026-11-20", "10000201", "", 1500.5, "Pending", "maker1", false]);
  assert.deepEqual(requestOf(row), r);
});

test("an approved request keeps its result and its FI documents (T056) and the rejection remarks come back as remarks", () => {
  const approved = request({ status: "Approved", approvedBy: "checker1", approvedAt: "2026-11-21T05:00:00.000Z", result: { refunded: 1500.5, message: "Refunded", emailed: true, emailTo: "a@b.co", documents: ["1400000001/2026", "1400000002/2026"] } });
  const row = headOf(approved);
  assert.equal(row.done, true);
  assert.equal(row.result_message, "Refunded");
  assert.deepEqual(fiRowsOf(approved).map((d) => [d.seq, d.fi_document_no, d.fiscal_year]), [["001", "1400000001", "2026"], ["002", "1400000002", "2026"]]);
  assert.deepEqual(requestOf(row, fiRowsOf(approved)), approved);
  const rejected = request({ status: "Rejected", rejectedBy: "checker1", rejectedAt: "2026-11-21T05:00:00.000Z", remarks: "Not the customer's money" });
  assert.equal(requestOf(headOf(rejected)).remarks, "Not the customer's money");
});

test("T055 lines: the receipt's paise are rupees, the serial is 8 digits, a refunded receipt is done", () => {
  const [line] = lineRowsOf(request({ doneReceipts: ["9990-123"] }));
  assert.deepEqual(
    [line.line_no, line.receipt_sr_no, line.receipt_amount, line.kept_for_dues, line.refund_amount, line.sanction_no, line.done],
    ["001", "00000123", 2500, 100, 1500.5, "S-1", true],
  );
});

function fakeSap({ rows = [], fi = [], held = true } = {}) {
  const calls = [];
  return {
    calls,
    deps: {
      readAll: async (_s, set) => (set === "LasRefundRequest" ? rows : set === "LasRefundFiDoc" ? fi : [{ line_no: "001", seq: "001", "@odata.etag": 'W/"X"' }]),
      request: async (_s, method, path, _q, body, headers) => {
        calls.push({ method, path, body, headers });
        if (method === "GET") return held ? { status: 200, body: { "@odata.etag": 'W/"H"' } } : { status: 404, body: {} };
        // SAP numbers a new refund request itself (early numbering): the create answers with the number it drew.
        return { status: method === "DELETE" ? 204 : 201, body: method === "POST" && path === "LasRefundRequest" ? { refund_req_id: "RF-00000099" } : {} };
      },
    },
  };
}

test("a save writes only the requests that changed since the read; the receipts are not rewritten for a status change", async () => {
  const a = request();
  const b = request({ id: "RF-00000002" });
  const { calls, deps } = fakeSap({ rows: [headOf(a), headOf(b)] });
  const data = await readRequestsFromSap(service, deps);
  assert.deepEqual(data.requests.map((r) => r.id).sort(), ["RF-00000002", "RF-E1A28233"]);
  await saveRequestsToSap(service, data, deps);
  assert.equal(calls.length, 0, "nothing changed, nothing written");
  data.requests.find((r) => r.id === "RF-E1A28233").status = "Approving";
  await saveRequestsToSap(service, data, deps);
  assert.deepEqual(calls.map((c) => c.method), ["GET", "PATCH"]);
  assert.equal(calls[1].headers["If-Match"], 'W/"H"');
  assert.equal(calls[1].body.status, "Approving");
  assert.ok(!("refund_req_id" in calls[1].body));
  calls.length = 0;
  await saveRequestsToSap(service, data, deps);
  assert.equal(calls.length, 0, "saved once, unchanged after");
});

test("a new request is created with its lines; one whose receipts were refunded rewrites its lines", async () => {
  const { calls, deps } = fakeSap({ held: false });
  const data = { requests: [request({ id: "RF-NEW00001" })] };
  await saveRequestsToSap(service, data, deps);
  assert.deepEqual(calls.map((c) => [c.method, c.path.split("(")[0]]), [["GET", "LasRefundRequest"], ["POST", "LasRefundRequest"], ["DELETE", "LasRefundLine"], ["POST", "LasRefundLine"]]);
  // The create carries no id (SAP would dump); the request takes the number SAP answered with, and its lines are written under it.
  assert.ok(!("refund_req_id" in calls[1].body));
  assert.equal(data.requests[0].id, "RF-00000099");
  assert.equal(calls[3].body.refund_req_id, "RF-00000099");
  const rows = [headOf(request())];
  const held = fakeSap({ rows });
  const read = await readRequestsFromSap(service, held.deps);
  read.requests[0].doneReceipts = ["9990-123"];
  await saveRequestsToSap(service, read, held.deps);
  assert.ok(held.calls.some((c) => c.method === "POST" && c.path === "LasRefundLine" && c.body.done === true));
});

test("a refusal is SAP's words as a 502, and an unreachable SAP a 503", async () => {
  const refusing = (status) => ({ readAll: async () => [], request: async (_s, method) => (method === "GET" ? { status: 404, body: {} } : { status, body: { error: { message: { value: "No way" } } } }) });
  await assert.rejects(saveRequestsToSap(service, { requests: [request()] }, refusing(400)), (e) => e.status === 502 && /No way/.test(e.message));
  await assert.rejects(saveRequestsToSap(service, { requests: [request()] }, refusing(502)), (e) => e.status === 503);
});
