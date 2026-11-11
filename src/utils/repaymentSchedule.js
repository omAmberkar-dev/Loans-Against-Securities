/*
 * A drawdown's principal repayment schedule (human, 2026-11-06; R004 ZFS_LMSDEMO_R004 is the
 * functional reference). Shared by the + Drawdown popup (the preview the maker sees) and the
 * server (what is checked, stored in ZFS_LAS_WEB_T018 and sent to SAP), so both work it out
 * the same way.
 *
 *   Bullet        the whole principal at the end date (SAP's final repayment): no schedule.
 *   Installment   equal principal each period; SAP's instalment repayment (condition 1130)
 *                 builds the deal's flows from the instalment amount, frequency and first due
 *                 date. The last instalment takes the rounding.
 *   EMI           equal instalments of principal + interest (annuity, condition 1140), the
 *                 instalment worked out as R004 does: r = rate / 100 × months / 12,
 *                 EMI = P × r × (1 + r)^n / ((1 + r)^n − 1). The interest shown is that
 *                 estimate: SAP charges interest on its own day count (condition 1230).
 *   User Defined  the maker's rows (due date, principal), uploaded or typed; SAP posts one
 *                 principal flow (1110) per row.
 *
 * Due dates run from the start date, one period apart (each from the start, so the 31st stays
 * the month end), and the last one is the end date. Amounts are in paise internally so the
 * rows always add up to the drawdown amount exactly.
 */

export const REPAYMENT = { installment: "Installment", bullet: "Bullet", emi: "EMI", userDefined: "User Defined" };
/* Principal Repayment Frequency → months per instalment. */
export const REPAY_FREQUENCY_MONTHS = { Monthly: 1, Quarterly: 3, "Semi-Annually": 6, Annually: 12 };
/* The longest schedule LAS accepts (T018's Seq is NUMC 8; R004 never went near this). */
export const MAX_INSTALMENTS = 600;

/* `iso` plus whole months; a day past the target month's end falls on its last day. */
export function addMonths(iso, months) {
  const d = new Date(iso + "T12:00:00Z");
  const day = d.getUTCDate();
  d.setUTCDate(1);
  d.setUTCMonth(d.getUTCMonth() + months);
  const last = new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + 1, 0)).getUTCDate();
  d.setUTCDate(Math.min(day, last));
  return d.toISOString().slice(0, 10);
}

const paise = (n) => Math.round(Number(n) * 100);
const rupees = (p) => p / 100;
const isIsoDate = (v) => /^\d{4}-\d{2}-\d{2}$/.test(String(v || "")) && !Number.isNaN(Date.parse(v + "T00:00:00Z"));

/* The due dates from the start to the end date, `months` apart; the end date is always the last. */
export function dueDates(startDate, endDate, months) {
  const dates = [];
  for (let k = 1; dates.length < MAX_INSTALMENTS + 1; k++) {
    const d = addMonths(startDate, k * months);
    if (d >= endDate) break;
    dates.push(d);
  }
  dates.push(endDate);
  return dates;
}

/* Rows with their running balance: [{ seq, dueDate, principal, interest?, outBefore, outAfter }]. */
function withBalances(amountPaise, items) {
  let out = amountPaise;
  return items.map((it, i) => {
    const row = { seq: i + 1, dueDate: it.dueDate, principal: rupees(it.principal), outBefore: rupees(out) };
    out -= it.principal;
    if (it.interest != null) row.interest = rupees(it.interest);
    row.outAfter = rupees(out);
    return row;
  });
}

/*
 * The schedule SAP will build for Installment or EMI, from the drawdown's terms:
 * { rows, instalment, months, firstDueDate } or { error }. `rate` in percent a year.
 */
export function plannedSchedule({ type, frequency, amount, rate, startDate, endDate }) {
  const months = REPAY_FREQUENCY_MONTHS[frequency];
  if (type !== REPAYMENT.installment && type !== REPAYMENT.emi) return { error: "" };
  if (!months) return { error: "Select the principal repayment frequency." };
  if (!(Number(amount) > 0) || !isIsoDate(startDate) || !isIsoDate(endDate) || endDate <= startDate)
    return { error: "Enter the amount, start date and end date first." };
  const dates = dueDates(startDate, endDate, months);
  if (dates.length > MAX_INSTALMENTS) return { error: `More than ${MAX_INSTALMENTS} instalments: choose a longer frequency.` };
  if (dates.length < 2)
    return { error: `The term is too short for two ${frequency.toLowerCase()} instalments (one every ${months === 1 ? "month" : `${months} months`}). Choose Bullet, or a shorter frequency.` };
  const n = dates.length,
    P = paise(amount);
  if (type === REPAYMENT.installment) {
    const each = Math.round(P / n);
    const items = dates.map((dueDate, i) => ({ dueDate, principal: i === n - 1 ? P - each * (n - 1) : each }));
    return { rows: withBalances(P, items), instalment: rupees(each), months, firstDueDate: dates[0] };
  }
  // EMI: the annuity per period, then each row's interest on what is still owed.
  const r = (Number(rate) || 0) / 100 * months / 12;
  const emi = r > 0 ? Math.round((P * r * (1 + r) ** n) / ((1 + r) ** n - 1)) : Math.round(P / n);
  let out = P;
  const items = dates.map((dueDate, i) => {
    const interest = Math.round(out * r);
    const principal = i === n - 1 ? out : Math.min(out, emi - interest);
    out -= principal;
    return { dueDate, principal, interest };
  });
  return { rows: withBalances(P, items), instalment: rupees(emi), months, firstDueDate: dates[0] };
}

/*
 * A User Defined schedule as the maker entered it ([{ dueDate, principal }]), checked against
 * the drawdown: { rows } with balances, or { error }. Due dates within the term (after the
 * start, on or before the end), in order, none twice; each amount above 0 with at most two
 * decimals; together exactly the drawdown amount.
 */
export function checkSchedule(entries, { amount, startDate, endDate }) {
  const list = Array.isArray(entries) ? entries : [];
  if (!list.length) return { error: "Add the repayment schedule: at least one due date and principal amount." };
  if (list.length > MAX_INSTALMENTS) return { error: `The schedule has more than ${MAX_INSTALMENTS} rows.` };
  const items = [];
  for (const [i, e] of list.entries()) {
    const line = `Row ${i + 1}`;
    const dueDate = String(e?.dueDate ?? "").trim();
    if (!isIsoDate(dueDate)) return { error: `${line}: enter a valid due date.` };
    if (startDate && dueDate <= startDate) return { error: `${line}: the due date must be after the start date.` };
    if (endDate && dueDate > endDate) return { error: `${line}: the due date cannot be after the end date.` };
    if (items.length && dueDate <= items[items.length - 1].dueDate)
      return { error: `${line}: due dates must be in order, each after the one before.` };
    const text = String(e?.principal ?? "").replace(/,/g, "").trim();
    if (!/^\d+(\.\d{1,2})?$/.test(text) || !(Number(text) > 0)) return { error: `${line}: enter a principal amount above 0, at most two decimals.` };
    items.push({ dueDate, principal: paise(text) });
  }
  const total = items.reduce((a, x) => a + x.principal, 0);
  if (amount != null && total !== paise(amount))
    return { error: `The schedule totals ${rupees(total).toFixed(2)}, not the drawdown amount ${Number(amount).toFixed(2)}.` };
  return { rows: withBalances(total, items) };
}
