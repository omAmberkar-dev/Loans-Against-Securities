import test from "node:test";
import assert from "node:assert/strict";

/*
 * LAS Central's side of the agreement contract v2 (docs/LAS-AGREEMENT-INTEGRATION.md of the portal) once the agreements moved to SAP (AGENTS.md; the
 * file data/portal-agreements.json and its replay ledger, OTP-proof ledger and HTTP notice queue are gone): the agreement id, the tenure, the integration
 * key, the signing evidence and renewals read from T047/T048, and the "agreement sent" event written to T030. SAP is a double; no SAP is called.
 */
process.env.LAS_CENTRAL_INTEGRATION_KEY = "int-key";

const { tenureOf } = await import("../server/integrations/portal-agreements.mjs");
const { agreementId, parseAgreementId } = await import("../src/utils/sanctionAgreement.js");
const { requireIntegrationKey } = await import("../server/middleware/portal-key.mjs");
const { readAgreementRecords, readRenewal, renewalOf } = await import("../server/integrations/sap/agreement-store.mjs");
const { findSentEvent, postSentEvent, sentKey } = await import("../server/integrations/sap/agreement-sent-event.mjs");
const notice = await import("../server/integrations/portal-agreement-notice.mjs");

test("the agreement id is URL-safe and parses back; the old slash form still parses", () => {
  assert.equal(agreementId("1000", "00055", 2), "1000-55-2");
  assert.match(agreementId("1000", "55", 1), /^[A-Za-z0-9_-]{1,40}$/);
  assert.deepEqual(parseAgreementId("1000-55-2"), { companyCode: "1000", srNo: "55", version: 2 });
  assert.deepEqual(parseAgreementId("1000/55/2"), { companyCode: "1000", srNo: "55", version: 2 });
  assert.equal(parseAgreementId("nonsense"), null);
});

test("tenure is whole years and months between the dates", () => {
  assert.deepEqual(tenureOf("2026-01-15", "2027-07-14"), { years: 1, months: 5 });
  assert.deepEqual(tenureOf("2026-01-01", "2027-01-01"), { years: 1, months: 0 });
  assert.deepEqual(tenureOf("", "2027-01-01"), { years: 0, months: 0 });
});

test("X-Integration-Key: right passes, wrong is 401", () => {
  assert.doesNotThrow(() => requireIntegrationKey({ headers: { "x-integration-key": "int-key" } }));
  assert.throws(() => requireIntegrationKey({ headers: { "x-integration-key": "nope" } }), { status: 401 });
  assert.throws(() => requireIntegrationKey({ headers: {} }), { status: 401 });
});

test("the signing evidence and the renewals are read from T047 and T048 as the file store's two maps gave them", async () => {
  const rows = {
    LasAgreementSigning: [{ agreement_id: "1000-55-1", signed_at: "2026-11-18T12:39:00.863Z" }],
    LasAgreementRenewal: [
      { agreement_id: "1000-55-1", state: "requested", requested_at: "2026-12-01T05:00:00Z", note: "please renew", withdrawn_at: null },
      { agreement_id: "1000-56-1", state: "requested", requested_at: "2026-12-01T05:00:00Z", note: "", withdrawn_at: "2026-12-02T05:00:00Z" },
      { agreement_id: "1000-57-1", state: "done", requested_at: "", note: "", withdrawn_at: "" },
    ],
  };
  const out = await readAgreementRecords({ key: "lasAgr" }, { readAll: async (_s, set) => rows[set] });
  assert.deepEqual(out.agreements, { "1000-55-1": { signedAt: "2026-11-18T12:39:00.863Z" } });
  assert.equal(out.renewals["1000-55-1"].state, "requested");
  assert.equal(out.renewals["1000-55-1"].note, "please renew");
  assert.equal(out.renewals["1000-56-1"].state, "none", "a withdrawn request is no longer open");
  assert.equal(out.renewals["1000-57-1"].state, "none", "any other state is not an open request");
  assert.equal(renewalOf(null), null);
});

test("one renewal is read by its key; a missing one is null; SAP trouble is an error", async () => {
  const hit = await readRenewal({ key: "lasAgr" }, "1000-55-1", { request: async (_s, m, path) => ({ status: 200, body: { agreement_id: "1000-55-1", state: "requested", requested_at: "x", note: "n" }, path }) });
  assert.equal(hit.state, "requested");
  assert.equal(await readRenewal({ key: "lasAgr" }, "1000-99-1", { request: async () => ({ status: 404, body: {} }) }), null);
  await assert.rejects(() => readRenewal({ key: "lasAgr" }, "1000-55-1", { request: async () => ({ status: 502, body: {} }) }), (e) => e.status === 503);
});

test("the agreement-sent event is one T030 row, written once; one already there is the delivery", async () => {
  const calls = [];
  const none = { readAll: async () => [], request: async (_s, m, p, _q, body) => (calls.push({ m, p, body }), { status: 201, body: {} }), now: () => "2026-12-03T10:00:00.000Z" };
  const out = await postSentEvent({ key: "lasCore" }, { customerId: "7", agreementId: "1000-55-1", version: 1, reissue: false }, none);
  assert.deepEqual(out, { state: "delivered", at: "2026-12-03T10:00:00.000Z" });
  assert.equal(calls.length, 1);
  const body = calls[0].body;
  assert.equal(calls[0].p, "LasEvent");
  assert.equal(body.source_key, "AGREEMENT|1000-55-1|1|SENT");
  assert.deepEqual([body.target_app, body.obj_type, body.obj_key, body.action, body.round_no], ["PORTAL", "AGREEMENT", "1000-55-1", "agreement.sent", 1]);
  assert.deepEqual(JSON.parse(body.after_json), { customer_id: "7", agreement_id: "1000-55-1", version: 1, reissue: false });
  assert.equal(sentKey("1000-55-1", 2), "AGREEMENT|1000-55-1|2|SENT", "a reissue is a new version, so a new key");

  const posted = [];
  const held = { readAll: async () => [{ event_at: "2026-12-02T09:00:00Z" }], request: async () => (posted.push(1), { status: 201, body: {} }) };
  assert.deepEqual(await postSentEvent({ key: "lasCore" }, { customerId: "7", agreementId: "1000-55-1", version: 1 }, held), { state: "delivered", duplicate: true, at: "2026-12-02T09:00:00Z" });
  assert.equal(posted.length, 0, "nothing is written twice");
  assert.ok(await findSentEvent({ key: "lasCore" }, "1000-55-1", 1, held));
});

test("SAP refusing the event is a clear error, an unreachable SAP a 503", async () => {
  const refuse = { readAll: async () => [], request: async () => ({ status: 400, body: { error: { message: "bad value" } } }) };
  await assert.rejects(() => postSentEvent({ key: "lasCore" }, { customerId: "7", agreementId: "1000-55-1", version: 1 }, refuse), /refused the agreement-sent event of 1000-55-1: bad value/);
  const down = { readAll: async () => [], request: async () => ({ status: 502, body: {} }) };
  await assert.rejects(() => postSentEvent({ key: "lasCore" }, { customerId: "7", agreementId: "1000-55-1", version: 1 }, down), (e) => e.status === 503);
});

test("the notice never throws (an Approve does not fail for the portal), reports its state, and Resend writes only what is missing", async () => {
  const fine = await notice.queueSentNotice({ customerId: "7", agreementId: "1000-55-1", version: 1 }, { post: async () => ({ state: "delivered", at: "t" }), service: () => ({}) });
  assert.deepEqual(fine, { state: "delivered", at: "t" });
  const failed = await notice.queueSentNotice({ customerId: "7", agreementId: "1000-55-1", version: 1 }, { post: async () => { throw new Error("SAP is down"); }, service: () => ({}) });
  assert.deepEqual(failed, { state: "failed", lastError: "SAP is down" });

  assert.equal(await notice.noticeStatus("nonsense"), null);
  assert.equal(await notice.noticeStatus("1000-55-1", { find: async () => null, service: () => ({}) }), null);
  assert.deepEqual(await notice.noticeStatus("1000-55-1", { find: async () => ({ event_at: "t" }), service: () => ({}) }), { state: "delivered", attempts: 1, lastError: "", at: "t" });

  const posts = [];
  assert.equal(await notice.resendNotice("1000-55-1", { find: async () => ({ event_at: "t" }), post: async (...a) => posts.push(a), service: () => ({}) }), false);
  assert.equal(await notice.resendNotice("1000-55-1", { find: async () => null, post: async (...a) => posts.push(a), service: () => ({}) }), true);
  assert.equal(posts.length, 1, "only the missing event is written");
  assert.equal(typeof notice.startAgreementNotices(), "function", "nothing to flush any more; the start-up call still works");
});
