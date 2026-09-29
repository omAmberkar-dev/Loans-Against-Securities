/*
 * Command handlers for margin risk: customer notices and the controlled sale of pledged
 * collateral.
 *
 * Each handler receives the workspace (s), the signed-in user (u) and the request
 * payload (b), and mutates the workspace in place. It returns the id of the record it
 * created when that differs from b.id; commands/index.mjs audits and returns it.
 */
import { businessDate } from "../calendar.mjs";
import { accrue, allocate } from "../ledger.mjs";
import {
  check,
  find,
  id,
  number,
  own,
  shown,
  text,
  today,
} from "../validation.mjs";
import { valuation } from "../valuation.mjs";
export const riskCommands = {
  marginNotice(s, u, b) {
    const m = find(s.margins, b.id);
    check(m.status === "Open", "Only an open call can be notified.");
    m.status = "Notice prepared";
    s.notifications.unshift({
      id: id("MSG"),
      entity: m.id,
      recipient: find(s.customers, find(s.proposals, m.proposalId).customerId)
        .email,
      subject: "Margin shortfall notice",
      body: `Please restore drawing power for ${m.proposalId}. Shortfall INR ${m.shortfall}. Due ${shown(m.due)}. Repay or provide additional eligible collateral.`,
      status: "Draft · not sent",
      createdAt: today(),
    });
  },
  saleCreate(s, u, b) {
    let entity;
    const m = find(s.margins, b.marginId);
    check(
      m.status !== "Resolved" && today() >= m.due,
      "The margin cure period has not elapsed.",
    );
    check(
      valuation(s, m.proposalId).shortfall > 0,
      "The margin shortfall has already been resolved.",
    );
    const c = find(s.collateral, b.collateralId);
    check(
      c.proposalId === m.proposalId && c.status === "Pledged",
      "Choose pledged collateral for this facility.",
    );
    check(
      !s.sales.some(
        (x) => x.collateralId === c.id && x.status !== "Completed",
      ),
      "This collateral already has an active sale.",
    );
    const sale = {
      id: id("SALE"),
      marginId: m.id,
      proposalId: m.proposalId,
      collateralId: c.id,
      quantity: number(b.quantity, 0.001, c.quantity),
      broker: text(b.broker, "Approved broker reference"),
      status: "Invocation approval",
      createdBy: u.username,
      createdAt: today(),
      step: 0,
    };
    s.sales.unshift(sale);
    entity = sale.id;
    return entity;
  },
  saleAdvance(s, u, b) {
    const sale = find(s.sales, b.id);
    own(u, sale);
    check(sale.status !== "Completed", "Sale has already completed.");
    const steps = [
      "Invocation approval",
      "Sale order prepared",
      "Broker confirmation",
      "Transfer recorded",
      "Awaiting realization",
      "Completed",
    ];
    if (sale.step === 2)
      sale.tradeReference = text(b.reference, "Broker confirmation");
    if (sale.step === 3) {
      sale.settlementDate = businessDate(today(), 2, s.settings.holidays);
    }
    if (sale.step === 4) {
      check(
        today() >= sale.settlementDate,
        "Settlement date has not arrived.",
      );
      const proceeds = number(b.amount, 0.01);
      const c = find(s.collateral, sale.collateralId);
      check(
        c.status === "Pledged" && sale.quantity <= c.quantity,
        "Pledged quantity is no longer available.",
      );
      c.quantity = Math.round((c.quantity - sale.quantity) * 1e6) / 1e6;
      if (c.quantity === 0) c.status = "Sold";
      const r = {
        id: id("RCT"),
        proposalId: sale.proposalId,
        amount: proceeds,
        tds: 0,
        principal: true,
        reference: `SALE-${sale.id}`,
        salePrincipalOnly: true,
        date: today(),
        status: "Pending",
        createdBy: u.username,
      };
      s.receipts.unshift(r);
      accrue(s, today());
      allocate(s, r);
      sale.proceeds = proceeds;
    }
    sale.history = [
      ...(sale.history || []),
      {
        stage: sale.status,
        reference: text(b.reference, "Stage reference"),
        actor: u.username,
        date: today(),
      },
    ];
    sale.step++;
    sale.status = steps[sale.step];
  },
};
