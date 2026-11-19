/*
 * Limit monitoring's end-of-day alert, the rules (human, 2026-11-04; the Outstanding, not the Sanctioned
 * Amount, since 2026-11-19): a facility whose Outstanding is above its Updated Max Loan Amount (its
 * Current LTV = Outstanding ÷ market value × 100 above the LTV allowed) at three consecutive end-of-day
 * (EOD) checks gets one e-mail. Pure: integrations/limit-monitor.mjs reads, stores and sends.
 *
 *   figures    the Limit Monitoring Report's own (src/pages/reports/limitMonitoring/records.js
 *              and model.js facilitiesOf): Outstanding = the Os Amt (SAP's dues); Updated Max Loan
 *              Amount = Σ over the facility's lines of quantity × FSDB price × LTV ÷ 100 (T003
 *              quantity and LTV), each line to the paisa, as the screen adds them. A day captured
 *              before 2026-11-19 holds no outstanding: it reads as unknown
 *   EOD        the figures captured once, after the market's close, on the day itself. Never a
 *              live figure read later, never recalculated, never overwritten: a day captured stays
 *              as captured
 *   complete   a snapshot counts only with an Outstanding, an Updated Max Loan Amount and every
 *              line priced by FSDB on that very day. Anything missing is "unknown": never read as
 *              TRUE, never as 0
 *   condition  Outstanding > Updated Max Loan Amount, compared in whole paise: equal is FALSE
 *   days       EOD cycles are trading days: a day FSDB priced the market. A weekend or holiday
 *              (the monitor records it as "no market") is not a cycle and does not break a run of
 *              them. A day with no record at all (the monitor did not run, or failed) is unknown,
 *              and breaks the run: three consecutive means no gap the monitor cannot account for
 *   alert      once per breach: the run of consecutive breached EOD days is one breach, keyed by
 *              the facility and its first day. It is raised on the day the run reaches three, with
 *              those three days' figures, and owed until the mail server accepts it. A later day
 *              of the same run sends nothing new; a run broken by a FALSE or unknown day and then
 *              three TRUE days again is a new breach, and a new e-mail
 */
export const paise = (v) => Math.round(Number(v) * 100);
const known = (v) => v !== null && v !== undefined && v !== "" && Number.isFinite(Number(v));
export const facilityKeyOf = (f) => `${String(f.companyCode ?? "").trim().toUpperCase()}/${String(f.facilityId ?? "").trim()}`;
const datePart = (v) => String(v ?? "").trim().slice(0, 10);

/*
 * One facility's EOD snapshot on `date` from the screen's facility (model.js facilitiesOf): the
 * figures, and whether they are complete for that day (see the header).
 */
export function eodSnapshot(f, date) {
  const lines = f.lines || [];
  const unpricedToday = lines.filter((l) => datePart(l.priceDate) !== date);
  let reason = "";
  if (!known(f.outstanding)) reason = "SAP holds no outstanding amount for this facility.";
  else if (!lines.length) reason = "The facility has no collateral lines.";
  else if (!known(f.maxLoanNow)) reason = lines.find((l) => l.updatedPrice == null)?.note || "A collateral line has no price, LTV or quantity.";
  else if (unpricedToday.length)
    reason = `FSDB has no price for ${unpricedToday.map((l) => l.classId || l.isin).join(", ")} on ${date}; the latest is from ${unpricedToday.map((l) => datePart(l.priceDate) || "never").join(", ")}.`;
  return {
    facilityKey: facilityKeyOf(f),
    facilityId: f.facilityId,
    sanctionNo: f.facilityId,
    companyCode: f.companyCode,
    srNo: f.srNo,
    customerNo: f.customerNo,
    customerName: f.customerName,
    applicationId: f.applicationId,
    sanctionAmount: known(f.sanctionAmount) ? Number(f.sanctionAmount) : null,
    outstanding: known(f.outstanding) ? Number(f.outstanding) : null,
    updatedMaxLoan: known(f.maxLoanNow) ? Number(f.maxLoanNow) : null,
    currentLtv: known(f.currentLtv) ? Number(f.currentLtv) : null,
    lines: lines.map((l) => ({ classId: l.classId, isin: l.isin, quantity: l.quantity, price: l.updatedPrice ?? null, ltv: l.ltv ?? null, maxLoan: l.maxLoanNow ?? null, priceDate: l.priceDate || "", valuedAt: l.valuedAt || "" })),
    complete: !reason,
    reason,
  };
}

/* The condition on one snapshot: true (breached), false, or null (unknown: incomplete or missing). */
export function breached(snapshot) {
  if (!snapshot || !snapshot.complete || !known(snapshot.outstanding) || !known(snapshot.updatedMaxLoan)) return null;
  return paise(snapshot.outstanding) > paise(snapshot.updatedMaxLoan);
}

const dayBefore = (iso) => new Date(Date.parse(`${iso}T00:00:00Z`) - 86400000).toISOString().slice(0, 10);

/*
 * The facility's run of consecutive breached EOD days ending on `date`, newest last: walks back
 * one calendar day at a time over the monitor's day records (`days`: [{ date, status, snapshots }]
 * with status "captured" | "noMarket" | "failed"). A "noMarket" day is skipped; a captured day
 * whose snapshot is breached extends the run; anything else (FALSE, unknown, failed, no record)
 * ends it. `limit` bounds the walk (calendar days).
 */
export function breachRun(days, facilityKey, date, limit = 400) {
  const byDate = new Map((days || []).map((d) => [d.date, d]));
  const run = [];
  let at = date;
  for (let i = 0; i < limit; i++, at = dayBefore(at)) {
    const d = byDate.get(at);
    if (d?.status === "noMarket") continue;
    const snap = d?.status === "captured" ? d.snapshots?.[facilityKey] : null;
    if (breached(snap) !== true) break;
    run.unshift({ date: at, sanctionAmount: snap.sanctionAmount, outstanding: snap.outstanding, updatedMaxLoan: snap.updatedMaxLoan, currentLtv: snap.currentLtv ?? null });
  }
  return run;
}

/*
 * Whether the facility's alert is due on `date` (see the header): { due, key, window, run, reason }.
 * `window` the first `consecutive` days of the breach (the e-mail's figures); `key` the facility
 * and the breach's first day.
 */
export function alertDue(days, facilityKey, date, consecutive = 3) {
  const today = (days || []).find((d) => d.date === date);
  if (!today || today.status !== "captured") return { due: false, reason: `No EOD values were captured on ${date}.` };
  const snap = today.snapshots?.[facilityKey];
  const now = breached(snap);
  if (now === null) return { due: false, reason: snap ? snap.reason || "The EOD values are incomplete." : `The facility was not valued at EOD on ${date}.` };
  if (now === false) return { due: false, reason: "The Updated Max Loan Amount is not below the Outstanding." };
  const run = breachRun(days, facilityKey, date);
  if (run.length < consecutive) return { due: false, run, reason: `Below the Outstanding on ${run.length} consecutive EOD day${run.length === 1 ? "" : "s"} of ${consecutive}.` };
  const window = run.slice(0, consecutive);
  return { due: true, run, window, key: `${facilityKey}|${window[0].date}` };
}
