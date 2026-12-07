/*
 * DPD / Ageing Report (Reports & audit): each disbursement's days past due and asset
 * classification as of a key date, with its overdue principal and interest (human,
 * 2026-10-15). The business logic is the SAP prototype's, program ZFS_LMSDEMO_R009 (FORM
 * build_final), run on what LAS can read: the dues of ZFS_LAS_WEB_T008, LAS's counterpart of
 * the prototype's schedule ZFS_LMSDEMO_T007.
 *
 *   disbursement   a drawdown's TRM deal: T008 ZdisburseRfha, the Disbursement No. (the
 *                  prototype's ZDISB_NO), what LAS calls this loan everywhere (disbursementNo)
 *   dues           its principal and interest flows only: the flow categories of
 *                  config/dpd-policy.json (the prototype names flows 1120 and 1200). The
 *                  disbursement itself and any fee are neither, and count for nothing.
 *   listed         once its first due is on or before the key date (as the prototype:
 *                  IF lv_first_due > iv_ref_date. CONTINUE.)
 *   unpaid         what remains of a due as of the key date: Zamt − ZaAmt, nothing once
 *                  ZaFull (as allocation.mjs reads it), but the whole Zamt when the due's
 *                  receipt is dated after the key date (ZrecDate > key date: the prototype's
 *                  "paid, but after the key date" case). T008 keeps one receipt date per due,
 *                  so a due paid in parts counts as paid on its last receipt's date.
 *   overdue        due strictly before the key date and unpaid then: a due on the key date
 *                  itself is not yet overdue (the prototype's zdue_date < iv_ref_date, and
 *                  its DPD of interval − 1, which is 0 on the due date)
 *   DPD            key date − the oldest overdue due's date; 0 when nothing is overdue
 *   classification the band of config/dpd-policy.json (the prototype's ZFS_LMSDEMO_T010,
 *                  DAYS_FROM ≤ DPD ≤ DAYS_TO, the last match winning); none if no band covers it
 *   principal      overdue principal (the prototype's ZPRINCIPAL), and, beside it, the
 *                  outstanding principal: every principal due unpaid as of the key date
 *   interest       overdue interest (the prototype's ZINTEREST)
 *   currency       the disbursement's Zcurr, INR when SAP leaves it blank (as it does
 *                  today); the report lists every currency it holds, and totals are only
 *                  meaningful when that is one
 *
 * Where LAS departs from the prototype, deliberately (each a defect there):
 *   - Every principal flow counts, by category. The prototype selects flows 1120 and 1200
 *     only, so a principal repayment due on another flow (DS4 has 1108) was never overdue.
 *   - DPD runs from the oldest due unpaid as of the key date. The prototype looks only at the
 *     latest due on or before the key date and, when that one was paid in time, reports 0 even
 *     with older dues unpaid.
 *   - Amounts are what remains unpaid (Zamt − ZaAmt), not the whole scheduled Zamt of a due
 *     not yet fully paid, which overstated a part-paid due.
 *   - The receipt-date rule applies to the amounts as it does to DPD: the prototype took the
 *     amounts from today's ZA_FULL, so a due paid after the key date showed DPD but no amount.
 *
 * Customer No. selects one customer and Disbursement No. one disbursement, together when
 * both are given (the prototype's EQ selections on KONTRH and ZDISB_NO). Each is matched as
 * SAP matches such a number: the same characters, or, when both are digits, the same after
 * SAP's leading zeros (0700000121 is 700000121). They are identifiers, never amounts or ranges.
 *
 * Each row also lists its overdue dues: every principal and interest due dated strictly before
 * the key date, with its due date, pay date and flow type (the key SAP's allocation history
 * ZFS_LAS_WEB_T013 names a due by), its TRM flow (the instalment), its kind, its scheduled Zamt
 * and what T008 records as paid on it now (ZaAmt, or all of it once ZaFull). From them and the
 * receipts' allocation history, each row's DPD amounts (penal charges) as Book1.xlsx works them
 * out (dpd-charges.mjs, human 2026-11-04): due by due (`instalments`), the key date's month
 * (`penalMonth`) and every day since each due (`penalToDate`), at the sanction's penal rate
 * (`rateOf`). Nothing above is worked out from them: DPD, the amounts and the classification
 * are as they were.
 *
 * Pure: the controller reads SAP and passes the rows in. Money in paise inside, rupees out.
 * It writes nothing; a final run (Test Run off) is refused by the controller (FINAL_RUN).
 */
import { DomainError } from "./errors.mjs";
import { disbursementCharges } from "./dpd-charges.mjs";

const text = (v) => String(v ?? "").trim();
const un = (v) => text(v).replace(/^0+(?=\d)/, "");
const paise = (v) => Math.round(Number(v || 0) * 100);
const rupees = (p) => p / 100;
const ISO_DATE = /^\d{4}-\d{2}-\d{2}$/;
/* A date as SAP sends it, or "" for none (blank, null, 0000-00-00). */
const isoOf = (v) => {
  const s = text(v).slice(0, 10);
  return ISO_DATE.test(s) && s !== "0000-00-00" ? s : "";
};
const DAY = 86400000;
// SAP's lengths: a customer number (KUNNR / BU_PARTNER) is 10 characters, a TRM deal (RFHA) 13.
const CUSTOMER_NO = /^[A-Za-z0-9]{1,10}$/;
const DISBURSEMENT_NO = /^[A-Za-z0-9]{1,13}$/;

/*
 * Why a final run cannot be made from LAS. The prototype's final run (FORM save_results)
 * writes the result: ZFS_LMSDEMO_T012 and T013 per disbursement, and the asset class onto
 * VTBFHA-ZASSET_CLASS, then commits. LAS reaches SAP only through OData services, and none
 * exposes those tables, so a final run would save nothing while saying it had.
 */
export const FINAL_RUN =
  "A final run saves the asset classification in SAP (ZFS_LMSDEMO_T012, T013 and VTBFHA), and LAS has no SAP service that can write them yet. Generate the report as a Test Run.";

/* Whether SAP's number is the one asked for (see the header); nothing asked matches all. */
export function sameId(sap, asked) {
  const a = text(sap).toUpperCase(),
    b = text(asked).toUpperCase();
  if (!b) return true;
  return a === b || (/^\d+$/.test(a) && /^\d+$/.test(b) && un(a) === un(b));
}

/* The request, checked: key date required (the prototype's "Key Date is mandatory");
   Customer No. and Disbursement No. optional, each one SAP number (letters and digits, at
   most 10 and 13) kept as typed. Returns the cleaned query or throws one DomainError naming
   every problem. */
export function dpdQuery(q = {}) {
  const problems = [];
  const keyDate = text(q.keyDate);
  if (!ISO_DATE.test(keyDate) || Number.isNaN(Date.parse(keyDate))) problems.push("Key Date is mandatory.");
  const customer = text(q.customer),
    disbursement = text(q.disbursement);
  if (customer && !CUSTOMER_NO.test(customer)) problems.push("Customer No. must be letters and digits only, at most 10.");
  if (disbursement && !DISBURSEMENT_NO.test(disbursement)) problems.push("Disbursement No. must be letters and digits only, at most 13.");
  if (problems.length) throw new DomainError(problems.join(" "));
  return { keyDate, customer, disbursement, testRun: q.testRun === true || q.testRun === "true" };
}

/* The band a DPD falls in: the last whose daysFrom ≤ DPD ≤ daysTo (no daysTo: no upper
   limit), as the prototype's LOOP AT lt_asset leaves it; "" when no band covers it. */
export function classify(dpd, bands) {
  let label = "";
  for (const b of bands) if (dpd >= Number(b.daysFrom ?? 0) && (b.daysTo === undefined || b.daysTo === null || dpd <= Number(b.daysTo))) label = b.label;
  return label;
}

/*
 * The report. `flows` are T008 rows (SAP's shape); `categoryOf(flowType)` gives a flow
 * type's category (ZFS_SD_TRMMASTER); `nameOf(customerNo)` and `sanctionOf(deal)` name the
 * customer and the sanction; `receipts` are the workspace's (with their allocation history) and
 * `rateOf(row)` a row's penal rate (% p.a.), for its DPD amounts. Returns { keyDate, rows,
 * analysis } with amounts in rupees (the DPD amounts exact, for the screen to round); the
 * analysis is built from the rows themselves, so it always reconciles with them.
 */
export function buildDpdReport({ flows, query, policy, categoryOf, nameOf = () => "", sanctionOf = () => "", receipts = [], rateOf = () => null }) {
  const { keyDate } = query;
  const key = Date.parse(keyDate);
  const set = (list) => new Set((list || []).map(String));
  const principalCats = set(policy.principalCategories),
    interestCats = set(policy.interestCategories);
  // One entry per disbursement, with its dues only.
  const disbursements = new Map();
  for (const f of flows) {
    const deal = un(f.ZdisburseRfha);
    const category = categoryOf(text(f.Zflow));
    const kind = principalCats.has(category) ? "principal" : interestCats.has(category) ? "interest" : "";
    if (!deal || !kind) continue;
    if (!disbursements.has(deal))
      disbursements.set(deal, {
        deal,
        sapDeal: text(f.ZdisburseRfha),
        companyCode: text(f.Zbukrs),
        sapCustomer: text(f.Zcustomer),
        customer: un(f.Zcustomer),
        sanction: un(f.ZsanctionNo),
        currency: "",
        dues: [],
      });
    const d = disbursements.get(deal);
    d.currency ||= text(f.Zcurr).toUpperCase();
    d.dues.push({
      kind,
      due: isoOf(f.ZdueDate) || isoOf(f.ZpayDate),
      unpaid: unpaidAsOf(f, keyDate),
      payDate: isoOf(f.ZpayDate),
      flowType: text(f.Zflow),
      instalment: un(f.ZtransFlow),
      amount: Math.max(0, paise(f.Zamt)),
      paid: f.ZaFull === true ? Math.max(0, paise(f.Zamt)) : Math.max(0, paise(f.ZaAmt)),
    });
  }

  const rows = [];
  for (const d of disbursements.values()) {
    if (!sameId(d.sapCustomer, query.customer) || !sameId(d.sapDeal, query.disbursement)) continue;
    const dated = d.dues.filter((x) => x.due);
    // Listed once its first due has come.
    const first = dated.reduce((m, x) => (!m || x.due < m ? x.due : m), "");
    if (!first || first > keyDate) continue;
    let principal = 0,
      overduePrincipal = 0,
      interest = 0,
      oldest = "";
    for (const x of dated) {
      if (x.unpaid <= 0) continue;
      const overdue = x.due < keyDate;
      if (x.kind === "principal") principal += x.unpaid;
      if (x.kind === "principal" && overdue) overduePrincipal += x.unpaid;
      if (x.kind === "interest" && overdue) interest += x.unpaid;
      if (overdue && (!oldest || x.due < oldest)) oldest = x.due;
    }
    const dpd = oldest ? Math.max(0, Math.round((key - Date.parse(oldest)) / DAY)) : 0;
    const overdueDues = dated
      .filter((x) => x.due < keyDate)
      .sort((x, y) => (x.due < y.due ? -1 : x.due > y.due ? 1 : x.flowType.localeCompare(y.flowType)))
      .map((x) => ({ dueDate: x.due, payDate: x.payDate, flowType: x.flowType, kind: x.kind, instalment: x.instalment, amount: rupees(x.amount), paid: rupees(x.paid) }));
    const sanctionNo = d.sanction || sanctionOf(d.deal) || "";
    const rate = rateOf({ companyCode: d.companyCode, disbursementNo: d.deal, sanctionNo });
    const charges = disbursementCharges({ dues: overdueDues, receipts, companyCode: d.companyCode, disbursementNo: d.deal, keyDate, rate });
    rows.push({
      companyCode: d.companyCode,
      customerNo: d.customer,
      customerName: nameOf(d.customer) || "",
      disbursementNo: d.deal,
      sanctionNo,
      oldestDueDate: oldest,
      dpd,
      classification: classify(dpd, policy.bands),
      currency: d.currency || "INR",
      principal: rupees(principal),
      overduePrincipal: rupees(overduePrincipal),
      interest: rupees(interest),
      // Read-only detail (see the header): the overdue dues, oldest first.
      dues: overdueDues,
      // The DPD amounts (dpd-charges.mjs): null when they cannot be worked out (`penalReason`).
      penalRate: charges.instalments[0]?.rate ?? null,
      penalMonth: charges.monthAmount,
      penalToDate: charges.toDateAmount,
      penalAvailable: charges.available,
      penalReason: charges.reason,
      penalIncomplete: charges.incomplete,
      penalInstalments: charges.instalments.map((i) => ({ payDate: i.payDate, flowType: i.flowType, amount: i.toDateAmount })),
      instalments: charges.instalments,
    });
  }
  rows.sort(
    (x, y) =>
      Number(x.customerNo) - Number(y.customerNo) ||
      x.customerNo.localeCompare(y.customerNo) ||
      Number(x.disbursementNo) - Number(y.disbursementNo) ||
      x.disbursementNo.localeCompare(y.disbursementNo),
  );

  // The analysis, from the rows: one line per band in the policy's order (and one for any
  // DPD no band covers, so the lines add up to the total), then the total.
  const sum = (list, k) => rupees(list.reduce((s, r) => s + paise(r[k]), 0));
  const line = (classification, range, mine) => ({
    classification,
    range,
    accounts: mine.length,
    principal: sum(mine, "principal"),
    overduePrincipal: sum(mine, "overduePrincipal"),
    interest: sum(mine, "interest"),
  });
  const byClass = policy.bands.map((b) =>
    line(
      b.label,
      rangeOf(b),
      rows.filter((r) => r.classification === b.label),
    ),
  );
  const unclassified = rows.filter((r) => !r.classification);
  if (unclassified.length) byClass.push(line("", "not covered by any band", unclassified));
  const total = {
    accounts: rows.length,
    principal: sum(rows, "principal"),
    overduePrincipal: sum(rows, "overduePrincipal"),
    interest: sum(rows, "interest"),
    overdueAmount: rupees(rows.reduce((s, r) => s + paise(r.overduePrincipal) + paise(r.interest), 0)),
    overdueAccounts: rows.filter((r) => r.dpd > 0).length,
    maxDpd: rows.reduce((m, r) => Math.max(m, r.dpd), 0),
    // The DPD amounts of the rows that have them (exact); null when no row has; how many lack one.
    penalMonth: rows.some((r) => r.penalAvailable) ? rows.filter((r) => r.penalAvailable).reduce((s, r) => s + r.penalMonth, 0) : null,
    penalToDate: rows.some((r) => r.penalAvailable) ? rows.filter((r) => r.penalAvailable).reduce((s, r) => s + r.penalToDate, 0) : null,
    penalMissing: rows.filter((r) => !r.penalAvailable).length,
  };
  const currencies = [...new Set(rows.map((r) => r.currency))].sort();
  return { keyDate, testRun: query.testRun, currencies, rows, analysis: { byClass, total } };
}

/* What of a due (paise) was unpaid on the key date: see "unpaid" in the header. */
function unpaidAsOf(f, keyDate) {
  const received = isoOf(f.ZrecDate);
  if (received && received > keyDate) return Math.max(0, paise(f.Zamt));
  return f.ZaFull === true ? 0 : Math.max(0, paise(f.Zamt) - paise(f.ZaAmt));
}

/* A band's DPD range in words: "0", "1–30", "Above 90". */
function rangeOf(b) {
  const from = Number(b.daysFrom ?? 0);
  if (b.daysTo === undefined || b.daysTo === null) return from > 0 ? `Above ${from - 1}` : "Any";
  return from === Number(b.daysTo) ? String(from) : `${from}–${b.daysTo}`;
}
