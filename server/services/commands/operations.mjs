/*
 * Command handlers for back-office operations: end of day and journal posting.
 *
 * Each handler receives the workspace (s), the signed-in user (u) and the request
 * payload (b), and mutates the workspace in place. It returns the id of the record it
 * created when that differs from b.id; commands/index.mjs audits and returns it.
 */
import { accrue, issueInvoice } from "../ledger.mjs";
import { marginScan } from "../margin.mjs";
import {
  addMonths,
  applyPrincipal,
  overdueDays,
  repaymentSchedule,
} from "../schedule.mjs";
import { check, date, find, id, shown, today } from "../validation.mjs";
export const operationsCommands = {
  eod(s, u, b) {
    const asOf = date(b.date || today());
    check(
      !s.runs.some((r) => r.date === asOf),
      "End-of-day has already completed for this date.",
    );
    // Counted so the run log says what the run produced, not merely that it ran.
    const before = {
      invoices: s.invoices.length,
      presentations: s.presentations.length,
      notifications: s.notifications.length,
    };
    accrue(s, asOf);
    for (const p of s.proposals.filter((p) => p.stage === 80)) {
      const first = s.loans
        .filter((l) => l.proposalId === p.id)
        .sort((a, b) => a.disbursedAt.localeCompare(b.disbursedAt))[0];
      if (!first) continue;
      p.nextBilling =
        p.nextBilling ||
        addMonths(first.disbursedAt, p.frequency === "Quarterly" ? 3 : 1);
      if (p.nextBilling <= asOf) {
        issueInvoice(s, p, asOf, false);
        while (p.nextBilling <= asOf)
          p.nextBilling = addMonths(
            p.nextBilling,
            p.frequency === "Quarterly" ? 3 : 1,
          );
      }
    }
    marginScan(s, asOf);
    /*
     * Auto-debit. Every invoice that has reached its due date on a facility with an
     * active mandate is presented once. A presentation already awaiting its outcome
     * blocks another, and a return is not re-presented the same day — the sponsor
     * bank answers overnight, so a same-day retry would be a second debit against an
     * account that has just refused one.
     */
    for (const inv of s.invoices.filter(
      (i) => i.balance > 0 && i.due <= asOf,
    )) {
      const facility = s.proposals.find((x) => x.id === inv.proposalId);
      if (!facility || facility.stage !== 80) continue;
      const mandate = s.mandates.find(
        (m) => m.customerId === facility.customerId && m.status === "Active",
      );
      if (!mandate || inv.balance > mandate.maxAmount) continue;
      if (
        s.presentations.some(
          (x) =>
            x.invoiceId === inv.id &&
            (x.status === "Presented" ||
              (x.status === "Bounced" && x.settledOn === asOf)),
        )
      )
        continue;
      s.presentations.unshift({
        id: id("NACH"),
        proposalId: facility.id,
        invoiceId: inv.id,
        umrn: mandate.umrn,
        amount: inv.balance,
        presentedOn: asOf,
        status: "Presented",
      });
    }
    for (const l of s.loans) {
      if (!l.schedule) {
        l.schedule = repaymentSchedule(l, find(s.proposals, l.proposalId));
        applyPrincipal(l, l.original - l.principal);
      }
      const unpaid = s.invoices.filter(
        (i) => i.proposalId === l.proposalId && i.balance > 0 && i.due < asOf,
      );
      l.dpd = Math.max(
        overdueDays(l, asOf),
        unpaid.length
          ? Math.max(
              ...unpaid.map((i) =>
                Math.floor((Date.parse(asOf) - Date.parse(i.due)) / 86400000),
              ),
            )
          : 0,
      );
    }
    for (const c of s.collateral.filter(
      (c) => c.status === "Pledged" && c.expiry <= addMonths(asOf, 1),
    )) {
      if (
        !s.notifications.some(
          (n) =>
            n.entity === c.id && n.subject === "Collateral expiry reminder",
        )
      )
        s.notifications.unshift({
          id: id("MSG"),
          entity: c.id,
          recipient: find(
            s.customers,
            find(s.proposals, c.proposalId).customerId,
          ).email,
          subject: "Collateral expiry reminder",
          body: `Collateral ${c.id} expires ${shown(c.expiry)}. Review cover and arrange renewal or replacement.`,
          status: "Draft · not sent",
          createdAt: asOf,
        });
    }
    s.runs.unshift({
      id: id("EOD"),
      date: asOf,
      status: "Completed",
      actor: u.username,
      ranAt: new Date().toISOString(),
      invoiced: s.invoices.length - before.invoices,
      presented: s.presentations.length - before.presentations,
      noticed: s.notifications.length - before.notifications,
      exceptions: s.margins.filter((m) => m.status !== "Resolved").length,
    });
  },
  journalPost(s, u, b) {
    const j = find(s.journals, b.id);
    check(j.status === "Ready", "Journal has already been posted.");
    j.status = "Posted (simulation)";
    j.sapRef = `SIM-${j.id}`;
  },
};
