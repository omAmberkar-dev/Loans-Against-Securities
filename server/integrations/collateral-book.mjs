/*
 * The loans to monitor, read from SAP (collateral-monitor.mjs's SAP half). Browser-safe, so the
 * frontend reads it itself for the live valuation (human, 2026-11-13: "SAP call first via FE, then
 * the other 2 calls via BE"); the backend's daily run reads it through the tab as before.
 *
 *   readBook({ date })       SAP's half: { loans, masterOf, securities } as of `date`
 *   bookFromSap({...})       the same from SAP rows already read (the pure half, for the tests)
 *   bookOfParts({ loans, securities })  a book sent as JSON (no masterOf function), whole again
 */
import { loadWorkspace } from "../workspace/sap-workspace.mjs";
import { exposureOf, financeOf, dueRow } from "./customer-finance.mjs";
import { loansOf } from "../services/collateral-monitoring.mjs";
import { ALLOCATION_SET, gstTypesOf, readFlowTypes } from "./sap/allocation.mjs";
import { sapService } from "./sap/customer.mjs";
import { readAll } from "./sap/security-class.mjs";

const text = (v) => String(v ?? "").trim();
const unpadded = (v) => text(v).replace(/^0+(?=\d)/, "");

/* Limit Monitoring shows only the sanctions with a drawdown created in SAP (human, 2026-11-15: "the
   data must be only shown for the sanctions whose drawdowns are created"): loansOf's drawdowns are
   the requests SAP has a deal for. */
export const withDrawdowns = (loans) => (loans || []).filter((l) => (l.drawdowns || []).length > 0);

/* The collateral master by class, as the valuation looks a line up. */
export function bookOfParts({ loans, securities }) {
  const master = new Map((securities || []).map((m) => [unpadded(m.securityClass), m]));
  return { loans: loans || [], securities: securities || [], masterOf: (cls) => master.get(unpadded(cls)) || null };
}

/* The loans to monitor from SAP's rows already read (the pure half, for the tests): the workspace,
   the collateral master, every T008 due, the flow types and the GST flow types. */
export function bookFromSap({ s, securities, dues, types = new Map(), gst = {}, date }) {
  const { schedule } = financeOf({ partner: "", s, flows: [], types, gst, dues: dues.map(dueRow), receipts: null, history: null, today: date });
  return bookOfParts({ loans: loansOf(s, schedule, date, exposureOf), securities });
}

/* SAP's half: the loans to monitor, as of `date`, and the collateral master by class. */
export async function readBook({ date }) {
  const s = await loadWorkspace();
  const dues = await readAll(sapService("lasAllocation"), ALLOCATION_SET, "", "dues");
  const types = await readFlowTypes(sapService("trmMaster")).catch((e) => {
    console.error(`COLLATERAL_MONITOR_FLOW_TYPES_FAILED ${e.message}`);
    return new Map();
  });
  let gst = {};
  try {
    gst = gstTypesOf(sapService("lasAllocation"));
  } catch {
    // No GST flow types configured: GST dues read as fees, which count the same.
  }
  return bookFromSap({ s, securities: s.sapRows?.securities, dues, types, gst, date });
}

