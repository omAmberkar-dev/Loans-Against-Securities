import test from "node:test";
import assert from "node:assert/strict";
import { createHash, createHmac, randomUUID } from "node:crypto";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

/*
 * LAS Central's side of the agreement contract v2 (docs/LAS-AGREEMENT-INTEGRATION.md of the portal): the
 * "agreement sent" notice and its retries, the inbound ledger, and the checks on the portal's events that
 * come before SAP is read. Config is read at import, so the environment is set first.
 */
process.env.PORTAL_API_URL = "http://portal.test";
process.env.LAS_CALLBACK_SECRET = "callback-secret";
process.env.LAS_CENTRAL_INTEGRATION_KEY = "int-key";
process.env.PORTAL_AGREEMENT_STORE = path.join(mkdtempSync(path.join(tmpdir(), "las-agreements-")), "portal-agreements.json");

const notice = await import("../server/integrations/portal-agreement-notice.mjs");
const { readStore, updateStore } = await import("../server/workspace/portal-agreement-store.mjs");
const { ingestEvent, AgreementError, tenureOf } = await import("../server/integrations/portal-agreements.mjs");
const { agreementId, parseAgreementId } = await import("../src/utils/sanctionAgreement.js");
const { requireIntegrationKey } = await import("../server/middleware/portal-key.mjs");

const reset = () =>
  updateStore((s) => {
    s.notices = [];
    s.events = {};
    s.otpProofs = {};
  });
const reply = (status, body = {}) => async () => ({ status, json: async () => body });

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

test("the sent notice is HMAC-signed over the exact body and delivered on 2xx", async () => {
  await reset();
  const calls = [];
  const fetchImpl = async (url, init) => {
    calls.push({ url, init });
    return { status: 200, json: async () => ({ accepted: true }) };
  };
  await notice.queueSentNotice({ customerId: "7", agreementId: "1000-55-1", version: 1 }, { send: false });
  const out = await notice.flushNotices({ fetchImpl });
  assert.deepEqual(out, { delivered: 1, retrying: 0, dead: 0 });
  const { url, init } = calls[0];
  assert.equal(url, "http://portal.test/integrations/las/events");
  assert.equal(init.headers["X-LAS-Signature"], `sha256=${createHmac("sha256", "callback-secret").update(init.body).digest("hex")}`);
  const body = JSON.parse(init.body);
  assert.equal(body.event_type, "las.agreement.sent.v1");
  assert.equal(body.customer_id, 7);
  assert.equal(body.agreement_id, "1000-55-1");
  assert.equal(body.source_system, "LAS-Central");
  assert.match(body.event_id, /^[0-9a-f-]{36}$/);
  assert.equal(notice.noticeStatus("1000-55-1").state, "delivered");
});

test("a notice for an agreement already queued is not queued twice", async () => {
  await reset();
  const a = await notice.queueSentNotice({ customerId: "7", agreementId: "1000-56-1", version: 1 }, { send: false });
  const b = await notice.queueSentNotice({ customerId: "7", agreementId: "1000-56-1", version: 1 }, { send: false });
  assert.equal(a.eventId, b.eventId);
  assert.equal(readStore().notices.length, 1);
});

test("customer_not_ready is retried with the same bytes; a 422 is dead at once", async () => {
  await reset();
  const bodies = [];
  const answers = [reply(409, { code: "customer_not_ready" }), reply(200, { accepted: true })];
  const fetchImpl = (url, init) => {
    bodies.push(init.body);
    return answers.shift()();
  };
  let t = Date.now();
  await notice.queueSentNotice({ customerId: "7", agreementId: "1000-57-1", version: 1 }, { send: false, now: t });
  assert.deepEqual(await notice.flushNotices({ fetchImpl, now: () => t }), { delivered: 0, retrying: 1, dead: 0 });
  // Not due yet: nothing is sent.
  assert.deepEqual(await notice.flushNotices({ fetchImpl, now: () => t + 1000 }), { delivered: 0, retrying: 0, dead: 0 });
  t += 3000; // 2^1 s after the first failure
  assert.deepEqual(await notice.flushNotices({ fetchImpl, now: () => t }), { delivered: 1, retrying: 0, dead: 0 });
  assert.equal(bodies.length, 2);
  assert.equal(bodies[0], bodies[1], "the same bytes each time");

  await notice.queueSentNotice({ customerId: "9", agreementId: "1000-58-1", version: 1 }, { send: false, now: t });
  const dead = await notice.flushNotices({ fetchImpl: reply(422, { code: "invalid_event" }), now: () => t });
  assert.equal(dead.dead, 1);
  assert.equal(notice.noticeStatus("1000-58-1").state, "dead");
  // Sent again by hand: a new notice that goes.
  await notice.resendNotice("1000-58-1", { send: false, now: t });
  assert.deepEqual(await notice.flushNotices({ fetchImpl: reply(200), now: () => t }), { delivered: 1, retrying: 0, dead: 0 });
});

test("retry rules: ordering and server trouble retry, other 4xx are final, attempts are capped", () => {
  assert.equal(notice.retryable(409, "customer_not_ready"), true);
  assert.equal(notice.retryable(409, "something_else"), false);
  for (const s of [0, 401, 408, 429, 500, 503]) assert.equal(notice.retryable(s, ""), true, String(s));
  for (const s of [400, 404, 422]) assert.equal(notice.retryable(s, ""), false, String(s));
  assert.equal(notice.backoffSeconds(1), 2);
  assert.equal(notice.backoffSeconds(5), 32);
  assert.equal(notice.backoffSeconds(15), 900);
});

test("a notice whose send died mid-way is taken up again once its lease ends", async () => {
  await reset();
  const t = Date.now();
  await notice.queueSentNotice({ customerId: "7", agreementId: "1000-59-1", version: 1 }, { send: false, now: t });
  await updateStore((s) => {
    s.notices[0].state = "sending";
    s.notices[0].lockedUntil = new Date(t + 60000).toISOString();
  });
  assert.equal((await notice.flushNotices({ fetchImpl: reply(200), now: () => t + 1000 })).delivered, 0, "leased: left alone");
  assert.equal((await notice.flushNotices({ fetchImpl: reply(200), now: () => t + 61000 })).delivered, 1, "lease over: sent");
});

/* ---- inbound events: what is refused before SAP is read ---- */
const pdf = Buffer.from("%PDF-1.4\nsigned\n%%EOF");
const sha = (b) => createHash("sha256").update(b).digest("hex");
const signed = (over = {}) => ({
  contract_version: "1.0",
  event_id: randomUUID(),
  event_type: "portal.agreement.signed.v1",
  occurred_at: "2026-11-18T10:00:00Z",
  source_system: "LAS-Customer-Portal",
  customer_id: 7,
  agreement_id: "1000-55-1",
  version: 1,
  signed_at: "2026-11-18T10:00:00Z",
  signed_by: "a@b.test",
  client_ip: "1.2.3.4",
  signing: { method: "esign", evidence: { issued_sha256: "a".repeat(64), signed_sha256: sha(pdf), otp_proof_id: "proof-1", signer_name: "Asha" } },
  document: { filename: "x.pdf", mime_type: "application/pdf", byte_size: pdf.length, sha256: sha(pdf), base64: pdf.toString("base64") },
  ...over,
});
const refused = async (body, status, code) => {
  await assert.rejects(ingestEvent(body), (e) => e instanceof AgreementError && e.status === status && e.code === code, `${status} ${code}`);
};

test("the signed event is validated: envelope, document, hashes, proof id", async () => {
  await refused({ ...signed(), contract_version: "2.0" }, 422, "invalid_event");
  await refused({ ...signed(), event_id: "not-a-uuid" }, 422, "invalid_event");
  await refused({ ...signed(), source_system: "other" }, 422, "invalid_event");
  await refused({ ...signed(), event_type: "portal.something.v1" }, 422, "invalid_event");
  await refused(signed({ customer_id: "abc" }), 422, "invalid_customer");
  const b = signed();
  await refused({ ...b, document: { ...b.document, base64: "!!!!" } }, 422, "invalid_event");
  await refused({ ...b, document: { ...b.document, sha256: "0".repeat(64) } }, 422, "invalid_event");
  const notPdf = Buffer.from("hello world, not a pdf");
  await refused({ ...b, document: { ...b.document, base64: notPdf.toString("base64"), sha256: sha(notPdf) }, signing: { method: "esign", evidence: { ...b.signing.evidence, signed_sha256: sha(notPdf) } } }, 422, "invalid_event");
  await refused({ ...b, signing: { method: "esign", evidence: { ...b.signing.evidence, signed_sha256: "f".repeat(64) } } }, 422, "invalid_event");
  await refused({ ...b, signing: { method: "esign", evidence: { ...b.signing.evidence, otp_proof_id: "" } } }, 422, "invalid_event");
  await refused({ ...b, signing: { method: "drawn", evidence: b.signing.evidence } }, 422, "invalid_event");
});

test("an event_id seen before: the same event is a duplicate, a different one conflicts", async () => {
  await reset();
  const b = signed();
  // Seed the ledger the way a recorded event leaves it, then replay.
  const stable = (v) => (Array.isArray(v) ? `[${v.map(stable).join(",")}]` : v && typeof v === "object" ? `{${Object.keys(v).sort().map((k) => `${JSON.stringify(k)}:${stable(v[k])}`).join(",")}}` : JSON.stringify(v ?? null));
  await updateStore((s) => {
    s.events[b.event_id] = { digest: sha(Buffer.from(stable(b))), type: b.event_type, agreementId: b.agreement_id, at: new Date().toISOString() };
  });
  assert.deepEqual(await ingestEvent(b), { status: 200, body: { accepted: true, duplicate: true } });
  await refused({ ...b, signed_by: "someone-else@b.test" }, 409, "event_conflict");
});

test("an unknown event type is refused", async () => {
  await refused({ ...signed(), event_type: "portal.agreement.declined.v1" }, 422, "invalid_event");
});
