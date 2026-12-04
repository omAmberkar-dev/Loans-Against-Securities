/*
 * Penal charges (DPD amounts) per deal, for the Invoice Report and its Other Flows line (2026-12-04). The calculation is dpd-charges.mjs
 * disbursementCharges (Book1.xlsx): the same function, on the same inputs, as the Statement of Account, so the figures agree.
 *
 *   dues      SAP's dues (ZFS_LAS_WEB_T008, one row each): principal and interest only, by the flow categories of config/dpd-policy.json
 *   receipts  the workspace's receipts with their allocation history (what each paid on each due)
 *   rate      the sanction's Penal interest (% p.a.), per deal
 *   keyDate   the day the amounts are worked out to (the report's day); a due not overdue by then holds nothing
 *
 * penalByDeal returns, per deal: { available, reason, incomplete, total, byDue }. `byDue` maps "<pay date>|<flow type>" (the key SAP names
 * a due by) to the penal amount of that due up to the key date, in rupees; a deal with no rate, or whose allocation history could not be
 * read, is `available: false` with the reason and no amounts: never a 0 that looks calculated.
 *
 * The amount is calculated, not posted: nothing here writes to SAP (flow 1430 Loan: Penal Charges is not posted).
 */
import { disbursementCharges, isoDay } from "./dpd-charges.mjs";

export const PENAL_FLOW = "1430";
export const PENAL_FLOW_NAME = "Loan: Penal Charges";

const text = (v) => String(v ?? "").trim();
const un = (v) => text(v).replace(/^0+(?=\d)/, "");
const paise = (v) => Math.round(Number(v || 0) * 100);
const rupees = (p) => p / 100;

/* The due's key as SAP's allocation history names it. */
export const dueKey = (payDate, flowType) => `${payDate}|${text(flowType)}`;

/*
 * `t008` the dues rows; `deals` [{ deal, penalRate }]; `categoryOf(flowType)` a flow type's category; `policy` config/dpd-policy.json.
 * Resolves to a Map by deal number.
 */
export function penalByDeal({ t008 = [], receipts = [], companyCode = "", deals = [], keyDate, categoryOf = () => "", policy = {} }) {
  const set = (l) => new Set((l || []).map(String));
  const principal = set(policy.principalCategories),
    interest = set(policy.interestCategories);
  const kindOf = (flowType) => {
    const c = categoryOf(text(flowType));
    return principal.has(c) ? "principal" : interest.has(c) ? "interest" : "";
  };
  const out = new Map();
  for (const { deal, penalRate } of deals) {
    const d = un(deal);
    if (penalRate === null || penalRate === undefined || penalRate === "") {
      out.set(d, { available: false, reason: "The sanction has no penal interest rate in SAP.", incomplete: false, total: null, byDue: new Map() });
      continue;
    }
    const dues = t008
      .filter((f) => un(f.ZdisburseRfha) === d && kindOf(f.Zflow))
      .map((f) => ({
        dueDate: isoDay(f.ZdueDate) || isoDay(f.ZpayDate),
        payDate: isoDay(f.ZpayDate) || isoDay(f.ZdueDate),
        flowType: text(f.Zflow),
        kind: kindOf(f.Zflow),
        amount: Math.abs(Number(f.Zamt) || 0),
        paid: rupees(f.ZaFull === true ? Math.abs(paise(f.Zamt)) : Math.max(0, paise(f.ZaAmt))),
        instalment: un(f.ZtransFlow),
      }));
    const charges = disbursementCharges({ dues, receipts, companyCode, disbursementNo: d, keyDate, rate: penalRate });
    if (!charges.available) {
      out.set(d, { available: false, reason: charges.reason, incomplete: false, total: null, byDue: new Map() });
      continue;
    }
    const byDue = new Map();
    for (const i of charges.instalments) {
      const k = dueKey(i.payDate, i.flowType);
      byDue.set(k, Math.round(((byDue.get(k) || 0) + (i.toDateAmount || 0)) * 100) / 100);
    }
    out.set(d, { available: true, reason: "", incomplete: !!charges.incomplete, total: Math.round(charges.toDateAmount * 100) / 100, byDue });
  }
  return out;
}
