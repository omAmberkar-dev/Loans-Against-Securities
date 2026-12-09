/*
 * The checker's Invoice Report (Invoicing page), after the SAP prototype the human gave on
 * 2026-10-15: the screen "Invoice HTML" and its ABAP ZFS_LMSDEMO_R019 (GENERATE_INVOICE_REPORT,
 * GET_POSTED_ROWS, EXECUTE_POST_INVOICES / POST_ONE_ROW). What the prototype reads and does,
 * and where LAS takes it from (every read from SAP, per request; LAS keeps nothing):
 *
 *   eligible disbursements  ZFS_LMSDEMO_T005 booked + approved drawdowns → LasDrawdown rows
 *                    that hold their TRM deal (TransactionNo), with the sanction, customer
 *                    and terms LAS already reads (workspace/sap-workspace.mjs)
 *   the deal's flows        TPM13 (RTPM_TRL_SHOW_FLOWS) and VTBFHAPO at the latest activity
 *                    (MAX RFHAZU) → TreasuryFlow of ZFS_SD_TRMFLOWPOST, at the deal's latest
 *                    FinancialInstrumentActivity, by due date (FinTransFlowPaymentDueDate)
 *   posted or not           VTBFHAPO-SBEWEBE = '2' → FinTransFlowPostingStatus "2" (DS4,
 *                    2026-10-15: 0, 1, 2, 3 and 4 occur; only 2 is posted, as the prototype)
 *   Dues / Fees             Dues are 1110, 1140, 1120 and 1200; Fees every other flow; money
 *                    paid out (1100, 1106: flow category 10) is neither. GST (1915 IGST, 1916
 *                    CGST, 1917 SGST; lasAllocation.defaults.GstFlowTypes) is shown on its
 *                    fee, the one of the same deal and due date
 *   interest rate, method   FTR_IRATE_STRUC_GET, SZBMETH → the drawdown's own InterestRate and
 *                    InterestCalculationMethod in LasDrawdown, on the interest flow (1200)
 *   posted invoices         ZFS_LMSDEMO_T018 → not in SAP's services. The Invoiced tab is the
 *                    flows SAP shows posted, each with the FI document TBB1 made for it:
 *                    JournalEntry (ZFS_SD_FIACCDOC) with DocumentReferenceID = the deal,
 *                    PostingDate = the flow's due date and a line of the flow's amount (as
 *                    the T1 documents of deal 9990/23000068 are, checked 2026-10-15)
 *   TBB1                    RFTBBB00 per RFHA and flow type, as a background job → PostFlows
 *                    per deal and due date. PostFlows takes no flow type: SAP posts the
 *                    deal's flows due up to the date, so the request lists the deal's other
 *                    unposted flows it may post too, for the checker to see before posting
 *   invoice number          NUMBER_GET_NEXT on the prototype's range (FY:yy-yy/n) and its
 *                    T018 row → no SAP number range or register is exposed, so LAS shows no
 *                    invoice number and makes none up (as receipts and allocations)
 *
 * Read quirk (DS4, 2026-10-15): TreasuryFlow answers HTTP 500 for a posted flow when
 * FinTransFlowPostingDate is selected ("invalid value '01.01.20'"), so it is never selected.
 */
import { DomainError } from "../../services/index.mjs";
import { ALLOCATION_SET, dealSanction, gstTypesOf, PAID_OUT_CATEGORY, readFlowTypes } from "./allocation.mjs";
import { buildDpdReport } from "../../services/dpd-report.mjs";
import { readFileSync } from "node:fs";
import { FLOW_SET, postFlows } from "./flow-posting.mjs";
import { JOURNAL_ENTRY_SET } from "./accounting-document.mjs";
import { readAll, readDrawdownProductTypes } from "./security-class.mjs";
import { odataErrorMessage, sapRequest } from "./client.mjs";
import { buildFeePayload } from "./fees.mjs";
import { completeInvoices, invoiceKeyOf, readInvoiceRegister, registerInvoices } from "./invoice-register.mjs";

const text = (v) => String(v ?? "").trim();
const unpadded = (n) => text(n).replace(/^0+(?=\d)/, "");
const quote = (v) => String(v ?? "").replace(/'/g, "''");
const ISO_DATE = /^\d{4}-\d{2}-\d{2}$/;
const cents = (v) => Math.round(Math.abs(Number(v) || 0) * 100);

/* The prototype's Dues flows (c_dues_flow): repayment, annuity, final repayment, interest. */
/* + 1130, Installment's instalment repayment (condition 1130, human 2026-11-09). */
export const DUES_FLOWS = ["1130", "1140", "1120", "1200"];
export const INTEREST_FLOW = "1200";
export const RECIEPT_FLOWS = ["1110", "1108"];
/* FinTransFlowPostingStatus of a posted flow (VTBFHAPO-SBEWEBE '2'). */
export const POSTED_STATUS = "2";
/* Every TreasuryFlow field the report uses, FinTransFlowPostingDate left out (see above). */
export const FLOW_SELECT = [
  "CompanyCode",
  "FinancialTransaction",
  "FinancialInstrumentActivity",
  "FinTransFlowCreationDate",
  "FinTransFlowCreationTime",
  "FinTransFlowNumber",
  "FinancialInstrumentProductType",
  "FinTransFlowCategory",
  "FinTransFlowType",
  "FinTransFlowPaytAmt",
  "FinTransFlowPaytAmtCrcy",
  "FinTransFlowPaymentDueDate",
  "FinTransFlowPostingStatus",
  "FinTransFlowPostingBlkgReason",
].join(",");
/* Deals per TreasuryFlow / JournalEntry request: keeps the $filter well under URL limits. */
const CHUNK = 15;
const chunks = (list) => Array.from({ length: Math.ceil(list.length / CHUNK) }, (_, i) => list.slice(i * CHUNK, i * CHUNK + CHUNK));

/* The selection, checked before SAP is read: Company Code and both due dates (the screen's
   required fields). Throws one DomainError naming every problem. */
export function invoiceQuery({ companyCode, dueFrom, dueTo } = {}) {
  const q = { companyCode: text(companyCode), dueFrom: text(dueFrom), dueTo: text(dueTo) };
  const problems = [];
  if (!q.companyCode) problems.push("Select the company code.");
  if (!ISO_DATE.test(q.dueFrom) || !ISO_DATE.test(q.dueTo)) problems.push("Enter the due date range (from and to, YYYY-MM-DD).");
  else if (q.dueFrom > q.dueTo) problems.push('The due date "from" is later than the "to" date.');
  if (problems.length) throw new DomainError(problems.join(" "));
  return q;
}

/*
 * LAS's TRM deals in a company code: each approved drawdown that holds its deal, with the
 * sanction, customer and terms it was made with. Keyed by the deal without leading zeros.
 */
export function lasDeals(s, companyCode) {
  const deals = new Map();
  for (const r of s.requests || []) {
    const deal = unpadded(r.sapInstrument?.number);
    if (r.type !== "Drawdown" || !deal || text(r.sapInstrument?.companyCode || "") !== companyCode) continue;
    const p = (s.proposals || []).find((x) => x.id === r.proposalId);
    const customer = unpadded(p?.partner);
    deals.set(deal, {
      deal,
      drawdownNo: text(r.sapSrNo),
      sanctionNo: unpadded(p?.sanctionNo),
      customer,
      customerName: (s.customers || []).find((c) => unpadded(c.sapCustomer) === customer)?.name || text(p?.partnerDesc),
      rate: r.terms?.rate ?? null,
      calcMethod: text(r.terms?.interestCalc),
      // The sanction's Penal interest (% p.a.): the penal charges of its dues are worked out at it.
      penalRate: p?.penalCharges ?? null,
    });
  }
  return deals;
}

/* The flows of some deals as SAP holds them now (every page, every activity). */
export async function readDealsFlows(service, companyCode, deals) {
  const rows = [];
  for (const part of chunks(deals)) {
    const filter = `CompanyCode eq '${quote(companyCode)}' and (${part.map((d) => `FinancialTransaction eq '${quote(d)}'`).join(" or ")})`;
    rows.push(...(await readAll(service, FLOW_SET, `$filter=${encodeURIComponent(filter)}&$select=${FLOW_SELECT}`, "deals' flows")));
  }
  return rows;
}

/* Only each deal's latest activity, as the prototype keeps MAX(RFHAZU). */
export function latestActivity(rows) {
  const latest = new Map();
  for (const r of rows) {
    const d = unpadded(r.FinancialTransaction),
      a = Number(r.FinancialInstrumentActivity) || 0;
    if (!latest.has(d) || a > latest.get(d)) latest.set(d, a);
  }
  return rows.filter((r) => (Number(r.FinancialInstrumentActivity) || 0) === latest.get(unpadded(r.FinancialTransaction)));
}

/* One flow's identity: the TreasuryFlow key, as one string. */
export const treasuryFlowId = (r) =>
  [r.CompanyCode, unpadded(r.FinancialTransaction), r.FinancialInstrumentActivity, r.FinTransFlowCreationDate, r.FinTransFlowCreationTime, r.FinTransFlowNumber].map(text).join("|");

const isPosted = (r) => text(r.FinTransFlowPostingStatus) === POSTED_STATUS;
const blockOf = (r) => {
  const b = text(r.FinTransFlowPostingBlkgReason);
  return b && b !== "0" ? b : "";
};

/*
 * TreasuryFlow rows (latest activity) → the report's rows: one per due or fee of a LAS deal,
 * money paid out left out, GST on its fee. With a range, only flows due in it.
 * `deals` from lasDeals, `types` from readFlowTypes, `gst` lasAllocation's GstFlowTypes,
 * `products` code → name.
 */
export function invoiceRows(flows, { deals, types, gst = {}, products = new Map(), dueFrom = "", dueTo = "" }) {
  const gstKind = new Map(Object.entries(gst).map(([kind, flow]) => [text(flow), kind]));
  const inRange = (d) => (!dueFrom || d >= dueFrom) && (!dueTo || d <= dueTo);
  const rows = [],
    gstFlows = [];
  for (const f of flows) {
    const deal = deals.get(unpadded(f.FinancialTransaction));
    const flowType = text(f.FinTransFlowType),
      dueDate = text(f.FinTransFlowPaymentDueDate);
    const type = types.get(flowType);
    if (!deal || type?.category === PAID_OUT_CATEGORY || text(f.FinTransFlowCategory) === PAID_OUT_CATEGORY || !inRange(dueDate)) continue;
    const base = {
      id: treasuryFlowId(f),
      companyCode: text(f.CompanyCode),
      disbursementNo: deal.deal,
      flowType,
      flowName: type?.name || "",
      dueDate,
      amount: cents(f.FinTransFlowPaytAmt) / 100,
      currency: text(f.FinTransFlowPaytAmtCrcy) || "INR",
      postingStatus: text(f.FinTransFlowPostingStatus),
      invoiced: isPosted(f),
      blocked: blockOf(f),
    };
    if (gstKind.has(flowType)) {
      gstFlows.push({ ...base, kind: gstKind.get(flowType) });
      continue;
    }
    const due = DUES_FLOWS.includes(flowType);
    const product = text(f.FinancialInstrumentProductType);
    rows.push({
      ...base,
      sanctionNo: deal.sanctionNo,
      drawdownNo: deal.drawdownNo,
      customer: deal.customer,
      customerName: deal.customerName,
      productType: product,
      productName: products.get(product) || "",
      kind: due ? "Due" : "Fee",
      penal: null,
      interestRate: flowType === INTEREST_FLOW && deal.rate !== null && deal.rate !== undefined ? Number(deal.rate) : null,
      calcMethod: flowType === INTEREST_FLOW ? deal.calcMethod : "",
      cgst: 0,
      sgst: 0,
      igst: 0,
      gstFlows: [],
      documents: [],
    });
  }
  // GST on its fee: the same deal and due date, posted or not alike (the prototype's
  // "same disbursement, same exact due date"). GST with no such fee stays a row of its own.
  for (const g of gstFlows) {
    const fee = rows.find((r) => r.kind === "Fee" && r.disbursementNo === g.disbursementNo && r.dueDate === g.dueDate && r.invoiced === g.invoiced);
    if (fee) {
      fee[g.kind] = Math.round((fee[g.kind] + g.amount) * 100) / 100;
      fee.gstFlows.push({ id: g.id, flowType: g.flowType, flowName: g.flowName, amount: g.amount, kind: g.kind });
      if (g.blocked && !fee.blocked) fee.blocked = g.blocked;
      continue;
    }
    const deal = deals.get(g.disbursementNo);
    const { kind, ...rest } = g;
    rows.push({
      ...rest,
      sanctionNo: deal.sanctionNo,
      drawdownNo: deal.drawdownNo,
      customer: deal.customer,
      customerName: deal.customerName,
      productType: "",
      productName: "",
      kind: "Fee",
      penal: null,
      interestRate: null,
      calcMethod: "",
      cgst: 0,
      sgst: 0,
      igst: 0,
      gstFlows: [],
      documents: [],
    });
  }
  return rows.sort(
    (a, b) =>
      a.dueDate.localeCompare(b.dueDate) ||
      Number(a.customer) - Number(b.customer) ||
      Number(a.disbursementNo) - Number(b.disbursementNo) ||
      a.flowType.localeCompare(b.flowType) ||
      a.id.localeCompare(b.id),
  );
}

/*
 * The FI documents TBB1 made for the posted rows: JournalEntry of the company code, posted
 * in the range, whose DocumentReferenceID is one of the deals. A row takes the documents
 * of its deal posted on its due date with a line of its amount (or of its amount with its
 * GST), not reversed. Returns the rows' documents by row id.
 */
export async function readInvoiceDocuments(service, { companyCode, dueFrom, dueTo }, rows) {
  const posted = rows.filter((r) => r.invoiced);
  const deals = [...new Set(posted.map((r) => r.disbursementNo))];
  const docs = [];
  for (const part of chunks(deals)) {
    const filter =
      `CompanyCode eq '${quote(companyCode)}' and PostingDate ge ${dueFrom} and PostingDate le ${dueTo} and ` + `(${part.map((d) => `DocumentReferenceID eq '${quote(d)}'`).join(" or ")})`;
    const query =
      `$filter=${encodeURIComponent(filter)}&$select=CompanyCode,FiscalYear,AccountingDocument,AccountingDocumentType,PostingDate,DocumentReferenceID,IsReversed` +
      `&$expand=${encodeURIComponent("_Item($select=AccountingDocumentItem,AmountInTransactionCurrency)")}`;
    docs.push(...(await readAll(service, JOURNAL_ENTRY_SET, query, "FI documents")));
  }
  const byRow = new Map();
  for (const r of posted) {
    const amounts = new Set([cents(r.amount), cents(r.amount + r.cgst + r.sgst + r.igst)]);
    const found = docs.filter(
      (d) =>
        unpadded(d.DocumentReferenceID) === r.disbursementNo &&
        text(d.PostingDate) === r.dueDate &&
        d.IsReversed !== true &&
        (d._Item || []).some((i) => amounts.has(cents(i.AmountInTransactionCurrency))),
    );
    byRow.set(
      r.id,
      found.map((d) => ({ accountingDocument: text(d.AccountingDocument), fiscalYear: text(d.FiscalYear), type: text(d.AccountingDocumentType), postingDate: text(d.PostingDate) })),
    );
  }
  return byRow;
}

/* SAP's product type names (ZFS_SD_TRMMASTER); a failed read only loses the names. */
async function productNames(master) {
  try {
    return new Map((await readDrawdownProductTypes(master)).map((p) => [p.code, p.name]));
  } catch {
    return new Map();
  }
}

/*
 * GET /api/sap/invoice-report: every due and fee of LAS's deals in the company code falling
 * due in the range, each To Be Invoiced or Invoiced as SAP's posting status says, the
 * Invoiced ones with their FI documents. A failed document read does not fail the report:
 * the rows come back with documentsError saying so.
 */
export async function readInvoiceReport(s, selection, { flows: flowService, master, allocation, fi, register }) {
  const q = invoiceQuery(selection);
  const deals = lasDeals(s, q.companyCode);
  if (!deals.size) return { ...q, rows: [], deals: 0, documentsError: "" };
  const [raw, types, products] = await Promise.all([readDealsFlows(flowService, q.companyCode, [...deals.keys()]), readFlowTypes(master), productNames(master)]);
  const rows = invoiceRows(latestActivity(raw), { deals, types, gst: gstTypesOf(allocation), products, dueFrom: q.dueFrom, dueTo: q.dueTo });
  // The invoice's penal is always to a month end (the end of the report's last month), so it matches the DPD report run on that day. The DPD report itself stays date-wise.
  const penal = await addPenal(rows, { s, types, allocation, companyCode: q.companyCode, keyDate: monthEndOf(q.dueTo) });
  let documentsError = "";
  if (rows.some((r) => r.invoiced))
    try {
      const docs = await readInvoiceDocuments(fi, q, rows);
      for (const r of rows) r.documents = docs.get(r.id) || [];
    } catch (e) {
      if (!(e instanceof DomainError)) throw e;
      documentsError = e.message;
    }
  // Each row's invoice number from the register (ZFS_LAS_WEB_T010), when it is configured. A
  // failed read does not fail the report: the rows come back without numbers, registerError says so.
  let registerError = "";
  if (register)
    try {
      const held = await readInvoiceRegister(register, q);
      for (const r of rows) {
        const row = held.get(invoiceKeyOf(r));
        if (row) Object.assign(r, { invoiceNo: text(row.InvoiceNo), invoiceDate: text(row.InvoiceDate), invoiceStatus: text(row.PostStatus) });
      }
    } catch (e) {
      if (!(e instanceof DomainError)) throw e;
      registerError = e.message;
    }
  return { ...q, rows, deals: deals.size, penal, documentsError, ...(register && { registerError }) };
}

const policyFile = () => process.env.DPD_POLICY_CONFIG || new URL("../../../config/dpd-policy.json", import.meta.url);
/* Today in IST (the day the penal charges are worked out to). */
const istToday = (now = Date.now()) => new Date(now + 5.5 * 3600000).toISOString().slice(0, 10);
/* The last day of the month of an ISO date. */
export const monthEndOf = (iso) => {
  const [y, m] = String(iso).split("-").map(Number);
  return new Date(Date.UTC(y, m, 0)).toISOString().slice(0, 10);
};
/* The day before an ISO date: a penal period reads "from" (where the count starts) "to" (its end), never a same-day range. */
const dayBefore = (iso) => {
  const [y, m, d] = String(iso || "").split("-").map(Number);
  return y ? new Date(Date.UTC(y, m - 1, d - 1)).toISOString().slice(0, 10) : "";
};
/* The lines' amounts to paise so that they add up to the deal's total as the DPD report rounds it (largest remainder). */
const spreadPaise = (lines, total) => {
  const floors = lines.map((l) => Math.floor(l.amount * 100 + 1e-9));
  let left = Math.round(total * 100) - floors.reduce((a, f) => a + f, 0);
  const order = lines.map((l, i) => [l.amount * 100 - floors[i], i]).sort((a, b) => b[0] - a[0]);
  for (const [, i] of order) {
    if (left <= 0) break;
    floors[i] += 1;
    left -= 1;
  }
  return lines.map((l, i) => ({ ...l, amount: floors[i] / 100 }));
};
const noZeros = (n) => String(n ?? "").trim().replace(/^0+(?=\d)/, "");
/* A due is matched to its penal instalments by pay date and flow type (SAP's allocation history key). */
const dueKeyOf = (payDate, flowType) => `${String(payDate ?? "")}|${String(flowType ?? "").trim()}`;
const rupees2 = (v) => Math.round(v * 100) / 100;
/* The sanction's penal rate, as the DPD report reads it (report.controller.mjs). */
const penalRateOf = (s, companyCode, disbursementNo, sanctionNo) => {
  const p =
    dealSanction(s, disbursementNo).proposal ||
    s.proposals.find((x) => x.sanctionNo && noZeros(x.sanctionNo) === noZeros(sanctionNo) && (!companyCode || !x.companyCode || x.companyCode === companyCode));
  return p?.penalCharges ?? null;
};

/*
 * The penal charges (Loan: Penal Charges, flow 1430) are the DPD report's own calculation (buildDpdReport, dpd-report.mjs): the same dues,
 * receipts, rate and day, so the invoice and the DPD report agree. Each Due row gets `penal` (rupees, up to the report's day), split over the
 * due's instalments. A deal the report cannot work out has no penal and says why in `deals`. Calculated, never posted. A failure is reported
 * in `error` and never fails the report.
 */
export async function addPenal(rows, { s, types, allocation, companyCode, now, readDues, keyDate: asOf } = {}) {
  const keyDate = /^\d{4}-\d{2}-\d{2}$/.test(String(asOf || "")) ? asOf : istToday(now);
  const empty = { asOf: keyDate, flowType: "1430", flowName: "Loan: Penal Charges", total: 0, deals: {}, error: "" };
  const dealList = [...new Set(rows.map((r) => noZeros(r.disbursementNo)))];
  if (!dealList.length) return empty;
  try {
    const flows = await (readDues || (() => readAll(allocation, ALLOCATION_SET, "", "dues")))();
    const policy = JSON.parse(readFileSync(policyFile(), "utf8"));
    const report = buildDpdReport({
      flows,
      query: { keyDate, customer: "", disbursement: "", testRun: true },
      policy,
      categoryOf: (flowType) => types.get(flowType)?.category || "",
      receipts: s.receipts || [],
      sanctionOf: (deal) => dealSanction(s, deal).sanctionNo,
      nameOf: (customer) => s.customers.find((x) => noZeros(x.sapCustomer) === customer)?.name || "",
      rateOf: ({ companyCode: cc, disbursementNo, sanctionNo }) => penalRateOf(s, cc, disbursementNo, sanctionNo),
    });
    const byDeal = new Map(report.rows.map((x) => [noZeros(x.disbursementNo), x]));
    let total = 0;
    const info = {};
    for (const d of dealList) {
      const x = byDeal.get(d);
      if (!x) {
        info[d] = { available: false, reason: "The DPD report has no dues for this deal.", incomplete: false, total: null };
        continue;
      }
      // The month-wise lines the cash flows show: each due's periods, from where the count starts to the month end.
      const lines = x.penalAvailable
        ? spreadPaise(
            x.instalments
              .flatMap((i) => (i.periods || []).map((pd) => ({ dueDate: i.dueDate, dueFlowType: i.flowType, from: dayBefore(pd.from), to: pd.to, days: pd.days, base: pd.outstanding, amount: pd.amount })))
              .sort((a, b) => String(a.to).localeCompare(String(b.to)) || String(a.from).localeCompare(String(b.from))),
            x.penalToDate,
          ).filter((l) => l.amount > 0)
        : [];
      info[d] = { available: !!x.penalAvailable, reason: x.penalReason || "", incomplete: !!x.penalIncomplete, total: x.penalAvailable ? rupees2(x.penalToDate) : null, lines };
      if (x.penalAvailable) total += x.penalToDate;
    }
    // A deal's penal is its whole amount in the DPD report, whatever month its overdue dues fall in, so it is carried once, on the deal's
    // earliest row in the report (the rows of a deal are shown together by drawdown, the penal line after them).
    const first = new Map();
    for (const r of rows) {
      const d = noZeros(r.disbursementNo);
      const cur = first.get(d);
      if (!cur || String(r.dueDate || "") < String(cur.dueDate || "")) first.set(d, r);
    }
    for (const [d, r] of first) {
      const x = byDeal.get(d);
      if (x?.penalAvailable && x.penalToDate > 0) {
        r.penal = rupees2(x.penalToDate);
        r.penalLines = info[d]?.lines || [];
        // The DPD report's own breakdown of it (due by due, period by period), for the popup on the penal line.
        r.penalBreakdown = {
          disbursementNo: x.disbursementNo,
          customerNo: x.customerNo,
          customerName: x.customerName,
          sanctionNo: x.sanctionNo,
          currency: x.currency,
          penalRate: x.penalRate,
          penalToDate: x.penalToDate,
          penalReason: x.penalReason || "",
          penalIncomplete: !!x.penalIncomplete,
          instalments: x.instalments,
          keyDate,
        };
      }
    }
    return { ...empty, total: rupees2(total), deals: info };
  } catch (e) {
    return { ...empty, error: `The penal charges could not be worked out: ${e.message}` };
  }
}

/* The penal flows (1430) SAP already holds for a deal, by payment date: what is posted is SAP's own record, never LAS's. */
async function postedPenalByDate(flowService, companyCode, deal) {
  const rows = latestActivity(await readDealsFlows(flowService, companyCode, [unpadded(deal)])).filter((r) => text(r.FinTransFlowType) === "1430");
  const byDate = new Map();
  for (const r of rows) byDate.set(text(r.FinTransFlowPaymentDueDate), rupees2((byDate.get(text(r.FinTransFlowPaymentDueDate)) || 0) + Math.abs(Number(r.FinTransFlowPaytAmt) || 0)));
  return byDate;
}

/* The calculated lines less what SAP holds already on their payment date (month end): what is still to be posted. */
const unpostedLines = (lines, posted) => {
  const left = new Map(posted);
  return (lines || [])
    .map((l) => {
      const have = left.get(l.to) || 0;
      const take = Math.min(have, l.amount);
      left.set(l.to, rupees2(have - take));
      return { ...l, amount: rupees2(l.amount - take) };
    })
    .filter((l) => l.amount > 0.004);
};

/* GET /api/sap/penal-charges: one deal's penal charges as of today, for its Other Flows. `lines` are those not yet posted to SAP (flow 1430, AdditionalFlow). */
export async function readDealPenal(s, { companyCode, deal, keyDate }, { master, allocation, flows: flowService }) {
  const types = await readFlowTypes(master);
  const key = noZeros(deal);
  // Always to a month end (this month's), as the invoice.
  const penal = await addPenal([{ kind: "Due", disbursementNo: key }], { s, types, allocation, companyCode, keyDate: monthEndOf(/^\d{4}-\d{2}-\d{2}$/.test(String(keyDate || "")) ? keyDate : istToday()) });
  const info = penal.deals[key] || { available: false, reason: "Deal not found." };
  let lines = info.lines;
  let posted = 0;
  if (lines?.length && flowService) {
    const byDate = await postedPenalByDate(flowService, companyCode, deal);
    posted = rupees2([...byDate.values()].reduce((a, v) => a + v, 0));
    lines = unpostedLines(lines, byDate);
  }
  return { asOf: penal.asOf, flowType: penal.flowType, flowName: penal.flowName, error: penal.error, ...info, ...(info.lines && { lines, postedToSap: posted }) };
}

/*
 * POST /api/sap/penal-posting: the deal's penal charges not yet in SAP, posted as one AdditionalFlow (flow 1430, like a fee: ZFS_SD_TRMDEALITEM)
 * per month's line, dated at the month end. What SAP holds already is read first and never posted again (SAP is the record). A test run (the
 * default) posts nothing and answers what would go. One POST at a time, never retried (SAP numbers each flow): a refusal stops there and says
 * how many went.
 */
export async function postDealPenal(s, body = {}, services) {
  const companyCode = text(body.companyCode),
    deal = unpadded(body.deal);
  if (!companyCode || !/^\d{1,13}$/.test(deal)) throw new DomainError("Give the company code and the deal (Disbursement No).", 400);
  const key = `${companyCode}/${deal}`;
  if (busy.has(key)) throw new DomainError("A penal posting for this deal is already running.", 409);
  busy.add(key);
  try {
    return await postPenalLines(s, body, services);
  } finally {
    busy.delete(key);
  }
}

/* The posting itself, for a caller that already holds the deal's busy mark (the invoice posting does). `limit` leaves out lines dated after it. */
async function postPenalLines(s, body, services, limit = "") {
  const companyCode = text(body.companyCode),
    deal = unpadded(body.deal);
  {
    const penal = await readDealPenal(s, { companyCode, deal, keyDate: body.keyDate }, services);
    if (penal.error) throw new DomainError(penal.error, 502);
    if (!penal.available) throw new DomainError(penal.reason || "The penal charges could not be worked out for this deal.", 422);
    const lines = (penal.lines || []).filter((l) => !limit || l.to <= limit);
    const testRun = body.testRun !== false;
    const result = { companyCode, deal, testRun, asOf: penal.asOf, alreadyInSap: penal.postedToSap || 0, toPost: lines, posted: [] };
    if (testRun || !lines.length) return result;
    for (const l of lines) {
      const res = await sapRequest(services.dealItem, "POST", "AdditionalFlow", "", buildFeePayload(companyCode, deal, { flowType: "1430", date: l.to, amount: l.amount }));
      if (res.status !== 201 && res.status !== 200) {
        const said = res.status === 502 ? `SAP could not be reached, so it was not confirmed. ${odataErrorMessage(res.body)} Check deal ${deal}'s other flows before posting again.` : odataErrorMessage(res.body, `HTTP ${res.status}.`);
        throw Object.assign(new DomainError(`Penal posting failed (${result.posted.length} of ${lines.length} done) on ${l.to} for ${l.amount} INR, deal ${deal}. ${said}`, res.status === 502 ? 503 : 502), { posted: result.posted });
      }
      result.posted.push({ date: l.to, amount: l.amount });
    }
    return result;
  }
}

/* Postings at SAP right now, by company code and deal: a second click is refused. */
const busy = new Set();

/*
 * POST /api/sap/invoice-posting: Post to Finance for one deal, the prototype's POST_ONE_ROW.
 * Body { companyCode, deal, dueDate, flowIds, testRun }: the flows the checker picked
 * (rows and their GST, by treasuryFlowId) and the date TBB1 posts up to (the latest of
 * theirs). A test run unless testRun is false.
 *
 * As the prototype, the deal's flows are read live first: a flow no longer in SAP, already
 * posted, or due after the date is refused before anything is sent. Then PostFlows runs for
 * the deal and the date. Its answer is returned with the flows picked and the deal's other
 * unposted flows due up to the date (`alsoDue`), which TBB1 may post with them, money paid
 * out included.
 */
export async function postInvoiceFlows(s, body = {}, { flows: flowService, master, allocation, register, dealItem }) {
  const companyCode = text(body.companyCode),
    deal = unpadded(body.deal),
    dueDate = text(body.dueDate);
  const ids = Array.isArray(body.flowIds) ? [...new Set(body.flowIds.map(text).filter(Boolean))] : [];
  const problems = [];
  if (!companyCode) problems.push("Select the company code.");
  if (!/^\d{1,13}$/.test(deal)) problems.push("Name the deal (Disbursement No).");
  if (!ISO_DATE.test(dueDate)) problems.push("Give the due date to post up to (YYYY-MM-DD).");
  if (!ids.length) problems.push("Pick the flows to post.");
  if (body.testRun !== undefined && typeof body.testRun !== "boolean") problems.push("Test run must be true or false.");
  if (problems.length) throw new DomainError(problems.join(" "));
  const testRun = body.testRun !== false;
  const deals = lasDeals(s, companyCode);
  if (!deals.has(deal)) throw new DomainError(`Deal ${deal} is not a LAS disbursement in company code ${companyCode}.`, 404);

  const key = `${companyCode}/${deal}`;
  if (!testRun && busy.has(key)) throw new DomainError(`Deal ${deal} is already being posted in SAP. Wait for it to finish.`, 409);
  if (!testRun) busy.add(key);
  try {
    // A real posting first writes the deal's penal charges (flow 1430, month by month up to the posting date's month end, those dated by the
    // posting date) as AdditionalFlows, so they are unposted flows due by the date: TBB1 then posts them with the dues, and they are invoiced.
    // SAP's own 1430 rows are read first and never posted twice. A refusal stops here, before any due is posted.
    let penalPosted = [];
    if (!testRun && dealItem) {
      const done = await postPenalLines(s, { companyCode, deal, testRun: false, keyDate: dueDate }, { flows: flowService, master, allocation, dealItem }, dueDate);
      penalPosted = done.posted;
    }
    const [raw, types] = await Promise.all([readDealsFlows(flowService, companyCode, [deal]), readFlowTypes(master)]);
    const live = latestActivity(raw);
    const byId = new Map(live.map((f) => [treasuryFlowId(f), f]));
    const refused = [];
    for (const id of ids) {
      const f = byId.get(id);
      const what = f ? `${text(f.FinTransFlowType)} due ${text(f.FinTransFlowPaymentDueDate)}` : "";
      if (!f) refused.push("A picked flow is no longer in SAP at the deal's latest activity (the deal changed); read the report again.");
      else if (isPosted(f)) refused.push(`Flow ${what} is already posted in SAP.`);
      else if (text(f.FinTransFlowPaymentDueDate) > dueDate) refused.push(`Flow ${what} falls due after ${dueDate}.`);
    }
    if (refused.length) throw Object.assign(new DomainError(`Deal ${deal}: ${[...new Set(refused)].join(" ")}`, 409), { changed: true });

    const name = (f) => types.get(text(f.FinTransFlowType))?.name || "";
    const flowOf = (f) => ({
      id: treasuryFlowId(f),
      flowType: text(f.FinTransFlowType),
      flowName: name(f),
      dueDate: text(f.FinTransFlowPaymentDueDate),
      amount: cents(f.FinTransFlowPaytAmt) / 100,
      paidOut: text(f.FinTransFlowCategory) === PAID_OUT_CATEGORY || types.get(text(f.FinTransFlowType))?.category === PAID_OUT_CATEGORY,
      blocked: blockOf(f),
      productType: text(f.FinancialInstrumentProductType),
      currency: text(f.FinTransFlowPaytAmtCrcy) || "INR",
    });
    const picked = ids.map((id) => flowOf(byId.get(id)));
    const alsoDue = live
      .filter((f) => !ids.includes(treasuryFlowId(f)) && !isPosted(f) && text(f.FinTransFlowPaymentDueDate) <= dueDate)
      .map(flowOf)
      .sort((a, b) => a.dueDate.localeCompare(b.dueDate) || a.flowType.localeCompare(b.flowType));
    // A real posting: every flow TBB1 will post (picked, and the deal's other unposted flows due
    // by the date; money paid out is no invoice) gets its invoice row and SAP's number first
    // (invoice-register.mjs). No number, no posting.
    const numbering = !testRun && register;
    const toInvoice = numbering ? [...picked, ...alsoDue].filter((f) => !f.paidOut) : [];
    const invoices = numbering ? await registerInvoices(register, companyCode, deals.get(deal), toInvoice) : [];
    const result = await postFlows(flowService, { companyCode, deal, dueDate, testRun });
    // Then the flows SAP now shows posted are marked so (SAP completes their rows). The posting
    // stands whatever happens here; what could not be marked is told.
    let invoiceRegister;
    if (numbering && invoices.length) {
      const errors = [];
      let postedFlows = [];
      try {
        const after = latestActivity(await readDealsFlows(flowService, companyCode, [deal]));
        // The deal's activity can move on with the posting: a flow is matched by type and due date.
        const posted = new Set(after.filter(isPosted).map((f) => `${text(f.FinTransFlowType)}|${text(f.FinTransFlowPaymentDueDate)}`));
        postedFlows = toInvoice.filter((f) => posted.has(`${f.flowType}|${f.dueDate}`));
      } catch (e) {
        errors.push(`the deal's flows could not be read again to see what SAP posted (${e.message})`);
      }
      const done = postedFlows.length ? await completeInvoices(register, companyCode, deals.get(deal), postedFlows) : { completed: 0, errors: [] };
      invoiceRegister = { numbered: invoices.length, completed: done.completed, notPosted: toInvoice.length - postedFlows.length, errors: [...errors, ...done.errors] };
      if (invoiceRegister.errors.length) console.error(`SAP_LAS_INVOICE_COMPLETE_FAILED deal=${companyCode}/${deal}: ${invoiceRegister.errors.join("; ")}`);
    }
    // The deal's penal charges to the month end of the posting date, month by month: calculated, not posted, shown on the bill.
    let penal = null;
    try {
      const calc = await addPenal([{ kind: "Due", disbursementNo: deal }], { s, types, allocation, companyCode, keyDate: monthEndOf(dueDate) });
      const info = calc.deals[deal];
      if (info?.available && info.lines?.length) penal = { asOf: calc.asOf, total: info.total, lines: info.lines };
    } catch (e) {
      console.error(`SAP_LAS_PENAL_FOR_BILL_FAILED deal=${companyCode}/${deal}: ${e.message}`);
    }
    const numberOf = new Map(invoices.map((i) => [i.flowId, i.invoiceNo]));
    const withNo = (f) => (numberOf.has(f.id) ? { ...f, invoiceNo: numberOf.get(f.id) } : f);
    return {
      companyCode,
      deal,
      dueDate,
      testRun,
      picked: picked.map(withNo),
      alsoDue: alsoDue.map(withNo),
      documents: result.documents,
      ...(invoiceRegister && { invoiceRegister }),
      ...(penal && { penal }),
      penalPosted,
    };
  } finally {
    if (!testRun) busy.delete(key);
  }
}

/*
 * An approved prepayment billed at once (human, 2026-11-12: "once the prepayment is done the
 * invoice must get auto send to the user as the billing is done"): its flows on the deal, still
 * unposted, are posted to Finance as the Invoicing screen's Approve Finance would post them
 * (postInvoiceFlows: SAP's invoice numbers first, then PostFlows up to the prepayment's latest
 * date, which also posts the deal's other unposted flows due by then). `flows` is what the
 * approval made: [{ flowType, date }]. Resolves with the posting, or null when SAP shows none of
 * them unposted (posted already, or not there).
 */
export async function postPrepaymentInvoice(s, { companyCode, deal, flows = [] }, services) {
  const wanted = new Set(flows.map((f) => `${text(f.flowType)}|${text(f.date)}`));
  if (!wanted.size) return null;
  const live = latestActivity(await readDealsFlows(services.flows, text(companyCode), [unpadded(deal)]));
  const ids = live
    .filter((r) => !isPosted(r) && wanted.has(`${text(r.FinTransFlowType)}|${text(r.FinTransFlowPaymentDueDate)}`))
    .map(treasuryFlowId);
  if (!ids.length) return null;
  const dueDate = flows.map((f) => text(f.date)).sort().at(-1);
  return postInvoiceFlows(s, { companyCode: text(companyCode), deal: unpadded(deal), dueDate, flowIds: ids, testRun: false }, services);
}
