import test from "node:test";
import assert from "node:assert/strict";
import { columnsOf, readPortalDrawdownsFromSap, recordOf, updatePortalDrawdownInSap } from "../server/integrations/sap/portal-drawdowns.mjs";

/*
 * Portal drawdown workflow on the LasDrawdown row (integrations/sap/portal-drawdowns.mjs, the Portal* columns on T004) against an in-memory
 * fake of the row: a portal row reads back as the file store's record, a maker's own row (no PortalCustomerId) is not a portal request, an update
 * is PATCHed with the row's ETag and retried once on a 412, a missing row is a clear 404, and SAP's refusals become clear errors. No SAP is called.
 */
const service = { key: "lasDrawdown" };
const RECORD = {
  portalId: "CR1A2B3C4D",
  partner: "100077",
  sanctionId: "1000/123",
  sanctionNo: "SAN0000123",
  stage: "maker",
  round: 1,
  submittedAt: "2026-12-03T05:00:00.000Z",
  terms: { amount: 200000, rate: 11.5 },
  history: [{ at: "2026-12-03T05:00:00.000Z", by: "portal:CR1A2B3C4D", action: "submit", remark: "", round: 1 }],
};
const rowOf = (extra = {}) => ({
  CompanyCode: "1000",
  SrNo: "00000045",
  BusinessPartner: "100077",
  SanctionNo: "SAN0000123",
  ...columnsOf(RECORD),
  "@odata.etag": 'W/"1"',
  ...extra,
});

function fakeSap({ row = rowOf(), conflicts = 0, fail } = {}) {
  const calls = [];
  let left = conflicts;
  let current = row;
  const request = async (_svc, method, path, _q, body, headers) => {
    calls.push({ method, path, body, headers });
    if (fail?.(method)) return fail(method);
    if (!current) return { status: 404, body: {} };
    if (method === "GET") return { status: 200, body: current };
    if (method === "PATCH") {
      if (left-- > 0) return { status: 412, body: {} };
      current = { ...current, ...body, "@odata.etag": 'W/"2"' };
      return { status: 200, body: current };
    }
    return { status: 405, body: {} };
  };
  return { request, calls, row: () => current };
}

test("a portal row reads back as the file store's record; a maker's own row is not a portal request", async () => {
  const own = { CompanyCode: "1000", SrNo: "00000046", BusinessPartner: "100078", SanctionNo: "S2" };
  const out = await readPortalDrawdownsFromSap(service, { readAll: async () => [rowOf(), own] });
  assert.deepEqual(Object.keys(out), ["1000-00000045"]);
  assert.deepEqual(out["1000-00000045"], RECORD);
  assert.equal(recordOf(own), null);
});

test("an update is PATCHed onto the row with its ETag and returns the new record", async () => {
  const sap = fakeSap();
  const next = await updatePortalDrawdownInSap(service, "1000-00000045", (cur) => ({ ...cur, stage: "checker", history: [...cur.history, { at: "2026-12-03T06:00:00.000Z", by: "maker1", action: "forward", remark: "", round: 1 }] }), sap);
  assert.equal(next.stage, "checker");
  const patch = sap.calls.find((c) => c.method === "PATCH");
  assert.equal(patch.headers["if-match"], 'W/"1"');
  assert.equal(patch.body.PortalStage, "checker");
  assert.equal(JSON.parse(patch.body.PortalHistoryJson).length, 2);
  assert.equal("BusinessPartner" in patch.body, false, "the row's own fields are never written");
});

test("a 412 is read and decided once more; a second 412 is a 409", async () => {
  const once = fakeSap({ conflicts: 1 });
  let seen = 0;
  await updatePortalDrawdownInSap(service, "1000-00000045", (cur) => ((seen += 1), { ...cur, round: 2 }), once);
  assert.equal(seen, 2);
  const twice = fakeSap({ conflicts: 2 });
  await assert.rejects(() => updatePortalDrawdownInSap(service, "1000-00000045", (cur) => cur, twice), (e) => e.status === 409);
});

test("a first save on a row with no portal fields gets undefined as the current record", async () => {
  const sap = fakeSap({ row: rowOf({ PortalCustomerId: "", PortalTermsJson: "", PortalHistoryJson: "" }) });
  let got = "unset";
  await updatePortalDrawdownInSap(service, "1000-00000045", (cur) => ((got = cur), RECORD), sap);
  assert.equal(got, undefined);
  assert.equal(sap.row().PortalCustomerId, "CR1A2B3C4D");
});

test("a missing row is a 404, SAP's refusal is a clear error, an unreachable SAP is a 503", async () => {
  await assert.rejects(() => updatePortalDrawdownInSap(service, "1000-00000099", (c) => c, fakeSap({ row: null })), (e) => e.status === 404);
  const refuse = fakeSap({ fail: (m) => (m === "PATCH" ? { status: 400, body: { error: { message: "bad value" } } } : null) });
  await assert.rejects(() => updatePortalDrawdownInSap(service, "1000-00000045", (c) => c, refuse), /did not take the portal workflow of drawdown 1000-00000045: bad value/);
  const down = fakeSap({ fail: (m) => (m === "PATCH" ? { status: 502, body: {} } : null) });
  await assert.rejects(() => updatePortalDrawdownInSap(service, "1000-00000045", (c) => c, down), (e) => e.status === 503);
});
