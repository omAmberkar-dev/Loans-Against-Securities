/*
 * Dues and their allocation: SAP custom table ZFS_LAS_WEB_T008 through the OData V4
 * service ZAPI_FS_LAS_WEB_T008_O4 (entity set AllocationItem; service "lasAllocation" in
 * config/sap-services.json). Contract from its $metadata and data, read 2026-10-14:
 *
 *   key       Zbukrs (company code), Zcustomer (the business partner, although SAP labels
 *             it "Financial Transaction"), Zranl (always blank), ZdisburseRfha (the
 *             drawdown's TRM deal: the Disbursement No.), ZpayDate (the flow's date), Zsno
 *             (0), ZcDate / ZcTime (when SAP generated the schedule), ZtransFlow (the flow's
 *             sequence), Zflow (its flow type). All Immutable; nothing is numbered by SAP.
 *   amounts   Zamt (the flow's scheduled amount), ZaAmt, ZbAmt (Decimal, with Zcurr)
 *   flags     ZaFull ("Fully Allocated Flag", Boolean: SAP's X)
 *   receipt   ZrecNo (8 digits: the Receipt No., LasWebReceipt SrNo), ZrecDate, ZallocDate
 *   unused    ZallNo, ZdocNum, Zuonr, ZsaleRfha, ZlotID, ZupdateType
 *   ETag      LocalLastChangedAt, null on every row SAP generated (the ETag is then the same
 *             placeholder on every row, so it cannot tell two writes apart)
 *
 * SAP writes one row per flow of a TRM deal when the deal is created: the disbursement
 * (1106, money paid out, never a due), each interest due (1200) and the final repayment
 * (1120). A "due" is a deal's flows that fall due on one date.
 *
 * Field semantics (human, 2026-10-14): ZaAmt is the amount of the latest allocation only;
 * ZbAmt is what remains of the flow after it; ZaFull is set (X) once that reaches 0. So a
 * flow never allocated has ZaAmt 0, ZbAmt 0, no receipt: what remains is its Zamt. After
 * the first allocation what remains is ZbAmt. Only the latest allocation is kept on the
 * row (with its receipt); earlier ones are not.
 *
 * An allocation starts from an approved receipt (human, 2026-10-14) and is limited by
 * what remains of the flow and of the receipt. It PATCHes the flow (ZaAmt, ZbAmt, ZaFull,
 * Zcurr, the receipt) and then the receipt's own remainder (LasWebReceipt ZbAmt, ZaFull).
 *
 * Open with SAP (2026-10-14): AllocationItem cannot be read or changed by its key ("Resource
 * not found for entity ZC_FS_LAS_WEB_T008", every key form tried), and Zcustomer matches
 * nothing with eq, padded or not (only contains): until SAP fixes the key, every allocation fails with
 * SAP's own error and nothing is written. Zcurr is blank on every row though SAP requires
 * it with an amount; LAS sends INR.
 */
import { DomainError, command } from "../../services/index.mjs";
import { odataErrorMessage, sapRequest } from "./client.mjs";
import { LAS_RECEIPT_SET, receiptPath, receiptRemaining } from "./receipt.mjs";
import { readAll } from "./security-class.mjs";

export const ALLOCATION_SET = "AllocationItem";
const text = (v) => String(v ?? "").trim();
const unpadded = (n) => text(n).replace(/^0+(?=\d)/, "");
const quote = (v) => String(v ?? "").replace(/'/g, "''");

/* Money in paise, so equality and "nothing left" are exact (never float comparisons). */
export const paise = (v) => Math.round(Number(v || 0) * 100);
const rupees = (p) => p / 100;

/* An amount the checker typed: a positive number with at most two decimals, in paise. */
export function amountInPaise(v) {
  const s = text(v).replace(/,/g, "");
  if (!/^\d+(\.\d{1,2})?$/.test(s)) throw new DomainError("Enter the amount as a number with at most two decimals.");
  const p = paise(s);
  if (p <= 0) throw new DomainError("The amount must be above zero.");
  return p;
}

/* The flow row's key, as SAP answered it. */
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
});
const KEY_FIELDS = Object.keys(flowKeyOf({}));
/* One string per flow, for the screen and the double-submit guard. */
export const flowId = (k) => KEY_FIELDS.map((f) => text(k[f])).join("|");
export function parseFlowKey(v) {
  const k = typeof v === "string" ? Object.fromEntries(v.split("|").map((x, i) => [KEY_FIELDS[i], x])) : v;
  if (!k || KEY_FIELDS.some((f) => !(f in k)) || !text(k.Zbukrs) || !text(k.ZdisburseRfha) || !text(k.Zflow) || !text(k.ZpayDate))
    throw new DomainError("Select the flow to allocate against.");
  return flowKeyOf(k);
}
/* Edm.Date and Edm.TimeOfDay are key literals without quotes. */
export const flowPath = (k) =>
  `${ALLOCATION_SET}(Zbukrs='${quote(k.Zbukrs)}',Zcustomer='${quote(k.Zcustomer)}',Zranl='${quote(k.Zranl)}',` +
  `ZdisburseRfha='${quote(k.ZdisburseRfha)}',ZpayDate=${k.ZpayDate},Zsno='${quote(k.Zsno)}',ZcDate=${k.ZcDate},` +
  `ZcTime=${k.ZcTime},ZtransFlow='${quote(k.ZtransFlow)}',Zflow='${quote(k.Zflow)}')`;
/* The same row by $filter (every key but Zcustomer, which SAP cannot match with eq). */
const flowFilter = (k) =>
  [
    `Zbukrs eq '${quote(k.Zbukrs)}'`,
    `ZdisburseRfha eq '${quote(k.ZdisburseRfha)}'`,
    `ZpayDate eq ${k.ZpayDate}`,
    `Zsno eq '${quote(k.Zsno)}'`,
    `ZcDate eq ${k.ZcDate}`,
    `ZcTime eq ${k.ZcTime}`,
    `ZtransFlow eq '${quote(k.ZtransFlow)}'`,
    `Zflow eq '${quote(k.Zflow)}'`,
  ].join(" and ");

/* What remains of a flow, in paise (the semantics above). */
export function flowRemaining(r) {
  if (r.ZaFull === true) return 0;
  const allocatedBefore = paise(r.ZaAmt) > 0 || paise(r.ZbAmt) > 0 || Number(text(r.ZrecNo)) > 0;
  return allocatedBefore ? paise(r.ZbAmt) : paise(r.Zamt);
}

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

/* One T008 row → the flow the screen shows. */
export function flowFromSap(r, types = new Map()) {
  const k = flowKeyOf(r);
  const t = types.get(k.Zflow);
  const remaining = flowRemaining(r);
  const allocatedBefore = r.ZaFull === true || paise(r.ZaAmt) > 0 || Number(text(r.ZrecNo)) > 0;
  return {
    id: flowId(k),
    key: k,
    sequence: k.ZtransFlow,
    flowType: k.Zflow,
    flowName: t?.name || text(r.ZflowDesc),
    flowDate: k.ZpayDate,
    dueDate: text(r.ZdueDate) || k.ZpayDate,
    amount: rupees(paise(r.Zamt)),
    lastAllocated: rupees(paise(r.ZaAmt)),
    lastReceiptNo: Number(text(r.ZrecNo)) > 0 ? text(r.ZrecNo) : "",
    lastAllocatedOn: text(r.ZallocDate),
    remaining: rupees(remaining),
    status: remaining === 0 ? "Fully allocated" : allocatedBefore ? "Partially allocated" : "Open",
    eligible: t?.category !== PAID_OUT_CATEGORY && remaining > 0,
  };
}

/*
 * The link between a receipt (T007, LasWebReceipt) and a flow (T008, AllocationItem),
 * human 2026-10-14:
 *
 *   T007 CompanyCode     ↔  T008 Zbukrs
 *   T007 CustomerNo      ↔  T008 Zcustomer      (the BP; compared here: SAP matches
 *                                                 nothing on Zcustomer with eq, 2026-10-14)
 *   T007 DisbursementNo  ↔  T008 ZdisburseRfha  (the drawdown's TRM deal)
 *   T007 SanctionNo      ↔  T008 has no sanction column (Zranl is blank): a sanction's
 *                           deals are its drawdowns' TRM deals, LasDrawdown SanctionNo →
 *                           TransactionNo = ZdisburseRfha
 *
 * The same link narrows the dues the filters fetch and decides which receipts may pay a
 * flow: a receipt that names a disbursement pays only that disbursement's flows, one that
 * names a sanction only that sanction's.
 */
/* The TRM deals of a sanction (its approved drawdowns in LasDrawdown). */
export function sanctionDeals(s, sanction) {
  return new Set(
    s.requests
      .filter((r) => r.type === "Drawdown" && r.sapInstrument?.number && s.proposals.some((p) => p.id === r.proposalId && unpadded(p.sanctionNo) === unpadded(sanction)))
      .map((r) => unpadded(r.sapInstrument.number)),
  );
}
/* The sanction (and its application) a TRM deal draws, through LasDrawdown. */
export function dealSanction(s, deal) {
  const drawdown = s.requests.find((r) => r.type === "Drawdown" && unpadded(r.sapInstrument?.number) === unpadded(deal));
  const p = drawdown && s.proposals.find((x) => x.id === drawdown.proposalId);
  return { drawdown, proposal: p, sanctionNo: unpadded(p?.sanctionNo) };
}
/* Why a receipt cannot pay a flow of this due, or "" when the link holds. `due` is
   { companyCode, customer, deal, sanctionNo }. */
export function receiptLinkProblem(r, due) {
  const no = r.srNo || r.id;
  if (r.companyCode !== due.companyCode || unpadded(r.customerCode) !== unpadded(due.customer))
    return `Receipt ${no} is customer ${unpadded(r.customerCode)} in company code ${r.companyCode}; the flow belongs to customer ${unpadded(due.customer)} in ${due.companyCode}.`;
  if (unpadded(r.disbursementNo) && unpadded(r.disbursementNo) !== unpadded(due.deal))
    return `Receipt ${no} is for disbursement ${unpadded(r.disbursementNo)}; the flow belongs to disbursement ${unpadded(due.deal)}.`;
  if (unpadded(r.sanctionNo) && unpadded(r.sanctionNo) !== unpadded(due.sanctionNo))
    return due.sanctionNo
      ? `Receipt ${no} is for sanction ${unpadded(r.sanctionNo)}; the flow belongs to sanction ${unpadded(due.sanctionNo)}.`
      : `Receipt ${no} is for sanction ${unpadded(r.sanctionNo)}; disbursement ${unpadded(due.deal)} is not a drawdown of it in LAS.`;
  return "";
}

/* The filters as SAP's $filter on T008, through the link above: the disbursement and the
   sanction's deals exactly; the customer by contains (eq matches nothing), checked
   exactly afterwards. null when the filters cannot match anything (a sanction with no
   deal in SAP). */
function linkFilter(s, { customer, sanction, disbursement }) {
  const parts = [];
  if (text(disbursement)) parts.push(`ZdisburseRfha eq '${quote(unpadded(disbursement))}'`);
  if (text(sanction)) {
    const deals = [...sanctionDeals(s, sanction)];
    if (!deals.length) return null;
    parts.push(`(${deals.map((d) => `ZdisburseRfha eq '${quote(d)}'`).join(" or ")})`);
  }
  if (text(customer)) parts.push(`contains(Zcustomer,'${quote(unpadded(customer))}')`);
  return parts;
}
/* The rows the filters fetched that really match them (the customer exactly). */
const linked = (rows, { customer }) => rows.filter((r) => !text(customer) || unpadded(r.Zcustomer) === unpadded(customer));

/* A month as the filter takes it ("2026-11") → its first and last day, or null. */
export function monthRange(month) {
  const m = /^(\d{4})-(0[1-9]|1[0-2])$/.exec(text(month));
  if (!m) return null;
  const last = new Date(Date.UTC(Number(m[1]), Number(m[2]), 0)).getUTCDate();
  return { first: `${m[1]}-${m[2]}-01`, last: `${m[1]}-${m[2]}-${String(last).padStart(2, "0")}` };
}

/*
 * The dues of a month (required: ZdueDate within it, human 2026-10-14) and the optional
 * Customer No., Sanction No. and Disbursement No., together (AND), fetched from T008
 * through the link above (every page). The Disbursement No. is the link itself (T007
 * DisbursementNo = T008 ZdisburseRfha). A due is one deal's flows on one due date, money
 * paid out left out; a due with nothing left is not listed.
 */
export async function readDues(s, q, { allocation, master }) {
  const range = monthRange(q.month);
  if (!range) throw new DomainError("Select the month and year to fetch the dues for.");
  const link = linkFilter(s, q);
  if (!link) return [];
  const filter = [`ZdueDate ge ${range.first}`, `ZdueDate le ${range.last}`, ...link].join(" and ");
  const [rows, types] = await Promise.all([
    readAll(allocation, ALLOCATION_SET, `$filter=${encodeURIComponent(filter)}`, "dues"),
    readFlowTypes(master),
  ]);
  const byDue = new Map();
  for (const r of linked(rows, q)) {
    const flow = flowFromSap(r, types);
    if (types.get(flow.flowType)?.category === PAID_OUT_CATEGORY) continue;
    const id = [text(r.Zbukrs), unpadded(r.Zcustomer), unpadded(r.ZdisburseRfha), flow.dueDate].join("|");
    if (!byDue.has(id)) byDue.set(id, { id, companyCode: text(r.Zbukrs), customer: unpadded(r.Zcustomer), deal: unpadded(r.ZdisburseRfha), dueDate: flow.dueDate, flows: [] });
    byDue.get(id).flows.push(flow);
  }
  return [...byDue.values()]
    .map((d) => {
      const { drawdown, proposal: p } = dealSanction(s, d.deal);
      const total = d.flows.reduce((a, f) => a + paise(f.amount), 0),
        left = d.flows.reduce((a, f) => a + paise(f.remaining), 0);
      d.flows.sort((a, b) => Number(a.sequence) - Number(b.sequence) || a.flowType.localeCompare(b.flowType));
      return {
        ...d,
        customerName: s.customers.find((c) => unpadded(c.sapCustomer) === d.customer)?.name || p?.partnerDesc || "",
        sanctionNo: p?.sanctionNo || "",
        sanctionName: p?.sanctionName || "",
        drawdownId: drawdown?.id || "",
        totalAmount: rupees(total),
        remaining: rupees(left),
        status: left === 0 ? "Fully allocated" : left < total ? "Partially allocated" : "Open",
      };
    })
    .filter((d) => paise(d.remaining) > 0)
    .sort((a, b) => a.dueDate.localeCompare(b.dueDate) || a.customer.localeCompare(b.customer) || a.deal.localeCompare(b.deal));
}

/*
 * When nothing falls due in the month: the next months in which something does for the
 * same filters (a flow that is not money paid out, with something left), so the checker
 * can pick one. SAP's first 500 rows after the month, in date order.
 */
export async function readNextDueMonths(s, q, { allocation, master }, count = 6) {
  const range = monthRange(q.month);
  const link = range && linkFilter(s, q);
  if (!link) return [];
  const filter = [`ZdueDate gt ${range.last}`, ...link].join(" and ");
  const [res, types] = await Promise.all([
    sapRequest(allocation, "GET", ALLOCATION_SET, `$filter=${encodeURIComponent(filter)}&$orderby=ZdueDate&$top=500`),
    readFlowTypes(master),
  ]);
  if (res.status !== 200) return [];
  const months = new Set();
  for (const r of linked(res.body?.value || [], q)) {
    if (types.get(text(r.Zflow))?.category === PAID_OUT_CATEGORY || flowRemaining(r) === 0) continue;
    months.add((text(r.ZdueDate) || text(r.ZpayDate)).slice(0, 7));
    if (months.size >= count) break;
  }
  return [...months].sort();
}

/* Allocations at SAP right now, by flow and by receipt: a double click, or a second
   checker on the same flow or receipt, is refused at once rather than writing twice. */
const busy = new Set();

/* Today and now in UTC, as SAP's stamps are kept. */
const utcStamp = (at = new Date()) => ({ date: at.toISOString().slice(0, 10), time: at.toISOString().slice(11, 19) });

/*
 * The checker's allocation of part or all of an approved receipt against one flow (the
 * flowAllocate command's SAP half): the flow and the receipt are read again from SAP, so
 * the latest balances are the ones checked; the amount must be above zero, have at most
 * two decimals and not exceed what remains of either. Then the flow is PATCHed (ZaAmt this
 * allocation, ZbAmt what remains, ZaFull when nothing does, the receipt) and the receipt's
 * own remainder after it. A refusal by SAP writes nothing more; a receipt SAP would not
 * update after the flow was is reported as such, with both numbers.
 */
export async function allocateFlow(s, u, b, { allocation, receipt: receiptService }) {
  // The role and the receipt's state first, on a throwaway copy (checker only).
  command(structuredClone(s), u, "flowAllocate", b);
  const amount = amountInPaise(b.amount);
  const key = parseFlowKey(b.flow);
  const r = s.receipts.find((x) => x.id === b.receiptId);
  if (!r) throw new DomainError("Select the receipt to allocate.");
  if (r.status !== "Approved") throw new DomainError(`Receipt ${r.srNo} is not approved for allocation.`);
  // The receipt must be linked to the flow: company code, customer, its disbursement and sanction.
  const unlinked = receiptLinkProblem(r, { companyCode: key.Zbukrs, customer: key.Zcustomer, deal: key.ZdisburseRfha, sanctionNo: dealSanction(s, key.ZdisburseRfha).sanctionNo });
  if (unlinked) throw new DomainError(unlinked);
  const claims = [`flow:${flowId(key)}`, `receipt:${r.id}`];
  if (claims.some((c) => busy.has(c))) throw new DomainError("This flow or receipt is already being allocated in SAP. Wait for it to finish.", 409);
  claims.forEach((c) => busy.add(c));
  try {
    // The latest flow, as SAP holds it now.
    const read = await sapRequest(allocation, "GET", ALLOCATION_SET, `$filter=${encodeURIComponent(flowFilter(key))}`);
    if (read.status === 502) throw new DomainError(`SAP could not be reached, so nothing was allocated. ${odataErrorMessage(read.body)}`, 503);
    if (read.status !== 200) throw new DomainError(`SAP did not return the flow: ${odataErrorMessage(read.body, `HTTP ${read.status}.`)}`, 502);
    const flow = (read.body?.value || []).find((x) => unpadded(x.Zcustomer) === unpadded(key.Zcustomer));
    if (!flow) throw new DomainError("SAP no longer holds this flow. Refresh the dues.", 404);
    const flowLeft = flowRemaining(flow);
    if (flowLeft === 0) throw new DomainError("This flow is already fully allocated.");
    // The latest receipt, as SAP holds it now.
    const rpath = receiptPath(r.sapKey);
    const rread = await sapRequest(receiptService, "GET", rpath);
    if (rread.status !== 200) throw new DomainError(`SAP did not return receipt ${r.srNo}: ${odataErrorMessage(rread.body, `HTTP ${rread.status}.`)}`, rread.status === 502 ? 503 : 502);
    if (text(rread.body.Zstatus) !== "02") throw new DomainError(`Receipt ${r.srNo} is not approved in SAP.`);
    const receiptLeft = receiptRemaining(rread.body);
    if (amount > flowLeft) throw new DomainError(`The amount is more than what remains of this flow: at most ${rupees(flowLeft).toFixed(2)}.`);
    if (amount > receiptLeft) throw new DomainError(`The amount is more than what remains of receipt ${r.srNo}: at most ${rupees(receiptLeft).toFixed(2)}.`);

    const flowAfter = flowLeft - amount,
      receiptAfter = receiptLeft - amount,
      stamp = utcStamp(),
      currency = text(allocation.defaults?.Currency) || "INR";
    const flowBody = {
      ZaAmt: rupees(amount),
      ZbAmt: rupees(flowAfter),
      ZaFull: flowAfter === 0,
      Zcurr: currency,
      ZrecNo: r.srNo,
      ZrecDate: r.date,
      ZallocDate: stamp.date,
      ChangedBy: String(u.username).slice(0, 12),
      ChangedDate: stamp.date,
      ChangedTime: stamp.time,
    };
    const res = await sapRequest(allocation, "PATCH", flowPath(key), "", flowBody, { "if-match": flow["@odata.etag"] || "*" });
    if (res.status === 502)
      throw new DomainError(`SAP could not be reached, so the allocation was not confirmed. ${odataErrorMessage(res.body)} Refresh the dues to see whether SAP applied it before allocating again.`, 503);
    if (res.status === 412) throw new DomainError("The flow changed in SAP meanwhile. Refresh the dues and allocate again.", 409);
    if (res.status < 200 || res.status > 299) throw new DomainError(`SAP did not save the allocation: ${odataErrorMessage(res.body, `HTTP ${res.status}.`)}`, 502);

    const rbody = { ZbAmt: rupees(receiptAfter).toFixed(2), ZaFull: receiptAfter === 0 };
    const rres = await sapRequest(receiptService, "PATCH", rpath, "", rbody, { "if-match": rread.body["@odata.etag"] || "*" });
    if (rres.status < 200 || rres.status > 299)
      throw new DomainError(
        `SAP saved the allocation of ${rupees(amount).toFixed(2)} on flow ${key.Zflow} of disbursement ${unpadded(key.ZdisburseRfha)}, but did not update receipt ${r.srNo}'s remaining amount (${rupees(receiptAfter).toFixed(2)}): ${odataErrorMessage(rres.body, `HTTP ${rres.status}.`)} Correct the receipt in SAP (${LAS_RECEIPT_SET} ZbAmt) before allocating it again.`,
        502,
      );
    return {
      receiptId: r.id,
      srNo: r.srNo,
      flow: flowId(key),
      amount: rupees(amount),
      flowRemaining: rupees(flowAfter),
      receiptRemaining: rupees(receiptAfter),
      fullyAllocated: flowAfter === 0,
    };
  } finally {
    claims.forEach((c) => busy.delete(c));
  }
}
