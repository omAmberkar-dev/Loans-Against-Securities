/*
 * Table rows: workspace records joined with the customer, product and valuation
 * fields the list screens and reports display.
 */
import { sanctionProductName } from "../utils/productTypes.js";

export function tableRows(workspace) {
  const {
    customer,
    customerCodeOf,
    customerName,
    data,
    product,
    proposal,
    security,
  } = workspace;
  const customerRows = data.customers.map((c) => ({
    ...c,
    documentsCount: c.documents.length,
  }));
  const proposalRows = data.proposals.map((p) => ({
    ...p,
    name: customer(p.customerId)?.name,
    customerCode: customer(p.customerId)?.customerCode || "—",
    // A sanction with loan type LAS is shown as LAS, not as the legacy Term Loan (sanctionProductName, 2026-11-23).
    product: sanctionProductName(p, product(p.productId)?.name),
    // A returned application waits on the maker, whatever stage it was returned from.
    status: p.returned ? "Returned to maker" : data.stages[p.stage],
    eligible: data.valuations[p.id].eligible,
    outstanding: data.valuations[p.id].outstanding,
  }));
  const colRows = data.collateral.map((c) => {
    /* Cover is what the valuation actually admits, after LTV, staleness, expiry, the
       Group 1 rule and any concentration write-down — not quantity times price. A
       holding the valuation does not carry (anything not yet confirmed) provides no
       cover, and reads as zero rather than as its market value. */
    const priced = data.valuations[c.proposalId]?.rows.find(
      (r) => r.id === c.id,
    );
    return {
      ...c,
      name: security(c.securityId)?.name,
      customer: customerName(c.proposalId),
      customerCode: customerCodeOf(c.proposalId),
      type: security(c.securityId)?.type,
      value: c.quantity * security(c.securityId)?.price,
      eligibleValue: priced?.eligibleValue || 0,
    };
  });
  /* A loan's SAP numbers: its facility's Sanction No and the TRM deal SAP made for each
     approved drawdown on it (r.sapInstrument, live mode). LAS's own LOAN- id is shown only
     where SAP has numbered neither. */
  const dealsOf = (proposalId) =>
    data.requests
      .filter((r) => r.proposalId === proposalId && r.type === "Drawdown" && r.status === "Approved" && r.sapInstrument?.number)
      .map((r) => r.sapInstrument.number);
  const loanRows = data.loans.map((l) => ({
    ...l,
    sanctionNo: proposal(l.proposalId)?.sanctionNo || "",
    deals: dealsOf(l.proposalId).join(", "),
    name: customerName(l.proposalId),
    customerCode: customerCodeOf(l.proposalId),
    product: sanctionProductName(proposal(l.proposalId), product(proposal(l.proposalId)?.productId)?.name),
    outstanding: l.principal + l.interest + l.accrued,
    risk:
      data.valuations[l.proposalId]?.shortfall > 0 ? "Collateral shortfall" : "Fully covered",
  }));
  return { customerRows, proposalRows, colRows, loanRows };
}
