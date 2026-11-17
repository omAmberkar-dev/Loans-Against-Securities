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
 *   balance   T008 ZB_AMT is signed (human, 2026-11-03; docs/abap/ZBP_FS_LAS_WEB_T007-signed-balance.md):
 *             ZA_AMT − ZAMT, negative while a due is short (ZA_FULL blank), 0 or positive once
 *             paid (ZA_FULL X). A positive balance is an advance held on that due
 *   remaining what a receipt has left after its eligible dues stays on the receipt (human,
 *             2026-11-06; it is no longer parked on the last due paid as an advance)
 *   advance   an advance a due already holds (positive balance): before a receipt pays, each
 *             advance in its scope pays its own sanction's open eligible dues in sanction
 *             order (carry), oldest advance first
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

/* The receipt's eligible dues as of the allocation date, in the order SAP pays them. Sale proceeds
   (purpose 04) take the sanction's open dues whatever their pay date (human, 2026-11-17: "if the
   Purpose is AssetSold/reposold it would allow me to allocate and for others it wont"): the sale
   recovers the loan, due or not; allocation.mjs then asks SAP as of the last pay date they reach. */
export function queueFor(receipt, flows, asOf = receipt.date) {
  const basis = basisOf(receipt);
  const inScope = basis === "sanction" ? (f) => un(f.sanctionNo) === un(receipt.sanctionNo) : (f) => un(f.customer) === un(receipt.customer);
  const anyDate = !invoiceChecked(receipt);
  return flows
    .filter((f) => f.companyCode === receipt.companyCode && Number(f.priority) > 0 && (anyDate || String(f.payDate) <= String(asOf)) && paise(f.remaining) > 0 && inScope(f))
    .sort(basis === "sanction" ? bySanction : byCustomer);
}

/* The allocation date SAP is asked with: the date chosen; for sale proceeds, the pay date of the last
   due their amount reaches when that is later (SAP pays dues on or before the date it is given). */
export function sapAllocationDate(receipt, flows, asOf) {
  if (invoiceChecked(receipt)) return asOf;
  const amount = paise(receipt.amount);
  let ahead = 0,
    last = String(asOf);
  for (const f of queueFor(receipt, flows, asOf)) {
    if (amount > 0 && ahead >= amount) break;
    if (String(f.payDate) > last) last = String(f.payDate);
    ahead += paise(f.remaining);
  }
  return last;
}

/*
 * The first due in the receipt's queue that its amount reaches and SAP has not invoiced (human,
 * 2026-11-16: "the allocation must check that it is invoiced or not"), or null. SAP's action pays
 * the queue in order, so a due the receipt reaches is paid: it must be invoiced first. `invoiced`
 * on a due (allocation.mjs withInvoiced): true, false, or null when SAP's flows could not be read
 * (counted as not invoiced: it cannot be confirmed); a due without the field is not checked.
 * receipt.amount: what it has left (rupees); none checks the whole queue.
 * Not checked for the proceeds of a sale of collateral (purpose 04 Asset Sold/Repo Sale; human,
 * 2026-11-17: "its not a due its other than due which is sale of the collateral"): it recovers the
 * loan whatever is invoiced, so it pays the queue as SAP orders it.
 */
export const SALE_PROCEEDS_PURPOSE = "04";
export const invoiceChecked = (receipt) => String(receipt?.purpose ?? "").trim() !== SALE_PROCEEDS_PURPOSE;
export function uninvoicedDue(receipt, flows, asOf = receipt.date) {
  if (!invoiceChecked(receipt)) return null;
  const amount = paise(receipt.amount);
  let ahead = 0;
  for (const f of queueFor(receipt, flows, asOf)) {
    if (amount > 0 && ahead >= amount) break;
    if (f.invoiced === false || f.invoiced === null) return f;
    ahead += paise(f.remaining);
  }
  return null;
}
/* What is said of a due SAP has not invoiced (or could not be confirmed). */
export const uninvoicedText = (f) =>
  `${f.invoiced === null ? "Invoice not confirmed" : "Not invoiced"}: ${f.flowName || `flow ${f.flowType}`} of ${f.payDate} on disbursement ${un(f.disbursementNo)}`;

/* Why a receipt cannot be allocated as of the date, or "". */
export function blockReason(receipt, flows, asOf = receipt.date) {
  if (String(receipt.date) > String(asOf)) return "Receipt dated after the allocation date";
  if (!queueFor(receipt, flows, asOf).length)
    // Sale proceeds with nothing due yet reduce the principal: the Prepayment screen takes them.
    return invoiceChecked(receipt)
      ? "No open dues on or before the allocation date"
      : "No open dues on the sanction: use Prepayment to reduce the principal with these sale proceeds";
  const due = uninvoicedDue(receipt, flows, asOf);
  return due ? uninvoicedText(due) : "";
}

/* The dues several previewed receipts draw on, each counted once (rupees): a due two receipts
   share is open for the first and what it left for the second, so summing each receipt's own
   eligible amount would count it twice (L-785). */
export function eligibleDues(plans) {
  const open = new Map();
  for (const p of plans) for (const d of p.dues || []) if (!open.has(d.id)) open.set(d.id, paise(d.due));
  return [...open.values()].reduce((a, v) => a + v, 0) / 100;
}

/* The group an advance is carried within: the due's sanction, or its disbursement when LAS
   knows no sanction for it. */
const carryGroup = (f) => (un(f.sanctionNo) ? `S${un(f.sanctionNo)}` : `D${un(f.disbursementNo)}`);

/*
 * The carry (paise maps `open` and `adv` by flow id, changed in place): every advance among
 * `flows` that `inScope` takes, oldest first, pays its own group's open dues on or before
 * `asOf` in sanction order. Returns the moves [{ from, to, amount }] in rupees.
 */
export function carryAdvances(flows, inScope, asOf, open, adv) {
  const moves = [];
  const sources = flows.filter((f) => inScope(f) && (adv.get(f.id) || 0) > 0).sort(bySanction);
  for (const src of sources) {
    const targets = flows
      .filter((f) => f.companyCode === src.companyCode && carryGroup(f) === carryGroup(src) && Number(f.priority) > 0 && String(f.payDate) <= String(asOf) && (open.get(f.id) || 0) > 0)
      .sort(bySanction);
    for (const t of targets) {
      const x = Math.min(adv.get(src.id), open.get(t.id));
      if (x <= 0) break;
      adv.set(src.id, adv.get(src.id) - x);
      open.set(t.id, open.get(t.id) - x);
      moves.push({ from: src.id, to: t.id, amount: x / 100 });
    }
  }
  return moves;
}

/*
 * The allocation preview the checker reviews before Confirm (the workbook's Allocation_Calculator
 * and its Sanction Wise / Customer Wise examples): what each receipt pays, due by due, and what it
 * leaves. Receipts are taken in the order given (SAP's: oldest receipt first), each against what
 * the ones before it left open. The advances in a receipt's scope are carried first; then a due
 * gets MIN(open, MAX(0, receipt − dues ahead in queue)), and what the receipt has left stays on
 * it as its remaining amount. Computed in paise, returned in rupees. SAP posts its own
 * split; the result dialog shows that.
 *
 *   receipts  [{ companyCode, sanctionNo, customer, date, amount }]  amount: what is left to allocate
 *   flows     [{ …, remaining, advance }]  advance: what the due holds beyond its amount (rupees)
 *   asOf      the allocation date (dues on or before it); each receipt's own date when omitted
 */
export function previewAllocation(receipts, flows, asOf) {
  const open = new Map(flows.map((f) => [f.id, paise(f.remaining)]));
  const adv = new Map(flows.map((f) => [f.id, paise(f.advance)]));
  const rupees = (p) => p / 100;
  return receipts.map((r) => {
    const at = asOf ?? r.date;
    const inScope =
      basisOf(r) === "sanction"
        ? (f) => f.companyCode === r.companyCode && un(f.sanctionNo) === un(r.sanctionNo)
        : (f) => f.companyCode === r.companyCode && un(f.customer) === un(r.customer);
    const byId = new Map(flows.map((f) => [f.id, f]));
    const carried = carryAdvances(flows, inScope, at, open, adv).map((m) => ({ ...m, fromDue: byId.get(m.from), toDue: byId.get(m.to) }));
    const current = flows.map((f) => ({ ...f, remaining: rupees(open.get(f.id)) }));
    const amount = paise(r.amount);
    let ahead = 0;
    const dues = queueFor(r, current, at).map((f, i) => {
      const due = paise(f.remaining);
      const allocated = Math.min(due, Math.max(0, amount - ahead));
      const row = { ...f, seq: i + 1, due: rupees(due), ahead: rupees(ahead), allocated: rupees(allocated), advance: 0, after: rupees(due - allocated) };
      row.status = due === allocated ? "Fully Paid" : allocated > 0 ? "Partially Paid" : "Not Paid";
      ahead += due;
      open.set(f.id, due - allocated);
      return row;
    });
    const eligible = ahead;
    // Only the eligible dues are allocated; what the receipt has beyond them stays on it as its
    // Remaining Amount (human, 2026-11-06), not parked as an advance on the last due paid.
    const allocated = Math.min(amount, eligible);
    const parked = 0;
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
      advance: rupees(parked),
      remaining: rupees(amount - allocated),
      carried,
      status: allocated === 0 ? "Unallocated" : allocated === amount ? "Fully Allocated" : "Partially Allocated",
      dues,
      disbursements,
    };
  });
}
