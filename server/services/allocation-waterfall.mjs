/*
 * The receipt-allocation waterfall: which approved receipts pay which dues, and how much,
 * as of a key date. Its rules are those of the SAP prototype the human gave on 2026-10-14:
 * the screen "Reciept Allocaiton HTML" and its ABAP ZFS_LMSDEMO_R007_F01 (FORM
 * simulate_allocation, draw_receipt_pool, return_unused_to_pool, append_group_sim_row).
 * Pure and shared: the checker's screen runs it for the Confirm preview
 * (src/pages/collections/ReceiptAllocation.jsx), and the server runs it again on fresh SAP
 * data before it posts (integrations/sap/allocation.mjs), so preview and posting follow the
 * same rules.
 *
 * Money is in paise (integers) throughout, so every comparison is exact.
 *
 *   dues      open (amount − allocated > 0), due on or before the key date, in the run's
 *             scope; by due date, then sanction, then disbursement, then priority (lower
 *             first: 1200, then 1120, then the rest, from config), then amount (largest
 *             first), then their id
 *   receipts  something remains, received on or before the key date, in the run's scope;
 *             the sanctions' receipts first, then (customer run only) the customer-level
 *             receipts; oldest first within each, then by number
 *   a receipt pays only dues of its own sanction, and, unless the run is for one
 *   disbursement, only of its own disbursement when it names one
 *
 * A charge and its CGST / SGST / IGST falling due on one date (same sanction and
 * disbursement) are drawn from the receipts together. Paid in full, each gets its own
 * balance; paid in part, each GST row gets 9% of what was drawn (at most its balance) and
 * the charge the rest; a charge share above the charge's own balance goes back to the
 * receipts that paid it, for the next due. Every other due is paid one at a time.
 *
 * ABAP difference, on purpose: for a date with no GST, the ABAP pays a date's second and
 * later dues before its first (lt_grp_rows gets the extra rows before the charge); LAS
 * pays them in priority order, as the ABAP's own comment says it should ("lowest
 * ZPRIORITY first within a date").
 *
 * Runs:
 *   sanction run  { companyCode, sanctionNo, disbursementNo? }: the sanction's dues (only
 *                 that disbursement's, when given), from the sanction's receipts (only those
 *                 tagged to that disbursement, when given)
 *   customer run  { companyCode, customer, sanctions: [...] }: the dues of the customer's
 *                 sanctions, from those sanctions' receipts and then the customer-level ones
 */
export const DEFAULT_PRIORITY = 99;
export const GST_RATE_PERCENT = 9;
const un = (v) => String(v ?? "").trim().replace(/^0+(?=\d)/, "");
/* Numbers as SAP sorts them (CHAR 13, zero-padded): text order = number order. */
const pad = (v) => un(v).padStart(13, "0");
export const paise = (v) => Math.round(Number(v || 0) * 100);

/* A run's key, as the preview and the results name it. */
export const groupKey = (g) =>
  un(g.sanctionNo) ? `${g.companyCode}|S|${un(g.sanctionNo)}|${un(g.disbursementNo)}` : `${g.companyCode}|C|${un(g.customer)}`;
const isCustomerRun = (g) => !un(g.sanctionNo) && !!un(g.customer);
const runSanctions = (g) => new Set(isCustomerRun(g) ? (g.sanctions || []).map(un).filter(Boolean) : [un(g.sanctionNo)]);

/* The dues a run may pay. */
function dueInScope(f, g, sanctions) {
  if (f.companyCode !== g.companyCode || !sanctions.has(un(f.sanctionNo))) return false;
  return isCustomerRun(g) || !un(g.disbursementNo) || un(f.disbursementNo) === un(g.disbursementNo);
}
/* The receipts a run may use, and whether each is customer-level. */
function receiptInScope(r, g, sanctions) {
  if (r.companyCode !== g.companyCode) return false;
  if (un(r.sanctionNo)) return sanctions.has(un(r.sanctionNo)) && (isCustomerRun(g) || !un(g.disbursementNo) || un(r.disbursementNo) === un(g.disbursementNo));
  return isCustomerRun(g) && un(r.customer) === un(g.customer);
}

const dueOrder = (a, b) =>
  a.dueDate.localeCompare(b.dueDate) ||
  pad(a.sanctionNo).localeCompare(pad(b.sanctionNo)) ||
  pad(a.disbursementNo).localeCompare(pad(b.disbursementNo)) ||
  (a.priority ?? DEFAULT_PRIORITY) - (b.priority ?? DEFAULT_PRIORITY) ||
  b.amount - a.amount ||
  String(a.id).localeCompare(String(b.id));
const receiptOrder = (a, b) =>
  Number(a.customerLevel) - Number(b.customerLevel) ||
  String(a.date).localeCompare(String(b.date)) ||
  pad(a.srNo).localeCompare(pad(b.srNo));

/*
 * One run (`group`) on the balances left by earlier runs (`used`, updated in place).
 *   flows     [{ id, companyCode, sanctionNo, disbursementNo, customer, flowType, flowName,
 *               dueDate, amount, allocated, priority }]   (amount, allocated in paise)
 *   receipts  [{ id, srNo, companyCode, sanctionNo, disbursementNo, customer, date,
 *               remaining }]                                (remaining in paise)
 *   gst       { cgst, sgst, igst }: the GST flow types
 * → { group, key, received (the run's receipts' money), allocated, unallocated, duesFound
 *   (open dues in scope before any money), rows }: each due that gets money, with
 *   dueAmount, priorAllocated, allocation, balance and pieces [{ receiptId, amount }]
 *   summing exactly to its allocation.
 */
function runOne(g, keyDate, flows, receipts, gst, used) {
  const sanctions = runSanctions(g);
  const gstType = new Map([[String(gst?.cgst || ""), "cgst"], [String(gst?.sgst || ""), "sgst"], [String(gst?.igst || ""), "igst"]].filter(([k]) => k));
  const dues = flows
    .filter((f) => dueInScope(f, g, sanctions) && String(f.dueDate) <= keyDate)
    .map((f) => {
      const prior = f.allocated + (used.flow.get(f.id) || 0);
      return { ...f, prior, balance: f.amount - prior };
    })
    .filter((d) => d.balance > 0)
    .sort(dueOrder);
  const pool = receipts
    .filter((r) => receiptInScope(r, g, sanctions) && String(r.date) <= keyDate)
    .map((r) => ({ ...r, customerLevel: !un(r.sanctionNo), avail: r.remaining - (used.receipt.get(r.id) || 0) }))
    .filter((r) => r.avail > 0)
    .sort(receiptOrder);
  const received = pool.reduce((a, r) => a + r.avail, 0);
  const oneDisbursement = !isCustomerRun(g) && !!un(g.disbursementNo);

  /* Up to `need` from the pool, oldest receipt first, each within its own scope. */
  function draw(due, need) {
    const pairs = [];
    let take = 0;
    for (const r of pool) {
      if (take >= need) break;
      if (r.avail <= 0) continue;
      if (un(r.sanctionNo) && un(r.sanctionNo) !== un(due.sanctionNo)) continue;
      if (!oneDisbursement && un(r.disbursementNo) && un(r.disbursementNo) !== un(due.disbursementNo)) continue;
      const t = Math.min(r.avail, need - take);
      r.avail -= t;
      take += t;
      pairs.push({ receipt: r, amount: t });
    }
    return { take, pairs };
  }
  /* Gives `refund` back to the receipts that paid `drawn`, in proportion (the last one
     takes the rounding remainder). */
  function giveBack(drawn, refund) {
    let assigned = 0;
    drawn.pairs.forEach((p, i) => {
      const back = i === drawn.pairs.length - 1 ? refund - assigned : Math.round((p.amount * refund) / drawn.take);
      if (i < drawn.pairs.length - 1) assigned += back;
      if (back <= 0) return;
      p.amount -= back;
      p.receipt.avail += back;
    });
    drawn.pairs = drawn.pairs.filter((p) => p.amount > 0);
    drawn.take -= refund;
  }
  const rows = [];
  /* The dues' rows for one draw: `parts` [[due, delta], …] in order, each due's pieces
     taken from the drawn receipts in turn, so every row's pieces sum exactly to its delta
     and every receipt gives exactly what was drawn from it. (The ABAP slices each receipt
     proportionally across the rows instead, which can attribute a paisa more to a receipt
     than it gave.) */
  function addRows(drawn, parts) {
    const left = drawn.pairs.map((p) => ({ id: p.receipt.id, amount: p.amount }));
    for (const [due, delta] of parts) {
      if (delta <= 0) continue;
      const pieces = [];
      let need = delta;
      for (const p of left) {
        if (need <= 0) break;
        const t = Math.min(p.amount, need);
        if (t <= 0) continue;
        p.amount -= t;
        need -= t;
        pieces.push({ receiptId: p.id, amount: t });
      }
      addRow(due, delta, pieces);
    }
  }
  function addRow(due, delta, pieces) {
    rows.push({
      flowId: due.id,
      companyCode: due.companyCode,
      sanctionNo: due.sanctionNo,
      disbursementNo: due.disbursementNo,
      customer: due.customer,
      dueDate: due.dueDate,
      flowType: due.flowType,
      flowName: due.flowName,
      priority: due.priority,
      dueAmount: due.amount,
      priorAllocated: due.prior,
      allocation: delta,
      balance: due.balance - delta,
      pieces,
    });
  }

  // One date, sanction and disbursement at a time, in due order.
  const dates = [];
  for (const d of dues) {
    const k = `${d.dueDate}|${pad(d.sanctionNo)}|${pad(d.disbursementNo)}`;
    if (dates.at(-1)?.k !== k) dates.push({ k, dues: [] });
    dates.at(-1).dues.push(d);
  }
  for (const { dues: day } of dates) {
    const taxes = {},
      others = [];
    for (const d of day) {
      const kind = gstType.get(String(d.flowType));
      if (kind && !taxes[kind]) taxes[kind] = d;
      else others.push(d);
    }
    const charge = others[0];
    const taxRows = ["cgst", "sgst", "igst"].map((k) => taxes[k]).filter(Boolean);
    if (charge && taxRows.length) {
      // A charge and its GST: one draw, then 9% to each GST row and the rest to the charge.
      const need = charge.balance + taxRows.reduce((a, t) => a + t.balance, 0);
      const drawn = draw(charge, need);
      if (drawn.take > 0) {
        let chargeTake;
        const taxTake = new Map();
        if (drawn.take >= need) {
          taxRows.forEach((t) => taxTake.set(t, t.balance));
          chargeTake = charge.balance;
        } else {
          taxRows.forEach((t) => taxTake.set(t, Math.min(Math.round((drawn.take * GST_RATE_PERCENT) / 100), t.balance)));
          chargeTake = drawn.take - [...taxTake.values()].reduce((a, v) => a + v, 0);
          if (chargeTake > charge.balance) {
            giveBack(drawn, chargeTake - charge.balance);
            chargeTake = charge.balance;
          }
        }
        addRows(drawn, [[charge, chargeTake], ...taxRows.map((t) => [t, taxTake.get(t)])]);
      }
      for (const d of others.slice(1)) {
        const drawn = draw(d, d.balance);
        if (drawn.take > 0) addRows(drawn, [[d, drawn.take]]);
      }
    } else {
      // No charge with GST on this date: each due in priority order.
      for (const d of day) {
        const drawn = draw(d, d.balance);
        if (drawn.take > 0) addRows(drawn, [[d, drawn.take]]);
      }
    }
  }
  for (const row of rows) {
    used.flow.set(row.flowId, (used.flow.get(row.flowId) || 0) + row.allocation);
    for (const p of row.pieces) used.receipt.set(p.receiptId, (used.receipt.get(p.receiptId) || 0) + p.amount);
  }
  const allocated = rows.reduce((a, r) => a + r.allocation, 0);
  return { group: g, key: groupKey(g), received, allocated, unallocated: received - allocated, duesFound: dues.length, rows };
}

/* The waterfall over `groups`, in order, on shared balances: money one run uses is not
   offered to the next (the server, which re-reads SAP between runs, runs one at a time). */
export function runWaterfall({ groups, keyDate, flows, receipts, gst }) {
  const used = { flow: new Map(), receipt: new Map() };
  return groups.map((g) => runOne(g, keyDate, flows, receipts, gst, used));
}

/* Has a receipt anything to pay as of the key date, in its own scope (its sanction and its
   disbursement when it names one; a customer-level receipt: its customer's sanctions)? */
export function hasOpenDue(r, keyDate, flows, customerSanctions = []) {
  const sanctions = new Set(un(r.sanctionNo) ? [un(r.sanctionNo)] : customerSanctions.map(un));
  return flows.some(
    (f) =>
      f.companyCode === r.companyCode &&
      sanctions.has(un(f.sanctionNo)) &&
      (!un(r.disbursementNo) || un(f.disbursementNo) === un(r.disbursementNo)) &&
      String(f.dueDate) <= keyDate &&
      f.amount - f.allocated > 0,
  );
}
/* Why a receipt cannot be allocated as of the key date, or "" when it can. */
export function blockReason(r, keyDate, flows, customerSanctions = []) {
  if (!keyDate) return "";
  if (String(r.date) > keyDate) return "Received after Key Date";
  if (!hasOpenDue(r, keyDate, flows, customerSanctions)) return "No dues till Key Date";
  return "";
}

/* The runs selected receipts make, in the order they are posted: one per company code,
   sanction and the receipt's own disbursement; customer-level receipts one per customer
   (with the customer's sanctions, from `sanctionsOf(companyCode, customer)`), after every
   sanction run. */
export function groupsFor(selected, sanctionsOf = () => []) {
  const seen = new Set(),
    sanctionRuns = [],
    customerRuns = [];
  for (const r of selected) {
    const g = un(r.sanctionNo)
      ? { companyCode: r.companyCode, sanctionNo: un(r.sanctionNo), disbursementNo: un(r.disbursementNo) }
      : { companyCode: r.companyCode, customer: un(r.customer), sanctions: sanctionsOf(r.companyCode, r.customer).map(un) };
    const k = groupKey(g);
    if (seen.has(k)) continue;
    seen.add(k);
    (un(r.sanctionNo) ? sanctionRuns : customerRuns).push(g);
  }
  return [...sanctionRuns, ...customerRuns];
}
