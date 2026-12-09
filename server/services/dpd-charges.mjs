/*
 * DPD amounts (penal charges) on overdue dues, as Book1.xlsx works them out (human, 2026-11-04:
 * "stick to the changes that are in the book"). The workbook's two scenarios, a due of 1,000
 * (D2) on 30-12-2026 with 400 paid, so 600 outstanding, at 12% p.a.:
 *
 *   Scenario 1, still unpaid   31-12-2026: 1 day   600 × 12% × 1 / 365  = 0.1972602739
 *                              31-01-2027: 31 days 600 × 12% × 31 / 365 = 6.1150684932
 *   Scenario 2, 600 paid on    31-12-2026: 1 day   0.1972602739
 *   10-01-2027                 31-01-2027: 9 days  600 × 12% × 9 / 365  = 1.7753424658
 *                              (01-01-2027 to the payment: 10-01 − 01-01)
 *
 *   DPD amount  outstanding × annual rate × days / 365 (the workbook's F cells), summed over
 *               the days the due was overdue, the outstanding as it stood each day
 *   outstanding the due's amount − what was paid on it (H = F − G), never below nil: more paid
 *               than due takes it to nil, the excess is the receipt allocation's business
 *   days        a day counts when it is after the due date, on or before the key date, and the
 *               due still had something outstanding at the end of it. A payment lowers the
 *               outstanding from its own date on, so its date is not charged on what it paid.
 *               The rule that gives all three of the workbook's counts: E11 key − due = 1
 *               (30-12 not counted, 31-12 counted); E14 31 (01-01 to 31-01, December's day
 *               already counted); E34 payment − 01-01 = 9 (01-01 to 09-01)
 *   month       the workbook charges each month-end separately (row 11 December, row 14 or 34
 *               January): `month` is the key date's month (its 1st to the key date), `toDate`
 *               every day since the due date; the months add up to the total
 *   rate        the sanction's Penal interest (%) p.a. (ZFS_LAS_WEB_T001 PenalInterest), the
 *               workbook's B11 (12% there). No rate (blank, 0, not a number) is no amount at
 *               all, never a 0 that looks calculated
 *   payments    what approved receipts paid on the due by allocation (SAP's allocation history,
 *               ZFS_LAS_WEB_T013), each on its receipt's date. Rejected, returned, pending or
 *               cancelled receipts never count, nor money a receipt holds unallocated (it is
 *               on no due). One counted once by its id; one after the key date not at all; one
 *               dated on or before the due date lowers the outstanding from the start
 *   money       paise in, exact (unrounded) rupees out: rounding is for the screen only, as the
 *               workbook rounds only its display. Dates are plain ISO days in UTC: no time zone
 *               can move a day, and leap years count as they fall
 *
 * Read-only and deterministic: the same dues, receipts and key date give the same figures.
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
/* Calendar days from a to b (ISO dates): b − a, as Excel subtracts two dates. */
export const daysBetween = (a, b) => Math.round((utc(b) - utc(a)) / DAY);
export const addDays = (iso, n) => new Date(utc(iso) + n * DAY).toISOString().slice(0, 10);
/* The first day of a date's month. */
export const monthStart = (iso) => `${iso.slice(0, 7)}-01`;

const numberOf = (v) => (typeof v === "number" ? v : typeof v === "string" && v.trim() !== "" ? Number(v) : NaN);
/* Rupees → whole paise, or NaN for what is not an amount. */
const paise = (v) => {
  const n = numberOf(v);
  return Number.isFinite(n) ? Math.round(n * 100) : NaN;
};
const rupees = (p) => p / 100;

/* The rate (% per annum) as a number, or null when there is none (see the header). */
export function penalRate(v) {
  const n = numberOf(v);
  return Number.isFinite(n) && n > 0 ? n : null;
}

/* Whether a payment counts: an Approved or Allocated receipt (LAS's names, or SAP's 02), or a
   plain payment with no status; never a Rejected, Reversed (returned), Pending or cancelled one. */
const COUNTED = new Set(["", "approved", "allocated", "02"]);
export const paymentCounts = (p) =>
  !!p && p.cancelled !== true && p.reversed !== true && COUNTED.has(String(p.status ?? "").trim().toLowerCase());

/* The DPD amount of `days` days on `balance` paise at `rate` % p.a., in exact rupees. */
export const dpdAmount = (balancePaise, rate, days) => (balancePaise * rate * days) / (100 * DAYS_IN_YEAR) / 100;

/*
 * One due's DPD figures. `amount` its original amount (rupees) and `dueDate` its date;
 * `payments` [{ date, amount, status, id }] what paid it; `keyDate` the report's date; `rate`
 * the annual rate in %. Returns, in exact rupees:
 *   { amount, paid, outstanding, excess, payments: [{ date, amount }], settledOn, overdue,
 *     dpdDays, monthDays, toDateDays, monthAmount, toDateAmount, status, available, reason,
 *     periods: [{ from, to, days, outstanding, amount, inMonth }] }
 * Periods run from their first charged day to their last, both counted, one per month and per
 * outstanding balance. The amounts are null when there is no rate (`reason` says so).
 */
export function instalmentCharge({ amount, dueDate, payments = [], keyDate, rate } = {}) {
  const due = isoDay(dueDate),
    key = isoDay(keyDate),
    original = paise(amount),
    r = penalRate(rate);
  const none = (reason) => ({
    amount: Number.isFinite(original) ? rupees(original) : null,
    paid: null,
    outstanding: Number.isFinite(original) ? rupees(original) : null,
    excess: 0,
    payments: [],
    settledOn: "",
    overdue: false,
    dpdDays: 0,
    monthDays: 0,
    toDateDays: 0,
    monthAmount: null,
    toDateAmount: null,
    status: "",
    periods: [],
    available: false,
    reason,
  });
  if (!key) return none("The key date is not a valid date.");
  if (!Number.isFinite(original) || original < 0) return none("The due has no valid amount.");
  if (!due) return none("The due has no valid due date.");

  // What counted, combined per date, in date order; after the key date nothing.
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
    byDate.set(on, (byDate.get(on) || 0) + a);
  }
  const applied = [...byDate].sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
  const received = applied.reduce((s, [, a]) => s + a, 0);

  // The outstanding day by day, as runs of equal balance: a payment lowers it from its date.
  const first = addDays(due, 1),
    month = monthStart(key);
  let balance = original,
    i = 0,
    settledOn = original === 0 ? due : "";
  const pay = (upTo) => {
    while (i < applied.length && applied[i][0] <= upTo) {
      balance = Math.max(0, balance - applied[i][1]);
      if (balance === 0 && !settledOn) settledOn = applied[i][0];
      i++;
    }
  };
  const periods = [];
  // A run of charged days [from, to], split at month starts, so each month reads on its own.
  const charge = (from, to) => {
    let at = from;
    while (balance > 0 && at <= to) {
      const nextMonth = monthStart(addDays(`${at.slice(0, 7)}-28`, 4));
      const end = addDays(nextMonth, -1) < to ? addDays(nextMonth, -1) : to;
      const days = daysBetween(at, end) + 1;
      periods.push({ from: at, to: end, days, balance, inMonth: at >= month });
      at = addDays(end, 1);
    }
  };
  const overdue = due < key;
  if (overdue) {
    pay(first); // paid on or before the first overdue day: never charged
    let from = first;
    while (from <= key && balance > 0) {
      const next = i < applied.length ? applied[i][0] : "";
      const to = next && next <= key ? addDays(next, -1) : key;
      if (to >= from) charge(from, to);
      if (!next || next > key) break;
      from = next;
      pay(next);
    }
  } else pay(key);
  pay(key); // whatever is left of the payments up to the key date

  const sumDays = (list) => list.reduce((s, x) => s + x.days, 0);
  const sumAmount = (list) => (r === null ? null : list.reduce((s, x) => s + dpdAmount(x.balance, r, x.days), 0));
  const inMonth = periods.filter((x) => x.inMonth);
  const lastCharged = periods.length ? periods[periods.length - 1].to : "";
  const paid = Math.min(original, received);
  return {
    amount: rupees(original),
    paid: rupees(paid),
    outstanding: rupees(balance),
    // More received than due: kept apart, never a negative outstanding (scenario B).
    excess: rupees(Math.max(0, received - original)),
    payments: applied.map(([date, a]) => ({ date, amount: rupees(a) })),
    settledOn,
    overdue,
    // Days past due as of the key date: to the key date while something is outstanding, to the
    // last charged day once it is settled.
    dpdDays: !overdue ? 0 : balance > 0 ? daysBetween(due, key) : lastCharged ? daysBetween(due, lastCharged) : 0,
    monthDays: sumDays(inMonth),
    toDateDays: sumDays(periods),
    monthAmount: sumAmount(inMonth),
    toDateAmount: sumAmount(periods),
    status: !overdue ? "Not due" : balance === 0 ? "Paid" : paid > 0 ? "Partially Paid" : "Overdue",
    periods: periods.map((x) => ({
      from: x.from,
      to: x.to,
      days: x.days,
      outstanding: rupees(x.balance),
      amount: r === null ? null : dpdAmount(x.balance, r, x.days),
      inMonth: x.inMonth,
    })),
    available: r !== null,
    reason: r === null ? "The sanction has no penal interest rate in SAP." : "",
  };
}

/*
 * A disbursement's DPD amounts: each overdue due (dpd-report.mjs `dues`) with what its
 * receipts paid on it by allocation, then their totals.
 *
 *   dues      [{ dueDate, payDate, flowType, kind, amount, paid, instalment }]: SAP's dues
 *             (T008) due before the key date; `paid` what T008 records as paid. SAP's history
 *             names a due by (disbursement, pay date, flow type), so dues under one such key
 *             are taken as one
 *   receipts  the workspace's receipts: { companyCode, srNo, date, status, cancelled,
 *             allocationHistory: [{ allocationNo, disbursementNo, payDate, flowType, amount }] };
 *             a history of null is one SAP could not read
 *
 * Returns { available, reason, incomplete, monthAmount, toDateAmount, instalments }.
 * `incomplete` marks a due SAP records as paid beyond what its history accounts for: its
 * figures are on the history's payments only, and so may be too high.
 */
/* The flow type of a prepayment (config/sap-services.json trmDealItem.defaults.PrepaymentFlowType, 1108 Loan: Repayment (without Int)). */
const PREPAYMENT_FLOW = "1108";

export function disbursementCharges({ dues = [], receipts = [], companyCode = "", disbursementNo = "", keyDate, rate }) {
  const r = penalRate(rate);
  const list = Array.isArray(receipts) ? receipts : [];
  const unavailable = (reason, instalments = []) => ({ available: false, reason, incomplete: false, monthAmount: null, toDateAmount: null, instalments });
  if (list.some((x) => x && (x.allocationHistory === null || x.allocationHistory === undefined)))
    return unavailable("SAP's allocation history could not be read, so the payments are not known. Refresh the workspace to try again.");
  const deal = unpadded(disbursementNo),
    company = String(companyCode ?? "").trim();
  const merged = new Map();
  for (const d of dues) {
    // A prepayment's own flow (1108, config trmDealItem.defaults.PrepaymentFlowType) is the customer paying early, not a due that was missed:
    // it never attracts penal, even while SAP has not allocated it yet (human, 2026-12-09).
    if (String(d.flowType ?? "").trim() === PREPAYMENT_FLOW) continue;
    const dueDate = isoDay(d.dueDate);
    if (dueDate && dueDate >= keyDate) continue;
    const k = `${d.payDate || d.dueDate}|${d.flowType}`;
    const m = merged.get(k);
    if (!m) merged.set(k, { ...d, amount: paise(d.amount), paid: paise(d.paid) || 0 });
    else {
      m.amount += paise(d.amount);
      m.paid += paise(d.paid) || 0;
      if (dueDate && (!isoDay(m.dueDate) || dueDate < m.dueDate)) m.dueDate = dueDate;
      if (d.instalment && !String(m.instalment || "").split(", ").includes(d.instalment)) m.instalment = [m.instalment, d.instalment].filter(Boolean).join(", ");
    }
  }
  let incomplete = false;
  const instalments = [...merged.values()].map((d) => {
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
          receiptNo: unpadded(x.srNo),
        });
      });
    }
    const result = instalmentCharge({ amount: rupees(d.amount), dueDate: d.dueDate, payments, keyDate, rate: r });
    // What the history accounts for of this due, whenever paid, against what SAP records.
    const seen = new Set();
    const inHistory = payments
      .filter(paymentCounts)
      .filter((p) => !seen.has(p.id) && seen.add(p.id))
      .reduce((s, p) => s + Math.max(0, paise(p.amount) || 0), 0);
    const short = d.paid > inHistory;
    if (short) incomplete = true;
    return {
      instalment: d.instalment || "",
      dueDate: d.dueDate,
      payDate: d.payDate || d.dueDate,
      flowType: d.flowType,
      kind: d.kind,
      recordedPaid: rupees(d.paid),
      historyPaid: rupees(inHistory),
      incomplete: short,
      receipts: [...new Set(payments.filter(paymentCounts).map((p) => p.receiptNo).filter(Boolean))],
      rate: r,
      ...result,
    };
  });
  instalments.sort((a, b) => String(a.dueDate).localeCompare(String(b.dueDate)) || String(a.flowType).localeCompare(String(b.flowType)));
  if (r === null) return { ...unavailable("The sanction has no penal interest rate in SAP.", instalments), incomplete };
  const invalid = instalments.find((d) => d.toDateAmount === null);
  if (invalid) return { ...unavailable(invalid.reason, instalments), incomplete };
  return {
    available: true,
    reason: "",
    incomplete,
    monthAmount: instalments.reduce((s, d) => s + d.monthAmount, 0),
    toDateAmount: instalments.reduce((s, d) => s + d.toDateAmount, 0),
    instalments,
  };
}
