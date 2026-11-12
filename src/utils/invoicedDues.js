/*
 * Receipts against invoiced dues (human, 2026-11-11: "when the invoicing is done for a
 * particular due then only the maker is able to create the receipt"). Shared by the Create
 * Receipt screen (collections/CreateReceiptTab.jsx, to warn as the row is filled) and the
 * server (integrations/sap/receipt.mjs, which refuses the submission), so the two cannot
 * disagree.
 *
 * The rule, as Indian lenders run collections: a receipt that pays a scheduled due (interest,
 * instalment, fee, overdue) is accepted only against a demand already raised, here SAP's
 * invoice, so it is appropriated to that demand and never parked unappropriated. A receipt
 * whose amount comes from somewhere other than a demand needs none:
 *
 *   04 Asset Sold/Repo Sale   the sale proceeds of pledged securities or other collateral (no
 *                             longer offered for a new receipt since 2026-11-12, receiptCodes.js)
 *   05 Settlement             the amount negotiated to close the account (OTS)
 *   06 Full prepayment        the amount on the foreclosure statement
 *   07 Balance Transfer       the taking-over lender pays off the loan on a foreclosure letter
 *   09 Partial Prepayment     part of the principal paid ahead of its due (human, 2026-11-12);
 *                             also the shortfall payment the Limit Monitoring Report hands over
 *
 * Every other purpose needs an invoiced due on the sanction (or on the disbursement, when one
 * is chosen) that is not yet fully paid.
 */
export const INVOICE_EXEMPT_PURPOSES = ["04", "05", "06", "07", "09"];
export const needsInvoice = (purpose) => !INVOICE_EXEMPT_PURPOSES.includes(String(purpose ?? "").trim());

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
  "Ask the checker to invoice the due first, or choose Settlement, Full prepayment, Partial Prepayment or Balance Transfer if the payment is one of those.";
