import test from "node:test";
import assert from "node:assert/strict";
import { approvalEmail } from "../server/integrations/approval-mail.mjs";

test("the closure email lists the securities unpledged, in HTML and text", () => {
  const { html, text } = approvalEmail({
    title: "Your Loan Facility 7 Is Closed",
    customerName: "Asha",
    intro: "Closed.",
    rows: [["Sanction No.", "7"]],
    table: { heading: "Securities Unpledged", columns: ["Security", "ISIN", "Quantity"], rows: [["Reliance Industries", "INE002A01018", "1,000"]] },
    memoName: "closure documents",
    closing: "Keep them.",
    date: "2026-11-17",
  });
  assert.match(html, /Securities Unpledged/);
  assert.match(html, /Reliance Industries/);
  assert.match(html, /INE002A01018/);
  assert.match(text, /- Reliance Industries \| INE002A01018 \| 1,000/);
});

test("without a table the email is as before", () => {
  const { html } = approvalEmail({ title: "T", rows: [["A", "b"]], memoName: "memo", closing: "c", date: "2026-11-17" });
  assert.doesNotMatch(html, /Unpledged/);
});
