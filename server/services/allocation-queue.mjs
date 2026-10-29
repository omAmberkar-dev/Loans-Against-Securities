/*
 * The receipt allocation queue: which open dues SAP's action `allocate` (ZAPI_FS_LAS_WEB_T007_O4,
 * ZBP_FS_LAS_WEB_T007 lcl_allocation_queue) pays for a receipt, and in which order. SAP decides
 * and posts; LAS only shows this order in the checker's Confirm dialog, so keep the two in step
 * (spec docs/superpowers/specs/2026-10-15-las-receipt-allocation-design.md, SAP workspace).
 *
 *   eligible  same company code; a priority from ZFS_LAS_WEB_T012 (> 0; 1106 has none); due on
 *             or before the allocation date the checker runs as of (L-782; the receipt's own date
 *             when none is given); something still open. What a receipt cannot use stays on it
 *   scope     the receipt's sanction (sanction-wise), or, with no sanction, every due of its
 *             customer (customer-wise); a disbursement on the receipt is ignored (human, 2026-10-15)
 *   order     sanction-wise: due date, priority, disbursement, flow sequence
 *             customer-wise: disbursement date, disbursement, due date, priority, flow sequence
 * Pure, shared by the browser and the server; amounts in rupees.
 */
const un = (v) => String(v ?? "").trim().replace(/^0+(?=\d)/, "");
/* Numbers as SAP sorts them (CHAR 13 / NUMC 4, zero-padded): text order = number order. */
const pad = (v, n) => un(v).padStart(n, "0");
export const paise = (v) => Math.round(Number(v || 0) * 100);

export const basisOf = (r) => (un(r.sanctionNo) ? "sanction" : "customer");

const bySanction = (a, b) =>
  String(a.payDate).localeCompare(String(b.payDate)) ||
  a.priority - b.priority ||
  pad(a.disbursementNo, 13).localeCompare(pad(b.disbursementNo, 13)) ||
  pad(a.sequence, 4).localeCompare(pad(b.sequence, 4));
const byCustomer = (a, b) =>
  String(a.disbursementDate).localeCompare(String(b.disbursementDate)) ||
  pad(a.disbursementNo, 13).localeCompare(pad(b.disbursementNo, 13)) ||
  String(a.payDate).localeCompare(String(b.payDate)) ||
  a.priority - b.priority ||
  pad(a.sequence, 4).localeCompare(pad(b.sequence, 4));

/* The comparator SAP pays a receipt of this basis in ("sanction" | "customer"). */
export const queueOrder = (basis) => (basis === "sanction" ? bySanction : byCustomer);

/* The receipt's eligible dues as of the allocation date, in the order SAP pays them. */
export function queueFor(receipt, flows, asOf = receipt.date) {
  const basis = basisOf(receipt);
  const inScope = basis === "sanction" ? (f) => un(f.sanctionNo) === un(receipt.sanctionNo) : (f) => un(f.customer) === un(receipt.customer);
  return flows
    .filter((f) => f.companyCode === receipt.companyCode && Number(f.priority) > 0 && String(f.payDate) <= String(asOf) && paise(f.remaining) > 0 && inScope(f))
    .sort(basis === "sanction" ? bySanction : byCustomer);
}

/* Why a receipt cannot be allocated as of the date, or "". */
export function blockReason(receipt, flows, asOf = receipt.date) {
  if (String(receipt.date) > String(asOf)) return "Receipt dated after the allocation date";
  return queueFor(receipt, flows, asOf).length ? "" : "No open dues on or before the allocation date";
}

/* The dues several previewed receipts draw on, each counted once (rupees): a due two receipts
   share is open for the first and what it left for the second, so summing each receipt's own
   eligible amount would count it twice (L-785). */
export function eligibleDues(plans) {
  const open = new Map();
  for (const p of plans) for (const d of p.dues || []) if (!open.has(d.id)) open.set(d.id, paise(d.due));
  return [...open.values()].reduce((a, v) => a + v, 0) / 100;
}

/*
 * The allocation preview the checker reviews before Confirm (the workbook's Allocation_Calculator
 * and its Sanction Wise / Customer Wise examples): what each receipt pays, due by due, and what it
 * leaves. Receipts are taken in the order given (SAP's: oldest receipt first), each against what
 * the ones before it left open. A due gets MIN(open, MAX(0, receipt − dues ahead in queue)).
 * Computed in paise, returned in rupees. SAP posts its own split; the result dialog shows that.
 *
 *   receipts  [{ companyCode, sanctionNo, customer, date, amount }]  amount: what is left to allocate
 *   asOf      the allocation date (dues on or before it); each receipt's own date when omitted
 */
export function previewAllocation(receipts, flows, asOf) {
  const open = new Map(flows.map((f) => [f.id, paise(f.remaining)]));
  const rupees = (p) => p / 100;
  return receipts.map((r) => {
    const current = flows.map((f) => ({ ...f, remaining: rupees(open.get(f.id)) }));
    const amount = paise(r.amount);
    let ahead = 0;
    const dues = queueFor(r, current, asOf ?? r.date).map((f, i) => {
      const due = paise(f.remaining);
      const allocated = Math.min(due, Math.max(0, amount - ahead));
      const row = { ...f, seq: i + 1, due: rupees(due), ahead: rupees(ahead), allocated: rupees(allocated), after: rupees(due - allocated) };
      row.status = due === allocated ? "Fully Paid" : allocated > 0 ? "Partially Paid" : "Not Paid";
      ahead += due;
      open.set(f.id, due - allocated);
      return row;
    });
    const eligible = ahead;
    const allocated = Math.min(amount, eligible);
    const byDisb = new Map();
    for (const d of dues) {
      const key = un(d.disbursementNo);
      const x = byDisb.get(key) || { disbursementNo: d.disbursementNo, disbursementDate: d.disbursementDate, sanctionNo: d.sanctionNo, customer: d.customer, dues: 0, allocated: 0 };
      x.dues += paise(d.due);
      x.allocated += paise(d.allocated);
      byDisb.set(key, x);
    }
    const disbursements = [...byDisb.values()]
      .sort((a, b) => String(a.disbursementDate).localeCompare(String(b.disbursementDate)) || pad(a.disbursementNo, 13).localeCompare(pad(b.disbursementNo, 13)))
      .map((x) => ({
        ...x,
        dues: rupees(x.dues),
        allocated: rupees(x.allocated),
        after: rupees(x.dues - x.allocated),
        status: x.dues === x.allocated ? "Dues Cleared" : x.allocated > 0 ? "Partially Cleared" : "Not Allocated",
      }));
    return {
      basis: basisOf(r),
      amount: rupees(amount),
      eligible: rupees(eligible),
      allocated: rupees(allocated),
      remaining: rupees(amount - allocated),
      status: allocated === 0 ? "Unallocated" : allocated === amount ? "Fully Allocated" : "Partially Allocated",
      dues,
      disbursements,
    };
  });
}
