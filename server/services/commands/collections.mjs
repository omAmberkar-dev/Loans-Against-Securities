/*
 * Command handlers for collections: e-NACH mandates and presentations, receipts and
 * invoices.
 *
 * Each handler receives the workspace (s), the signed-in user (u) and the request
 * payload (b), and mutates the workspace in place. It returns the id of the record it
 * created when that differs from b.id; commands/index.mjs audits and returns it.
 */
import { businessDate } from "../calendar.mjs";
import { DomainError } from "../errors.mjs";
import { normalizeUtr, utrProblem } from "../utr-rules.mjs";
import { accrue, allocate, issueInvoice, journal } from "../ledger.mjs";
import {
  PREPAYMENT_ONLY_PURPOSES,
  PURPOSE_OPTIONS,
  MAX_RECEIPT_AMOUNT,
  MAX_RECEIPTS_PER_SUBMISSION,
  MAX_UTR_LENGTH,
  RECEIPT_STATUS,
  UTR_TYPES,
  buildReceipt,
} from "../receipts.mjs";
import {
  check,
  find,
  id,
  kycDone,
  number,
  own,
  round,
  text,
  today,
} from "../validation.mjs";
const required = (value, label) => {
  check(typeof value === "string" && value.trim(), `${label} is required.`);
  return value.trim();
};
const oneOf = (options, value, label) => {
  const code = required(value, label);
  check(options.some((option) => option.value === code), `${label} "${code}" is not one of the listed values.`);
  return code;
};
export const collectionsCommands = {
  /*
   * e-NACH mandate. Registered by a maker and activated by a checker, like every
   * other instruction here, because an active mandate lets the workspace pull money
   * from a customer account without a further decision.
   */
  mandateRegister(s, u, b) {
    let entity;
    const c = find(s.customers, b.customerId);
    check(kycDone(c.status), "Register a mandate for a verified customer.");
    check(
      !s.mandates.some(
        (m) =>
          m.customerId === c.id && ["Pending", "Active"].includes(m.status),
      ),
      "This customer already has a mandate.",
    );
    const m = {
      id: id("MND"),
      customerId: c.id,
      bank: text(b.bank, "Bank"),
      accountLast4: text(b.accountLast4, "Account (last 4 digits)").slice(-4),
      maxAmount: number(b.maxAmount, 1),
      // The bank assigns the UMRN on registration; LAS has no NACH connection to receive it.
      umrn: "",
      status: "Pending",
      createdAt: today(),
      createdBy: u.username,
    };
    check(/^\d{4}$/.test(m.accountLast4), "Enter the last 4 account digits.");
    s.mandates.unshift(m);
    entity = m.id;
    return entity;
  },
  mandateApprove(s, u, b) {
    const m = find(s.mandates, b.id);
    own(u, m);
    check(m.status === "Pending", "Mandate has already been processed.");
    m.status = "Active";
    m.approvedBy = u.username;
    m.activatedAt = today();
  },
  /*
   * A presentation is raised by end-of-day and answered by the sponsor bank a day or
   * two later, which is why the outcome is a separate decision rather than something
   * the run decides for itself. Success books a receipt and allocates it exactly as a
   * manual payment would; a return raises the bounce charge as its own invoice.
   */
  presentationResult(s, u, b) {
    let entity;
    const pr = find(s.presentations, b.id);
    check(pr.status === "Presented", "This presentation is already settled.");
    check(
      ["Successful", "Bounced"].includes(b.outcome),
      "Choose a presentation outcome.",
    );
    const p = find(s.proposals, pr.proposalId);
    if (b.outcome === "Successful") {
      pr.status = "Successful";
      pr.settledOn = today();
      const receipt = {
        id: id("RCT"),
        proposalId: p.id,
        amount: pr.amount,
        tds: 0,
        principal: false,
        date: today(),
        reference: `NACH-${pr.id}`,
        status: "Pending",
        createdBy: u.username,
        allocations: [],
        unallocated: 0,
      };
      s.receipts.unshift(receipt);
      pr.receiptId = receipt.id;
      accrue(s, today());
      allocate(s, receipt);
    } else {
      pr.status = "Bounced";
      pr.settledOn = today();
      pr.reason = text(b.reason, "Return reason");
      const charge = round(s.settings.bounceCharge || 0);
      if (charge > 0) {
        const inv = {
          id: id("INV"),
          proposalId: p.id,
          date: today(),
          due: businessDate(today(), 7, s.settings.holidays),
          amount: charge,
          balance: charge,
          status: "Unpaid",
          kind: "Bounce charge",
          reference: pr.id,
        };
        s.invoices.unshift(inv);
        pr.chargeInvoiceId = inv.id;
        journal(s, inv.id, charge, "Fee receivable", "Fee income", "BOUNCE");
      }
    }
    entity = pr.id;
    return entity;
  },
  /*
   * The receipt workflow (server/services/receipts.mjs): the maker submits one or more
   * receipts, each its own record awaiting the checker; the checker approves or rejects
   * each; the maker allocates an approved one, which needs no further approval.
   *
   * A submission is one transaction: every entry is checked and every problem reported
   * together, and either all the receipts are stored or none is.
   */
  receiptSubmit(s, u, b) {
    const rows = b.receipts;
    check(Array.isArray(rows) && rows.length > 0, "Add at least one receipt.");
    check(
      rows.length <= MAX_RECEIPTS_PER_SUBMISSION,
      `Submit at most ${MAX_RECEIPTS_PER_SUBMISSION} receipts at a time.`,
    );
    const batchId = id("RCB"),
      seen = new Set(),
      made = [],
      problems = [];
    rows.forEach((row, i) => {
      try {
        made.push(buildReceipt(s, u, row, batchId, seen));
      } catch (e) {
        if (!(e instanceof DomainError)) throw e;
        problems.push(`Receipt ${i + 1}: ${e.message}`);
      }
    });
    check(!problems.length, problems.join("\n"));
    s.receipts.unshift(...made);
    return made.map((r) => r.id).join(", ");
  },
  receiptApprove(s, u, b) {
    const r = find(s.receipts, b.id);
    check(r.status === RECEIPT_STATUS.awaiting, "Receipt has already been processed.");
    own(u, r);
    r.status = RECEIPT_STATUS.approved;
    r.approvedBy = u.username;
    r.approvedOn = today();
  },
  receiptReject(s, u, b) {
    const r = find(s.receipts, b.id);
    check(r.status === RECEIPT_STATUS.awaiting, "Receipt has already been processed.");
    own(u, r);
    r.reason = text(b.reason, "Rejection reason");
    r.status = RECEIPT_STATUS.rejected;
    r.rejectedBy = u.username;
    r.rejectedOn = today();
  },
  receiptReturn(s, u, b) {
    const r = find(s.receipts, b.id);
    check(r.status === RECEIPT_STATUS.awaiting, "Receipt has already been processed.");
    own(u, r);
    r.reason = text(b.reason, "Pushback remarks");
    r.status = RECEIPT_STATUS.returned;
    r.returnedBy = u.username;
    r.returnedOn = today();
  },
  receiptResubmit(s, u, b) {
    const r = find(s.receipts, b.id);
    check(r.status === RECEIPT_STATUS.returned, "Only a receipt returned by the checker can be resubmitted.");
    check(String(r.createdBy || "").toLowerCase() === String(u.username || "").toLowerCase(), "Only the maker who raised this receipt can edit and resubmit it.");
    // Only a purpose still offered (receipts.mjs PURPOSE_OPTIONS): a returned receipt raised
    // with a retired one takes another.
    r.purpose = oneOf(PURPOSE_OPTIONS, b.purpose, "Purpose of Collection");
    r.utrType = oneOf(UTR_TYPES, b.utrType, "UTR Type");
    r.utrNo = normalizeUtr(required(b.utrNo, "UTR No."));
    // The UTR's format by its type (human, 2026-11-11; utr-rules.mjs), as a new receipt's.
    check(!utrProblem(r.utrType, r.utrNo), utrProblem(r.utrType, r.utrNo));
    check(r.utrNo.length <= MAX_UTR_LENGTH, `UTR No. may have at most ${MAX_UTR_LENGTH} characters.`);
    r.amount = round(number(b.amount, 0.01));
    check(r.amount <= MAX_RECEIPT_AMOUNT, `Receipt Amount may be at most ${MAX_RECEIPT_AMOUNT.toLocaleString("en-IN")}.`);
    r.status = RECEIPT_STATUS.awaiting;
    r.resubmittedBy = u.username;
    r.resubmittedOn = today();
  },
  receiptAllocate(s, u, b) {
    const r = find(s.receipts, b.id);
    check(r.status !== RECEIPT_STATUS.allocated, "Receipt has already been allocated.");
    check(r.status === RECEIPT_STATUS.approved, "Only an approved receipt can be allocated.");
    // Allocation pays a sanction's dues; a receipt submitted without one has none to pay.
    check(r.proposalId, `Receipt ${r.id} has no sanction, so it cannot be allocated.`);
    // The maker's choice at allocation; interest dues come first either way.
    if (b.principal !== undefined) r.principal = !!b.principal;
    accrue(s, today());
    allocate(s, r);
    r.allocatedBy = u.username;
    r.allocatedOn = today();
  },
  /* The checker's allocation: SAP's action `allocate` on each receipt as of the allocation date
     (integrations/sap/allocation.mjs, L-782; a future date allocates future dues, L-786).
     Checked here: the date is a real date; the receipts exist, are dated on or before it, are
     approved with something left, and are not cancelled or written off. Nothing is kept. */
  allocationPost(s, u, b) {
    check(/^\d{4}-\d{2}-\d{2}$/.test(String(b.allocationDate ?? "")) && !Number.isNaN(Date.parse(b.allocationDate)), "Enter the allocation date.");
    check(Array.isArray(b.receiptIds) && b.receiptIds.length > 0, "Select at least one receipt to allocate.");
    check(b.receiptIds.length <= 50, "Allocate at most 50 receipts at once.");
    for (const id of b.receiptIds) {
      const r = s.receipts.find((x) => x.id === id);
      check(r, `Receipt ${id} was not found. Refresh the list.`);
      check(r.status === RECEIPT_STATUS.approved, `Receipt ${r.srNo || id} is not approved, or is already fully allocated.`);
      check(!r.cancelled && !r.writtenOff, `Receipt ${r.srNo || id} is cancelled or written off.`);
      check(String(r.date) <= b.allocationDate, `Receipt ${r.srNo || id} is dated after the allocation date.`);
      check(!PREPAYMENT_ONLY_PURPOSES.includes(String(r.purpose ?? "").trim()), `Receipt ${r.srNo || id} is an Asset Sold, Full or Partial prepayment receipt: it is used on the Prepayment screen, not allocated here.`);
    }
    return `Allocation ${b.receiptIds.join(", ")} as of ${b.allocationDate}`;
  },
  /* The maker's prepayment from a receipt's excess (integrations/sap/prepayment.mjs checks
     it on SAP's latest dues and receipts). The request's shape is checked here; nothing is
     kept. */
  prepaymentSubmit(s, u, b) {
    check(typeof b.companyCode === "string" && b.companyCode.trim(), "Select the company code.");
    check(/^\d{4}-\d{2}-\d{2}$/.test(String(b.prepaymentDate || "")), "Select the prepayment date.");
    check(String(b.disbursementNo ?? "").trim(), "A prepayment needs its disbursement.");
    check(["01", "03"].includes(b.prepaymentType), "The Prepayment Type is missing: enter the Prepayment Amount, which sets it.");
    check(!b.allocations || Array.isArray(b.allocations), "The custom allocation is not a list.");
    return `Prepayment ${b.companyCode} ${b.disbursementNo}`;
  },
  /* The checker's decision on a prepayment request (ZFS_LAS_WEB_T014): the request's shape
     here; prepayment.mjs checks it is still pending and not the checker's own. */
  prepaymentApprove(s, u, b) {
    check(/^\w+\/\w+$/.test(String(b.id || "")), "Select the prepayment request.");
    return b.id;
  },
  prepaymentReject(s, u, b) {
    check(/^\w+\/\w+$/.test(String(b.id || "")), "Select the prepayment request.");
    const reason = String(b.reason ?? "").trim();
    check(reason.length >= 10, "Give a rejection reason of at least 10 characters - it is the only record of why it was rejected.");
    check(reason.length <= 200, "The rejection reason can have at most 200 characters.");
    return b.id;
  },
  /* Push Back: the remarks (ZapprRemarks) tell the maker what to change. */
  prepaymentPushBack(s, u, b) {
    check(/^\w+\/\w+$/.test(String(b.id || "")), "Select the prepayment request.");
    const reason = String(b.reason ?? "").trim();
    check(reason.length >= 10, "Give push back remarks of at least 10 characters - they tell the maker what to change.");
    check(reason.length <= 200, "The push back remarks can have at most 200 characters.");
    return b.id;
  },
  /* The maker's Resubmit of a pushed-back request: its key comes from SAP's row, the rest
     as Confirm (prepayment.mjs). */
  prepaymentResubmit(s, u, b) {
    check(/^\w+\/\w+$/.test(String(b.id || "")), "Select the prepayment request.");
    check(!b.allocations || Array.isArray(b.allocations), "The custom allocation is not a list.");
    return b.id;
  },
  invoice(s, u, b) {
    let entity;
    const p = find(s.proposals, b.proposalId);
    check(p.stage === 80, "Only active facilities can be invoiced.");
    accrue(s, today());
    entity = issueInvoice(s, p, today(), true).id;
    return entity;
  },
};
