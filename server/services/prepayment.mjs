/*
 * Prepayment: the rules of the SAP prototype "Term Loan Prepayment - Maker"
 * (ZFS_LMSDEMO_R021 and its HTML, given by the human on 2026-10-15), on LAS's own SAP data:
 * receipts are ZFS_LAS_WEB_T007, dues ZFS_LAS_WEB_T008, disbursements LasDrawdown (their
 * TRM deal is the Disbursement No.). Shared by the screen (src/pages/collections/
 * Prepayment.jsx) and the server (integrations/sap/prepayment.mjs), so the two agree.
 *
 * All amounts are paise (integers); dates ISO (yyyy-mm-dd).
 *
 *   rows        one per receipt whose balance amount (T007 ZbAmt) is not initial; a
 *               disbursement can be prepaid when it has principal left after the Prepayment
 *               Date, excess receipts to fund it, and no request pending (eligible)
 *   receipts    the waterfall: a disbursement uses its own receipts first, then its
 *               sanction's (no disbursement on the receipt), then the customer's (neither);
 *               oldest first within each; a receipt of another sanction or disbursement,
 *               or dated after the Prepayment Date, is never used. Earlier pending requests
 *               of the customer take their share first.
 *   amounts     Total Prepayment Amount = Prepayment Amount + Charges + GST (18 % of the
 *               charges). Whichever of Total and Prepayment Amount the maker typed last
 *               drives the other.
 *   Partial (03)  reduces principal dues (1110 / 1120 / 1140) after the Prepayment Date, by
 *               the Allocation Method: 1 Latest Dues First, 2 Oldest Dues First, 3 Custom
 *               (the maker's amount per due), 4 Equal Repayment (in proportion to each due's
 *               balance; the rounding goes to the last dues). At most the principal ahead.
 *   Full (01)   settles the loan as of a Revised End Date: every open principal due,
 *               interest due (1200) whose period ends by then, and the interest of the
 *               period containing it for the days up to it; later interest is cancelled.
 *               The Prepayment Amount must cover it.
 *   dates       the Prepayment Date cannot be before the last due receipts were allocated
 *               to; a full repayment's Prepayment Date and Revised End Date fall before
 *               the original end date, the Revised End Date not before the Prepayment Date.
 *
 * Posted (human, 2026-10-15; as one flow since 2026-11-12 partial, 2026-11-27 full: see
 * buildMainFlows): one 1108 MainFlow for the principal the prepayment reduces, on the
 * Prepayment Date (a full repayment: its Revised End Date); the receipts' ZbAmt goes down by
 * what each gives. Charges, GST and interest (a full repayment's too) are not posted yet,
 * so the receipts give only the principal posted.
 *
 * Not in LAS's SAP data, so not applied: the prototype's "posted in TRM" flag (no T008
 * field holds it; every due counts as not posted) and the GST treatment (no GSTIN).
 */
export const paise = (v) => Math.round(Number(v || 0) * 100);
const un = (n) => String(n ?? "").trim().replace(/^0+(?=\d)/, "");
const rs = (p) => (p / 100).toLocaleString("en-IN", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const dmy = (iso) => (iso ? iso.split("-").reverse().join("-") : "");

export const FULL = "01",
  PARTIAL = "03";
export const PREPAYMENT_TYPES = [
  { value: FULL, label: "Full Early Repayment" },
  { value: PARTIAL, label: "Partial Prepayment" },
];
export const ALLOCATION_METHODS = [
  { value: "1", label: "Latest Dues First" },
  { value: "2", label: "Oldest Dues First" },
  { value: "3", label: "Custom Allocation" },
  { value: "4", label: "Equal Repayment" },
];
export const DEFAULT_METHOD = "2";
export const CUSTOM = "3";
export const MAX_CUSTOM_LINES = 50;
/* + 1130, Installment's instalment repayment (human, 2026-11-09). */
export const PRINCIPAL_FLOW_TYPES = ["1110", "1120", "1130", "1140"];
export const INTEREST_FLOW_TYPE = "1200";
export const CHARGES_GST_PERCENT = 18;
export const labelOf = (list, v) => list.find((x) => x.value === v)?.label || "";

export const isPrincipal = (f) => PRINCIPAL_FLOW_TYPES.includes(String(f.flowType));
export const isInterest = (f) => String(f.flowType) === INTEREST_FLOW_TYPE;

/* "10L", "50K", "1.5Cr", "1,00,000" → rupees (the prototype's amount shortcuts). */
export function parseAmount(str) {
  const t = String(str ?? "").trim().toLowerCase().replace(/,/g, "");
  if (!t) return 0;
  const m = t.match(/^(\d+\.?\d*|\.\d+)\s*(k|l|lk|lac|lacs|lakh|lakhs|cr|crore|crores)?$/);
  if (!m) return Number(t) || 0;
  const mult = { k: 1e3, l: 1e5, lk: 1e5, lac: 1e5, lacs: 1e5, lakh: 1e5, lakhs: 1e5, cr: 1e7, crore: 1e7, crores: 1e7 }[m[2]] || 1;
  return Math.round(Number(m[1]) * mult * 100) / 100;
}

export const gstOn = (charges) => Math.round((Math.max(0, charges) * CHARGES_GST_PERCENT) / 100);

/* ---------------- receipts: the three-level waterfall ---------------- */

/* 1 the disbursement's own, 2 its sanction's, 3 the customer's, 0 not usable. */
export function recLevel(r, sanctionNo, disbursementNo) {
  if (un(r.disbursementNo)) return un(r.disbursementNo) === un(disbursementNo) ? 1 : 0;
  if (un(r.sanctionNo)) return un(r.sanctionNo) === un(sanctionNo) ? 2 : 0;
  return 3;
}
const byDate = (a, b) => String(a.date).localeCompare(String(b.date)) || String(a.srNo).localeCompare(String(b.srNo));

/* Takes `amount` for a disbursement, level by level, oldest first; changes the balances. */
export function drain(list, sanctionNo, disbursementNo, keyDate, amount) {
  let need = Math.max(0, amount);
  const used = [];
  for (let level = 1; level <= 3 && need > 0; level++)
    for (const x of list) {
      if (need <= 0) break;
      if (x.bal <= 0 || (keyDate && x.r.date > keyDate) || recLevel(x.r, sanctionNo, disbursementNo) !== level) continue;
      const use = Math.min(need, x.bal);
      x.bal -= use;
      need -= use;
      used.push({ receipt: x.r, use, level });
    }
  return used;
}

/* A customer's open receipts after the earlier pending requests took their share. */
export function scopedBalances(receipts, scope, pending = []) {
  const list = receipts
    .filter((r) => r.companyCode === scope.companyCode && un(r.customer) === un(scope.customer) && r.remaining > 0)
    .sort(byDate)
    .map((r) => ({ r, bal: r.remaining }));
  pending
    .filter((p) => p.companyCode === scope.companyCode && un(p.customer) === un(scope.customer) && p.status === "01")
    .sort((a, b) => String(a.createdAt).localeCompare(String(b.createdAt)))
    .forEach((p) => drain(list, p.sanctionNo, p.disbursementNo, p.prepaymentDate, p.total));
  return list;
}

/* What one disbursement may use. */
export function availableExcess(receipts, scope, keyDate, pending = []) {
  return scopedBalances(receipts, scope, pending)
    .filter((x) => (!keyDate || x.r.date <= keyDate) && recLevel(x.r, scope.sanctionNo, scope.disbursementNo) > 0)
    .reduce((s, x) => s + x.bal, 0);
}

/* The Receipts tab: the usable receipts by level and date, and what `amount` takes of each. */
export function receiptView(receipts, scope, keyDate, amount, pending = []) {
  const list = scopedBalances(receipts, scope, pending);
  const v = { rows: [], hidden: 0, total: 0, allocating: 0 };
  for (const x of list) {
    const level = recLevel(x.r, scope.sanctionNo, scope.disbursementNo);
    if (!level || (keyDate && x.r.date > keyDate)) continue;
    if (x.bal <= 0) {
      v.hidden++;
      continue;
    }
    v.rows.push({ ...x.r, level, available: x.bal, allocating: 0 });
    v.total += x.bal;
  }
  const now = new Map();
  for (const u of drain(list, scope.sanctionNo, scope.disbursementNo, keyDate, amount)) {
    now.set(u.receipt.id, u.use);
    v.allocating += u.use;
  }
  v.rows.forEach((r) => (r.allocating = now.get(r.id) || 0));
  v.rows.sort((a, b) => a.level - b.level || byDate(a, b));
  return v;
}

/* ---------------- dues ---------------- */

const dueOrder = (a, b) => String(a.dueDate).localeCompare(String(b.dueDate)) || String(a.flowType).localeCompare(String(b.flowType)) || String(a.id).localeCompare(String(b.id));
const ofDisbursement = (flows, scope) => flows.filter((f) => f.companyCode === scope.companyCode && un(f.disbursementNo) === un(scope.disbursementNo));

/* Every open principal due of the disbursement (O/S Principal). */
export const outstandingPrincipal = (flows, scope) => ofDisbursement(flows, scope).filter((f) => isPrincipal(f) && f.balance > 0).reduce((s, f) => s + f.balance, 0);

/* The Prepayment Type an amount makes (human, 2026-11-11: no dropdown): Full Early Repayment
   when it covers the disbursement's actual outstanding principal (every open principal due,
   never the amount first drawn), Partial Prepayment when it is less; "" without an amount or
   with nothing outstanding. Amounts in paise. */
export const prepaymentTypeOf = (prepay, outstanding) =>
  !(prepay > 0) || !(outstanding > 0) ? "" : prepay >= outstanding ? FULL : PARTIAL;

/* The principal dues a partial prepayment may reduce: open, not posted, after the Prepayment Date. */
export const prepayableDues = (flows, scope, keyDate) =>
  ofDisbursement(flows, scope)
    .filter((f) => isPrincipal(f) && f.balance > 0 && !f.posted && (!keyDate || f.dueDate > keyDate))
    .sort(dueOrder);
export const prepayablePrincipal = (flows, scope, keyDate) => prepayableDues(flows, scope, keyDate).reduce((s, f) => s + f.balance, 0);

/* The disbursement's open interest dues with their calculation periods, for a partial prepayment's
   interest breakdown (read-only: the prepayment posts principal only, SAP recalculates the interest
   on the reduced principal). `due` is true when the interest falls on or before the Prepayment Date. */
export const interestBreakdown = (flows, scope, keyDate) =>
  ofDisbursement(flows, scope)
    .filter((f) => isInterest(f) && f.balance > 0 && !f.posted)
    .sort(dueOrder)
    .map((f) => ({ ...f, due: !keyDate || f.dueDate <= keyDate }));

const days = (a, b) => Math.round((Date.parse(b) - Date.parse(a)) / 86400000);

/* Full Early Repayment as of the Revised End Date (an estimate; SAP recalculates on approval). */
export function settlement(flows, scope, endDate) {
  const E = endDate || "";
  const out = { rows: [], principal: 0, interestDue: 0, interestAccrued: 0, noPeriod: false, endDate: E };
  for (const f of ofDisbursement(flows, scope).filter((x) => x.balance > 0 && !x.posted).sort(dueOrder)) {
    if (isPrincipal(f)) {
      out.rows.push({ ...f, kind: "P" });
      out.principal += f.balance;
      continue;
    }
    if (!isInterest(f)) continue;
    const from = f.calcFrom || "",
      to = f.calcTo || f.dueDate;
    if (!E || to <= E) {
      out.rows.push({ ...f, kind: "I" });
      out.interestDue += f.balance;
    } else if (!from) out.noPeriod = true;
    else if (from < E) {
      const span = days(from, to);
      const part = span > 0 ? Math.round((f.amount * days(from, E)) / span) : 0;
      const accrued = Math.max(0, Math.min(f.balance, part - f.allocated));
      if (accrued > 0) {
        out.rows.push({ ...f, id: `${f.id}#accrued`, kind: "A", flowName: `Interest accrued ${dmy(from)} to ${dmy(E)}`, amount: accrued, allocated: 0, balance: accrued, calcTo: E });
        out.interestAccrued += accrued;
      }
    }
  }
  out.interest = out.interestDue + out.interestAccrued;
  out.total = out.principal + out.interest;
  return out;
}

/* A custom allocation's key for a due: its date and flow type. */
export const customKey = (f) => `${f.dueDate}|${f.flowType}`;

/*
 * The Prepayment Amount over the dues by method → the dues with `allocating`. A custom
 * allocation larger than the amount starts again from nothing (the prototype's rule).
 */
export function allocateDues(dues, amount, method, custom = new Map()) {
  const rows = dues.map((f) => ({ ...f, allocating: 0 }));
  const prepay = Math.max(0, amount);
  if (method === CUSTOM) {
    let placed = 0;
    for (const f of rows) {
      f.allocating = Math.min(custom.get(customKey(f)) || 0, f.balance);
      placed += f.allocating;
    }
    if (placed > prepay) rows.forEach((f) => (f.allocating = 0));
  } else if (method === "4") {
    const total = rows.reduce((s, f) => s + f.balance, 0);
    if (total > 0 && prepay > 0) {
      rows.forEach((f) => (f.allocating = Math.min(f.balance, Math.floor((prepay * f.balance) / total))));
      // The rounding goes to the last dues, so the parts add up exactly.
      let diff = Math.min(prepay, total) - rows.reduce((s, f) => s + f.allocating, 0);
      for (let i = rows.length - 1; i >= 0 && diff > 0; i--) {
        const step = Math.min(diff, rows[i].balance - rows[i].allocating);
        rows[i].allocating += step;
        diff -= step;
      }
    }
  } else {
    let left = prepay;
    for (const f of method === "1" ? [...rows].reverse() : rows) {
      f.allocating = Math.min(left, f.balance);
      left -= f.allocating;
    }
  }
  return rows;
}

/* ---------------- the request ---------------- */

/* The Prepayment Date's lower bound: the last due receipts were allocated to. */
export function keyDateError(d, keyDate, full) {
  if (d.lastAllocated && keyDate && keyDate < d.lastAllocated)
    return `Receipts are already allocated to dues up to ${dmy(d.lastAllocated)}. Please choose a Prepayment Date on or after it.`;
  if (full && d.endDate && keyDate && keyDate >= d.endDate) return `Prepayment Date must be before the original end date (${dmy(d.endDate)}).`;
  return "";
}
export function revisedEndError(d, keyDate, revisedEnd) {
  if (!revisedEnd) return "Please select Revised End Date.";
  if (keyDate && revisedEnd < keyDate) return "Revised End Date cannot be before the Prepayment Date.";
  if (d.endDate && revisedEnd >= d.endDate) return `Revised End Date must be before the original end date (${dmy(d.endDate)}).`;
  return "";
}

/*
 * One prepayment worked out: `f` is { prepaymentType, method, prepay, charges,
 * total, driver ("prepay" | "total"), revisedEnd, custom (Map) }; `ctx` is { disbursement
 * (row), flows, receipts, pending, keyDate }. Returns the amounts, the dues and receipts
 * it touches, the live warning and the problems that stop a submission.
 */
export function workOut(f, ctx) {
  const { disbursement: d, flows, receipts, pending = [], keyDate } = ctx;
  const full = f.prepaymentType === FULL;
  const charges = Math.max(0, f.charges || 0);
  const gst = gstOn(charges);
  const excess = availableExcess(receipts, d, keyDate, pending);
  const settle = full ? settlement(flows, d, f.revisedEnd || keyDate) : null;
  let prepay, total;
  if (f.driver === "total") {
    total = Math.max(0, f.total || 0);
    prepay = Math.max(0, total - charges - gst);
  } else {
    prepay = Math.max(0, f.prepay || 0);
    if (full) prepay = Math.max(prepay, settle.total);
    total = prepay + charges + gst;
  }
  const method = full ? "" : f.method || DEFAULT_METHOD;
  const openDues = full ? settle.rows : prepayableDues(flows, d, keyDate);
  const fundable = total > 0 && total <= excess && !(full && prepay < settle.total);
  const dues = !fundable
    ? openDues.map((x) => ({ ...x, allocating: 0 }))
    : full
      ? openDues.map((x) => ({ ...x, allocating: x.balance }))
      : allocateDues(openDues, prepay, method, f.custom);
  const cap = prepayablePrincipal(flows, d, keyDate);
  const placed = method === CUSTOM ? allocateDues(openDues, prepay, CUSTOM, f.custom).reduce((s, x) => s + x.allocating, 0) : prepay;

  // The live warning: the prototype's order, the last that applies wins.
  const typedPrepay = f.driver === "total" ? prepay : Math.max(0, f.prepay || 0);
  let warning = "";
  if (total > excess) warning = "Total Prepayment Amount exceeds the Available Excess for this disbursement.";
  if (full && f.revisedEnd && typedPrepay < settle.total) warning = `Prepayment Amount must cover the full settlement total of ${rs(settle.total)} for Full Early Repayment.`;
  const capError = !full && f.prepaymentType && prepay > cap ? `Prepayment Amount is more than the principal that can still be prepaid (${rs(cap)}).` : "";
  if (capError) warning = capError;
  const customError =
    !full && method === CUSTOM && prepay > 0 && placed !== prepay
      ? `Allocate the full Prepayment Amount: ${rs(prepay - placed)} still to be allocated (use the Allocate buttons).`
      : "";
  if (f.prepaymentType && !capError && customError) warning = customError;
  const endError = full ? revisedEndError(d, keyDate, f.revisedEnd) : "";
  if (full && f.revisedEnd && endError) warning = endError;
  const dateError = f.prepaymentType ? keyDateError(d, keyDate, full) : "";
  if (dateError) warning = dateError;

  // What stops a submission, first first.
  const customLines = method === CUSTOM ? dues.filter((x) => x.allocating > 0) : [];
  const problems = [];
  // The type is set by the amount (human, 2026-11-11): none means no amount, or nothing outstanding.
  if (!f.prepaymentType) problems.push("Enter the Prepayment Amount: it sets the Prepayment Type (Full when it covers the outstanding principal, else Partial).");
  if (!keyDate) problems.push("Please select the Prepayment Date first.");
  if (!(prepay > 0)) problems.push("Please enter Prepayment Amount.");
  if (f.prepaymentType && dateError) problems.push(dateError);
  if (full && endError) problems.push(endError);
  if (!full && f.prepaymentType) {
    if (capError) problems.push(capError);
    else if (customError) problems.push(customError);
    else if (customLines.length > MAX_CUSTOM_LINES) problems.push(`Custom allocation supports at most ${MAX_CUSTOM_LINES} installments - use another method.`);
  }
  if (total > excess) problems.push("Total Prepayment Amount exceeds Available Excess Amount.");
  if (full && prepay < settle.total) problems.push(`Prepayment Amount must cover the full settlement total (${rs(settle.total)}).`);

  // What is posted to SAP (human, 2026-10-15): the principal only, the dues it reduces (posted as one
  // 1108, buildMainFlows); charges, GST and interest are not posted yet. The receipts give that.
  const postFlows = dues.filter((x) => isPrincipal(x) && x.allocating > 0).map((x) => ({ id: x.id, dueDate: x.dueDate, flowType: x.flowType, amount: x.allocating }));
  const posted = postFlows.reduce((s, x) => s + x.amount, 0);
  const view = receiptView(receipts, d, keyDate, posted, pending);
  const interest = full ? [] : interestBreakdown(flows, d, keyDate);
  return { full, method, charges, gst, prepay, total, excess, cap, settle, dues, interest, view, warning, problems, customLines, fundable, flows: postFlows, posted };
}

/* The request Confirm sends (and the Posting Overview shows). */
export function requestOf(f, ctx, w, user) {
  const d = ctx.disbursement;
  return {
    companyCode: d.companyCode,
    customer: d.customer,
    sanctionNo: d.sanctionNo,
    disbursementNo: d.disbursementNo,
    prepaymentType: f.prepaymentType,
    prepaymentDate: ctx.keyDate,
    prepaymentAmount: w.prepay / 100,
    charges: w.charges / 100,
    gst: w.gst / 100,
    total: w.total / 100,
    availableExcess: w.excess / 100,
    method: w.method,
    revisedEndDate: w.full ? f.revisedEnd : "",
    postedAmount: w.posted / 100,
    flows: w.flows.map((x) => ({ dueDate: x.dueDate, flowType: x.flowType, amount: x.amount / 100 })),
    // The receipts give what is posted, by the waterfall; each keeps the rest (its ZbAmt).
    receipts: drain(scopedBalances(ctx.receipts, d, ctx.pending), d.sanctionNo, d.disbursementNo, ctx.keyDate, w.posted).map((u) => ({
      id: u.receipt.id,
      companyCode: u.receipt.companyCode,
      srNo: u.receipt.srNo,
      level: u.level,
      amount: u.use / 100,
      balanceBefore: u.receipt.remaining / 100,
      balanceAfter: (u.receipt.remaining - u.use) / 100,
    })),
    ...(user && { submittedBy: user }),
  };
}

/* A disbursement is offered for prepayment when it has principal ahead, excess to fund it,
   and no request pending. */
/* The drawdown's open dues of any flow type (principal, interest, fees, penal) on or before the
   Prepayment Date (human, 2026-12-10: a prepayment is blocked for that drawdown only while any
   past fee, interest, principal or penal is not cleared). `overdue` is the book's open dues. */
export const pastDues = (overdue = [], d, keyDate) =>
  overdue.filter((x) => x.companyCode === d.companyCode && un(x.disbursementNo) === un(d.disbursementNo) && x.balance > 0 && (x.invoiced === true || x.invoiced === null || !keyDate || String(x.dueDate) <= keyDate));
export const pastDuesMessage = (d, list) =>
  `Disbursement ${d.disbursementNo} has past dues that are not cleared (${[...new Set(list.map((x) => x.flowName || x.flowType))].join(", ")}); clear them before prepaying.` +
  (list.some((x) => x.invoiced === null) ? " SAP's invoice status could not be read for some of them." : "");

export function eligible(d, ctx) {
  const { flows, receipts, pending = [], keyDate } = ctx;
  if (pastDues(ctx.overdue, d, keyDate).length) return false;
  if (pending.some((p) => p.status === "01" && p.companyCode === d.companyCode && un(p.disbursementNo) === un(d.disbursementNo))) return false;
  if (prepayablePrincipal(flows, d, keyDate) <= 0) return false;
  return availableExcess(receipts, d, keyDate, pending) > 0;
}
