import test from "node:test";
import assert from "node:assert/strict";
import { SENT_FILTER, idOf, readSentIdsFromSap, writeSentToSap } from "../server/integrations/sap/sent-to-checker.mjs";

/*
 * The maker-to-checker send on the application row (integrations/sap/sent-to-checker.mjs: LasSanction SentToCheckerBy / SentToCheckerAt, T001) against
 * an in-memory fake of the row: sending sets both fields with the row's ETag, clearing empties them, a row that was never sent is left untouched
 * (no write), a missing row is a 404 when sending and nothing when clearing, and SAP's refusals become clear errors. No SAP is called.
 */
const service = { key: "lasSanction" };

function fakeSap({ row = { CompanyCode: "9990", SrNo: "10000270", SentToCheckerBy: "", SentToCheckerAt: null, "@odata.etag": 'W/"1"' }, fail } = {}) {
  const calls = [];
  const request = async (_svc, method, path, _q, body, headers) => {
    calls.push({ method, path, body, headers });
    if (fail?.(method)) return fail(method);
    if (!row) return { status: 404, body: {} };
    if (method === "GET") return { status: 200, body: row };
    if (method === "PATCH") {
      row = { ...row, ...body, "@odata.etag": 'W/"2"' };
      return { status: 200, body: row };
    }
    return { status: 405, body: {} };
  };
  return { request, calls, row: () => row };
}

test("the ids sent are those whose SentToCheckerAt really holds a value: null, empty and SAP's initial date are not a send", async () => {
  let asked;
  const ids = await readSentIdsFromSap(service, {
    readAll: async (_s, set, query) => (
      (asked = { set, query }),
      [
        { CompanyCode: "9990", SrNo: "10000270", SentToCheckerAt: "2026-12-03T10:00:00Z" },
        { CompanyCode: "9990", SrNo: "10000271", SentToCheckerAt: null },
        { CompanyCode: "9990", SrNo: "10000272", SentToCheckerAt: "" },
        { CompanyCode: "9990", SrNo: "10000273", SentToCheckerAt: "0001-01-01T00:00:00Z" },
        { CompanyCode: "9990", SrNo: "10000236", SentToCheckerAt: "2026-11-25T06:47:01Z" },
      ]
    ),
  });
  assert.deepEqual(ids, ["9990/10000270", "9990/10000236"]);
  assert.equal(asked.set, "LasSanction");
  // SAP does the filtering with a date above the year 2000: `ne null` and `ne 0001-01-01` return every row (the empty timestamp is an initial value).
  assert.equal(decodeURIComponent(asked.query), "$select=CompanyCode,SrNo,SentToCheckerBy,SentToCheckerAt&$filter=SentToCheckerAt gt 2000-01-01T00:00:00Z");
  assert.equal(SENT_FILTER, "SentToCheckerAt gt 2000-01-01T00:00:00Z");
  assert.equal(idOf({ CompanyCode: "9990", SrNo: "10000270" }), "9990/10000270");
});

test("sending sets who and when with the row's ETag; clearing empties both", async () => {
  const sap = fakeSap();
  await writeSentToSap(service, "9990/10000270", "maker", true, { ...sap, now: () => "2026-12-03T10:00:00.000Z" });
  const patch = sap.calls.find((c) => c.method === "PATCH");
  assert.equal(patch.headers["if-match"], 'W/"1"');
  assert.deepEqual(patch.body, { SentToCheckerBy: "maker", SentToCheckerAt: "2026-12-03T10:00:00.000Z" });
  assert.match(patch.path, /LasSanction\(CompanyCode='9990',SrNo='10000270'\)/);
  sap.calls.length = 0;
  await writeSentToSap(service, "9990/10000270", "checker", false, sap);
  assert.deepEqual(sap.calls.find((c) => c.method === "PATCH").body, { SentToCheckerBy: "", SentToCheckerAt: null });
});

test("clearing a row that was never sent writes nothing; a missing row is a 404 when sending and nothing when clearing", async () => {
  const idle = fakeSap();
  await writeSentToSap(service, "9990/10000270", "checker", false, idle);
  assert.deepEqual(idle.calls.map((c) => c.method), ["GET"], "only the read");
  const none = fakeSap({ row: null });
  await writeSentToSap(service, "9990/10000299", "checker", false, none);
  await assert.rejects(() => writeSentToSap(service, "9990/10000299", "maker", true, none), (e) => e.status === 404);
});

test("a bad id, SAP's refusal and an unreachable SAP are clear errors", async () => {
  await assert.rejects(() => writeSentToSap(service, "nonsense", "maker", true, fakeSap()), (e) => e.status === 400);
  const refuse = fakeSap({ fail: (m) => (m === "PATCH" ? { status: 400, body: { error: { message: "bad value" } } } : null) });
  await assert.rejects(() => writeSentToSap(service, "9990/10000270", "maker", true, refuse), /refused the send to the checker of application 9990\/10000270: bad value/);
  const down = fakeSap({ fail: (m) => (m === "PATCH" ? { status: 502, body: {} } : null) });
  await assert.rejects(() => writeSentToSap(service, "9990/10000270", "maker", true, down), (e) => e.status === 503);
});
