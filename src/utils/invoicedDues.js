/*
 * Receipts against invoiced dues (human, 2026-11-11). Since 2026-11-16 ("reciept i can punch
 * anytime but the allocation must check that it is invoiced or not") a receipt is no longer
 * checked when it is punched: the allocation checks each due it pays (services/allocation-queue.mjs
 * uninvoicedDue, with INVOICED_POSTING_STATUS below). The purpose rule below is kept for reference.
 *
 * Which purposes are checked (human, 2026-11-12: "the invoice check has to happen when the
 * purpose of collection is Balance Transfer, Overdue or Settlement"): only these need an
 * invoiced due on the sanction (or on the disbursement, when one is chosen) that is not yet
 * fully paid:
 *
 *   05 Settlement             the amount negotiated to close the account (OTS)
 *   07 Balance Transfer       the taking-over lender pays off the loan
 *   08 Overdue                a due already past its date
 *
 * Every other purpose (the prepayments 06 and 09 among them) is accepted without one.
 */
export const INVOICE_PURPOSES = ["05", "07", "08"];
export const needsInvoice = (purpose) => INVOICE_PURPOSES.includes(String(purpose ?? "").trim());

/* SAP's TRM posting status of a posted (invoiced) flow, as the Invoicing screen reads it. */
export const INVOICED_POSTING_STATUS = "2";
/* A prepayment's flow (SAP's PrepaymentFlowType): money received, never a due. */
export const PREPAYMENT_FLOW_TYPE = "1108";

/*
 * A flow (as GET /api/sap/treasury-flows answers it: flowType, direction, amount,
 * postingStatus and the server's settlement from SAP's T008) that a receipt can pay: a due
 * owed to the lender (not money paid out, direction "-", such as the disbursement), not a
 * prepayment, that SAP has invoiced, and that approved receipts have not fully paid. An
 * unknown settlement (T008 unreadable) counts as still open: it is invoiced, and whether it
 * is paid cannot be told.
 */
export function openInvoicedDue(f) {
  if (!f) return false;
  const text = (v) => String(v ?? "").trim();
  if (text(f.direction) === "-") return false;
  if (text(f.flowType) === PREPAYMENT_FLOW_TYPE) return false;
  if (!(Math.abs(Number(f.amount) || 0) > 0)) return false;
  if (text(f.postingStatus) !== INVOICED_POSTING_STATUS) return false;
  return f.settlement !== "paid";
}

/* What the maker is told when a sanction (or disbursement) has no invoiced due to pay. */
export const noInvoicedDueMessage = (sanctionNo, disbursement) =>
  `No invoiced due is outstanding on ${disbursement ? `disbursement ${disbursement} of ` : ""}sanction ${sanctionNo}. ` +
  "A Settlement, Balance Transfer or Overdue receipt is taken only against an invoiced due: ask the checker to invoice the due first, or choose another purpose if the payment is not one of those.";
