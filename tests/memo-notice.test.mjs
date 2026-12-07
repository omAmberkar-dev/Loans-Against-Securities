import test from "node:test";
import assert from "node:assert/strict";
import { sendWithMemo, storeMemo, commRowOf, MEMO_DMS_CATEGORY, MEMO_PURPOSE } from "../server/integrations/sap/memo-notice.mjs";

/*
 * The memo's SAP write (sap/memo-notice.mjs): DMS upload, the notice row, the attachment row, then the email, then mail_status. Property
 * names are the service's ($metadata of ZFS_SD_LASCOMM, 2026-12-07). SAP is a fake here: every call is recorded, so the order and the
 * bodies can be checked, and each refusal can be made to happen.
 */
const PDF = Buffer.from("%PDF-1.4\n1 0 obj << >> endobj\n%%EOF");
const COMM = "3f2504e0-4f89-41d3-9a0c-0305e82c3301";
const MEMO = {
  customerId: "84",
  businessPartner: "0000000100",
  sourceKey: "drawdown-approved:1000-20000008",
  commType: "drawdown",
  subject: "Drawdown 70000099 approved – Drawdown Memo attached",
  summary: "Drawdown 70000099 approved: Rs.500,000.00 against Sanction 100451. The Drawdown Memo is attached.",
  body: "Your drawdown has been approved.",
  sentTo: "customer@example.com",
  applicationRef: "1000-20000008",
  sanctionNo: "100451",
  drawdownNo: "70000099",
  docKind: "drawdown",
  docId: "1000-20000008",
  fileName: "Drawdown_Memo.pdf",
  bytes: PDF,
  sentByUser: "checker1",
  label: "Drawdown Memo",
};
const comm = { key: "lasComm" };
const dms = { key: "lasDms" };

/* A fake SAP: `answer(method, path, body)` gives { status, body } for each call; the default is a clean success. */
function fakeSap({ readRows = {}, answer = () => undefined } = {}) {
  const calls = [];
  const defaults = (method, path, body) => {
    if (method === "POST" && path === "Document/SAP__self.Upload") return { status: 201, body: { DocumentNumber: "0000001234", DocumentVersion: "01" } };
    // SAP keeps the key LAS sent and answers the row with it.
    if (method === "POST" && path === "LasCommunication") return { status: 201, body: { comm_id: body.comm_id } };
    if (method === "POST" && path === "LasCommAttachment") return { status: 201, body: {} };
    if (method === "PATCH") return { status: 204, body: {} };
    if (method === "POST" && path.endsWith("/SAP__self.SetDeletionFlag")) return { status: 204, body: {} };
    return { status: 500, body: {} };
  };
  return {
    calls,
    io: {
      readAll: async (svc, set, query) => {
        calls.push(["READ", set, query]);
        return readRows[set] || [];
      },
      request: async (svc, method, path, query, body) => {
        calls.push([method, path, body]);
        return answer(method, path, body) || defaults(method, path, body);
      },
    },
  };
}
const quiet = async (fn) => {
  const e = console.error;
  console.error = () => {};
  try {
    return await fn();
  } finally {
    console.error = e;
  }
};

test("the notice row has every property of LasCommunication, snake_case, none left out (all are non-nullable)", () => {
  const row = commRowOf(MEMO, "2026-12-07T10:00:00.000Z", COMM);
  assert.equal(row.comm_id, COMM, "LAS sends the key");
  assert.deepEqual(Object.keys(row).sort(), [
    "comm_id", "application_ref", "attachment_names", "body", "body_format", "comm_type", "customer_id", "doc_id", "doc_kind", "drawdown_no",
    "mail_status", "sanction_no", "sent_at", "sent_by_user", "sent_to", "source_key", "subject", "summary", "business_partner",
  ].sort());
  assert.equal(row.customer_id, "84");
  assert.equal(row.business_partner, "0000000100");
  assert.equal(row.source_key, "drawdown-approved:1000-20000008");
  assert.equal(row.comm_type, "drawdown");
  assert.equal(row.drawdown_no, "70000099");
  assert.equal(row.sanction_no, "100451");
  assert.equal(row.doc_kind, "drawdown");
  assert.equal(row.doc_id, "1000-20000008");
  assert.equal(row.attachment_names, "Drawdown_Memo.pdf");
  assert.equal(row.body_format, "text");
  assert.equal(row.sent_by_user, "checker1");
  assert.equal(row.mail_status, "none");
  assert.equal(row.sent_at, "2026-12-07T10:00:00.000Z");
  assert.equal(commRowOf({ ...MEMO, body: "x".repeat(200010) }).body.length, 200000, "a body over the limit is cut");
  assert.equal(commRowOf({ ...MEMO, businessPartner: undefined, sentByUser: "" }).sent_by_user, "LAS", "no user: LAS");
});

test("one approved drawdown: the DMS upload, then the notice row, then the attachment row linking the DMS document", async () => {
  const sap = fakeSap();
  const out = await storeMemo(MEMO, { comm, dms, io: sap.io });
  const posted = sap.calls.find((c) => c[0] === "POST" && c[1] === "LasCommunication")[2];
  assert.match(posted.comm_id, /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/, "a fresh GUID made by LAS");
  assert.notEqual(posted.comm_id, "00000000-0000-0000-0000-000000000000");
  assert.deepEqual(out, { commId: posted.comm_id, existing: false, mailStatus: "none" });
  const writes = sap.calls.filter((c) => c[0] === "POST").map((c) => c[1]);
  assert.deepEqual(writes, ["Document/SAP__self.Upload", "LasCommunication", "LasCommAttachment"]);
  const att = sap.calls.find((c) => c[1] === "LasCommAttachment")[2];
  assert.deepEqual(Object.keys(att).sort(), ["comm_id", "content_type", "dms_category", "dms_doc_number", "dms_doc_version", "file_name", "purpose", "seq", "sha256", "size_bytes"].sort());
  assert.equal(att.comm_id, posted.comm_id, "the attachment links to the same key the notice row was sent with");
  assert.equal(att.seq, "001");
  assert.equal(att.content_type, "application/pdf");
  assert.equal(att.size_bytes, PDF.length);
  assert.equal(att.dms_doc_number, "1234");
  assert.equal(att.dms_doc_version, "01");
  assert.equal(att.dms_category, MEMO_DMS_CATEGORY);
  assert.equal(att.purpose, MEMO_PURPOSE);
  assert.match(att.sha256, /^[0-9a-f]{64}$/);
});

test("a repeat of the same approval finds the row by customer_id and source_key, and writes nothing new", async () => {
  const sap = fakeSap({
    readRows: { LasCommunication: [{ comm_id: COMM, mail_status: "sent" }], LasCommAttachment: [{ comm_id: COMM, dms_doc_number: "1234" }] },
  });
  const out = await storeMemo(MEMO, { comm, dms, io: sap.io });
  assert.deepEqual(out, { commId: COMM, existing: true, mailStatus: "sent" });
  assert.equal(sap.calls.filter((c) => c[0] === "POST").length, 0);
  assert.match(sap.calls.find((c) => c[0] === "READ" && c[1] === "LasCommunication")[2], /customer_id%20eq%20'84'%20and%20source_key%20eq/);
});

test("a repeat whose email already went is refused, and its email is not sent again", async () => {
  const sap = fakeSap({ readRows: { LasCommunication: [{ comm_id: COMM, mail_status: "sent" }], LasCommAttachment: [{ comm_id: COMM }] } });
  let sent = 0;
  await assert.rejects(() => sendWithMemo(MEMO, async () => (sent++, {}), { comm, dms, io: sap.io }), /already sent to the customer/);
  assert.equal(sent, 0);
});

test("a refused notice row sends no email, and flags the uploaded DMS document for deletion", async () => {
  const sap = fakeSap({ answer: (m, p) => (m === "POST" && p === "LasCommunication" ? { status: 400, body: { error: { message: { value: "bad field" } } } } : undefined) });
  let sent = 0;
  await quiet(async () => assert.rejects(() => sendWithMemo(MEMO, async () => (sent++, {}), { comm, dms, io: sap.io }), /SAP refused the Drawdown Memo notice/));
  assert.equal(sent, 0, "no email");
  assert.ok(sap.calls.some((c) => /SetDeletionFlag/.test(c[1])), "the DMS document is flagged");
});

test("a refused attachment row flags the DMS document, and the error says the attachment was not stored", async () => {
  const sap = fakeSap({ answer: (m, p) => (m === "POST" && p === "LasCommAttachment" ? { status: 500, body: {} } : undefined) });
  await quiet(async () => {
    await assert.rejects(() => storeMemo(MEMO, { comm, dms, io: sap.io }), /Drawdown Memo attachment/);
  });
  assert.ok(sap.calls.some((c) => /SetDeletionFlag/.test(c[1])), "the DMS document is flagged");
});

test("a GUID that SAP does not return as a GUID is refused before any link is written", async () => {
  const sap = fakeSap({ answer: (m, p) => (m === "POST" && p === "LasCommunication" ? { status: 201, body: { comm_id: "not-a-guid" } } : undefined) });
  await quiet(async () => assert.rejects(() => storeMemo(MEMO, { comm, dms, io: sap.io }), /not a GUID/));
  assert.equal(sap.calls.filter((c) => c[1] === "LasCommAttachment").length, 0);
});

test("the all-zero GUID is never accepted: not as SAP's answer, not as another key than the one sent, not on a row already held", async () => {
  const ZERO = "00000000-0000-0000-0000-000000000000";
  const zeroed = fakeSap({ answer: (m, p) => (m === "POST" && p === "LasCommunication" ? { status: 201, body: { comm_id: ZERO } } : undefined) });
  await quiet(async () => assert.rejects(() => storeMemo(MEMO, { comm, dms, io: zeroed.io }), /all-zero GUID/));
  assert.equal(zeroed.calls.filter((c) => c[1] === "LasCommAttachment").length, 0, "no attachment under the zero key");

  const other = fakeSap({ answer: (m, p) => (m === "POST" && p === "LasCommunication" ? { status: 201, body: { comm_id: COMM } } : undefined) });
  await quiet(async () => assert.rejects(() => storeMemo(MEMO, { comm, dms, io: other.io }), /different id than the one LAS sent/));
  assert.ok(other.calls.some((c) => /SetDeletionFlag/.test(c[1])), "the DMS document is flagged");

  const held = fakeSap({ readRows: { LasCommunication: [{ comm_id: ZERO, mail_status: "sent" }] } });
  await assert.rejects(() => storeMemo(MEMO, { comm, dms, io: held.io }), /all-zero GUID/);
  assert.equal(held.calls.filter((c) => c[0] === "POST").length, 0);
});

test("two memos get two different keys", async () => {
  const sap = fakeSap();
  await storeMemo(MEMO, { comm, dms, io: sap.io });
  await storeMemo({ ...MEMO, sourceKey: "drawdown-approved:1000-20000009" }, { comm, dms, io: sap.io });
  const keys = sap.calls.filter((c) => c[0] === "POST" && c[1] === "LasCommunication").map((c) => c[2].comm_id);
  assert.equal(keys.length, 2);
  assert.notEqual(keys[0], keys[1]);
});

test("an email that does not go sets mail_status failed and passes its error on; one that goes sets sent", async () => {
  const ok = fakeSap();
  await sendWithMemo(MEMO, async () => ({ sent: true }), { comm, dms, io: ok.io });
  const patches = ok.calls.filter((c) => c[0] === "PATCH");
  assert.deepEqual(patches.map((c) => c[2]), [{ mail_status: "sent" }]);
  const sentKey = ok.calls.find((c) => c[0] === "POST" && c[1] === "LasCommunication")[2].comm_id;
  assert.equal(patches[0][1], `LasCommunication(comm_id=${sentKey})`);

  const failed = fakeSap();
  await assert.rejects(() => sendWithMemo(MEMO, async () => { throw new Error("SMTP down"); }, { comm, dms, io: failed.io }), /SMTP down/);
  assert.deepEqual(failed.calls.filter((c) => c[0] === "PATCH").map((c) => c[2].mail_status), ["failed"]);
});

test("a file that is not a PDF is not stored, and nothing is sent to SAP", async () => {
  const sap = fakeSap();
  await assert.rejects(() => storeMemo({ ...MEMO, bytes: Buffer.from("not a pdf") }, { comm, dms, io: sap.io }), /not a PDF/);
  assert.equal(sap.calls.length, 0);
});

test("a customer who is not a portal customer: nothing stored, the email goes as before", async () => {
  const sap = fakeSap();
  let sent = 0;
  await sendWithMemo({ ...MEMO, customerId: "" }, async () => (sent++, { sent: true }), { comm, dms, io: sap.io });
  assert.equal(sent, 1);
  assert.equal(sap.calls.length, 0);
});
