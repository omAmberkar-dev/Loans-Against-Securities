/*
 * A receipt's excess refunded to the customer (human, 2026-11-17: "the excess amount is shown in both
 * refund as well as prepayment and when the user clicks the refund button the mail is triggered for the
 * same and the money is being refunded to user").
 *
 * The excess is the Prepayment screen's: what the receipt holds in SAP (ZFS_LAS_WEB_T007 ZbAmt, or its
 * Amount if never allocated) less its dues on or before the refund date (prepayment.mjs
 * readPrepaymentBook `remaining`). A refund of part or all of it, on the receipt's own row:
 *
 *   ZbAmt        what it held less the refund: the dues' part stays, so a later allocation still pays them
 *   ZaFull       true once nothing is left
 *   ZrefundAmt   what has been refunded from the receipt, this refund added
 *   ZrefundFlag  'X' (SAP's character flag): the receipt has had a refund
 *
 * Refused (409) when the receipt's balance changed in SAP since the book was read, or the amount is
 * more than its excess. The bank transfer itself is not posted here: the payment file (F110) is the
 * payment run's (process ppt.pdf, "Payment File Generated"), still to be built.
 */
import { DomainError } from "../../services/index.mjs";
import { odataErrorMessage, sapRequest } from "./client.mjs";
import { readPrepaymentBook } from "./prepayment.mjs";
import { receiptPath } from "./receipt.mjs";
import { postRefundRequestDocument } from "./accounting-document.mjs";

const cents = (v) => Math.round(Number(v) * 100);

/* One receipt of the book refunded: its FI document first (SA, customer debit, GL 100100 credit:
   the refund request's FI document (accounting-document.mjs postRefundRequestDocument), then its T007 row. Without `accounting`
   (no FI service) the row only. Returns { receipt, refunded, left, refundedTotal, document }. */
async function refundOne(r, want, receiptService, { document = null } = {}) {
  if (want > r.remaining)
    throw new DomainError(`Receipt ${r.srNo} has only ${(r.remaining / 100).toFixed(2)} of excess after its dues, less than the ${(want / 100).toFixed(2)} to refund.`, 409);
  const path = receiptPath(r.sapKey);
  const read = await sapRequest(receiptService, "GET", path);
  if (read.status !== 200) throw new DomainError(`SAP did not return receipt ${r.srNo}: ${odataErrorMessage(read.body, `HTTP ${read.status}.`)}`, read.status === 502 ? 503 : 502);
  // What it holds in SAP must still be what the excess was worked out on (as a prepayment checks it).
  const sapHeld = r.unallocated ? (cents(read.body.ZbAmt) === 0 && read.body.ZaFull !== true ? r.held : -1) : read.body.ZaFull === true ? -1 : cents(read.body.ZbAmt);
  if (sapHeld !== r.held) throw new DomainError(`Receipt ${r.srNo}'s balance changed in SAP since it was read (it may have been allocated or refunded meanwhile). Refresh and try again.`, 409);
  const left = (r.held - want) / 100;
  const refundedTotal = (cents(read.body.ZrefundAmt || 0) + want) / 100;
  const res = await sapRequest(
    receiptService,
    "PATCH",
    path,
    "",
    // ZrefundFlag is SAP's character flag ('X'), not a boolean: true is refused ("invalid value 'true'", 2026-11-17).
    { ZbAmt: left, ZaFull: left <= 0, ZrefundAmt: refundedTotal, ZrefundFlag: "X" },
    { "if-match": read.body["@odata.etag"] || "*" },
  );
  if (res.status < 200 || res.status > 299)
    throw new DomainError(
      `SAP did not record the refund on receipt ${r.srNo}: ${odataErrorMessage(res.body, `HTTP ${res.status}.`)}${
        document ? ` Its FI document ${document.number} is posted: approving again reuses it and records the refund.` : ""
      }`,
      res.status === 412 ? 409 : 502,
    );
  const { sapKey, ...shown } = r;
  return { receipt: shown, refunded: want / 100, left, refundedTotal, document };
}

/*
 * Several receipts of one company code refunded (lines: [{ receiptId, amount }], rupees): the book read
 * once, every line checked against it before SAP is touched, then each receipt's row in turn. `skip`:
 * receipt ids already refunded by an earlier try. Resolves with { results, failed }: what was refunded,
 * and the first line SAP refused (the rest not tried), or null.
 */
export async function refundReceipts(
  s,
  { companyCode, asOf, lines, skip = [], tag = "", postingDate = "" },
  { allocation, master, request, receipt: receiptService, accounting },
) {
  // includeFuture: the checker must find the same receipts the request was made from, future-dated ones included (2026-11-24).
  const book = await readPrepaymentBook(s, { companyCode, asOf, includeFuture: true }, { allocation, master, request });
  const todo = lines
    .filter((l) => !skip.includes(l.receiptId))
    .map((l) => {
      const want = cents(l.amount);
      if (!(want > 0)) throw new DomainError("Enter the refund amount, more than 0.");
      const r = book.receipts.find((x) => x.id === l.receiptId);
      if (!r) throw new DomainError(`Receipt ${l.receiptId} has no balance to refund in company code ${companyCode}.`, 404);
      if (want > r.remaining)
        throw new DomainError(`Receipt ${r.srNo} has only ${(r.remaining / 100).toFixed(2)} of excess after its dues, less than the ${(want / 100).toFixed(2)} to refund.`, 409);
      return { r, want };
    });
  if (!todo.length) return { results: [], failed: null };
  /* One FI document for the refund request (human, 2026-11-20): the customer's receipts refunded together are one
     document, posted before any receipt changes. Its reference comes from the request's first line, so a retry
     (with `skip`) finds the same document instead of posting another. */
  let document = null;
  if (accounting) {
    const customers = [...new Set(todo.map(({ r }) => r.sapKey?.CustomerNo || r.customer))];
    if (customers.length > 1) throw new DomainError("A refund document is for one customer: refund the receipts of one customer at a time.");
    const firstLine = book.receipts.find((x) => x.id === lines[0].receiptId) || todo[0].r;
    try {
      document = await postRefundRequestDocument(accounting, {
        companyCode,
        customerCode: customers[0],
        items: todo.map(({ r, want }) => ({ r, amount: want / 100 })),
        referenceSrNo: firstLine.srNo,
        tag,
        postingDate,
      });
    } catch (e) {
      return { results: [], failed: { receiptId: todo[0].r.id, srNo: todo[0].r.srNo, error: e.message, status: e.status } };
    }
  }
  const results = [];
  for (const { r, want } of todo) {
    try {
      results.push(await refundOne(r, want, receiptService, { document }));
    } catch (e) {
      return { results, failed: { receiptId: r.id, srNo: r.srNo, error: e.message, status: e.status } };
    }
  }
  return { results, failed: null };
}

/* One receipt (the single-receipt call). */
export async function refundReceipt(s, { companyCode, receiptId, amount, asOf }, services) {
  const { results, failed } = await refundReceipts(s, { companyCode, asOf, lines: [{ receiptId, amount }] }, services);
  if (failed) throw new DomainError(failed.error, failed.status || 502);
  return results[0];
}
