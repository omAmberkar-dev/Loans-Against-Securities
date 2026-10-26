/*
 * Dues and their allocation: SAP custom table ZFS_LAS_WEB_T008 through the OData V4
 * service ZAPI_FS_LAS_WEB_T008_O4 (entity set AllocationItem; service "lasAllocation" in
 * config/sap-services.json). Contract from its $metadata and data, read 2026-10-14:
 *
 *   key       Zbukrs (company code), Zcustomer (the business partner, although SAP labels
 *             it "Financial Transaction"), Zranl (always blank), ZdisburseRfha (the
 *             drawdown's TRM deal: the Disbursement No.), ZpayDate (the flow's date), Zsno
 *             (0), ZcDate / ZcTime (when SAP generated the schedule), ZtransFlow (the flow's
 *             sequence), Zflow (its flow type), ZsanctionNo (the Sanction No., TB_RFHA;
 *             added as a key 2026-10-14, blank on the rows SAP made before). All Immutable;
 *             nothing is numbered by SAP.
 *   amounts   Zamt (the flow's scheduled amount), ZaAmt, ZbAmt (Decimal, with Zcurr)
 *   flags     ZaFull ("Fully Allocated Flag", Boolean: SAP's X)
 *   receipt   ZrecNo (8 digits: the Receipt No., LasWebReceipt SrNo), ZrecDate, ZallocDate
 *   unused    ZallNo, ZdocNum, Zuonr, ZsaleRfha, ZlotID, ZupdateType
 *   ETag      LocalLastChangedAt, null on every row SAP generated (the ETag is then the same
 *             placeholder on every row, so it cannot tell two writes apart)
 *
 * SAP writes one row per flow of a TRM deal when the deal is created: the disbursement
 * (1106, money paid out, never a due), each interest due (1200), the final repayment
 * (1120) and any fee.
 *
 * Field semantics, as the SAP prototype ZFS_LMSDEMO_R007 has them (human, 2026-10-14):
 * ZaAmt is everything allocated to the flow so far; what remains is Zamt − ZaAmt (ZbAmt is
 * written, never trusted); ZaFull is set (X) once nothing remains. The receipt's own
 * remainder is LasWebReceipt ZbAmt / ZaFull (receipt.mjs).
 *
 * Allocation is the prototype's waterfall (services/allocation-waterfall.mjs): the checker
 * picks receipts and a key date; for each run (a sanction, or a customer), SAP's latest
 * dues and receipts are read and the waterfall worked out again; then each due is posted
 * as one unit, as the prototype's execute_allocation_posting does: the due is updated only
 * if its ZaAmt is still what was read, then each receipt that pays it only if its
 * remainder is still what was read. OData cannot roll back, so when a receipt is refused
 * after the due was updated, the due's own updates are reversed and the due reported.
 *
 * Not in DS4, so not done: the prototype's allocation register (ZFS_LMSDEMO_T009) and its
 * Allocation ID number range; its FI posting (commented out in the prototype too); its
 * refund flag after a sanction ends (the codes, c_refund-pending, were not given).
 *
 * Open with SAP (2026-10-14): AllocationItem cannot be read or changed by its key
 * ("Resource not found for entity ZC_FS_LAS_WEB_T008"): ZCUSTOMER is typed TB_RFHA (13,
 * ALPHA) but holds the 10-character BP, so no key literal or eq filter on it matches.
 * Until SAP fixes it, every posting fails with SAP's own error and nothing is written.
 * Zcurr is blank on every row though SAP requires it with an amount; LAS sends INR.
 */
import { DomainError, command } from "../../services/index.mjs";
import { DEFAULT_PRIORITY, paise, runWaterfall } from "../../services/allocation-waterfall.mjs";
import { odataErrorMessage, sapRequest } from "./client.mjs";
import { readReceiptRows, receiptFromSap, receiptPath, receiptRemaining } from "./receipt.mjs";
import { readAll } from "./security-class.mjs";

export const ALLOCATION_SET = "AllocationItem";
const text = (v) => String(v ?? "").trim();
const unpadded = (n) => text(n).replace(/^0+(?=\d)/, "");
const quote = (v) => String(v ?? "").replace(/'/g, "''");
const rupees = (p) => p / 100;
const ISO_DATE = /^\d{4}-\d{2}-\d{2}$/;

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
  ZsanctionNo: text(r.ZsanctionNo),
});
const KEY_FIELDS = Object.keys(flowKeyOf({}));
/* One string per flow, for the screen and the waterfall. */
export const flowId = (k) => KEY_FIELDS.map((f) => text(k[f])).join("|");
/* Edm.Date and Edm.TimeOfDay are key literals without quotes. */
export const flowPath = (k) =>
  `${ALLOCATION_SET}(Zbukrs='${quote(k.Zbukrs)}',Zcustomer='${quote(k.Zcustomer)}',Zranl='${quote(k.Zranl)}',` +
  `ZdisburseRfha='${quote(k.ZdisburseRfha)}',ZpayDate=${k.ZpayDate},Zsno='${quote(k.Zsno)}',ZcDate=${k.ZcDate},` +
  `ZcTime=${k.ZcTime},ZtransFlow='${quote(k.ZtransFlow)}',Zflow='${quote(k.Zflow)}',ZsanctionNo='${quote(k.ZsanctionNo)}')`;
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
    `ZsanctionNo eq '${quote(k.ZsanctionNo)}'`,
  ].join(" and ");

/* Allocated so far and what remains of a flow, in paise (the semantics above). */
export const flowAllocated = (r) => paise(r.ZaAmt);
export function flowRemaining(r) {
  if (r.ZaFull === true) return 0;
  return Math.max(0, paise(r.Zamt) - paise(r.ZaAmt));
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

/* The waterfall's configuration (lasAllocation.defaults): same-date priority by flow type
   (lower first; 1200 then 1120, human 2026-10-14) and the GST flow types. */
export const prioritiesOf = (service) => service?.defaults?.FlowPriority || {};
export const gstTypesOf = (service) => service?.defaults?.GstFlowTypes || {};

/* The sanction (and its application) a TRM deal draws, through LasDrawdown. */
export function dealSanction(s, deal) {
  const drawdown = s.requests.find((r) => r.type === "Drawdown" && unpadded(r.sapInstrument?.number) === unpadded(deal));
  const p = drawdown && s.proposals.find((x) => x.id === drawdown.proposalId);
  return { drawdown, proposal: p, sanctionNo: unpadded(p?.sanctionNo) };
}
/* A customer's sanctions in a company code (its approved applications). */
export const customerSanctions = (s, companyCode, customer) =>
  [
    ...new Set(
      s.proposals.filter((p) => p.companyCode === companyCode && p.sanctionNo && unpadded(p.partner) === unpadded(customer)).map((p) => unpadded(p.sanctionNo)),
    ),
  ];

/* One T008 row → a flow of the book: the row's own Sanction No., or through LasDrawdown
   while SAP leaves it blank. Amounts in rupees. */
function flowForBook(r, s, types, priorities) {
  const k = flowKeyOf(r);
  const { proposal: p, sanctionNo } = dealSanction(s, k.ZdisburseRfha);
  const sanction = unpadded(k.ZsanctionNo) || sanctionNo;
  return {
    id: flowId(k),
    key: k,
    companyCode: k.Zbukrs,
    sanctionNo: sanction,
    disbursementNo: unpadded(k.ZdisburseRfha),
    customer: unpadded(k.Zcustomer),
    customerName: s.customers.find((c) => unpadded(c.sapCustomer) === unpadded(k.Zcustomer))?.name || p?.partnerDesc || "",
    flowType: k.Zflow,
    flowName: types.get(k.Zflow)?.name || text(r.ZflowDesc),
    sequence: k.ZtransFlow,
    payDate: k.ZpayDate,
    dueDate: text(r.ZdueDate) || k.ZpayDate,
    amount: rupees(paise(r.Zamt)),
    allocated: rupees(flowAllocated(r)),
    remaining: rupees(flowRemaining(r)),
    priority: Number(priorities[k.Zflow]) || DEFAULT_PRIORITY,
  };
}

/*
 * GET /api/sap/allocation-book: the open dues of a company code up to the key date (every
 * page), money paid out left out, for the checker's screen and the waterfall. SAP filters
 * company code, date and fully allocated; the rest is worked out here.
 */
export async function readBook(s, { companyCode, keyDate }, { allocation, master }) {
  if (!text(companyCode)) throw new DomainError("Select the company code.");
  if (!ISO_DATE.test(text(keyDate))) throw new DomainError("Select the key date.");
  const filter = `Zbukrs eq '${quote(companyCode)}' and ZdueDate le ${keyDate} and ZaFull eq false`;
  const [rows, types] = await Promise.all([readAll(allocation, ALLOCATION_SET, `$filter=${encodeURIComponent(filter)}`, "dues"), readFlowTypes(master)]);
  const priorities = prioritiesOf(allocation);
  return rows
    .filter((r) => types.get(text(r.Zflow))?.category !== PAID_OUT_CATEGORY && flowRemaining(r) > 0)
    .map((r) => ({ ...flowForBook(r, s, types, priorities), row: r }));
}

/* The book and the receipts as the waterfall takes them (paise). Only approved receipts
   with something left, not cancelled or written off (the prototype's get_master_data). */
const waterfallFlow = (f) => ({ ...f, amount: paise(f.amount), allocated: paise(f.allocated) });
export const allocatable = (r) => r.status === "Approved" && !r.cancelled && !r.writtenOff && paise(r.remaining) > 0;
const waterfallReceipt = (r) => ({
  id: r.id,
  srNo: r.srNo,
  companyCode: r.companyCode,
  sanctionNo: unpadded(r.sanctionNo),
  disbursementNo: unpadded(r.disbursementNo),
  customer: unpadded(r.customerCode),
  date: r.date,
  remaining: paise(r.remaining),
});

/* Today and now in UTC, as SAP's stamps are kept. */
const utcStamp = (at = new Date()) => ({ date: at.toISOString().slice(0, 10), time: at.toISOString().slice(11, 19) });
const changedFor = (u) => {
  const stamp = utcStamp();
  return { ChangedBy: String(u.username).slice(0, 12), ChangedDate: stamp.date, ChangedTime: stamp.time };
};

/* Runs at SAP right now, by company code: a second run on the same company code (a double
   click, or another checker) is refused at once rather than posting the same money twice. */
const busy = new Set();

/*
 * Posts one due of a run: its row in T008, then each receipt that pays it. `book` is the
 * flow as read; `expected` the receipts' remainders as LAS last knew them (kept current).
 * Throws a DomainError naming the due; `changed` when SAP's data moved since it was read.
 */
async function postDue(row, flow, receiptsById, expected, u, { allocation, receipt: receiptService }) {
  const label = `Due ${row.dueDate} (${row.flowType}) of disbursement ${row.disbursementNo}`;
  const changed = () => Object.assign(new DomainError(`${label} was changed by another user. Please allocate again.`, 409), { changed: true });
  const sapFailed = (what, res) => new DomainError(`${label}: SAP did not ${what}: ${odataErrorMessage(res.body, `HTTP ${res.status}.`)}`, res.status === 502 ? 503 : 502);

  // The due as SAP holds it now: only if ZaAmt is still what was read.
  const read = await sapRequest(allocation, "GET", ALLOCATION_SET, `$filter=${encodeURIComponent(flowFilter(flow.key))}`);
  if (read.status !== 200) throw sapFailed("return the due", read);
  const now = (read.body?.value || []).find((x) => unpadded(x.Zcustomer) === unpadded(flow.key.Zcustomer));
  if (!now || now.ZaFull === true || flowAllocated(now) !== row.priorAllocated) throw changed();
  // Each receipt that pays it, as SAP holds it now: only if its remainder is what LAS expects.
  const receipts = [];
  for (const piece of row.pieces) {
    const r = receiptsById.get(piece.receiptId);
    const res = await sapRequest(receiptService, "GET", receiptPath(r.sapKey));
    if (res.status !== 200) throw sapFailed(`return receipt ${r.srNo}`, res);
    if (text(res.body.Zstatus) !== "02" || receiptRemaining(res.body) !== expected.get(r.id)) throw changed();
    receipts.push({ r, piece, before: res.body });
  }

  const currency = text(allocation.defaults?.Currency) || "INR";
  const last = receipts.at(-1).r;
  const after = row.priorAllocated + row.allocation;
  const flowBody = {
    ZaAmt: rupees(after),
    ZbAmt: rupees(row.dueAmount - after),
    ZaFull: row.dueAmount - after <= 0,
    Zcurr: currency,
    ZrecNo: last.srNo,
    ZrecDate: last.date,
    ZallocDate: utcStamp().date,
    ...changedFor(u),
  };
  const res = await sapRequest(allocation, "PATCH", flowPath(flow.key), "", flowBody, { "if-match": now["@odata.etag"] || "*" });
  if (res.status === 412) throw changed();
  if (res.status < 200 || res.status > 299) throw sapFailed("save the allocation", res);

  const done = [];
  for (const { r, piece, before } of receipts) {
    const left = expected.get(r.id) - piece.amount;
    // ZbAmt is Edm.Decimal (receipt.mjs): a JSON number.
    const rres = await sapRequest(receiptService, "PATCH", receiptPath(r.sapKey), "", { ZbAmt: rupees(left), ZaFull: left <= 0 }, { "if-match": before["@odata.etag"] || "*" });
    if (rres.status >= 200 && rres.status <= 299) {
      done.push({ r, before });
      continue;
    }
    // Reverse this due's own updates, so T008 and T007 never disagree.
    const undo = [
      ...done.map(({ r: x, before: b }) =>
        sapRequest(receiptService, "PATCH", receiptPath(x.sapKey), "", { ZbAmt: Number(Number(b.ZbAmt) || 0) || 0, ZaFull: b.ZaFull === true }, { "if-match": "*" }),
      ),
      sapRequest(
        allocation,
        "PATCH",
        flowPath(flow.key),
        "",
        { ZaAmt: Number(now.ZaAmt) || 0, ZbAmt: Number(now.ZbAmt) || 0, ZaFull: now.ZaFull === true, Zcurr: currency, ZrecNo: text(now.ZrecNo), ZrecDate: now.ZrecDate || null, ZallocDate: now.ZallocDate || null, ...changedFor(u) },
        { "if-match": "*" },
      ),
    ];
    const undone = (await Promise.all(undo)).every((x) => x.status >= 200 && x.status <= 299);
    throw new DomainError(
      `${label}: SAP did not update receipt ${r.srNo}: ${odataErrorMessage(rres.body, `HTTP ${rres.status}.`)} ` +
        (undone
          ? "The due's other updates were reversed, so nothing of it was posted."
          : `Reversing the due's other updates failed too: check T008 for this due and receipts ${receipts.map((x) => x.r.srNo).join(", ")} in SAP.`),
      502,
    );
  }
  for (const { r, piece } of receipts) expected.set(r.id, expected.get(r.id) - piece.amount);
}

/*
 * The checker's allocation (the allocationPost command's SAP half): runs, each a sanction
 * ({ sanctionNo, disbursementNo? }) or a customer ({ customer }), on one company code and
 * key date. Sanction runs first, then customer runs (the prototype's
 * bulk_allocation_posting). Each run is worked out again on SAP's latest dues and receipts
 * and posted due by due; a run with nothing to allocate is skipped. A due SAP's data moved
 * under is skipped and reported; SAP refusing a due stops its run (the rest would fail the
 * same way). Returns { companyCode, keyDate, results: [one per run that had something] }.
 */
export async function postAllocation(s, u, b, services) {
  // The role and the request's shape first, on a throwaway copy (checker only).
  command(structuredClone(s), u, "allocationPost", b);
  const companyCode = text(b.companyCode),
    keyDate = text(b.keyDate);
  const runs = b.groups.map((g) =>
    unpadded(g.sanctionNo)
      ? { companyCode, sanctionNo: unpadded(g.sanctionNo), disbursementNo: unpadded(g.disbursementNo) }
      : { companyCode, customer: unpadded(g.customer), sanctions: customerSanctions(s, companyCode, g.customer) },
  );
  const ordered = [...runs.filter((g) => g.sanctionNo), ...runs.filter((g) => !g.sanctionNo)];
  if (busy.has(companyCode)) throw new DomainError(`An allocation for company code ${companyCode} is already being posted in SAP. Wait for it to finish.`, 409);
  busy.add(companyCode);
  try {
    const gst = gstTypesOf(services.allocation);
    const results = [];
    for (const g of ordered) {
      // SAP's latest, for each run: earlier runs may have used the same receipts.
      const [book, receiptRows] = await Promise.all([readBook(s, { companyCode, keyDate }, services), readReceiptRows(services.receipt)]);
      const receipts = receiptRows.map((row) => receiptFromSap(row, s)).filter(allocatable);
      const [run] = runWaterfall({ groups: [g], keyDate, flows: book.map(waterfallFlow), receipts: receipts.map(waterfallReceipt), gst });
      if (!run.rows.length) continue;
      const flowById = new Map(book.map((f) => [f.id, f]));
      const receiptsById = new Map(receipts.map((r) => [r.id, r]));
      const expected = new Map(receipts.map((r) => [r.id, paise(r.remaining)]));
      const posted = [],
        failures = [];
      for (const [i, row] of run.rows.entries()) {
        try {
          await postDue(row, flowById.get(row.flowId), receiptsById, expected, u, services);
          posted.push(row);
        } catch (e) {
          if (!(e instanceof DomainError)) throw e;
          failures.push(e.message);
          if (!e.changed) {
            const rest = run.rows.length - i - 1;
            if (rest) failures.push(`The run's other ${rest} due${rest === 1 ? " was" : "s were"} not attempted.`);
            break;
          }
        }
      }
      const allocated = posted.reduce((a, r) => a + r.allocation, 0);
      results.push({
        key: run.key,
        companyCode,
        sanctionNo: g.sanctionNo || [...new Set(run.rows.map((r) => r.sanctionNo))].join(", "),
        disbursementNo: g.disbursementNo || [...new Set(posted.map((r) => r.disbursementNo).filter(Boolean))].join(", "),
        customer: g.customer || run.rows[0]?.customer || "",
        status: posted.length ? "S" : "E",
        message: failures.join(" "),
        received: rupees(run.received),
        allocated: rupees(allocated),
        unallocated: rupees(run.received - allocated),
        dues: run.rows.length,
        posted: posted.length,
        full: posted.filter((r) => r.balance <= 0).length,
        balance: rupees(posted.reduce((a, r) => a + r.balance, 0)),
      });
    }
    if (!results.length) throw new DomainError("There is nothing to allocate for the selected receipts as of the key date.");
    if (!results.some((r) => r.status === "S"))
      throw new DomainError(`Nothing was allocated. ${results.map((r) => `${r.sanctionNo ? `Sanction ${r.sanctionNo}` : `Customer ${r.customer}`}: ${r.message}`).join(" ")}`, 502);
    return { companyCode, keyDate, results };
  } finally {
    busy.delete(companyCode);
  }
}
