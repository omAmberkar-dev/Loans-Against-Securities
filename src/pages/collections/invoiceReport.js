/*
 * The checker's Invoice Report (InvoiceReportTab.jsx): its rows and its selection
 * criteria, as plain functions the tests run without a browser. Every value is a
 * persisted field of the invoice or of its application; see InvoiceReportTab.jsx.
 */
export const ALL = "ALL";
export const unpadded = (n) => String(n ?? "").trim().replace(/^0+(?=\d)/, "");
export const EMPTY = { companyCode: ALL, customer: ALL, dueFrom: "", dueTo: "" };

/* One report row per invoice: the invoice's own fields and its application's. */
export function invoiceReportRows(data) {
  return data.invoices.map((i) => {
    const p = data.proposals.find((x) => x.id === i.proposalId) || {};
    const c = data.customers.find((x) => x.id === p.customerId) || {};
    return {
      ...i,
      flowType: i.kind || "Interest",
      companyCode: p.companyCode || "",
      customerNo: p.partner || c.customerCode || "",
      customerName: p.partnerDesc || c.name || "",
      sanctionNo: p.sanctionNo || "",
      sanctionName: p.sanctionName || "",
      currency: p.currency || "INR",
      // The sanction's method applies to its interest; a bounce charge has none.
      interestCalc: i.kind ? "" : p.interestCalc || "",
    };
  });
}

/* The selection criteria, applied as they change (as the app's other filters are). */
export function filterInvoiceReport(rows, f) {
  return rows.filter(
    (r) =>
      (f.companyCode === ALL || r.companyCode === f.companyCode) &&
      (f.customer === ALL || unpadded(r.customerNo) === unpadded(f.customer)) &&
      // Inclusive at both ends: ISO dates compare as text.
      (!f.dueFrom || r.due >= f.dueFrom) &&
      (!f.dueTo || r.due <= f.dueTo),
  );
}

