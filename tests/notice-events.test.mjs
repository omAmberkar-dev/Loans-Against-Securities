import test from "node:test";
import assert from "node:assert/strict";
import { noticeAction, noticeEventBody, postNoticeEvent, recordNoticeEvent, NOTICE_EVENT_MAX } from "../server/integrations/sap/notice-event.mjs";

/* A push body as LAS sends it to the portal (portal-events.mjs / approval-mail.mjs), with a PDF that must not reach the event. */
const INVOICE = {
  portal_id: "84",
  source_key: "invoice:1000-700001-2026-11-due:INV-9",
  type: "invoice",
  subject: "Dues for November 2026",
  summary: "Dues for November 2026: Rs.1,000.00, Invoice No. INV-9 (drawdown 700001).",
  body: "Your dues for November 2026 are due.",
  sent_to: "customer@example.com",
  sanction_no: "9",
  drawdown_no: "700001",
  doc_kind: "invoice",
  doc_id: "RC9vfDEwMDB8MjAyNi0xMQ",
  attachment: "Invoice_Nov.pdf",
  attachments: [{ file_name: "Invoice_Nov.pdf", content_type: "application/pdf", content_base64: "JVBERi0=" }],
  sent_at: "2026-12-07T10:00:00.000Z",
  sent_by: "checker1",
};

test("a notice's event: one LasEvent row, action <type>.sent, keyed by its source_key, its document as obj_key", () => {
  const row = noticeEventBody(INVOICE, { now: "2026-12-07T10:00:01.000Z" });
  assert.equal(row.target_app, "PORTAL");
  assert.equal(row.obj_type, "INVOICE");
  assert.equal(row.action, "invoice.sent");
  assert.equal(row.source_key, INVOICE.source_key);
  assert.equal(row.obj_key, "RC9vfDEwMDB8MjAyNi0xMQ");
  assert.equal(row.actor_user, "checker1");
  assert.equal(row.status_after, "SENT");
  assert.equal(noticeAction("sanction"), "sanction.sent");
});

test("after_json carries the notice's facts, never the PDFs, the customer's address or a refund record", () => {
  const row = noticeEventBody({ ...INVOICE, refund: { amount: 600 } });
  const facts = JSON.parse(row.after_json);
  assert.equal(facts.customer_id, "84");
  assert.equal(facts.summary, INVOICE.summary);
  assert.equal(facts.attachment, "Invoice_Nov.pdf");
  assert.equal("attachments" in facts, false);
  assert.equal("sent_to" in facts, false);
  assert.equal("refund" in facts, false);
});

test("a body that would overflow after_json is left out and flagged; the summary stays", () => {
  const row = noticeEventBody({ ...INVOICE, body: "x".repeat(NOTICE_EVENT_MAX + 10) });
  const facts = JSON.parse(row.after_json);
  assert.equal(facts.body, undefined);
  assert.equal(facts.body_omitted, true);
  assert.equal(facts.summary, INVOICE.summary);
});

test("the event is written once: a row already there with the same source_key is the duplicate", async () => {
  const written = [];
  const core = { key: "lasCore" };
  const readAll = async () => [];
  const request = async (svc, method, path, query, body) => (written.push(body), { status: 201, body: {} });
  assert.deepEqual(await postNoticeEvent(core, INVOICE, { readAll, request }), { state: "delivered" });
  assert.equal(written.length, 1);
  assert.equal(written[0].action, "invoice.sent");

  const again = await postNoticeEvent(core, INVOICE, { readAll: async () => [{ source_key: INVOICE.source_key }], request });
  assert.deepEqual(again, { state: "delivered", duplicate: true });
  assert.equal(written.length, 1, "no second row");
});

test("SAP refusing the event throws, and the caller logs it", async () => {
  await assert.rejects(
    () => postNoticeEvent({}, INVOICE, { readAll: async () => [], request: async () => ({ status: 400, body: { error: { message: { value: "bad" } } } }) }),
    /refused the invoice.sent event/,
  );
});

test("recordNoticeEvent never throws: a failed write comes back as an error, and PORTAL_NOTICE_EVENTS=off writes nothing", async () => {
  const quiet = console.error;
  console.error = () => {};
  try {
    const failed = await recordNoticeEvent(INVOICE, { core: {}, readAll: async () => { throw new Error("no SAP"); } });
    assert.deepEqual(failed, { error: "no SAP" });
  } finally {
    console.error = quiet;
  }
  process.env.PORTAL_NOTICE_EVENTS = "off";
  try {
    assert.deepEqual(await recordNoticeEvent(INVOICE, { core: {}, readAll: async () => { throw new Error("must not be called"); } }), { skipped: "off" });
  } finally {
    delete process.env.PORTAL_NOTICE_EVENTS;
  }
});
