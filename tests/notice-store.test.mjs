import test from "node:test";
import assert from "node:assert/strict";
import { memoOfNotice, pdfOfNotice, storeNotice } from "../server/integrations/sap/notice-store.mjs";
import { allocationNotice, receiptNotice } from "../server/integrations/portal-events.mjs";

/* Receipt, allocation and closure notices as SAP rows: the key is the event's, never a time; the PDF is built from the notice. */
const R = { srNo: "10000141", companyCode: "9990", amount: 1000, currency: "INR", utrNo: "UTR1", sanctionNo: "100186", disbursementNo: "80000042", customerCode: "700000894" };

test("receipt and allocation keys carry no time: the same event twice is the same key", () => {
  assert.equal(receiptNotice("receiptApprove", R, "c").source_key, receiptNotice("receiptApprove", R, "c").source_key);
  assert.equal(receiptNotice("receiptApprove", R, "c").source_key, "receipt:9990-10000141:approved");
  assert.equal(allocationNotice({ status: "S", allocated: 500, allocationNo: "A7", remaining: 0 }, R, "c").source_key, "allocation:9990-A7");
  assert.equal(allocationNotice({ status: "S", allocated: 500, remaining: 0 }, R, "c"), null);
});

test("a receipt notice becomes a memo with its own PDF and the receipt number as DocId", () => {
  const n = receiptNotice("receiptApprove", R, "c");
  const m = memoOfNotice(n, { customerId: "CR00000113", partner: "700000894" });
  assert.equal(m.commType, "receipt");
  assert.equal(m.docId, "10000141");
  assert.equal(m.files.length, 1);
  assert.equal(Buffer.from(m.files[0].bytes).subarray(0, 5).toString(), "%PDF-");
  assert.ok(pdfOfNotice(n).fileName.endsWith(".pdf"));
});

test("a notice's attachments (two closure PDFs) are all kept; other types and PORTAL_MEMO_SAP=off are skipped", async () => {
  const pdf = Buffer.from("%PDF-1.4 x").toString("base64");
  const n = { type: "closure", source_key: "closure:9990-C1", attachments: [{ file_name: "a.pdf", content_base64: pdf }, { file_name: "b.pdf", content_base64: pdf }] };
  assert.equal(memoOfNotice(n, { customerId: "1" }).files.length, 2);
  assert.deepEqual(await storeNotice({ type: "sanction", source_key: "k" }, {}), { skipped: true });
  process.env.PORTAL_MEMO_SAP = "off";
  try {
    assert.deepEqual(await storeNotice(n, { customerId: "1" }), { skipped: true });
  } finally {
    delete process.env.PORTAL_MEMO_SAP;
  }
});

test("refund, limit alert and prepayment are stored; a sale, a sanction and an email without the limit-alert key are not", async () => {
  const { isStored } = await import("../server/integrations/sap/notice-store.mjs");
  assert.ok(isStored({ type: "refund", source_key: "refund:9990-RF-1" }));
  assert.ok(isStored({ type: "email", source_key: "limit-alert:ab12cd34" }));
  assert.ok(isStored({ type: "collateral", source_key: "collateral-repayment:100132:PP-7:performed" }));
  assert.ok(!isStored({ type: "collateral", source_key: "collateral-sale:100132:S-1:approved" }));
  assert.ok(!isStored({ type: "email", source_key: "refund:9990-1-2:2026-12-01" }));
});

test("a limit alert has no PDF (files empty, no DocId); HTML bodies are marked html", () => {
  const m = memoOfNotice({ type: "email", source_key: "limit-alert:ab12", body: "<html><body>x</body></html>", subject: "s" }, { customerId: "1" });
  assert.deepEqual(m.files, []);
  assert.equal(m.docId, "");
  assert.equal(m.bodyFormat, "html");
  assert.equal(m.applicationRef, "");
});
