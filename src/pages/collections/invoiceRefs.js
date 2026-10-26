/*
 * The Invoicing screen's hotspots (human, 2026-10-15): a row's Sanction No and
 * Disbursement No open a popup with that sanction's or drawdown's basic details
 * (InvoiceRefModal.jsx). Plain functions over the workspace (SAP's sanctions,
 * ZFS_LAS_WEB_T001, and drawdowns, LasDrawdown, as GET /api/state reads them) and the
 * report's own rows, so the tests run them without a browser. Nothing is read or made up
 * beyond what those hold: a number LAS has no record for says so.
 */
const un = (v) =>
  String(v ?? "")
    .trim()
    .replace(/^0+(?=\d)/, "");
const sum = (rows, k) => Math.round(rows.reduce((a, r) => a + (Number(r[k]) || 0), 0) * 100) / 100;

/* The report's rows of one sanction or deal: how many, what they come to, what is posted,
   and the next due date still to be invoiced. */
export function reportSummary(rows) {
  const open = rows.filter((r) => !r.invoiced);
  return {
    flows: rows.length,
    amount: sum(rows, "amount"),
    toBeInvoiced: open.length,
    toBeInvoicedAmount: sum(open, "amount"),
    invoiced: rows.length - open.length,
    nextDue: open.map((r) => r.dueDate).filter(Boolean).sort()[0] || "",
  };
}

/* A sanction's state as SAP's status gives it (sap-workspace.mjs STAGE). */
export const stageText = (p) => (p.stage === 80 ? "Approved" : p.stage === 99 ? "Rejected" : p.returned ? "Returned" : "Pending approval");

/*
 * A row's sanction: the LAS application holding that Sanction No in the row's company code
 * (null when LAS has none), its drawdowns and approved deals, and the report's rows on it.
 */
export function sanctionInfo(data, row, reportRows = []) {
  const no = un(row.sanctionNo);
  const p = (data?.proposals || []).find((x) => x.companyCode === row.companyCode && no && un(x.sanctionNo) === no) || null;
  const drawdowns = p ? (data.requests || []).filter((r) => r.type === "Drawdown" && r.proposalId === p.id) : [];
  const approved = drawdowns.filter((r) => r.status === "Approved");
  return {
    sanctionNo: no,
    companyCode: row.companyCode,
    customer: un(p?.partner) || un(row.customer),
    customerName: p?.partnerDesc || row.customerName || "",
    proposal: p,
    drawdowns: drawdowns.length,
    approvedDrawdowns: approved.length,
    drawn: sum(approved, "amount"),
    deals: approved.map((r) => un(r.sapInstrument?.number)).filter(Boolean),
    report: reportSummary(reportRows.filter((r) => r.companyCode === row.companyCode && no && un(r.sanctionNo) === no)),
  };
}

/*
 * A row's disbursement (its TRM deal): the LAS drawdown request that holds the deal (null
 * when LAS has none), the sanction it draws, and the report's rows on the deal.
 */
export function disbursementInfo(data, row, reportRows = []) {
  const deal = un(row.disbursementNo);
  const r =
    (data?.requests || []).find(
      (x) => x.type === "Drawdown" && deal && un(x.sapInstrument?.number) === deal && (x.sapInstrument?.companyCode || row.companyCode) === row.companyCode,
    ) || null;
  const p = r ? (data.proposals || []).find((x) => x.id === r.proposalId) || null : null;
  return {
    deal,
    companyCode: row.companyCode,
    customer: un(p?.partner) || un(row.customer),
    customerName: p?.partnerDesc || row.customerName || "",
    sanctionNo: un(p?.sanctionNo) || un(row.sanctionNo),
    drawdownNo: r?.sapSrNo || row.drawdownNo || "",
    productType: r?.terms?.productType || row.productType || "",
    productName: row.productName || "",
    currency: p?.currency || row.currency || "INR",
    request: r,
    proposal: p,
    report: reportSummary(reportRows.filter((x) => x.companyCode === row.companyCode && deal && un(x.disbursementNo) === deal)),
  };
}
