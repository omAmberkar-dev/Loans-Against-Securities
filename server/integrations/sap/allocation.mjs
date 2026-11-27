/*
 * Dues and their allocation: SAP custom table ZFS_LAS_WEB_T008 through the OData V4 service
 * ZAPI_FS_LAS_WEB_T008_O4 (entity set AllocationItem; service "lasAllocation"), and the
 * allocation itself: SAP's action `allocate` on the receipt (ZAPI_FS_LAS_WEB_T007_O4,
 * receipt.mjs ALLOCATE_ACTION). Contract from $metadata and data, read 2026-10-15:
 *
 *   key       Zbukrs, Zcustomer (the business partner), Zranl (blank), ZdisburseRfha (the
 *             drawdown's TRM deal: the Disbursement No.), ZpayDate, Zsno, ZcDate / ZcTime,
 *             ZtransFlow (the flow's sequence), Zflow (its flow type), ZsanctionNo (blank on
 *             every row SAP has made so far)
 *   amounts   Zamt (scheduled), ZaAmt (allocated so far), ZbAmt (written by SAP's action, signed
 *             since 2026-11-03: ZaAmt − Zamt, negative while short, positive for an advance held
 *             on the due; LAS works it out from ZaAmt and Zamt itself), Zcurr
 *   priority  Zpriority: the flow type's priority in ZFS_LAS_WEB_T012 (1901 → 1, 1200 → 2,
 *             1120 → 4, L-774); "0" for a flow type T012 does not list, never a due (1106,
 *             the disbursement)
 *   receipt   ZallNo (Allocation No. of the latest allocation, number range ZFS_LAS02),
 *             ZrecNo (the latest receipt's SrNo), ZrecDate, ZallocDate, ZaFull
 *
 * SAP allocates (human, 2026-10-15, L-775) as of the checker's allocation date (L-782: dues on or
 * before it; the rest stays on the receipt for a later date): its action reads the receipt's eligible dues, pays
 * them in queue order and writes T008, the receipt (T007) and the history ZFS_LAS_WEB_T013 in
 * one LUW, all or nothing. LAS shows the queue before (services/allocation-queue.mjs) and SAP's
 * split after: what each due's ZaAmt gained, read back by the new Allocation No. (T013 itself
 * has no service.)
 */
import { DomainError, command } from "../../services/index.mjs";
import { basisOf, invoiceChecked, paise, queueFor, queueOrder, sapAllocationDate, uninvoicedDue, uninvoicedText } from "../../services/allocation-queue.mjs";
import { INVOICED_POSTING_STATUS } from "../../../src/utils/invoicedDues.js";
import { readDealFlows } from "./flow-posting.mjs";
import { odataErrorMessage, sapRequest } from "./client.mjs";
import { ALLOCATE_ACTION, receiptPath, receiptRemaining } from "./receipt.mjs";
import { readAll } from "./security-class.mjs";

export const ALLOCATION_SET = "AllocationItem";
/* ZFS_LAS_WEB_T013 through ZAPI_FS_LAS_WEB_T013_O4 (service "lasAllocationHistory", $metadata read
   2026-10-15): one row per receipt per due it paid, which T008 cannot say (it keeps each due's
   running total and only its latest receipt). Keys and fields: Zbukrs, Gsart (product type),
   ZsancNo, ZdisbNo (the TRM deal), ZpayDate, Zflow, ZbustransID, ReceiptID (the receipt's SrNo),
   ZallcNo (Allocation No.), ZallcDate, ZaAmt (what this receipt paid this due, Edm.Decimal),
   Currency, ZdocNo, CreatedBy/Date/Time. */
export const ALLOCATION_HISTORY_SET = "LasAllocationHistory";
const text = (v) => String(v ?? "").trim();
const unpadded = (n) => text(n).replace(/^0+(?=\d)/, "");
const quote = (v) => String(v ?? "").replace(/'/g, "''");
const rupees = (p) => p / 100;

/* The flow row's key, as SAP answered it, and one string per flow. */
export const flowKeyOf = (r) => ({
  Zbukrs: text(r.Zbukrs),
  Zcustomer: text(r.Zcustomer),
  Zranl: text(r.Zranl),
  ZdisburseRfha: text(r.ZdisburseRfha),
  ZpayDate: text(r.ZpayDate),
  Zsno: text(r.Zsno),
  ZcDate: text(r.ZcDate),
  ZcTime: text(r.ZcTime),
  ZtransFlow: text(r.ZtransFlow),
  Zflow: text(r.Zflow),
  ZsanctionNo: text(r.ZsanctionNo),
});
const KEY_FIELDS = Object.keys(flowKeyOf({}));
export const flowId = (k) => KEY_FIELDS.map((f) => text(k[f])).join("|");

/* Allocated so far, the signed balance (ZaAmt − Zamt; a row SAP marked full before the
   signed balance is never short), what remains and the advance held, of a flow, in paise. */
export const flowAllocated = (r) => paise(r.ZaAmt);
export function flowBalance(r) {
  const b = paise(r.ZaAmt) - paise(r.Zamt);
  return r.ZaFull === true ? Math.max(0, b) : Math.min(0, b);
}
export const flowRemaining = (r) => Math.max(0, -flowBalance(r));

/*
 * A TRM flow's settlement, from SAP's dues (ZFS_LAS_WEB_T008 rows of its company code) (human,
 * 2026-11-04: "the cash flows that are knocked off have a tag of paid and the others unpaid"):
 * what approved receipts have paid of its due (same deal, flow type and pay or due date; only an
 * approved receipt is allocated): "paid" with nothing left, "partial" with some paid and some
 * left, else "unpaid"; null when the dues could not be read (`rows` null), so nothing is claimed.
 */
/* The T008 due of a TRM flow: same deal, flow type and pay or due date (and company code). */
function dueOfFlow(flow, rows) {
  const day = (v) => text(v).slice(0, 10);
  const same = rows.filter(
    (r) =>
      unpadded(r.ZdisburseRfha) === unpadded(flow.deal) &&
      text(r.Zflow) === text(flow.flowType) &&
      (!flow.companyCode || text(r.Zbukrs) === text(flow.companyCode)) &&
      ((day(r.ZpayDate) && day(r.ZpayDate) === day(flow.paymentDate)) || (day(r.ZdueDate) && day(r.ZdueDate) === day(flow.dueDate))),
  );
  if (same.length < 2) return same[0];
  /* SAP re-creates a deal's flows after a prepayment, so one date can hold several rows of one
     flow type (T008's key has the flow's creation date and time): the row of this very flow,
     else the latest one, which is what the deal holds now. */
  const created = (r) => `${text(r.ZcDate)}${text(r.ZcTime)}`;
  const digits = (v) => text(v).replace(/\D/g, "");
  const exact = same.find((r) => digits(r.ZcDate) && digits(r.ZcDate) === digits(flow.createdOn) && digits(r.ZcTime) === digits(flow.createdAt));
  return exact || same.reduce((a, b) => (created(b) > created(a) ? b : a));
}
export function flowSettlement(flow, rows) {
  if (!Array.isArray(rows)) return null;
  const due = dueOfFlow(flow, rows);
  if (!due || !(paise(due.Zamt) > 0)) return "unpaid";
  if (flowRemaining(due) === 0) return "paid";
  return flowAllocated(due) > 0 ? "partial" : "unpaid";
}
/*
 * What approved receipts have paid of a TRM flow and what is left of it, in rupees (human,
 * 2026-11-05: the cashflow's Paid and Balance columns), by its status from T008 against the
 * flow's Amount: Paid shows the whole amount and a balance of 0; Part paid shows the allocated
 * amount and the amount less it; Unpaid (or no due in T008) nothing paid and the whole amount
 * left. All null when the dues could not be read (`rows` null), so nothing is claimed.
 */
export function flowPayment(flow, rows) {
  if (!Array.isArray(rows)) return { settlement: null, paid: null, balance: null };
  const settlement = flowSettlement(flow, rows);
  const amount = Math.abs(paise(flow.amount));
  if (settlement === "paid") return { settlement, paid: amount / 100, balance: 0 };
  if (settlement === "partial") {
    const paid = Math.min(Math.max(0, flowAllocated(dueOfFlow(flow, rows))), amount);
    return { settlement, paid: paid / 100, balance: (amount - paid) / 100 };
  }
  return { settlement, paid: 0, balance: amount / 100 };
}
/* A company code's dues (T008), for flowSettlement; null when SAP cannot be read. */
export const readCompanyDues = (allocation, companyCode) =>
  readAll(allocation, ALLOCATION_SET, `$filter=${encodeURIComponent(`Zbukrs eq '${quote(companyCode)}'`)}`, "dues").catch((e) => {
    console.error(`SAP_DUES_READ_FAILED ${e.message}`);
    return null;
  });
export const flowAdvance = (r) => Math.max(0, flowBalance(r));

/*
 * The flow types SAP holds for contract type 5 (ZFS_SD_TRMMASTER FlowType), read once per
 * process: a flow of category 10 (disbursement, increase) is money paid out, never a due.
 */
let flowTypes;
export function readFlowTypes(masterService) {
  flowTypes ??= readAll(masterService, "FlowType", `$filter=${encodeURIComponent("ContractType eq '5'")}`, "flow type list")
    .then((rows) => new Map(rows.map((r) => [text(r.FlowType), { name: text(r.FlowTypeName), category: text(r.FlowCategory) }])))
    .catch((e) => {
      flowTypes = undefined;
      throw e;
    });
  return flowTypes;
}
export const PAID_OUT_CATEGORY = "10";

/* The GST flow types (lasAllocation.defaults.GstFlowTypes), for the invoice report and the
   customer journey; SAP's action `allocate` decides the allocation itself. */
export const gstTypesOf = (service) => service?.defaults?.GstFlowTypes || {};

/* The sanction (and its application and drawdown) a TRM deal draws, through LasDrawdown. */
export function dealSanction(s, deal) {
  const drawdown = s.requests.find((r) => r.type === "Drawdown" && unpadded(r.sapInstrument?.number) === unpadded(deal));
  const p = drawdown && s.proposals.find((x) => x.id === drawdown.proposalId);
  // SAP reads the drawdown table's own SanctionNo; the proposal's is the fallback.
  return { drawdown, proposal: p, sanctionNo: unpadded(drawdown?.sanctionNo) || unpadded(p?.sanctionNo) };
}

/* One T008 row → a due as the queue and the screens take it (rupees). */
function flowForBook(r, s, firstDates) {
  const k = flowKeyOf(r);
  const { drawdown, proposal: p, sanctionNo } = dealSanction(s, k.ZdisburseRfha);
  const disbursementNo = unpadded(k.ZdisburseRfha);
  return {
    id: flowId(k),
    companyCode: k.Zbukrs,
    sanctionNo: unpadded(k.ZsanctionNo) || sanctionNo,
    disbursementNo,
    disbursementDate: drawdown?.terms?.startDate || firstDates.get(disbursementNo) || "",
    customer: unpadded(k.Zcustomer),
    customerName: s.customers.find((c) => unpadded(c.sapCustomer) === unpadded(k.Zcustomer))?.name || p?.partnerDesc || "",
    flowType: k.Zflow,
    flowName: text(r.ZflowDesc),
    sequence: k.ZtransFlow,
    payDate: k.ZpayDate,
    dueDate: text(r.ZdueDate) || k.ZpayDate,
    amount: rupees(paise(r.Zamt)),
    allocated: rupees(flowAllocated(r)),
    remaining: rupees(flowRemaining(r)),
    advance: rupees(flowAdvance(r)),
    priority: Number(text(r.Zpriority)) || 0,
  };
}

/*
 * GET /api/sap/allocation-book?companyCode=: the open dues of a company code (every page), and
 * the paid ones holding an advance (which SAP carries to the open ones first), for the
 * checker's Confirm dialog. Only dues with a T012 priority; a disbursement LAS has no
 * drawdown for is dated by its earliest flow (the payout), as SAP's action dates it. Every
 * row is read: SAP cannot filter on an amount (ZbAmt gt 0) without its blank currency.
 */
export async function readBook(s, { companyCode }, { allocation, flows }) {
  if (!text(companyCode)) throw new DomainError("Select the company code.");
  const filter = `Zbukrs eq '${quote(companyCode)}'`;
  const rows = await readAll(allocation, ALLOCATION_SET, `$filter=${encodeURIComponent(filter)}`, "dues");
  return withInvoiced(queueFlows(s, rows), flows);
}

/*
 * Each open due marked `invoiced` (human, 2026-11-16: a receipt is punched any time, the allocation
 * checks the invoice): its TRM flow (TreasuryFlow, service trmFlowPost; same deal, flow type and
 * pay or due date, as dueOfFlow matches the other way) is posted, SAP's posting status 2. true /
 * false; null when the deal's flows could not be read or the service is not configured. One read
 * per deal; a due with nothing open (only an advance) is not read.
 */
export async function withInvoiced(dues, flows) {
  const day = (v) => text(v).slice(0, 10);
  const reads = new Map();
  const flowsOf = (d) => {
    const k = `${d.companyCode}|${unpadded(d.disbursementNo)}`;
    if (!reads.has(k))
      reads.set(
        k,
        flows
          ? readDealFlows(flows, { companyCode: d.companyCode, deal: unpadded(d.disbursementNo) }).catch((e) => {
              console.error(`SAP_INVOICE_READ_FAILED ${k}: ${e.message}`);
              return null;
            })
          : Promise.resolve(null),
      );
    return reads.get(k);
  };
  return Promise.all(
    dues.map(async (d) => {
      if (!(paise(d.remaining) > 0)) return d;
      const list = await flowsOf(d);
      if (!list) return { ...d, invoiced: null };
      const f = list.find(
        (x) => text(x.flowType) === text(d.flowType) && ((day(x.paymentDate) && day(x.paymentDate) === day(d.payDate)) || (day(x.dueDate) && day(x.dueDate) === day(d.dueDate))),
      );
      return { ...d, invoiced: text(f?.postingStatus) === INVOICED_POSTING_STATUS };
    }),
  );
}
/* T008 rows → the dues the allocation queue pays (a T012 priority; open, or holding an advance). */
export function queueFlows(s, rows) {
  const firstDates = new Map();
  for (const r of rows) {
    const d = unpadded(r.ZdisburseRfha),
      at = text(r.ZpayDate);
    if (!firstDates.has(d) || at < firstDates.get(d)) firstDates.set(d, at);
  }
  return rows.map((r) => flowForBook(r, s, firstDates)).filter((f) => f.priority > 0 && (paise(f.remaining) > 0 || paise(f.advance) > 0));
}

/* Receipts at SAP right now: a second Allocate of the same receipt is refused at once. */
const allocating = new Set();

/* One receipt as of the allocation date: SAP's action, then what each due gained (ZaAmt after −
   before; negative on a due whose advance SAP carried to another). */
async function allocateOne(s, r, asOf, allocation, receiptService, flows) {
  const refused = (message) => ({ status: "E", srNo: r.srNo, companyCode: r.companyCode, message });
  const path = receiptPath(r.sapKey);
  const read = await sapRequest(receiptService, "GET", path);
  if (read.status !== 200) return refused(`SAP did not return the receipt: ${odataErrorMessage(read.body, `HTTP ${read.status}.`)}`);
  // Paid dues too: one holding an advance gives it up to the open ones (its ZaAmt goes down).
  // Sale proceeds (purpose 04) reach dues not yet due as well: every due of the company code.
  const proceeds = !invoiceChecked(r);
  const due = proceeds ? `Zbukrs eq '${quote(r.companyCode)}'` : `Zbukrs eq '${quote(r.companyCode)}' and ZpayDate le ${asOf}`;
  let sapDate = asOf;
  let prior, res;
  // Earliest open pay date per disbursement, before SAP pays: the date of a disbursement LAS has no drawdown for.
  const firstDates = new Map();
  try {
    const before = await readAll(allocation, ALLOCATION_SET, `$filter=${encodeURIComponent(due)}`, "dues");
    prior = new Map(before.map((x) => [flowId(flowKeyOf(x)), flowAllocated(x)]));
    for (const x of before) {
      const d = unpadded(x.ZdisburseRfha),
        at = text(x.ZpayDate);
      if (!firstDates.has(d) || at < firstDates.get(d)) firstDates.set(d, at);
    }
    // Every due SAP would pay must be invoiced (human, 2026-11-16); checked before SAP is asked.
    const queued = { companyCode: r.companyCode, sanctionNo: r.sanctionNo, customer: unpadded(r.customerCode), date: r.date, amount: r.remaining, purpose: r.purpose };
    const uninvoiced = uninvoicedDue(queued, await withInvoiced(queueFor(queued, queueFlows(s, before), asOf), flows), asOf);
    if (uninvoiced)
      return refused(
        `${uninvoicedText(uninvoiced)}. Invoice it first${uninvoiced.invoiced === null ? " (SAP's flows could not be read)" : ""}, or allocate as of a date before ${uninvoiced.payDate}.`,
      );
    // Sale proceeds: SAP is asked as of the last due their amount reaches, so it pays them all.
    sapDate = sapAllocationDate(queued, queueFlows(s, before), asOf);
    res = await sapRequest(receiptService, "POST", `${path}/${ALLOCATE_ACTION}`, "", { AllocationDate: sapDate }, { "if-match": read.body?.["@odata.etag"] || "*" });
  } catch (e) {
    return refused(e.message);
  }
  if (res.status === 502) {
    // The request never completed: SAP may have committed. Not a refusal.
    console.error(`SAP_ALLOCATION_UNKNOWN receipt ${r.srNo} (${r.companyCode}): ${odataErrorMessage(res.body, "HTTP 502.")}`);
    return {
      status: "E",
      srNo: r.srNo,
      companyCode: r.companyCode,
      unknown: true,
      message: "SAP did not answer; the allocation may or may not have been posted. Reload the receipts before allocating it again.",
    };
  }
  if (res.status < 200 || res.status > 299) return refused(odataErrorMessage(res.body, `HTTP ${res.status}.`));
  const done = res.body || {};
  const noAllocationNo = /^0*$/.test(text(done.ZallcNo));
  const byNumber = `Zbukrs eq '${quote(r.companyCode)}' and ZallNo eq '${quote(text(done.ZallcNo))}'`;
  let paid, readFailure;
  if (noAllocationNo) {
    paid = [];
    readFailure = "";
  } else {
    try {
      paid = await readAll(allocation, ALLOCATION_SET, `$filter=${encodeURIComponent(byNumber)}`, "allocated dues");
    } catch (e) {
      readFailure = e.message;
      paid = [];
    }
  }
  const basis = basisOf(r);
  const dues = paid
    .map((x) => {
      const k = flowKeyOf(x);
      const { drawdown, sanctionNo } = dealSanction(s, k.ZdisburseRfha);
      const disbursementNo = unpadded(k.ZdisburseRfha);
      return {
        id: flowId(k),
        sanctionNo: unpadded(k.ZsanctionNo) || sanctionNo,
        disbursementNo,
        flowType: k.Zflow,
        flowName: text(x.ZflowDesc),
        payDate: k.ZpayDate,
        dueAmount: rupees(paise(x.Zamt)),
        allocation: rupees(flowAllocated(x) - (prior.get(flowId(k)) ?? 0)),
        // Signed, as T008 ZbAmt: negative is still owed, positive an advance held on the due.
        balance: rupees(flowBalance(x)),
        full: x.ZaFull === true,
        // Sort keys only (dropped below): SAP's queue fields; the disbursement's date as readBook gives it.
        order: {
          payDate: k.ZpayDate,
          priority: Number(text(x.Zpriority)) || 0,
          disbursementNo,
          disbursementDate: drawdown?.terms?.startDate || firstDates.get(disbursementNo) || "",
          sequence: k.ZtransFlow,
        },
      };
    })
    .sort((a, b) => queueOrder(basis)(a.order, b.order))
    .map(({ order, ...due }) => due);
  return {
    status: "S",
    srNo: r.srNo,
    companyCode: r.companyCode,
    basis,
    sanctionNo: unpadded(r.sanctionNo),
    customer: unpadded(r.customerCode),
    allocationNo: noAllocationNo ? "" : unpadded(done.ZallcNo),
    ...(sapDate !== asOf && { allocationDate: sapDate }),
    received: rupees(paise(r.remaining)),
    allocated: rupees(dues.reduce((a, d) => a + paise(d.allocation), 0)),
    // What the receipt left as advances on its dues (the balance it gave them beyond their amounts).
    advance: rupees(dues.reduce((a, d) => a + Math.max(0, Math.min(paise(d.allocation), paise(d.balance))), 0)),
    remaining: rupees(receiptRemaining(done)),
    full: done.ZaFull === true,
    dues,
    ...(noAllocationNo ? { message: "SAP answered without an Allocation No.; the split cannot be shown. Reload the receipts." } : {}),
    ...(readFailure ? { message: `SAP allocated this receipt (Allocation No. ${unpadded(done.ZallcNo)}), but the split could not be read: ${readFailure}` } : {}),
  };
}

/*
 * allocationPost's SAP half: SAP's action `allocate` on each chosen receipt as of
 * b.allocationDate (dues paid on or before it; what a receipt cannot use stays on it, L-782),
 * oldest first (receipt date, then number). Each call is all or nothing at SAP; a receipt SAP
 * refuses is reported with SAP's reason and the next one is still tried. Returns { results },
 * one per receipt; throws when nothing at all was allocated.
 */
export async function allocateReceipts(s, u, b, { allocation, receipt: receiptService, flows }) {
  // The role and the receipts first, on a throwaway copy (checker only, approved receipts).
  command(structuredClone(s), u, "allocationPost", b);
  const chosen = b.receiptIds
    .map((id) => s.receipts.find((x) => x.id === id))
    .sort((x, y) => String(x.date).localeCompare(String(y.date)) || String(x.srNo).localeCompare(String(y.srNo)));
  const busy = chosen.filter((r) => allocating.has(r.id));
  if (busy.length) throw new DomainError(`Receipt ${busy.map((r) => r.srNo).join(", ")} is already being allocated in SAP. Wait for it to finish.`, 409);
  for (const r of chosen) allocating.add(r.id);
  try {
    const results = [];
    for (const r of chosen) results.push(await allocateOne(s, r, b.allocationDate, allocation, receiptService, flows));
    if (!results.some((x) => x.status === "S"))
      throw new DomainError(`Nothing was allocated. ${results.map((x) => `Receipt ${x.srNo}: ${x.message}`).join(" ")}`, 422);
    return { results };
  } finally {
    for (const r of chosen) allocating.delete(r.id);
  }
}
