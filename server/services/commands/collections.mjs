/*
 * Command handlers for collections: e-NACH mandates and presentations, receipts and
 * invoices.
 *
 * Each handler receives the workspace (s), the signed-in user (u) and the request
 * payload (b), and mutates the workspace in place. It returns the id of the record it
 * created when that differs from b.id; commands/index.mjs audits and returns it.
 */
import { businessDate } from "../calendar.mjs";
import { accrue, allocate, issueInvoice, journal } from "../ledger.mjs";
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
      umrn: `SIM-UMRN-${id("").slice(1)}`,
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
  receiptCreate(s, u, b) {
    let entity;
    const p = find(s.proposals, b.proposalId);
    check(p.stage === 80, "Choose an active facility.");
    const reference = text(b.reference, "Bank reference");
    check(
      !s.receipts.some((r) => r.reference === reference),
      "Bank reference has already been recorded.",
    );
    const r = {
      id: id("RCT"),
      proposalId: p.id,
      amount: number(b.amount, 0.01),
      tds: number(b.tds || 0),
      principal: !!b.principal,
      date: today(),
      reference,
      status: "Pending",
      createdBy: u.username,
      allocations: [],
      unallocated: 0,
    };
    s.receipts.unshift(r);
    entity = r.id;
    return entity;
  },
  receiptAllocate(s, u, b) {
    const r = find(s.receipts, b.id);
    own(u, r);
    check(r.status === "Pending", "Receipt has already been allocated.");
    accrue(s, today());
    allocate(s, r);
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
