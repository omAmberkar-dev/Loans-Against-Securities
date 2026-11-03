/*
 * Penal charges on overdue dues (human, 2026-11-03): each overdue due bears a penal charge on
 * what is still outstanding of it, the balance falling on each payment's date and the charge
 * stopping once it is nil. ₹1,000 overdue, ₹200 paid on the 15th, ₹300 on the 20th, ₹500 on
 * the 30th: charged on 1,000 to the 15th, on 800 from the 15th to the 20th, on 500 from the
 * 20th to the 30th, and on nothing after.
 *
 *   charge     Σ outstanding × rate / 100 × days / 365, one term per period
 *   rate       the sanction's "Penal interest (%)", per annum, as SAP holds it
 *              (ZFS_LAS_WEB_T001 PenalInterest, the proposal's penalCharges). A separate
 *              penal charge, never added to the loan's rate. No rate (blank, 0, not a
 *              number) is no charge at all: unavailable, never a 0 that looks calculated
 *              (LAS writes PenalInterest 0 when none was given, so 0 means none).
 *   days       ACT/365: actual calendar days, b − a for a period from a to b, on plain ISO
 *              dates in UTC (no time zone can move a day), principal and interest alike
 *   periods    from the due date to each payment's date, then from the last payment to the
 *              key date while a balance remains. The DPD report's dates (dpd-report.mjs): a
 *              due is overdue only when due strictly before the key date, so a due paid on
 *              its due date bears nothing; a payment counts from its receipt date
 *   payments   one dated after the key date does not count; one before the due date
 *              reduces the balance from the due date; those of one date are one; more than
 *              the balance takes it to nil, never below. Rejected, returned (Reversed),
 *              pending or cancelled receipts never count (receipt.mjs's statuses: only
 *              Approved and Allocated receipts have paid anything). A payment is counted
 *              once by its id (receipt and allocation), and one with no valid date or a
 *              non-positive amount is skipped.
 *   money      paise inside, each period's charge rounded to the paisa, rupees out, so the
 *              periods add up exactly to the charge
 *
 * Pure: no React, no fetch. penalCharge() is the calculator for one due; rowPenal() applies
 * it to a DPD report row's dues with the payments SAP's allocation history (T013) holds.
 */
const ISO = /^\d{4}-\d{2}-\d{2}$/;
const DAY = 86400000;
export const DAYS_IN_YEAR = 365;
const unpadded = (v) =>
  String(v ?? "")
    .trim()
    .replace(/^0+(?=\d)/, "");

/* A real calendar date as ISO "YYYY-MM-DD" (a timestamp keeps its date), or "" for none. */
export function isoDay(v) {
  const s = typeof v === "string" ? v.trim().slice(0, 10) : "";
  if (!ISO.test(s) || s === "0000-00-00") return "";
  const [y, m, d] = s.split("-").map(Number);
  const t = new Date(Date.UTC(y, m - 1, d));
  return t.getUTCFullYear() === y && t.getUTCMonth() === m - 1 && t.getUTCDate() === d ? s : "";
}
const utc = (s) => Date.UTC(Number(s.slice(0, 4)), Number(s.slice(5, 7)) - 1, Number(s.slice(8, 10)));
/* Calendar days from a to b (ISO dates): b − a. */
export const daysBetween = (a, b) => Math.round((utc(b) - utc(a)) / DAY);

const numberOf = (v) => (typeof v === "number" ? v : typeof v === "string" && v.trim() !== "" ? Number(v) : NaN);
/* Rupees → whole paise, or NaN for what is not an amount. */
const paise = (v) => {
  const n = numberOf(v);
  return Number.isFinite(n) ? Math.round(n * 100) : NaN;
};
const rupees = (p) => p / 100;

/* The penal rate (% per annum) as a number, or null when there is none (see the header). */
export function penalRate(v) {
  const n = numberOf(v);
  return Number.isFinite(n) && n > 0 ? n : null;
}

/* Whether a payment counts: an Approved or Allocated receipt (LAS's names, or SAP's 02), or
   a plain payment with no status; never a Rejected, Reversed (returned), Pending or
   cancelled one. */
const COUNTED = new Set(["", "approved", "allocated", "02"]);
export const paymentCounts = (p) =>
  !!p && p.cancelled !== true && p.reversed !== true && COUNTED.has(String(p.status ?? "").trim().toLowerCase());

/*
 * One due's penal charge. `amount` the due's original amount and `dueDate` its date;
 * `payments` [{ date, amount, status, id }] what paid it; `keyDate` the report's date; `rate`
 * the penal rate in % per annum. Returns, in rupees:
 *   { penalCharge, outstanding, paid, periods: [{ from, to, days, outstanding, charge }],
 *     payments: [{ date, amount }], overdue, available, reason }
 * penalCharge is null (and each period's charge too) when it cannot be calculated: no rate,
 * no valid due or key date, no valid amount; `reason` says which.
 */
export function penalCharge({ amount, dueDate, payments = [], keyDate, rate } = {}) {
  const due = isoDay(dueDate),
    key = isoDay(keyDate),
    original = paise(amount),
    r = penalRate(rate);
  const none = (reason, outstanding = null) => ({
    penalCharge: null,
    outstanding,
    paid: null,
    periods: [],
    payments: [],
    overdue: false,
    available: false,
    reason,
  });
  if (!key) return none("The key date is not a valid date.");
  if (!Number.isFinite(original) || original < 0) return none("The due has no valid amount.");
  if (!due) return none("The due has no valid due date.", rupees(original));

  // What counted, combined per date: a payment before the due date counts from the due date.
  const seen = new Set(),
    byDate = new Map();
  for (const p of Array.isArray(payments) ? payments : []) {
    if (!paymentCounts(p)) continue;
    const id = p.id === undefined || p.id === null || p.id === "" ? "" : String(p.id);
    if (id && seen.has(id)) continue;
    const on = isoDay(p.date),
      a = paise(p.amount);
    if (!on || !(a > 0) || on > key) continue;
    if (id) seen.add(id);
    const at = on < due ? due : on;
    byDate.set(at, (byDate.get(at) || 0) + a);
  }
  const applied = [...byDate].sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));

  let balance = original,
    from = due,
    paid = 0;
  const periods = [];
  const overdue = due < key;
  const run = (to) => {
    const days = daysBetween(from, to);
    if (days > 0 && balance > 0) {
      const charge = r === null ? null : Math.round((balance * r * days) / (100 * DAYS_IN_YEAR));
      periods.push({ from, to, days, outstanding: balance, charge });
    }
  };
  for (const [on, amt] of applied) {
    if (overdue) run(on);
    if (on > from) from = on;
    const used = Math.min(balance, amt);
    paid += used;
    balance -= used;
  }
  if (overdue) run(key);
  const total = r === null ? null : periods.reduce((s, x) => s + x.charge, 0);
  return {
    penalCharge: total === null ? null : rupees(total),
    outstanding: rupees(balance),
    paid: rupees(paid),
    periods: periods.map((x) => ({ ...x, outstanding: rupees(x.outstanding), charge: x.charge === null ? null : rupees(x.charge) })),
    payments: applied.map(([date, a]) => ({ date, amount: rupees(a) })),
    overdue,
    available: r !== null,
    reason: r === null ? "The sanction has no penal interest rate in SAP." : "",
  };
}

/*
 * A DPD report row's penal charge: the sum over its overdue dues (row.dues, from
 * GET /api/reports/dpd), each paid by what SAP's allocation history says its receipts paid.
 *
 *   row       { companyCode, disbursementNo, dues: [{ dueDate, payDate, flowType, kind,
 *             amount, paid }] }; a due is the history's (disbursement, pay date, flow type),
 *             so dues SAP holds under one such key are taken as one
 *   receipts  the workspace's receipts: each { companyCode, srNo, date (its receipt date),
 *             status, cancelled, allocationHistory: [{ allocationNo, disbursementNo,
 *             payDate, flowType, amount }] }; a history of null is one SAP could not read
 *   rate      the sanction's penal rate (% per annum)
 *
 * Returns { penalCharge, available, reason, incomplete, dues: [{ dueDate, payDate, flowType,
 * kind, amount, recordedPaid, historyPaid, incomplete, ...penalCharge() }] }.
 * `incomplete` marks a due SAP records as paid (T008 ZaAmt) beyond what the history
 * accounts for: its charge is on the history's payments only, and so may be too high.
 */
export function rowPenal({ row, receipts = [], keyDate, rate }) {
  const unavailable = (reason) => ({ penalCharge: null, available: false, reason, incomplete: false, dues: [] });
  if (!row || !Array.isArray(row.dues)) return unavailable("The report holds no due detail for this disbursement.");
  const list = Array.isArray(receipts) ? receipts : [];
  if (list.some((x) => x && (x.allocationHistory === null || x.allocationHistory === undefined)))
    return unavailable("SAP's allocation history could not be read, so the payments are not known. Refresh the workspace to try again.");
  const deal = unpadded(row.disbursementNo),
    company = String(row.companyCode ?? "").trim();
  // The overdue dues, one per (pay date, flow type).
  const merged = new Map();
  for (const d of row.dues) {
    const dueDate = isoDay(d.dueDate);
    if (dueDate && dueDate >= keyDate) continue;
    const k = `${d.payDate || d.dueDate}|${d.flowType}`;
    const m = merged.get(k);
    if (!m) merged.set(k, { ...d, amount: paise(d.amount), paid: paise(d.paid) || 0 });
    else {
      m.amount += paise(d.amount);
      m.paid += paise(d.paid) || 0;
      if (dueDate && (!isoDay(m.dueDate) || dueDate < m.dueDate)) m.dueDate = dueDate;
    }
  }
  const r = penalRate(rate);
  let total = 0,
    incomplete = false;
  const dues = [...merged.values()].map((d) => {
    const payments = [];
    for (const x of list) {
      if (!x || (company && x.companyCode && String(x.companyCode).trim() !== company)) continue;
      (x.allocationHistory || []).forEach((h, i) => {
        if (unpadded(h.disbursementNo) !== deal || h.payDate !== (d.payDate || d.dueDate) || String(h.flowType) !== String(d.flowType)) return;
        payments.push({
          id: `${x.companyCode}/${unpadded(x.srNo)}/${h.allocationNo ? unpadded(h.allocationNo) : `#${i}`}`,
          date: x.date,
          amount: h.amount,
          status: x.status,
          cancelled: x.cancelled,
        });
      });
    }
    const result = penalCharge({ amount: rupees(d.amount), dueDate: d.dueDate, payments, keyDate, rate: r });
    // What the history accounts for of this due, whenever paid, against what SAP records.
    const seen = new Set();
    const inHistory = payments
      .filter(paymentCounts)
      .filter((p) => !seen.has(p.id) && seen.add(p.id))
      .reduce((s, p) => s + Math.max(0, paise(p.amount) || 0), 0);
    const short = d.paid > inHistory;
    if (short) incomplete = true;
    if (result.penalCharge !== null) total += paise(result.penalCharge);
    // `paid` is the result's: what the history paid by the key date.
    return {
      dueDate: d.dueDate,
      payDate: d.payDate || d.dueDate,
      flowType: d.flowType,
      kind: d.kind,
      amount: rupees(d.amount),
      recordedPaid: rupees(d.paid),
      historyPaid: rupees(inHistory),
      incomplete: short,
      ...result,
    };
  });
  dues.sort((a, b) => String(a.dueDate).localeCompare(String(b.dueDate)) || String(a.flowType).localeCompare(String(b.flowType)));
  if (r === null) return { penalCharge: null, available: false, reason: "The sanction has no penal interest rate in SAP.", incomplete, dues };
  const invalid = dues.find((d) => d.penalCharge === null);
  if (invalid) return { penalCharge: null, available: false, reason: invalid.reason, incomplete, dues };
  return { penalCharge: rupees(total), available: true, reason: "", incomplete, dues };
}
