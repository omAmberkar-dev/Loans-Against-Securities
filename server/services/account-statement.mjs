/*
 * Statement of Account (Reports & audit, human 2026-11-19): one facility's account over a period,
 * every entry dated, with what each did to the balances and where the balance stood after it. Built
 * on what LAS already reads, nothing stored:
 *
 *   disbursement    a T008 flow of the paid-out category (10): principal goes up on its pay date
 *   interest        a T008 flow of the interest category (20), charged on its due date
 *   other charges   every other T008 flow (fees, GST), charged on its due date
 *   principal due  a T008 principal flow: the instalment falls due. The principal is outstanding
 *                   already, so it moves no balance; the row shows it in the Due column
 *   penal interest  LAS's DPD amounts (dpd-charges.mjs) at the sanction's penal rate: one entry per
 *                   month in which dues were overdue, dated the month's last day (or the period's end).
 *                   SAP holds no penal flow and no penal receipt, so these are LAS's figures and
 *                   nothing is ever shown repaid
 *   repayment       what an approved receipt paid on a due (SAP's allocation history, T013), on the
 *                   receipt's date, with its UTR; and, where T008 records more paid on a due than the
 *                   history accounts for, that remainder, dated by T008's allocation and marked
 *                   `approximate`
 *
 * Four balances are kept: principal, interest, penal, other charges (outstanding = charged − repaid;
 * principal = disbursed − repaid). Each entry shows its movement of each and the total after it.
 * The rows are those dated in [from, to]; the balances before `from` open the statement. Every figure
 * is worked in paise and returned in rupees. Pure: the controller reads SAP and passes the rows in.
 */
import { DomainError } from "./errors.mjs";
import { disbursementCharges, isoDay, paymentCounts } from "./dpd-charges.mjs";

const text = (v) => String(v ?? "").trim();
const un = (v) => text(v).replace(/^0+(?=\d)/, "");
const paise = (v) => Math.round(Number(v || 0) * 100);
const rupees = (p) => p / 100;
const SANCTION_NO = /^[A-Za-z0-9]{1,13}$/;

/* The request, checked: the facility's sanction no. and the period (both ends inclusive). */
export function statementQuery(q = {}) {
  const problems = [];
  const sanction = text(q.sanction),
    from = isoDay(text(q.from)),
    to = isoDay(text(q.to));
  if (!sanction) problems.push("Select the facility.");
  else if (!SANCTION_NO.test(sanction)) problems.push("Sanction No. must be letters and digits only, at most 13.");
  if (!from) problems.push("From date is mandatory.");
  if (!to) problems.push("To date is mandatory.");
  if (from && to && from > to) problems.push("From date is after the To date.");
  if (problems.length) throw new DomainError(problems.join(" "));
  return { sanction, from, to };
}

const lastDayOf = (ym) => new Date(Date.UTC(Number(ym.slice(0, 4)), Number(ym.slice(5, 7)), 0)).toISOString().slice(0, 10);
const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
const monthName = (ym) => `${MONTHS[Number(ym.slice(5, 7)) - 1]} ${ym.slice(0, 4)}`;
/* Within one date: disbursement, then what falls due, then penal, then the money received. */
const ORDER = { disbursement: 0, interest: 1, charge: 1, principal: 2, penal: 3, repayment: 4 };
const BUCKET = { disbursement: "principal", principal: "principal", interest: "interest", charge: "charges", penal: "penal" };

/*
 * `flows` T008 rows; `receipts` the workspace's (with allocationHistory); `categoryOf(flowType)` a flow
 * type's category; `policy` the flow categories (config/dpd-policy.json); `account` the facility as the
 * controller read it { deals: [TRM deal numbers], companyCode, ... }, passed through to the result;
 * `rateOf(deal)` the penal rate (% p.a.) of a deal's sanction.
 */
export function buildStatement({ flows, receipts = [], query, categoryOf, policy, account, rateOf = () => null }) {
  const { from, to } = query;
  const set = (l) => new Set((l || []).map(String));
  const paidOut = set(policy.paidOutCategories ?? ["10"]),
    principalCats = set(policy.principalCategories),
    interestCats = set(policy.interestCategories);
  const deals = new Set((account.deals || []).map(un));
  const mine = flows.filter((f) => deals.has(un(f.ZdisburseRfha)));
  const events = [];
  let seq = 0;
  const add = (e) => events.push({ ...e, seq: seq++ });
  const kindOf = (flowType) => {
    const c = categoryOf(text(flowType));
    return paidOut.has(c) ? "disbursement" : principalCats.has(c) ? "principal" : interestCats.has(c) ? "interest" : "charge";
  };

  // What each due holds on the history's side, to find what T008 records beyond it.
  const dueKey = (deal, payDate, flowType) => `${un(deal)}|${payDate}|${text(flowType)}`;
  const historyPaid = new Map();
  let historyUnknown = false;
  for (const x of receipts) {
    if (!paymentCounts(x)) continue;
    if (x.allocationHistory === null || x.allocationHistory === undefined) {
      historyUnknown = true;
      continue;
    }
    for (const h of x.allocationHistory) {
      if (!deals.has(un(h.disbursementNo))) continue;
      const amount = paise(h.amount);
      if (!(amount > 0)) continue;
      const k = dueKey(h.disbursementNo, h.payDate, h.flowType);
      historyPaid.set(k, (historyPaid.get(k) || 0) + amount);
      add({
        kind: "repayment",
        bucket: BUCKET[kindOf(h.flowType)],
        date: isoDay(x.date) || isoDay(h.date),
        amount,
        deal: un(h.disbursementNo),
        particulars: `${text(h.flowName) || text(h.flowType)} repaid`,
        reference: text(x.utrNo) || (x.srNo ? `Receipt ${un(x.srNo)}` : ""),
        receiptNo: un(x.srNo),
      });
    }
  }

  for (const f of mine) {
    const kind = kindOf(f.Zflow);
    const deal = un(f.ZdisburseRfha),
      amount = Math.abs(paise(f.Zamt)),
      payDate = isoDay(f.ZpayDate),
      dueDate = isoDay(f.ZdueDate) || payDate,
      name = text(f.ZflowDesc) || text(f.Zflow);
    if (!amount) continue;
    if (kind === "disbursement") {
      add({ kind, bucket: "principal", date: payDate || dueDate, amount, deal, particulars: "Loan disbursement", reference: `Deal ${deal}` });
      continue;
    }
    add({
      kind,
      bucket: BUCKET[kind],
      date: dueDate,
      amount,
      deal,
      particulars: kind === "principal" ? `${name} due` : `${name} charged`,
      reference: `Deal ${deal} · ${text(f.Zflow)}${un(f.ZtransFlow) ? `-${un(f.ZtransFlow)}` : ""}`,
    });
    // Paid on this due beyond what the allocation history accounts for (or with no history at all).
    const paid = f.ZaFull === true ? amount : Math.max(0, paise(f.ZaAmt));
    const rest = paid - (historyPaid.get(dueKey(deal, payDate || dueDate, f.Zflow)) || 0);
    if (rest > 0) {
      historyPaid.set(dueKey(deal, payDate || dueDate, f.Zflow), (historyPaid.get(dueKey(deal, payDate || dueDate, f.Zflow)) || 0) + rest);
      add({
        kind: "repayment",
        bucket: BUCKET[kind],
        date: isoDay(f.ZallocDate) || isoDay(f.ZrecDate) || dueDate,
        amount: rest,
        deal,
        particulars: `${name} repaid`,
        reference: un(f.ZrecNo) ? `Receipt ${un(f.ZrecNo)}` : "SAP allocation",
        approximate: true,
      });
    }
  }

  // Penal interest: LAS's DPD amounts per deal as of the period's end, one entry a month.
  let penalNote = "";
  const penalByMonth = new Map();
  const rated = [...deals].filter((d) => rateOf(d) !== null && rateOf(d) !== undefined);
  if (!rated.length) penalNote = "No penal interest rate on the sanction in SAP, so no penal interest is shown.";
  for (const deal of rated) {
    const dues = mine
      .filter((f) => un(f.ZdisburseRfha) === deal && ["principal", "interest"].includes(kindOf(f.Zflow)))
      .map((f) => ({
        dueDate: isoDay(f.ZdueDate) || isoDay(f.ZpayDate),
        payDate: isoDay(f.ZpayDate) || isoDay(f.ZdueDate),
        flowType: text(f.Zflow),
        kind: kindOf(f.Zflow),
        amount: Math.abs(Number(f.Zamt) || 0),
        paid: rupees(f.ZaFull === true ? Math.abs(paise(f.Zamt)) : Math.max(0, paise(f.ZaAmt))),
        instalment: un(f.ZtransFlow),
      }));
    const charges = disbursementCharges({ dues, receipts, companyCode: account.companyCode, disbursementNo: deal, keyDate: to, rate: rateOf(deal) });
    if (!charges.available) {
      penalNote = charges.reason;
      continue;
    }
    for (const inst of charges.instalments)
      for (const p of inst.periods || []) {
        if (!(p.amount > 0)) continue;
        const ym = p.to.slice(0, 7);
        penalByMonth.set(`${deal}|${ym}`, (penalByMonth.get(`${deal}|${ym}`) || 0) + p.amount);
      }
  }
  for (const [k, amount] of penalByMonth) {
    const [deal, ym] = k.split("|");
    const date = lastDayOf(ym) < to ? lastDayOf(ym) : to;
    const p = paise(amount);
    if (p > 0) add({ kind: "penal", bucket: "penal", date, amount: p, deal, particulars: `Penal interest, ${monthName(ym)}`, reference: `Deal ${deal} · penal ${ym}` });
  }

  events.filter((e) => !e.date).forEach((e) => (e.date = from));
  events.sort((a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : ORDER[a.kind] - ORDER[b.kind] || a.seq - b.seq));

  // Walk the entries, keeping the four balances; those inside the period become rows.
  const bal = { principal: 0, interest: 0, penal: 0, charges: 0 };
  const total = () => bal.principal + bal.interest + bal.penal + bal.charges;
  const snapshot = () => ({ principal: rupees(bal.principal), interest: rupees(bal.interest), penal: rupees(bal.penal), charges: rupees(bal.charges), total: rupees(total()) });
  let opening = null;
  const rows = [];
  const repaidToDate = { principal: 0, interest: 0, penal: 0, charges: 0 };
  for (const e of events) {
    if (e.date > to) continue;
    if (!opening && e.date >= from) opening = snapshot();
    const before = total(),
      principalOpening = bal.principal;
    if (e.kind === "repayment") {
      bal[e.bucket] -= e.amount;
      repaidToDate[e.bucket] += e.amount;
    } else if (e.kind !== "principal") bal[e.bucket] += e.amount; // a principal due moves no balance
    if (e.date < from) continue;
    rows.push({
      date: e.date,
      kind: e.kind,
      particulars: e.particulars,
      reference: e.reference,
      deal: e.deal,
      approximate: e.approximate === true,
      due: e.kind === "principal" ? rupees(e.amount) : 0,
      principalOpening: rupees(principalOpening),
      disbursed: e.kind === "disbursement" ? rupees(e.amount) : 0,
      principalRepaid: e.kind === "repayment" && e.bucket === "principal" ? rupees(e.amount) : 0,
      interestCharged: e.kind === "interest" ? rupees(e.amount) : 0,
      interestRepaid: e.kind === "repayment" && e.bucket === "interest" ? rupees(e.amount) : 0,
      penalCharged: e.kind === "penal" ? rupees(e.amount) : 0,
      penalRepaid: 0,
      chargesCharged: e.kind === "charge" ? rupees(e.amount) : 0,
      chargesRepaid: e.kind === "repayment" && e.bucket === "charges" ? rupees(e.amount) : 0,
      balance: snapshot(),
      movement: rupees(total() - before),
    });
  }
  opening ||= snapshot();
  const closing = rows.length ? rows.at(-1).balance : opening;

  const sum = (k) => rupees(rows.reduce((s, r) => s + paise(r[k]), 0));
  const totals = Object.fromEntries(["due", "disbursed", "principalRepaid", "interestCharged", "interestRepaid", "penalCharged", "penalRepaid", "chargesCharged", "chargesRepaid", "movement"].map((k) => [k, sum(k)]));
  const refs = [];
  const seen = new Set();
  for (const r of rows) {
    const type = r.kind === "disbursement" ? "Disbursement" : r.kind === "repayment" && r.reference ? "Receipt" : "";
    if (type && r.reference && !seen.has(type + r.reference)) {
      seen.add(type + r.reference);
      refs.push({ type, reference: r.reference });
    }
  }
  return {
    account,
    period: { from, to },
    opening,
    rows,
    totals,
    closing,
    summary: {
      outstanding: closing,
      recovered: {
        principal: rupees(repaidToDate.principal),
        interest: rupees(repaidToDate.interest),
        penal: rupees(repaidToDate.penal),
        charges: rupees(repaidToDate.charges),
        total: rupees(repaidToDate.principal + repaidToDate.interest + repaidToDate.penal + repaidToDate.charges),
      },
    },
    references: refs,
    notes: {
      penal: penalNote,
      approximate: rows.some((r) => r.approximate) ? "Entries marked ~ come from SAP's allocation record, which holds the latest receipt only; their date and receipt may be the last one." : "",
      history: historyUnknown ? "SAP's allocation history could not be read for some receipts, so repayments rest on SAP's allocation record." : "",
    },
  };
}
