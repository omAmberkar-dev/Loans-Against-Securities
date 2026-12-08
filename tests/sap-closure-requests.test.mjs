import test from "node:test";
import assert from "node:assert/strict";
import { headOf, readClosureRequestsFromSap, requestOf, saveClosureRequestsToSap } from "../server/integrations/sap/closure-requests.mjs";

/*
 * Loan closure requests in SAP (integrations/sap/closure-requests.mjs, ZFS_SD_LASREQ: T049) against an in-memory fake of the entity set: a
 * request reads back as the file store gave it (its history rebuilt from the columns), only a new or changed request is written, an
 * update carries the row's ETag, and SAP's refusals become clear errors (503 when SAP cannot be reached). No SAP is called.
 */
const service = { key: "lasReq" };
const NEW = {
  id: "CR-AB12CD34",
  proposalId: "1000/123",
  companyCode: "1000",
  sanctionNo: "SAN0000123",
  partner: "100077",
  portalId: "CR1A2B3C4D",
  note: "Please close it",
  status: "Requested",
  requestedAt: "2026-12-03T05:00:00.000Z",
  history: [{ at: "2026-12-03T05:00:00.000Z", by: "customer portal", action: "Requested by customer", note: "Please close it" }],
};

function fakeSap({ fail } = {}) {
  const rows = new Map();
  const calls = [];
  let etag = 0;
  const idOf = (path) => path.match(/closure_req_id='((?:[^']|'')*)'/)?.[1].replace(/''/g, "'");
  const request = async (_svc, method, path, _query, body, headers) => {
    calls.push({ method, path, body, headers });
    if (fail?.(method, path)) return fail(method, path);
    if (method === "GET") return rows.has(idOf(path)) ? { status: 200, body: rows.get(idOf(path)) } : { status: 404, body: {} };
    if (method === "POST") {
      // SAP numbers a new closure request itself (early numbering): a supplied id is refused, as SAP dumps.
      if (body.closure_req_id) return { status: 500, body: { error: { message: "ABAP Runtime error RAISE_SHORTDUMP" } } };
      const id = `CL-${String(rows.size + 1).padStart(8, "0")}`;
      rows.set(id, { ...body, closure_req_id: id, "@odata.etag": `W/"${++etag}"` });
      return { status: 201, body: rows.get(id) };
    }
    if (method === "PATCH") {
      const id = idOf(path);
      rows.set(id, { ...rows.get(id), ...body, "@odata.etag": `W/"${++etag}"` });
      return { status: 200, body: rows.get(id) };
    }
    return { status: 405, body: {} };
  };
  const readAll = async () => [...rows.values()];
  return { request, readAll, calls, rows };
}

test("a request is written to T049 and reads back as the file store gave it", async () => {
  const sap = fakeSap();
  const data = { requests: [{ ...NEW }] };
  await saveClosureRequestsToSap(service, data, sap);
  assert.equal(data.requests[0].id, "CL-00000001", "the request takes the number SAP drew");
  const row = sap.rows.get("CL-00000001");
  assert.equal(row.company_code, "1000");
  assert.equal(row.sr_no, "123");
  assert.equal(row.customer_id, "CR1A2B3C4D");
  assert.equal(row.status, "REQUESTED"); // T049 keeps Customer Central's uppercase words
  const { requests } = await readClosureRequestsFromSap(service, sap);
  assert.deepEqual(requests, [{ ...NEW, id: "CL-00000001" }]);
});

test("a declined request keeps who, when and why, and its history gains the Declined entry", async () => {
  const declined = { ...NEW, status: "Declined", declinedBy: "maker1", declinedAt: "2026-12-03T06:00:00.000Z", remarks: "Dues open" };
  const row = headOf(declined);
  assert.equal(row.declined_by_user, "maker1");
  assert.equal(row.remarks, "Dues open");
  const back = requestOf({ ...row, closure_req_id: row.closure_req_id });
  assert.equal(back.status, "Declined");
  assert.equal(back.history.length, 2);
  assert.deepEqual(back.history[1], { at: "2026-12-03T06:00:00.000Z", by: "maker1", action: "Declined", note: "Dues open" });
});

test("only a new or changed request is written, and an update carries the row's ETag", async () => {
  const sap = fakeSap();
  await saveClosureRequestsToSap(service, { requests: [{ ...NEW }] }, sap);
  const data = await readClosureRequestsFromSap(service, sap);
  sap.calls.length = 0;
  await saveClosureRequestsToSap(service, data, sap);
  assert.equal(sap.calls.length, 0, "nothing changed, nothing written");
  data.requests[0].status = "Declined";
  data.requests[0].declinedBy = "maker1";
  data.requests[0].declinedAt = "2026-12-03T06:00:00.000Z";
  data.requests[0].remarks = "Dues open";
  await saveClosureRequestsToSap(service, data, sap);
  const patch = sap.calls.find((c) => c.method === "PATCH");
  assert.ok(patch.headers["If-Match"]);
  assert.equal(patch.body.status, "DECLINED");
  assert.equal("closure_req_id" in patch.body, false);
});

test("newest request first", async () => {
  const sap = fakeSap();
  await saveClosureRequestsToSap(service, { requests: [{ ...NEW, id: "CR-OLD00001", requestedAt: "2026-12-01T05:00:00.000Z" }, { ...NEW, id: "CR-NEW00002", requestedAt: "2026-12-03T05:00:00.000Z" }] }, sap);
  const { requests } = await readClosureRequestsFromSap(service, sap);
  assert.deepEqual(requests.map((r) => r.requestedAt), ["2026-12-03T05:00:00.000Z", "2026-12-01T05:00:00.000Z"]);
});

test("SAP's refusal is a clear error, and an unreachable SAP is a 503", async () => {
  const refuse = fakeSap({ fail: (m) => (m === "POST" ? { status: 400, body: { error: { message: "bad value" } } } : null) });
  await assert.rejects(() => saveClosureRequestsToSap(service, { requests: [{ ...NEW }] }, refuse), /refused the loan closure request CR-AB12CD34: bad value/);
  const down = fakeSap({ fail: () => ({ status: 502, body: {} }) });
  await assert.rejects(
    () => saveClosureRequestsToSap(service, { requests: [{ ...NEW }] }, down),
    (e) => e.status === 503 && /could not be reached/.test(e.message),
  );
});
