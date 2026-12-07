/*
 * The checker's Invoice Report (InvoiceReportTab.jsx), after the SAP prototype "Invoice
 * HTML" (human, 2026-10-15): its selection, grouping and posting batches as plain functions
 * the tests run without a browser. The rows are GET /api/sap/invoice-report's
 * (server/integrations/sap/invoice-report.mjs): the dues and fees of LAS's deals, each To Be
 * Invoiced or Invoiced as SAP's posting status says.
 *
 *   Selection   Company Code and the Due Date range are SAP's filter (changing them reads
 *               SAP again); Customer, Dues/Fees and the search filter the rows already read.
 *   Display     one group per customer and due month (the prototype's rowGroupKey), its
 *               first row carrying the checkbox and View, a subtotal under it.
 *   Invoices    the KPI and tab counts count invoices as the prototype mints them
 *               (postInvoiceKey): Dues one per customer and due month, each fee its own.
 *   Posting     one PostFlows per deal (TBB1 takes a deal and a due date, no flow type), up
 *               to the latest due date picked on it.
 */
export const EMPTY = { companyCode: "", dueFrom: "", dueTo: "", customer: "", sanction: "", disbursement: "" };
export const KINDS = [
  ["ALL", "All"],
  ["DUES", "Due"],
  ["FEES", "Fees"],
  ["PENAL", "Penal charges"],
];
export const unpadded = (n) =>
  String(n ?? "")
    .trim()
    .replace(/^0+(?=\d)/, "");
const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

/* The Due Date range by month (human, 2026-11-12: "Remove the separate Month and Year selection
   fields ... Due Date From and Due Date To use a Month-Year selector"): From is a month's first
   day, To a month's last, so SAP is still asked for ISO dates (reportSelection). A month is
   "YYYY-MM", as <input type="month"> holds it (monthOf below gives a date's). `month` 1-12. */
const pad2 = (n) => String(n).padStart(2, "0");
export function monthRange(year, month) {
  const y = Number(year),
    m = Number(month);
  if (!Number.isInteger(y) || !Number.isInteger(m) || m < 1 || m > 12) return null;
  const last = new Date(Date.UTC(y, m, 0)).getUTCDate();
  return { dueFrom: `${y}-${pad2(m)}-01`, dueTo: `${y}-${pad2(m)}-${pad2(last)}` };
}
const monthParts = (ym) => /^(\d{4})-(\d{2})$/.exec(String(ym ?? "").trim());
/* A "YYYY-MM" month's first day, or "" when it is not one. */
export const monthStart = (ym) => {
  const m = monthParts(ym);
  return (m && monthRange(m[1], Number(m[2]))?.dueFrom) || "";
};
/* A "YYYY-MM" month's last day, or "" when it is not one. */
export const monthEnd = (ym) => {
  const m = monthParts(ym);
  return (m && monthRange(m[1], Number(m[2]))?.dueTo) || "";
};
/* The month `offset` months from `today`'s (0 this month, -1 last) as the range it is. */
export function presetRange(offset = 0, today = new Date()) {
  const d = new Date(today.getFullYear(), today.getMonth() + offset, 1);
  return monthRange(d.getFullYear(), d.getMonth() + 1);
}

/* What SAP is asked for: nothing until the company code and both due dates are given, nor
   while the range runs backwards. */
export function reportSelection(f) {
  if (!f.companyCode || !f.dueFrom || !f.dueTo || f.dueFrom > f.dueTo) return null;
  return { companyCode: f.companyCode, dueFrom: f.dueFrom, dueTo: f.dueTo };
}

export const gstOf = (r) => (Number(r.cgst) || 0) + (Number(r.sgst) || 0) + (Number(r.igst) || 0);
/* The penal charges (Loan: Penal Charges, flow 1430) worked out on a Due row up to the report's day: calculated, never posted. */
export const penalOf = (r) => Number(r.penal) || 0;
/* A row's drawdown: the penal charges and the row blocks go by it (the disbursement when a row has no drawdown number). */
export const drawdownKeyOf = (r) => unpadded(r.drawdownNo) || unpadded(r.disbursementNo);
/* A drawdown's penal charges as a row of the table (flow 1430, the Fee kind), in the same columns as the flows: calculated, never posted. */
export function penalRowOf(last, p) {
  return {
    ...last,
    id: `penal-${last.id}`,
    kind: "Fee",
    flowType: "1430",
    flowName: "Loan: Penal Charges",
    dueDate: "",
    amount: p.amount,
    cgst: 0,
    sgst: 0,
    igst: 0,
    gstFlows: [],
    documents: [],
    invoiceNo: "",
    interestRate: null,
    calcMethod: "",
    blocked: null,
    penal: null,
    penalLine: true,
    penalBreakdowns: p.breakdowns || [],
  };
}
/* The rows grouped by drawdown, in the order the drawdowns first appear: each drawdown's flows are kept together. */
export function drawdownBlocksOf(rows) {
  const order = [];
  const by = new Map();
  for (const r of rows) {
    const k = drawdownKeyOf(r);
    if (!by.has(k)) {
      by.set(k, []);
      order.push(k);
    }
    by.get(k).push(r);
  }
  return order.map((k) => by.get(k));
}
/* The penal charges of rows, one horizontal line per drawdown (not a column): calculated, never posted. */
export function penalLinesOf(rows) {
  const by = new Map();
  for (const r of rows) {
    const p = penalOf(r);
    if (!p) continue;
    const k = drawdownKeyOf(r);
    const line = by.get(k) || { key: k, drawdownNo: r.drawdownNo || r.disbursementNo, sanctionNo: r.sanctionNo, amount: 0, disbursements: [], breakdowns: [] };
    line.amount = Math.round((line.amount + p) * 100) / 100;
    const d = unpadded(r.disbursementNo);
    if (!line.disbursements.includes(d)) line.disbursements.push(d);
    if (r.penalBreakdown) line.breakdowns.push(r.penalBreakdown);
    by.set(k, line);
  }
  return [...by.values()];
}
/* A row's invoice amount: the due or fee with its GST and its penal charges. */
export const invoiceAmount = (r) => Math.round(((Number(r.amount) || 0) + gstOf(r) + penalOf(r)) * 100) / 100;
export const totalOf = (rows) => Math.round(rows.reduce((a, r) => a + invoiceAmount(r), 0) * 100) / 100;
/* What Post to Finance sends to SAP for a row: the due or fee with its GST, without the penal charges (not posted). */
export const postingAmount = (r) => Math.round(((Number(r.amount) || 0) + gstOf(r)) * 100) / 100;
export const postingTotalOf = (rows) => Math.round(rows.reduce((a, r) => a + postingAmount(r), 0) * 100) / 100;

/* The rows the screen shows: the customer, Dues/Fees and the search, on the rows read. */
/* `sanction`: one sanction's rows only (human, 2026-11-16: "i can create invoice even for particular
   sanctions too"); a deal is one sanction's, so Post to Finance then posts only its deals. `disbursement`:
   one disbursement's (its TRM deal) rows only (human, 2026-11-17: "invoice can be posted for specific
   disbursments"); TBB1 runs per deal, so only that deal is posted. */
export function filterRows(rows, { customer = "", sanction = "", disbursement = "", kind = "ALL", search = "" } = {}) {
  const q = search.trim().toLowerCase();
  return rows.filter(
    (r) =>
      (!customer || unpadded(r.customer) === unpadded(customer)) &&
      (!sanction || unpadded(r.sanctionNo) === unpadded(sanction)) &&
      (!disbursement || unpadded(r.disbursementNo) === unpadded(disbursement)) &&
      // Penal charges: the rows of a drawdown that carries its penal (each drawdown's penal line follows them).
      (kind === "ALL" || (kind === "PENAL" ? penalOf(r) > 0 : (kind === "DUES") === (r.kind === "Due"))) &&
      (!q ||
        [r.customer, r.customerName, r.sanctionNo, r.disbursementNo, r.drawdownNo, r.flowType, r.flowName, r.productType, ...(r.documents || []).map((d) => d.accountingDocument)]
          .join(" ")
          .toLowerCase()
          .includes(q)),
  );
}

export const monthOf = (iso) => String(iso || "").slice(0, 7);
/* "2026-10" or a date in it → "Oct 2026". */
export function monthLabel(iso) {
  const [y, m] = String(iso || "").split("-");
  return m ? `${MONTHS[Number(m) - 1] || m} ${y}` : "";
}

/* The display group: customer and due month, Dues and Fees alike. */
export const groupKey = (r) => `${r.companyCode}|${unpadded(r.customer)}|${monthOf(r.dueDate)}`;
/* The invoice a row is (or would be) on: Dues per customer and due month, each fee alone. */
export const invoiceKey = (r) => (r.kind === "Due" ? `D|${r.companyCode}|${unpadded(r.customer)}|${monthOf(r.dueDate)}` : `F|${r.id}`);

/* Rows → [{ key, rows }] in the rows' order, one per key. */
export function groupsOf(rows, keyFn = groupKey) {
  const map = new Map();
  for (const r of rows) {
    const k = keyFn(r);
    if (!map.has(k)) map.set(k, []);
    map.get(k).push(r);
  }
  return [...map.entries()].map(([key, list]) => ({ key, rows: list }));
}
export const invoiceCount = (rows) => groupsOf(rows, invoiceKey).length;
/* An invoice's rows → the invoice PDF's lines (invoicePdf.js): each due or fee, then its GST,
   each its own line. The Invoicing screen and the customer portal's copy alike. */
export const invoiceLines = (rows) =>
  rows.flatMap((r) => {
    const base = { sanctionNo: r.sanctionNo, disbursementNo: r.disbursementNo, dueDate: r.dueDate };
    return [
      { ...base, paymentHead: r.flowName || r.flowType, amount: r.amount, rate: r.interestRate ?? "" },
      ...(r.penalLines?.length
        ? r.penalLines
            .filter((l) => Number(l.amount) > 0)
            .map((l) => ({
              ...base,
              dueDate: l.dueDate || base.dueDate,
              paymentHead: `Loan: Penal Charges (${String(l.from).split("-").reverse().join("-")} to ${String(l.to).split("-").reverse().join("-")}, ${l.days} ${l.days === 1 ? "day" : "days"})`,
              amount: l.amount,
              rate: "",
            }))
        : penalOf(r) > 0
          ? [{ ...base, paymentHead: `Penal charges on ${r.flowName || r.flowType}`, amount: penalOf(r), rate: "" }]
          : []),
      ...[
        ["cgst", "CGST"],
        ["sgst", "SGST"],
        ["igst", "IGST"],
      ]
        .filter(([k]) => Number(r[k]) > 0)
        .map(([k, label]) => ({ ...base, paymentHead: `${label} on ${r.flowName || r.flowType}`, amount: r[k], rate: "" })),
    ];
  });

/* A row Post to Finance can take: not posted, not blocked for posting in SAP. */
export const postable = (r) => !r.invoiced && !r.blocked;

/*
 * The picked rows → one posting per deal: { companyCode, deal, dueDate (the latest picked
 * on it, which TBB1 posts up to), flowIds (the rows and their GST flows), rows, amount },
 * by deal. Rows posted or blocked are left out.
 */
export function postingBatches(rows) {
  const byDeal = new Map();
  for (const r of rows.filter(postable)) {
    const k = `${r.companyCode}|${r.disbursementNo}`;
    if (!byDeal.has(k)) byDeal.set(k, { companyCode: r.companyCode, deal: r.disbursementNo, dueDate: "", flowIds: [], rows: [] });
    const b = byDeal.get(k);
    b.rows.push(r);
    b.flowIds.push(r.id, ...(r.gstFlows || []).map((g) => g.id));
    if (r.dueDate > b.dueDate) b.dueDate = r.dueDate;
  }
  return [...byDeal.values()].map((b) => ({ ...b, amount: postingTotalOf(b.rows) })).sort((a, b) => Number(a.deal) - Number(b.deal) || a.deal.localeCompare(b.deal));
}

/* SAP's posting status of a flow (VTBFHAPO-SBEWEBE), as the screen says it. */
export const postingStatusText = (r) => (r.invoiced ? "Invoiced" : r.blocked ? `Posting blocked (${r.blocked})` : "Not invoiced");
