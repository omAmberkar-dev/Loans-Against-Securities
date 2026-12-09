/*
 * Prepayment against SAP (rules: services/prepayment.mjs), maker and checker (human,
 * 2026-10-15):
 *
 *   maker    Confirm creates the request: one row of ZFS_LAS_WEB_T014 (LasPrePayTP) with
 *            Zstatus 01 Pending. Nothing is posted and no receipt is changed.
 *   checker  Approve works the request out again on SAP's latest data, reduces the
 *            receipts' ZbAmt, posts the 1108 MainFlows on the TRM deal, then sets the row's
 *            Zstatus to 02 Approved. Reject sets 03 Rejected with the reason; nothing else.
 *            Push Back sets 04 Pushed Back with the remarks: the request goes back to
 *            the maker. Only a checker decides, never the request's own maker (nor the
 *            maker who last resubmitted it).
 *   maker    Resubmit (a pushed-back request only) works the edited request out again,
 *            rewrites its rows in place (same Prepayment No.) and sets them 01 again.
 *
 * What the screens work on (GET /api/sap/prepayment-book):
 *   disbursements  the approved drawdowns of the company code (LasDrawdown), their TRM deal
 *                  being the Disbursement No.; customer and sanction from the application
 *   dues           every row of the company code in ZFS_LAS_WEB_T008 (AllocationItem,
 *                  service lasAllocation) of a principal (1110 / 1120 / 1130 / 1140) or interest
 *                  (1200) flow; an interest due's period runs from the deal's previous
 *                  interest due (the first: from the disbursement's start date) to its own
 *   receipts       the rows of ZFS_LAS_WEB_T007 whose balance amount (ZbAmt) is not initial:
 *                  the maker's first screen lists them; ZbAmt is what each can pay
 *   requests       the company code's T014 rows; the pending ones hold the receipts they
 *                  will use, so a later request only sees what is left
 *
 * The T008 dues are not written by LAS (VERIFY REQUIRED: whether SAP updates them from the
 * deal's new flows).
 */
import { ownProduct } from "../../../src/utils/productTypes.js";
import { DomainError, command } from "../../services/index.mjs";
import {
  CUSTOM,
  FULL,
  INTEREST_FLOW_TYPE,
  PRINCIPAL_FLOW_TYPES,
  PREPAYMENT_TYPES,
  eligible,
  pastDues,
  pastDuesMessage,
  labelOf,
  outstandingPrincipal,
  paise,
  parseAmount,
  prepaymentTypeOf,
  requestOf,
  workOut,
} from "../../services/prepayment.mjs";
import { ALLOCATION_SET, flowAllocated, flowId, flowKeyOf, flowRemaining, queueFlows, readFlowTypes, withInvoiced } from "./allocation.mjs";
import { previewAllocation } from "../../services/allocation-queue.mjs";
import { RECEIPT_STATUS } from "../../services/receipts.mjs";
import { odataErrorMessage, sapRequest } from "./client.mjs";
import { receiptPath } from "./receipt.mjs";
import { readAll } from "./security-class.mjs";

const text = (v) => String(v ?? "").trim();
const un = (n) => text(n).replace(/^0+(?=\d)/, "");
const quote = (v) => String(v ?? "").replace(/'/g, "''");
const cents = (v) => Math.round(Number(v) * 100);
/* Now, as SAP's stamps are kept: UTC date and time (as receipts). */
const utcStamp = (at = new Date()) => ({ date: at.toISOString().slice(0, 10), time: at.toISOString().slice(11, 19) });
const sapUser = (username) => String(username || "").slice(0, 12);

/* The disbursements of a company code, as the rules take them. */
export function disbursementsOf(s, companyCode) {
  return s.requests
    .filter((r) => r.type === "Drawdown" && r.status === "Approved" && r.sapInstrument?.number)
    .map((r) => {
      const p = s.proposals.find((x) => x.id === r.proposalId);
      return {
        id: r.id,
        companyCode: r.sapInstrument.companyCode || p?.companyCode || "",
        customer: un(p?.partner),
        customerName: p?.partnerDesc || "",
        sanctionNo: un(p?.sanctionNo),
        // An LAS sanction (the Product Type is the drawdown's now, human 2026-11-12) is an LAS facility.
        sanctionName: p ? `${ownProduct(p.loanType)?.label || p.loanType || "LAS"} facility` : "",
        disbursementNo: un(r.sapInstrument.number),
        product: r.terms?.productType || "",
        amount: paise(r.amount),
        startDate: r.terms?.startDate || "",
        endDate: r.terms?.endDate || "",
      };
    })
    .filter((d) => d.companyCode === companyCode);
}

/*
 * The receipts a prepayment can draw on, each with its Balance Amount (`remaining`), worked out
 * from SAP's data (human, 2026-11-05: "populate the Balance Amount using the actual
 * outstanding/unallocated amount remaining after payment allocation"; "when an approved receipt
 * amount exceeds the total amount due, the excess amount must automatically become available"):
 *
 *   which    approved receipts only (Zstatus 02; a rejected, reversed or pending one never), that
 *            still hold money in SAP: their T007 ZbAmt once allocation began, the whole Amount
 *            while never allocated (ZbAmt initial); none once ZaFull (Allocated)
 *   held     what the receipt holds in SAP (`held`): ZbAmt, or the Amount if never allocated
 *   dues     what an allocation run as of `asOf` (the Prepayment Date; today in India when none)
 *            would take of it first: SAP's queue (allocation-queue.mjs previewAllocation), the
 *            receipts oldest first, each against what the ones before it left open, after the
 *            advances already held on dues, so a due is never counted twice
 *   balance  held − dues: the excess, the only part a prepayment may use (`remaining`)
 *
 * The dues' part stays on the receipt in SAP (the checker's Approve lowers ZbAmt by what the
 * prepayment takes, never below it), so the allocation pays them later. An excess SAP already
 * parked as an advance on a due (T008 ZbAmt > 0) is not here: LAS cannot write T008
 * (docs/abap/ZBP_FS_LAS_WEB_T007-signed-balance.md, "Prepayment from an advance").
 */
export const todayIndia = (ms = Date.now()) => new Date(ms + 5.5 * 3600 * 1000).toISOString().slice(0, 10);
export function receiptsOf(s, companyCode, dues = [], asOf = todayIndia(), { includeFuture = false } = {}) {
  const open = s.receipts
    // A receipt dated after the Prepayment Date is not there yet (2026-11-23). A refund is not tied to that date (2026-11-24: an
    // approved receipt may be refunded whatever its date), so the Refund screens ask for `includeFuture`; its dues are still those on or before asOf.
    .filter((r) => r.companyCode === companyCode && r.status === RECEIPT_STATUS.approved && (includeFuture || String(r.date) <= String(asOf)))
    .map((r) => {
      const unallocated = !(paise(r.balance) > 0);
      return { r, unallocated, held: unallocated ? paise(r.amount) : paise(r.balance) };
    })
    .filter((x) => x.held > 0)
    .sort((a, b) => String(a.r.date).localeCompare(String(b.r.date)) || String(a.r.srNo).localeCompare(String(b.r.srNo)));
  const plans = previewAllocation(
    open.map(({ r, held }) => ({ companyCode: r.companyCode, sanctionNo: un(r.sanctionNo), customer: un(r.customerCode), date: r.date, amount: held / 100 })),
    dues,
    asOf,
  );
  return open.map(({ r, unallocated, held }, i) => {
    // What SAP would apply to dues (an advance parked from this receipt is still its excess).
    const toDues = Math.min(held, Math.max(0, paise(plans[i].allocated) - paise(plans[i].advance)));
    return {
      id: r.id,
      srNo: r.srNo || r.id,
      companyCode: r.companyCode,
      customer: un(r.customerCode),
      customerName: r.customerName || "",
      sanctionNo: un(r.sanctionNo),
      disbursementNo: un(r.disbursementNo),
      date: r.date,
      utrNo: r.utrNo || "",
      status: r.status,
      amount: paise(r.amount),
      held,
      dues: toDues,
      remaining: held - toDues,
      unallocated,
      // The row's key, to reduce its ZbAmt at the checker's Approve.
      sapKey: r.sapKey,
    };
  });
}

/* ---------------- the request table: ZFS_LAS_WEB_T014 ---------------- */

/*
 * ZFS_SD_LASPREPAY (OData V4, service lasPrepay, entity LasPrePayTP), $metadata read
 * 2026-10-15:
 *   key        Zbukrs (4), Zcustomer (10), ZdisburseRfha (13), ZprepayType (2), ZrecDate,
 *              ZeffDate (Edm.Date), all Immutable; ZprepaySnro (10), SAP's (Computed): the
 *              Prepayment No.
 *   fields     Zcurrency (3), ZprepayMethod (2), ZnewEndate (Date, nullable), ZexcessAmt,
 *              ZallocAmt, ZprepayAmt, ZtotalPrepayAmt, ZprepayCharges, ZgstApplied
 *              (Decimal), Zstatus (2: 01 Pending, 02 Approved, 03 Rejected, 04 Pushed Back
 *              - 04 given by the human 2026-10-22, VERIFY REQUIRED in SAP's domain), ZapprRemarks
 *              (200), CreatedBy/Date/Time, ChangedBy/Date/Time (written by LAS: the LAS
 *              user names the four-eyes rule compares, in UTC)
 *   ETag       LocalLastChangedAt (Computed): PATCH needs If-Match from a GET
 * The table holds no sanction (it comes from the disbursement) and no per-due lines. A
 * Custom Allocation (method 3) is therefore stored as one row per due (human, 2026-10-15),
 * each numbered by SAP: ZnewEndate holds the due's date and ZallocAmt the amount on it; the
 * request's other fields are the same on every row. The rows of one request share company
 * code, customer, disbursement, type, dates and CreatedBy/Date/Time; the lowest ZprepaySnro
 * is its Prepayment No., and every row's status changes with the decision.
 */
export const PREPAY_SET = "LasPrePayTP";
export const PREPAY_STATUS = { pending: "01", approved: "02", rejected: "03", pushedBack: "04" };
export const REMARKS_MIN = 10,
  REMARKS_MAX = 200;

export const prepayKeyOf = (row) => ({
  Zbukrs: text(row.Zbukrs),
  Zcustomer: text(row.Zcustomer),
  ZdisburseRfha: text(row.ZdisburseRfha),
  ZprepayType: text(row.ZprepayType),
  ZrecDate: text(row.ZrecDate),
  ZeffDate: text(row.ZeffDate),
  ZprepaySnro: text(row.ZprepaySnro),
});
/* Edm.Date key literals go without quotes. */
export const prepayPath = (k) =>
  `${PREPAY_SET}(Zbukrs='${quote(k.Zbukrs)}',Zcustomer='${quote(k.Zcustomer)}',ZdisburseRfha='${quote(k.ZdisburseRfha)}',` +
  `ZprepayType='${quote(k.ZprepayType)}',ZrecDate=${k.ZrecDate},ZeffDate=${k.ZeffDate},ZprepaySnro='${quote(k.ZprepaySnro)}')`;

/* One T014 row → the request the screens and rules work on (amounts in paise). */
export function requestFromSap(row, disbursements = []) {
  const key = prepayKeyOf(row);
  const d = disbursements.find((x) => x.companyCode === key.Zbukrs && x.disbursementNo === un(key.ZdisburseRfha));
  return {
    id: `${key.Zbukrs}/${key.ZprepaySnro}`,
    sapKey: key,
    prepaymentNo: key.ZprepaySnro,
    companyCode: key.Zbukrs,
    customer: un(key.Zcustomer),
    customerName: d?.customerName || "",
    sanctionNo: d?.sanctionNo || "",
    sanctionName: d?.sanctionName || "",
    disbursementNo: un(key.ZdisburseRfha),
    product: d?.product || "",
    prepaymentType: key.ZprepayType,
    prepaymentDate: key.ZrecDate,
    effectiveDate: key.ZeffDate,
    method: text(row.ZprepayMethod),
    revisedEndDate: text(row.ZnewEndate),
    currency: text(row.Zcurrency) || "INR",
    excess: cents(row.ZexcessAmt),
    allocated: cents(row.ZallocAmt),
    prepay: cents(row.ZprepayAmt),
    total: cents(row.ZtotalPrepayAmt),
    charges: cents(row.ZprepayCharges),
    gst: cents(row.ZgstApplied),
    status: text(row.Zstatus) || PREPAY_STATUS.pending,
    remarks: text(row.ZapprRemarks),
    createdBy: text(row.CreatedBy).toLowerCase(),
    createdAt: `${text(row.CreatedDate)} ${text(row.CreatedTime)} ${key.ZprepaySnro}`,
    createdDate: text(row.CreatedDate),
    changedBy: text(row.ChangedBy).toLowerCase(),
    changedDate: text(row.ChangedDate),
    sapKeys: [key],
    lines: [],
  };
}

/* A Custom Allocation's rows belong to one request when these agree (and its method is 3). */
const lineGroup = (row) =>
  [row.Zbukrs, row.Zcustomer, row.ZdisburseRfha, row.ZprepayType, row.ZrecDate, row.ZeffDate, row.CreatedBy, row.CreatedDate, row.CreatedTime].map(text).join("|");
const isLineRow = (row) => text(row.ZprepayMethod) === CUSTOM && text(row.ZprepayType) !== FULL;

/*
 * T014 rows → requests: a row each, but the rows of one Custom Allocation as one request
 * whose lines are its rows (due date, amount, flow type by the dues of that date). Its
 * status is the rows' own, or "mixed" when they differ (an Approve that stopped part-way);
 * rows only 01 and 04 are a Resubmit that stopped part-way: still pushed back, the maker
 * resubmits it again.
 */
const groupStatus = (statuses) => {
  if (statuses.size === 1) return [...statuses][0];
  return [...statuses].every((x) => x === PREPAY_STATUS.pending || x === PREPAY_STATUS.pushedBack) ? PREPAY_STATUS.pushedBack : "mixed";
};
export function requestsFromRows(rows, disbursements = [], flows = []) {
  const out = [],
    groups = new Map();
  for (const row of rows) {
    if (!isLineRow(row)) out.push(requestFromSap(row, disbursements));
    else (groups.get(lineGroup(row)) || groups.set(lineGroup(row), []).get(lineGroup(row))).push(row);
  }
  for (const rs of groups.values()) {
    rs.sort((a, b) => text(a.ZprepaySnro).localeCompare(text(b.ZprepaySnro)));
    const head = requestFromSap(rs[0], disbursements);
    const statuses = new Set(rs.map((r) => text(r.Zstatus) || PREPAY_STATUS.pending));
    const lines = rs.map((r) => {
      const dueDate = text(r.ZnewEndate);
      const due = flows.find((f) => f.companyCode === head.companyCode && f.disbursementNo === head.disbursementNo && f.dueDate === dueDate && PRINCIPAL_FLOW_TYPES.includes(f.flowType));
      return { lineNo: text(r.ZprepaySnro), dueDate, flowType: due?.flowType || "", amount: cents(r.ZallocAmt), status: text(r.Zstatus) || PREPAY_STATUS.pending };
    });
    out.push({
      ...head,
      revisedEndDate: "",
      allocated: lines.reduce((s, l) => s + l.amount, 0),
      status: groupStatus(statuses),
      remarks: rs.map((r) => text(r.ZapprRemarks)).find(Boolean) || "",
      sapKeys: rs.map(prepayKeyOf),
      lines,
    });
  }
  return out;
}

/* A request as the rules hold receipts for it: what its approval takes from them. */
const holding = (r) => ({ ...r, total: r.allocated });

/* Everything the screens and the decisions work on, read from SAP now. */
export async function readPrepaymentBook(s, { companyCode, asOf, includeFuture = false }, { allocation, master, request, flows: trmFlows }) {
  if (!text(companyCode)) throw new DomainError("Select the company code.");
  const where = `$filter=${encodeURIComponent(`Zbukrs eq '${quote(companyCode)}'`)}`;
  const [rows, types, prepays] = await Promise.all([
    readAll(allocation, ALLOCATION_SET, where, "dues"),
    readFlowTypes(master).catch(() => new Map()),
    readAll(request, PREPAY_SET, where, "prepayment requests"),
  ]);
  const disbursements = disbursementsOf(s, companyCode);
  const start = new Map(disbursements.map((d) => [d.disbursementNo, d.startDate]));

  // The last due receipts were allocated to, and the last due of all, by deal.
  const lastAllocated = new Map(),
    lastDue = new Map();
  for (const r of rows) {
    const deal = un(r.ZdisburseRfha),
      due = text(r.ZdueDate) || text(r.ZpayDate);
    if (flowAllocated(r) > 0 && due > (lastAllocated.get(deal) || "")) lastAllocated.set(deal, due);
    if (due > (lastDue.get(deal) || "")) lastDue.set(deal, due);
  }

  const wanted = [...PRINCIPAL_FLOW_TYPES, INTEREST_FLOW_TYPE];
  const flows = rows
    .filter((r) => wanted.includes(text(r.Zflow)))
    .map((r) => {
      const k = flowKeyOf(r);
      const deal = un(k.ZdisburseRfha);
      const d = disbursements.find((x) => x.disbursementNo === deal);
      return {
        id: flowId(k),
        key: k,
        companyCode: k.Zbukrs,
        customer: un(k.Zcustomer),
        sanctionNo: un(k.ZsanctionNo) || d?.sanctionNo || "",
        disbursementNo: deal,
        flowType: k.Zflow,
        flowName: types.get(k.Zflow)?.name || text(r.ZflowDesc),
        dueDate: text(r.ZdueDate) || k.ZpayDate,
        amount: paise(r.Zamt),
        allocated: flowAllocated(r),
        balance: flowRemaining(r),
        posted: false,
      };
    })
    .sort((a, b) => a.disbursementNo.localeCompare(b.disbursementNo) || a.dueDate.localeCompare(b.dueDate));
  // An interest due's period: from the deal's previous interest due (or its start) to its own.
  let deal = "",
    previous = "";
  for (const f of flows.filter((x) => x.flowType === INTEREST_FLOW_TYPE)) {
    if (f.disbursementNo !== deal) [deal, previous] = [f.disbursementNo, start.get(f.disbursementNo) || ""];
    f.calcFrom = previous && previous < f.dueDate ? previous : "";
    f.calcTo = f.dueDate;
    if (f.dueDate !== previous) previous = f.dueDate;
  }

  for (const d of disbursements) {
    d.lastAllocated = lastAllocated.get(d.disbursementNo) || "";
    d.endDate ||= lastDue.get(d.disbursementNo) || "";
  }
  const requests = requestsFromRows(prepays, disbursements, flows).sort((a, b) => b.createdAt.localeCompare(a.createdAt));
  // The pending requests hold their receipts (what their approval takes).
  const pending = requests.filter((r) => r.status === PREPAY_STATUS.pending || r.status === "mixed").map(holding);
  const at = /^\d{4}-\d{2}-\d{2}$/.test(text(asOf)) ? text(asOf) : todayIndia();
  // The dues the queue pays, kept to work the receipts out again as of a request's own date.
  const queue = queueFlows(s, rows);
  // Every open due of every flow type (principal, interest, fees, penal), by deal: a prepayment is blocked for a
  // drawdown while any of them is on or before the Prepayment Date (human, 2026-12-10). Amounts in paise.
  // A due SAP has invoiced (its TRM flow posted) and that is still unpaid counts as past whatever its date
  // (human, 2026-12-10: Dec and Jan invoiced, unpaid); `invoiced` is null when the flows could not be read.
  const overdue = (await withInvoiced(queue.filter((f) => paise(f.remaining) > 0), trmFlows)).map((f) => ({
    companyCode: f.companyCode,
    disbursementNo: f.disbursementNo,
    flowType: f.flowType,
    flowName: f.flowName,
    dueDate: f.dueDate,
    balance: paise(f.remaining),
    invoiced: f.invoiced, // true / false; null when SAP's flows could not be read (the check then blocks)
  }));
  return { disbursements, flows, receipts: receiptsOf(s, companyCode, queue, at, { includeFuture }), requests, pending, asOf: at, queue, overdue };
}

/* The book with its receipts worked out as of a request's own Prepayment Date. */
function asOfDate(s, book, companyCode, date) {
  const at = date || book.asOf;
  return at === book.asOf ? book : { ...book, asOf: at, receipts: receiptsOf(s, companyCode, book.queue, at) };
}

/* The form as the screen sends it (rupees) → as the rules take it (paise). */
export function formOf(b) {
  const custom = new Map((Array.isArray(b.allocations) ? b.allocations : []).map((x) => [`${text(x.dueDate)}|${text(x.flowType)}`, paise(parseAmount(x.amount))]));
  return {
    prepaymentType: text(b.prepaymentType),
    method: text(b.method),
    driver: b.driver === "total" ? "total" : "prepay",
    prepay: paise(parseAmount(b.prepaymentAmount)),
    charges: paise(parseAmount(b.charges)),
    total: paise(parseAmount(b.total)),
    revisedEnd: text(b.revisedEndDate),
    custom,
  };
}

/* A request → the form it was made with (paise), for the checker's recalculation; a Custom
   Allocation's amounts from its lines. */
export const formOfRequest = (r) => ({
  prepaymentType: r.prepaymentType,
  method: r.method,
  driver: "prepay",
  prepay: r.prepay,
  charges: r.charges,
  total: r.total,
  revisedEnd: r.revisedEndDate,
  custom: new Map((r.lines || []).map((l) => [`${l.dueDate}|${l.flowType}`, l.amount])),
});

/*
 * The T014 create bodies (human, 2026-10-15: every field stored): one row, or for a Custom
 * Allocation one per due, with the due's date in ZnewEndate and its amount in ZallocAmt.
 */
export function buildRequestRows(ctx, w, f, u, at = new Date()) {
  const row = buildRequestRow(ctx, w, f, u, at);
  if (w.full || w.method !== CUSTOM) return [row];
  return w.flows.map((x) => ({ ...row, ZnewEndate: x.dueDate, ZallocAmt: x.amount / 100 }));
}
export function buildRequestRow(ctx, w, f, u, at = new Date()) {
  const d = ctx.disbursement;
  const stamp = utcStamp(at);
  const rupees = (p) => p / 100;
  return {
    Zbukrs: d.companyCode,
    Zcustomer: d.customer,
    ZdisburseRfha: d.disbursementNo,
    ZprepayType: f.prepaymentType,
    ZrecDate: ctx.keyDate,
    ZeffDate: stamp.date,
    Zcurrency: "INR",
    ZprepayMethod: w.full ? "" : w.method,
    ZnewEndate: w.full ? f.revisedEnd : null,
    ZexcessAmt: rupees(w.excess),
    // What the approval takes from the receipts: the principal posted (charges, GST and
    // interest are not posted yet).
    ZallocAmt: rupees(w.posted),
    ZprepayAmt: rupees(w.prepay),
    ZtotalPrepayAmt: rupees(w.total),
    ZprepayCharges: rupees(w.charges),
    ZgstApplied: rupees(w.gst),
    Zstatus: PREPAY_STATUS.pending,
    ZapprRemarks: "",
    CreatedBy: sapUser(u.username),
    CreatedDate: stamp.date,
    CreatedTime: stamp.time,
  };
}

/* The disbursement's book and context for one prepayment. */
function contextFor(book, companyCode, disbursementNo, keyDate, pending = book.pending) {
  const d = book.disbursements.find((x) => x.disbursementNo === un(disbursementNo));
  if (!d) throw new DomainError(`Disbursement ${disbursementNo} is not an approved disbursement of company code ${companyCode}.`);
  return { disbursement: d, flows: book.flows, receipts: book.receipts, pending, overdue: book.overdue, keyDate: text(keyDate) };
}

/*
 * The maker's request (Confirm or Resubmit) worked out again on SAP's latest data: refused
 * with every problem, or with the amounts changed since the screen read them. `pending` are
 * the requests that hold receipts besides it.
 */
function checkedPrepayment(book, b, pending = book.pending) {
  const ctx = contextFor(book, b.companyCode, b.disbursementNo, b.prepaymentDate, pending);
  const d = ctx.disbursement;
  if (pending.some((p) => p.disbursementNo === d.disbursementNo))
    throw new DomainError(`Disbursement ${d.disbursementNo} already has a prepayment awaiting approval.`, 409);
  const unpaid = pastDues(ctx.overdue, d, ctx.keyDate);
  if (unpaid.length) throw new DomainError(pastDuesMessage(d, unpaid));
  if (!eligible(d, ctx)) throw new DomainError(`Disbursement ${d.disbursementNo} has no principal left to prepay after the Prepayment Date, or no excess to fund it.`);
  const f = formOf(b);
  const w = workOut(f, ctx);
  if (w.problems.length) throw new DomainError(`Prepayment not saved - ${w.problems.join("\n")}`);
  // The type is the amount's (human, 2026-11-11): Full when it covers the disbursement's
  // outstanding principal on SAP's latest dues, Partial when less.
  const outstanding = outstandingPrincipal(ctx.flows, d);
  const expected = prepaymentTypeOf(w.prepay, outstanding);
  if (expected && expected !== f.prepaymentType) {
    const rs = (p) => (p / 100).toLocaleString("en-IN", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
    throw new DomainError(
      `Prepayment not saved - an amount of ${rs(w.prepay)} against an outstanding principal of ${rs(outstanding)} makes it a ${labelOf(PREPAYMENT_TYPES, expected)}. Review the prepayment and confirm again.`,
      409,
    );
  }
  if (paise(parseAmount(b.total)) !== w.total || paise(parseAmount(b.prepaymentAmount)) !== w.prepay)
    throw new DomainError("Prepayment not saved - the amounts changed in SAP since the screen read them. Review the prepayment and confirm again.", 409);
  // A Custom Allocation's line is known by its due date alone (ZnewEndate): two principal
  // dues of one date cannot be told apart.
  if (!w.full && w.method === CUSTOM) {
    const twice = w.flows.find((x, i) => w.flows.findIndex((y) => y.dueDate === x.dueDate) !== i);
    if (twice) throw new DomainError(`Prepayment not saved - two principal dues fall on ${twice.dueDate}; a Custom Allocation can put an amount on only one of them.`);
  }
  return { ctx, d, f, w };
}

/*
 * The maker's Confirm: the prepayment worked out again on SAP's latest data, refused with
 * every problem, or with the amounts changed since the screen read them; once right, its
 * request is saved in T014 as pending. Returns the request (with SAP's Prepayment No.).
 */
const submitting = new Set();
export async function submitPrepayment(s, u, b, services) {
  // The role and the request's shape, on a throwaway copy, before SAP is read.
  command(structuredClone(s), u, "prepaymentSubmit", b);
  const book = await readPrepaymentBook(s, { companyCode: text(b.companyCode), asOf: text(b.prepaymentDate) }, services);
  const { ctx, d, f, w } = checkedPrepayment(book, b);
  // A request pushed back to the maker is edited and resubmitted, not raised again.
  const back = book.requests.find((p) => p.status === PREPAY_STATUS.pushedBack && p.disbursementNo === d.disbursementNo);
  if (back) throw new DomainError(`Disbursement ${d.disbursementNo} has prepayment ${back.prepaymentNo} pushed back to the maker. Edit and resubmit it under Pushed Back.`, 409);

  const bodies = buildRequestRows(ctx, w, f, u);
  const claim = `${d.companyCode}/${d.disbursementNo}`;
  if (submitting.has(claim)) throw new DomainError(`A prepayment of disbursement ${d.disbursementNo} is already being saved. Wait for it to finish.`, 409);
  submitting.add(claim);
  const made = [];
  try {
    for (const body of bodies) {
      const res = await sapRequest(services.request, "POST", PREPAY_SET, "", body);
      const no = text(res.body?.ZprepaySnro);
      if ((res.status === 201 || res.status === 200) && no) {
        made.push(prepayKeyOf({ ...body, ...res.body }));
        continue;
      }
      // All of the request's rows or none: the rows already made are deleted again.
      const undone = made.length ? await deleteRows(services.request, made) : "";
      if (res.status === 502 || res.status === 504)
        throw new DomainError(
          `SAP did not answer, so the prepayment may or may not have been saved. ${odataErrorMessage(res.body)}${undone} Refresh the screen: a saved request shows under Sent for Approval.`,
          503,
        );
      throw new DomainError(`Prepayment not saved - SAP refused the request: ${odataErrorMessage(res.body, `HTTP ${res.status}.`)}${undone}`, 502);
    }
    return { ...requestOf(f, ctx, w, u.username), prepaymentNo: made[0].ZprepaySnro, lineNos: made.map((k) => k.ZprepaySnro) };
  } finally {
    submitting.delete(claim);
  }
}

/* Deletes rows LAS made (with each row's ETag); says what could not be. */
async function deleteRows(service, keys) {
  const left = [];
  for (const k of keys) {
    const read = await sapRequest(service, "GET", prepayPath(k));
    if (read.status === 404) continue;
    const res = read.status === 200 ? await sapRequest(service, "DELETE", prepayPath(k), "", undefined, { "if-match": read.body?.["@odata.etag"] || "*" }) : read;
    if (res.status !== 204 && res.status !== 200) left.push(k.ZprepaySnro);
  }
  return left.length
    ? ` The rows SAP had already saved could not all be removed (${left.join(", ")}): delete them in ZFS_LAS_WEB_T014.`
    : ` The ${keys.length} row${keys.length === 1 ? "" : "s"} SAP had already saved ${keys.length === 1 ? "was" : "were"} removed again.`;
}

/* ---------------- the checker ---------------- */

/* The request as SAP holds it now, with its ETag; a DomainError when it is not pending. */
async function readRequestRow(service, r) {
  const read = await sapRequest(service, "GET", prepayPath(r.sapKey));
  if (read.status === 404) throw new DomainError(`Prepayment ${r.prepaymentNo} was not found in SAP.`, 404);
  if (read.status !== 200) throw new DomainError(`SAP did not return prepayment ${r.prepaymentNo}: ${odataErrorMessage(read.body, `HTTP ${read.status}.`)}`, read.status === 502 ? 503 : 502);
  return read.body;
}
const stillAt = (row, no, from) => {
  if (text(row.Zstatus) === from) return;
  throw new DomainError(
    from === PREPAY_STATUS.pushedBack
      ? `Prepayment ${no} is no longer pushed back to the maker. Refresh the list.`
      : `Prepayment ${no} is no longer pending - it was already approved, rejected or pushed back. Refresh the list.`,
    409,
  );
};

/*
 * Sets the status (and remark) of each of the request's rows, with its ETag, if the row is
 * still at `from` (pending; pushed back for the maker's Resubmit); a 412 is read again once.
 * A row already at that status is left as it is (an Approve or a Resubmit that stopped
 * part-way is finished, never repeated). The remark is written in the same PATCH as the
 * status: SAP keeps both or neither.
 */
async function decideRow(service, r, u, status, remarks = "", from = PREPAY_STATUS.pending) {
  for (const key of r.sapKeys) {
    const one = { ...r, sapKey: key, prepaymentNo: key.ZprepaySnro };
    for (let attempt = 1; ; attempt++) {
      const row = await readRequestRow(service, one);
      if (text(row.Zstatus) === status) break;
      stillAt(row, one.prepaymentNo, from);
      const stamp = utcStamp();
      const res = await sapRequest(
        service,
        "PATCH",
        prepayPath(key),
        "",
        { Zstatus: status, ...(remarks && { ZapprRemarks: remarks }), ChangedBy: sapUser(u.username), ChangedDate: stamp.date, ChangedTime: stamp.time },
        { "if-match": row["@odata.etag"] || "*" },
      );
      if (res.status >= 200 && res.status <= 299) break;
      if (res.status === 412 && attempt === 1) continue;
      throw new DomainError(`SAP did not record the decision on prepayment ${one.prepaymentNo}: ${odataErrorMessage(res.body, `HTTP ${res.status}.`)}`, res.status === 502 ? 503 : 502);
    }
  }
}

/* A request of the book, by id, that the checker may decide. Part-approved ("mixed": an
   Approve that stopped part-way) may only be approved, to finish it. */
function requestToDecide(book, u, id, approving) {
  const r = book.requests.find((x) => x.id === text(id));
  if (!r) throw new DomainError(`Prepayment ${id} was not found.`, 404);
  const open =
    r.status === PREPAY_STATUS.pending || (approving && r.status === "mixed" && r.lines.every((l) => l.status === PREPAY_STATUS.pending || l.status === PREPAY_STATUS.approved));
  if (!open) throw new DomainError(`Prepayment ${r.prepaymentNo} is no longer pending - it was already approved, rejected or pushed back.`, 409);
  const me = String(u.username).toLowerCase();
  if (r.createdBy && r.createdBy === me) throw new DomainError("You created this request. Another user has to approve or reject it.");
  // A pending row is changed only by a Resubmit: ChangedBy is then the maker who resubmitted it.
  if (r.status === PREPAY_STATUS.pending && r.changedBy && r.changedBy === me)
    throw new DomainError("You resubmitted this request. Another user has to approve or reject it.");
  return r;
}

/*
 * The checker's Approve: the request worked out again on SAP's latest data (the earlier
 * pending requests of the customer keep the receipts they hold); refused, still pending,
 * when anything no longer holds or the amounts changed. Then the receipts are reduced and
 * the flows posted (postPrepayment), and the request set to 02. A request whose flows are
 * already on the deal (an earlier Approve stopped before the status was saved) is only set
 * to 02, never posted twice.
 */
const deciding = new Set();
export async function approvePrepayment(s, u, b, services) {
  command(structuredClone(s), u, "prepaymentApprove", b);
  const companyCode = text(String(b.id).split("/")[0]);
  const read = await readPrepaymentBook(s, { companyCode }, services);
  const r = requestToDecide(read, u, b.id, true);
  const book = asOfDate(s, read, companyCode, r.prepaymentDate);
  if (deciding.has(r.id)) throw new DomainError(`Prepayment ${r.prepaymentNo} is already being decided. Wait for it to finish.`, 409);
  deciding.add(r.id);
  try {
    const d = contextFor(book, r.companyCode, r.disbursementNo, r.prepaymentDate).disbursement;
    const assignment = assignmentOf(r);

    // Posted by an earlier Approve that stopped before the status was saved: record it only.
    const earlier = await lasFlowsOn(services.dealItem, d, assignment).catch((e) => {
      throw new DomainError(`Prepayment ${r.prepaymentNo} was not approved - ${e.message} So it is not known whether it was posted before.`, e.status);
    });
    if (earlier.length) {
      await decideAfterPosting(services.request, r, u);
      return { prepaymentNo: r.prepaymentNo, deal: d.disbursementNo, reused: true, mainFlows: earlier.map(flowOut), receipts: [], postedAmount: earlier.reduce((t, x) => t + Number(x.PaymentAmount), 0) };
    }

    // The earlier pending requests of the customer keep their receipts; this one and later ones do not.
    const pending = book.pending.filter((p) => p.id !== r.id && p.createdAt < r.createdAt);
    const ctx = contextFor(book, r.companyCode, r.disbursementNo, r.prepaymentDate, pending);
    // A Custom Allocation's line whose due is no longer a principal due of the deal.
    const gone = r.lines.find((l) => !l.flowType);
    if (gone) throw new DomainError(`Prepayment ${r.prepaymentNo} was not approved - its line ${gone.lineNo} is on ${gone.dueDate}, which is no longer a principal due of disbursement ${r.disbursementNo}.`);
    const f = formOfRequest(r);
    const w = workOut(f, ctx);
    if (w.problems.length) throw new DomainError(`Prepayment ${r.prepaymentNo} was not approved - ${w.problems.join("\n")}`);
    if (w.prepay !== r.prepay || w.total !== r.total || w.posted !== r.allocated)
      throw new DomainError(
        `Prepayment ${r.prepaymentNo} was not approved - its amounts no longer match SAP's data (now ${(w.prepay / 100).toFixed(2)} to prepay, ${(w.posted / 100).toFixed(2)} to post; the request has ${(r.prepay / 100).toFixed(2)} and ${(r.allocated / 100).toFixed(2)}). Reject it, and the maker raises it again.`,
        409,
      );
    const request = requestOf(f, ctx, w, u.username);
    if (process.env.SAP_TRACE === "1") console.log("[SAP] prepayment approval", r.prepaymentNo, JSON.stringify(request));
    // The loan amount still outstanding once this prepayment is applied (principal on SAP's dues, in paise, less what is prepaid), for the
    // customer's Prepayment Advice (event-notices.mjs).
    const outstandingAfter = Math.max(0, outstandingPrincipal(ctx.flows, d) - w.prepay) / 100;
    const done = await postPrepayment(services, d, request, book.receipts, assignment);
    await decideAfterPosting(services.request, r, u);
    return { prepaymentNo: r.prepaymentNo, ...request, ...done, outstandingAfter };
  } finally {
    deciding.delete(r.id);
  }
}
/* The status after the flows: a failure says what is already in SAP. */
async function decideAfterPosting(service, r, u) {
  try {
    await decideRow(service, r, u, PREPAY_STATUS.approved);
  } catch (e) {
    throw new DomainError(
      `Prepayment ${r.prepaymentNo}: the receipts were reduced and the flows posted on the deal, but SAP did not record the approval - ${e.message} Approve it again: the flows already posted are recognised and only the status is saved.`,
      e.status || 502,
    );
  }
}

/*
 * The checker's Reject (03) and Push Back (04): the status with the remarks (ZapprRemarks),
 * both in one PATCH of each row, so no status without its remarks; nothing is posted and no
 * receipt changed. A rejected request is final; a pushed-back one goes back to the maker,
 * who edits and resubmits it (resubmitPrepayment).
 */
async function decideWithRemarks(s, u, b, services, action, status) {
  command(structuredClone(s), u, action, b);
  const remarks = text(b.reason);
  const book = await readPrepaymentBook(s, { companyCode: text(String(b.id).split("/")[0]) }, services);
  const r = requestToDecide(book, u, b.id);
  if (deciding.has(r.id)) throw new DomainError(`Prepayment ${r.prepaymentNo} is already being decided. Wait for it to finish.`, 409);
  deciding.add(r.id);
  try {
    await decideRow(services.request, r, u, status, remarks.slice(0, REMARKS_MAX));
    return { prepaymentNo: r.prepaymentNo, status };
  } finally {
    deciding.delete(r.id);
  }
}
export const rejectPrepayment = (s, u, b, services) => decideWithRemarks(s, u, b, services, "prepaymentReject", PREPAY_STATUS.rejected);
export const pushBackPrepayment = (s, u, b, services) => decideWithRemarks(s, u, b, services, "prepaymentPushBack", PREPAY_STATUS.pushedBack);

/*
 * The maker's Resubmit of a pushed-back request: the edited request worked out again on
 * SAP's latest data as Confirm does, its key (disbursement, type, Prepayment Date) kept
 * (T014's keys are Immutable). Its rows are then rewritten in place, still 04: the rows no
 * longer needed deleted first, the rows kept PATCHed, one more POSTed for each further due
 * (with the request's key and Created stamp, so it groups with the others); only then is
 * each row set 01 again. The checker's remarks stay on the rows. A step SAP refuses leaves
 * the request pushed back (rows only 01 and 04 read as pushed back): Resubmit again
 * finishes it.
 */
export async function resubmitPrepayment(s, u, b, services) {
  command(structuredClone(s), u, "prepaymentResubmit", b);
  const companyCode = text(String(b.id).split("/")[0]);
  const read = await readPrepaymentBook(s, { companyCode }, services);
  const r = read.requests.find((x) => x.id === text(b.id));
  if (!r) throw new DomainError(`Prepayment ${b.id} was not found.`, 404);
  // Its Prepayment Date is fixed: the receipts' excess as of it.
  const book = asOfDate(s, read, companyCode, r.prepaymentDate);
  if (r.status !== PREPAY_STATUS.pushedBack) throw new DomainError(`Prepayment ${r.prepaymentNo} is not pushed back to the maker, so it cannot be resubmitted. Refresh the list.`, 409);
  const { ctx, d, f, w } = checkedPrepayment(book, { ...b, companyCode: r.companyCode, disbursementNo: r.disbursementNo, prepaymentDate: r.prepaymentDate, prepaymentType: r.prepaymentType });

  const claim = `${d.companyCode}/${d.disbursementNo}`;
  if (submitting.has(claim)) throw new DomainError(`A prepayment of disbursement ${d.disbursementNo} is already being saved. Wait for it to finish.`, 409);
  submitting.add(claim);
  try {
    const service = services.request;
    const stamp = utcStamp();
    const changed = { ChangedBy: sapUser(u.username), ChangedDate: stamp.date, ChangedTime: stamp.time };
    // The new content of each row: no key, no Created stamp, the remarks left as they are.
    const bodies = buildRequestRows(ctx, w, f, u).map(
      ({ Zbukrs, Zcustomer, ZdisburseRfha, ZprepayType, ZrecDate, ZeffDate, ZapprRemarks, CreatedBy, CreatedDate, CreatedTime, ...fields }) => ({
        ...fields,
        Zstatus: PREPAY_STATUS.pushedBack,
        ...changed,
      }),
    );
    const head = await readRequestRow(service, r);
    const keys = r.sapKeys;
    for (const k of keys.slice(bodies.length).reverse()) await rewriteRow(service, r, k);
    for (const [i, k] of keys.slice(0, bodies.length).entries()) await rewriteRow(service, r, k, bodies[i]);
    const made = [];
    for (const body of bodies.slice(keys.length)) {
      const { ZprepaySnro, ...key } = keys[0];
      const res = await sapRequest(service, "POST", PREPAY_SET, "", {
        ...key,
        ...body,
        ZapprRemarks: text(head.ZapprRemarks),
        CreatedBy: text(head.CreatedBy),
        CreatedDate: text(head.CreatedDate),
        CreatedTime: text(head.CreatedTime),
      });
      const no = text(res.body?.ZprepaySnro);
      if (!((res.status === 201 || res.status === 200) && no))
        throw new DomainError(
          `Prepayment ${r.prepaymentNo} not resubmitted - SAP did not save its line for ${body.ZnewEndate}: ${odataErrorMessage(res.body, `HTTP ${res.status}.`)} It is still pushed back: resubmit it again.`,
          res.status === 502 || res.status === 504 ? 503 : 502,
        );
      made.push({ ...key, ZprepaySnro: no });
    }
    const rows = [...keys.slice(0, bodies.length), ...made];
    try {
      await decideRow(service, { ...r, sapKeys: rows }, u, PREPAY_STATUS.pending, "", PREPAY_STATUS.pushedBack);
    } catch (e) {
      throw new DomainError(`Prepayment ${r.prepaymentNo} not resubmitted - ${e.message} It is still pushed back: resubmit it again.`, e.status || 502);
    }
    return { ...requestOf(f, ctx, w, u.username), prepaymentNo: r.prepaymentNo, lineNos: rows.map((k) => k.ZprepaySnro), resubmitted: true };
  } finally {
    submitting.delete(claim);
  }
}
/* PATCHes (with `body`) or deletes one row of a pushed-back request, with its ETag; a 412 is
   read again once. A row already 01 is a Resubmit that stopped part-way. */
async function rewriteRow(service, r, key, body) {
  const one = { ...r, sapKey: key, prepaymentNo: key.ZprepaySnro };
  for (let attempt = 1; ; attempt++) {
    const row = await readRequestRow(service, one);
    if (text(row.Zstatus) !== PREPAY_STATUS.pending) stillAt(row, one.prepaymentNo, PREPAY_STATUS.pushedBack);
    const res = await sapRequest(service, body ? "PATCH" : "DELETE", prepayPath(key), "", body, { "if-match": row["@odata.etag"] || "*" });
    if (res.status >= 200 && res.status <= 299) return;
    if (res.status === 412 && attempt === 1) continue;
    throw new DomainError(
      `Prepayment ${r.prepaymentNo} not resubmitted - SAP did not ${body ? "save" : "remove"} its row ${key.ZprepaySnro}: ${odataErrorMessage(res.body, `HTTP ${res.status}.`)} It is still pushed back: resubmit it again.`,
      res.status === 502 ? 503 : 502,
    );
  }
}

/* ---------------- posting on the TRM deal ---------------- */

/*
 * MainFlow (ZFS_SD_TRMDEALITEM, service trmDealItem; $metadata read 2026-10-15): one per
 * principal due the prepayment reduces, flow type 1108 "Loan: Repayment (without Int)"
 * (category 11 Principal Decrease):
 *   CompanyCode, FinancialTransaction  the disbursement's TRM deal (Immutable keys)
 *   FlowType        trmDealItem.defaults.PrepaymentFlowType, 1108
 *   PaymentDate     the Prepayment Date (partial) or the due's own date (full)
 *   CalcDate        the same date: from when SAP recalculates the interest (required by SAP)
 *   PaymentAmount   what the prepayment allocates to that due
 *   Assignment      "LASPP" + the Prepayment No.: ties each flow to its request, so a
 *                   repeat is recognised
 *   FlowSign, PaymentCur, FlowKey are SAP's (Computed); Side is left to SAP, as for fees.
 * LasWebReceipt (T007): each receipt used gets ZbAmt minus what it gave, and ZaFull once
 * nothing is left (a ZbAmt of 0 alone would read as "never allocated", i.e. all of it).
 *
 * The steps are separate SAP calls, so the undoable come first: each receipt is reduced,
 * only if its ZbAmt is still what was read (with its ETag), then the flows are posted one
 * by one. A step SAP refuses undoes the steps before it: the flows posted are deleted and
 * the receipts get their ZbAmt back. A flow whose answer is lost is looked for on the deal
 * before deciding. Whatever cannot be undone is named in the error.
 */
export const ASSIGNMENT_PREFIX = "LASPP";
export const assignmentOf = (r) => `${ASSIGNMENT_PREFIX}${r.prepaymentNo}`.slice(0, 18);
export const prepaymentFlowType = (service) => text(service?.defaults?.PrepaymentFlowType) || "1108";
const mainFlowPath = (k) =>
  `MainFlow(CompanyCode='${quote(k.CompanyCode)}',FinancialTransaction='${quote(k.FinancialTransaction)}',Side='${quote(k.Side)}',FlowKey='${quote(k.FlowKey)}')`;
const flowOut = (f) => ({ flowKey: text(f.FlowKey), flowType: text(f.FlowType), date: text(f.PaymentDate), amount: Number(f.PaymentAmount) });

/*
 * A partial prepayment comes off the outstanding principal on the day it is paid, not off the
 * next dues (human, 2026-11-12: "the prepaid amount should be deducted from principal amount
 * not from next dues; also change the cashflow based on that deduction"): ONE 1108 flow on the
 * Prepayment Date for all the principal it reduces, so the deal's capital falls that day and
 * SAP works the interest after it out on the reduced principal (VERIFY REQUIRED: that TRM
 * recalculates the deal's interest and later repayments when the 1108 flow is posted, as its
 * flow-type and condition settings decide). Until 2026-11-12 it was one 1108 flow per principal
 * due it reduced, on that due's date, so the principal fell only as those dues came.
 * A full repayment is posted the same way (human, 2026-11-27): ONE 1108 flow for all the principal it
 * settles, on its Revised End Date (never before the Prepayment Date). Posted per due on each due's own
 * date, as it was, SAP kept the deal's interest running to the end date and the 1120 in place (deals
 * 80000030 and 80000031, T014 1000000019 / 1000000020), unlike a partial prepayment's 1108, which SAP
 * netted off the final repayment and recalculated the interest after.
 */
export const buildMainFlows = (service, d, request, assignment) => {
  /* CalcDate (MainFlow's calculation date, Edm.Date; human, 2026-11-13): the day the principal
     decrease counts from for the interest, the flow's own date, as SAP fills it on the deal's 1106
     disbursement flow (PaymentDate = CalcDate). Sent without it, SAP refused the 1108 flow with
     "Correct the calculation date / BAPI processing was terminated". One flow for all the
     principal, on the Prepayment Date (partial) or the Revised End Date (full). */
  const flow = (PaymentDate, PaymentAmount) => ({
    CompanyCode: d.companyCode,
    FinancialTransaction: d.disbursementNo,
    FlowType: prepaymentFlowType(service),
    PaymentDate,
    CalcDate: PaymentDate,
    PaymentAmount,
    Assignment: assignment,
  });
  const principal = Math.round(request.flows.reduce((t, x) => t + Math.round(x.amount * 100), 0)) / 100;
  // A full repayment's principal falls on its Revised End Date (the day its settlement interest runs to).
  const date = request.prepaymentType === FULL ? request.revisedEndDate || request.prepaymentDate : request.prepaymentDate;
  return principal > 0 ? [flow(date, principal)] : [];
};

/*
 * GET /api/sap/prepayment-posting: what an approved request posted, read from SAP now: its
 * 1108 MainFlows on the deal (Assignment LASPP + Prepayment No.), each with the principal
 * due of the same date it prepaid, as T008 holds that due now.
 */
export async function readPrepaymentPosting(s, { companyCode, prepaymentNo }, services) {
  const book = await readPrepaymentBook(s, { companyCode }, services);
  const r = book.requests.find((x) => x.prepaymentNo === text(prepaymentNo) || (x.lines || []).some((l) => l.lineNo === text(prepaymentNo)));
  if (!r) throw new DomainError(`Prepayment ${prepaymentNo} was not found in company code ${companyCode}.`, 404);
  const d = { companyCode: r.companyCode, disbursementNo: r.disbursementNo };
  // SAP's flow type texts (ZFS_SD_TRMMASTER FlowType), e.g. 1108 "Loan: Repayment (without Int)".
  const types = await readFlowTypes(services.master).catch(() => new Map());
  const rows = await lasFlowsOn(services.dealItem, d, assignmentOf(r));
  // Every prepayment of the same disbursement, oldest first, with the principal each posted.
  const others = book.requests.filter((x) => x.companyCode === r.companyCode && x.disbursementNo === r.disbursementNo);
  const posted = await Promise.all(
    others.map((x) =>
      x.status === PREPAY_STATUS.approved || x.status === "mixed"
        ? lasFlowsOn(services.dealItem, d, assignmentOf(x))
            .then((fs) => fs.reduce((t, f) => t + cents(f.PaymentAmount), 0))
            .catch(() => null)
        : 0,
    ),
  );
  const history = others
    .map((x, i) => ({
      prepaymentNo: x.prepaymentNo,
      prepaymentDate: x.prepaymentDate,
      prepaymentType: x.prepaymentType,
      method: x.method,
      prepay: x.prepay,
      total: x.total,
      status: x.status,
      createdBy: x.createdBy,
      createdDate: x.createdDate,
      posted: posted[i],
      current: x.id === r.id,
    }))
    .sort((a, b) => `${a.createdDate} ${a.prepaymentNo}`.localeCompare(`${b.createdDate} ${b.prepaymentNo}`));
  const flows = rows
    .map((f) => {
      const out = flowOut(f);
      const due = book.flows.find((x) => x.disbursementNo === r.disbursementNo && x.dueDate === out.date && PRINCIPAL_FLOW_TYPES.includes(x.flowType));
      return {
        ...out,
        flowName: types.get(out.flowType)?.name || "",
        sign: text(f.FlowSign),
        currency: text(f.PaymentCur) || "INR",
        postingStatus: text(f.PostingStatus),
        assignment: text(f.Assignment),
        due: due && { flowType: due.flowType, flowName: due.flowName, dueDate: due.dueDate, amount: due.amount, allocated: due.allocated, balance: due.balance },
      };
    })
    .sort((a, b) => a.date.localeCompare(b.date));
  return { prepaymentNo: r.prepaymentNo, disbursementNo: r.disbursementNo, assignment: assignmentOf(r), flows, history };
}

/* The deal's flows of one request, or a DomainError when SAP cannot say. */
async function lasFlowsOn(service, d, assignment) {
  const filter =
    `CompanyCode eq '${quote(d.companyCode)}' and FinancialTransaction eq '${quote(d.disbursementNo)}' and ` +
    `FlowType eq '${quote(prepaymentFlowType(service))}' and Assignment eq '${quote(assignment)}'`;
  const read = await sapRequest(service, "GET", "MainFlow", `$filter=${encodeURIComponent(filter)}`);
  if (read.status !== 200 || !Array.isArray(read.body?.value))
    throw new DomainError(`SAP could not return deal ${d.disbursementNo}'s flows: ${odataErrorMessage(read.body, `HTTP ${read.status}.`)}`, read.status === 502 ? 503 : 502);
  return read.body.value;
}
const sameFlow = (x, body) => text(x.PaymentDate) === body.PaymentDate && cents(x.PaymentAmount) === cents(body.PaymentAmount);

async function postPrepayment({ dealItem, receipt: receiptService }, d, request, receipts, assignment) {
  const bodies = buildMainFlows(dealItem, d, request, assignment);
  if (!bodies.length) throw new DomainError("Prepayment not approved - it reduces no principal due.");

  const reduced = []; // { path, before } of the receipts changed
  const posted = []; // the flows SAP made
  const undo = async () => {
    const left = [];
    for (const f of posted.slice().reverse()) {
      const res = await sapRequest(dealItem, "DELETE", mainFlowPath(f), "", undefined, { "if-match": "*" });
      if (res.status !== 204 && res.status !== 200 && res.status !== 404) left.push(`flow ${f.FlowKey} (${f.PaymentDate}, ${Number(f.PaymentAmount).toFixed(2)})`);
    }
    for (const r of reduced.slice().reverse()) {
      const res = await sapRequest(receiptService, "PATCH", r.path, "", { ZbAmt: Number(r.before.ZbAmt) || 0, ZaFull: r.before.ZaFull === true }, { "if-match": "*" });
      if (res.status < 200 || res.status > 299) left.push(`receipt ${r.srNo} (its ZbAmt is still reduced; it was ${Number(r.before.ZbAmt).toFixed(2)})`);
    }
    return left.length ? ` These could not be undone and must be corrected in SAP: ${left.join("; ")}.` : " Everything already done was undone.";
  };
  const fail = async (message, status = 502) => {
    throw new DomainError(`Prepayment not approved - ${message}${posted.length || reduced.length ? await undo() : ""}`, status);
  };

  // 1 The receipts, each only if its balance is what the prepayment was worked out on.
  for (const use of request.receipts) {
    const r = receipts.find((x) => x.id === use.id);
    const path = receiptPath(r.sapKey);
    const read = await sapRequest(receiptService, "GET", path);
    if (read.status !== 200) await fail(`SAP did not return receipt ${r.srNo}: ${odataErrorMessage(read.body, `HTTP ${read.status}.`)}`, read.status === 502 ? 503 : 502);
    /* What it holds in SAP must still be what the excess was worked out on: its ZbAmt, or, never
       allocated, ZbAmt initial (all of the Amount). It keeps the dues' part: ZbAmt becomes what it
       held less what the prepayment takes, so a later allocation still pays the dues from it. */
    const sapHeld = r.unallocated ? (cents(read.body.ZbAmt) === 0 && read.body.ZaFull !== true ? r.held : -1) : read.body.ZaFull === true ? -1 : cents(read.body.ZbAmt);
    if (sapHeld !== r.held) await fail(`receipt ${r.srNo}'s balance changed in SAP since it was read (it may have been allocated meanwhile). Try again.`, 409);
    if (cents(use.amount) > r.remaining) await fail(`receipt ${r.srNo} has only ${(r.remaining / 100).toFixed(2)} left after its dues, less than the ${Number(use.amount).toFixed(2)} this prepayment takes.`, 409);
    const left = (r.held - cents(use.amount)) / 100;
    const res = await sapRequest(receiptService, "PATCH", path, "", { ZbAmt: left, ZaFull: left <= 0 }, { "if-match": read.body["@odata.etag"] || "*" });
    if (res.status < 200 || res.status > 299) await fail(`SAP did not reduce receipt ${r.srNo}'s balance: ${odataErrorMessage(res.body, `HTTP ${res.status}.`)}`, res.status === 412 ? 409 : 502);
    reduced.push({ path, srNo: r.srNo, before: read.body });
  }

  // 2 The flows, one per due.
  for (const body of bodies) {
    const res = await sapRequest(dealItem, "POST", "MainFlow", "", body);
    if (res.status === 201 || res.status === 200) {
      posted.push({ ...body, ...res.body });
      continue;
    }
    if (res.status === 502 || res.status === 504) {
      /* The answer was lost: SAP may have made the flow, or may still be making it (the BAPI
         recalculates the deal's interest and T008, which outlasts the gateway's wait, as for deal
         80000019's 1,615 on 2026-11-27: T008 got the row, the deal did not at that moment). Look
         now and again over about a minute before deciding it was not posted. */
      let found;
      for (const wait of [0, 4000, 8000, 12000, 16000, 20000]) {
        if (wait) await new Promise((done) => setTimeout(done, wait));
        found = await lasFlowsOn(dealItem, d, assignment)
          .then((rows) => rows.find((x) => sameFlow(x, body) && !posted.some((p) => p.FlowKey === x.FlowKey)))
          .catch(() => undefined);
        if (found) break;
      }
      if (found) {
        posted.push({ ...body, ...found });
        continue;
      }
    }
    await fail(`SAP did not post the ${body.FlowType} flow of ${body.PaymentAmount.toFixed(2)} on ${body.PaymentDate} on deal ${d.disbursementNo}: ${odataErrorMessage(res.body, `HTTP ${res.status}.`)}`);
  }

  return { mainFlows: posted.map(flowOut), deal: d.disbursementNo };
}
