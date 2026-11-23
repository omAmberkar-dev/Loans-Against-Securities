/*
 * Auto-settle (human, 2026-10-27): every LAS drawdown's TRM deal ends up settled. The
 * checker's Approve settles the deal (irate.mjs), but a refusal or a lost answer there leaves
 * the approval standing and the deal a contract (ActivityCategory "10"), its flows blocked
 * for posting; and the deals approved before 2026-10-15 were never settled. So the server
 * goes through SAP's LAS drawdowns (LasDrawdown rows with a TransactionNo) when it starts and
 * every SWEEP_MS after, and settles each deal still a contract, one at a time, through the
 * same Settle the Approve calls. Each deal is read before it is settled, so none is settled
 * twice, and a deal the Approve is settling at that moment is left to it. A refusal is
 * logged (SAP_DRAWDOWN_AUTOSETTLE_FAILED) and tried again on the next sweep.
 *
 * Disbursement (human, 2026-10-27): the Approve disburses the settled deal (disbursement.mjs).
 * A deal whose disbursement failed there, or was not yet due, is disbursed here, once due:
 * only deals from trmIrate.defaults.AutoDisburseFrom on (by company code, the first deal
 * number approved with disbursement; human, 2026-10-27: the deals approved before stay as
 * they are). A company code not listed is never disbursed here.
 *
 * Off when DRAWDOWN_AUTO_SETTLE is "off", or when SAP is not configured (no password: the
 * tests' servers).
 */
import { loadServices, odataErrorMessage, sapRequest } from "./client.mjs";
import { LAS_DRAWDOWN_SET } from "./drawdown.mjs";
import { instrumentPath, settleInstrument, settling } from "./irate.mjs";
import { readAll } from "./security-class.mjs";
import { disburseDeal, disbursing, documentsText } from "./disbursement.mjs";
import { loanPaidNotice } from "../event-notices.mjs";
import { canTell, tellCustomer } from "../portal-tell.mjs";

export const SWEEP_MS = 5 * 60 * 1000;
const CONTRACT = "10";
const str = (v) => String(v ?? "").trim();

/* Every LAS drawdown deal: [{ companyCode, deal, drawdownNo }], from SAP's LasDrawdown rows. */
async function drawdownDeals(service) {
  const rows = await readAll(service, LAS_DRAWDOWN_SET, `$select=CompanyCode,SrNo,TransactionNo&$filter=${encodeURIComponent("TransactionNo ne ''")}`, "drawdown list");
  return rows
    .filter((row) => str(row.TransactionNo))
    .map((row) => ({ companyCode: str(row.CompanyCode), deal: str(row.TransactionNo), drawdownNo: str(row.SrNo) }));
}

/* Whether the sweep disburses this deal: from its company code's AutoDisburseFrom deal on. */
const disbursesHere = (d, from = {}) => {
  const first = str(from[d.companyCode]);
  return !!first && Number(d.deal) >= Number(first);
};

async function tellDisbursed(disbursed, log, today, load) {
  try {
    // `load` is the workspace reader a test injects (services.loadWorkspace); the sweep reads SAP's own otherwise.
    const loadWorkspace = load || (await import("../../workspace/sap-workspace.mjs")).loadWorkspace;
    const s = await loadWorkspace();
    for (const d of disbursed) {
      const r = s.requests.find((x) => str(x.sapInstrument?.number).replace(/^0+/, "") === d.deal.replace(/^0+/, ""));
      const p = r && s.proposals.find((x) => x.id === r.proposalId);
      if (!p) continue;
      await tellCustomer(p.partner, loanPaidNotice({ companyCode: p.companyCode, srNo: r.sapSrNo, dealNo: d.deal, sanctionNo: p.sanctionNo, amount: r.amount, currency: p.currency, paidOn: today, customerName: p.partnerDesc }, "LAS"));
    }
  } catch (e) {
    log.error(`SAP_DRAWDOWN_PAYMENT_NOT_TOLD: ${e.message}`);
  }
}

/* One sweep: settles each LAS drawdown deal still a contract, and disburses the settled ones
   due (from AutoDisburseFrom on). Returns { checked, settled, disbursed, failed }. */
export async function settleDrawdowns(services, log = console, today) {
  const result = { checked: 0, settled: [], disbursed: [], failed: [] };
  const from = services.instrument.defaults?.AutoDisburseFrom;
  for (const d of await drawdownDeals(services.drawdown)) {
    if (!d.companyCode || settling.has(`${d.companyCode}/${d.deal}`)) continue;
    result.checked++;
    const read = await sapRequest(services.instrument, "GET", instrumentPath(d.companyCode, d.deal), "$select=ActivityCategory");
    if (read.status !== 200) {
      result.failed.push({ ...d, error: `not read (HTTP ${read.status}): ${odataErrorMessage(read.body)}` });
      continue;
    }
    if (str(read.body?.ActivityCategory) === CONTRACT) {
      try {
        const after = await settleInstrument({ companyCode: d.companyCode }, d.deal, services.instrument);
        result.settled.push({ ...d, activityCategory: after.activityCategory });
        log.log(`SAP_DRAWDOWN_AUTOSETTLED drawdown=${d.drawdownNo} deal=${d.companyCode}/${d.deal} category=${after.activityCategory || "?"}`);
      } catch (e) {
        result.failed.push({ ...d, error: e.message });
        continue;
      }
    }
    if (!services.flowPost || !disbursesHere(d, from) || disbursing.has(`${d.companyCode}/${d.deal}`)) continue;
    try {
      const done = await disburseDeal(d.companyCode, d.deal, services.flowPost, today);
      if (done.documents) {
        result.disbursed.push({ ...d, documents: done.documents });
        log.log(`SAP_DRAWDOWN_DISBURSED drawdown=${d.drawdownNo} deal=${d.companyCode}/${d.deal} documents=${documentsText(done.documents) || "none"}`);
      }
    } catch (e) {
      result.failed.push({ ...d, error: `not disbursed: ${e.message}` });
    }
  }
  // Each loan amount posted to Finance by this sweep (on its due date, after the Approve left it waiting): Payment of Loan, told to the
  // customer's Notification Center with its Loan Payment Advice. Never part of the sweep: a failure is logged.
  if (result.disbursed.length && canTell()) await tellDisbursed(result.disbursed, log, today, services.loadWorkspace);
  for (const f of result.failed) log.error(`SAP_DRAWDOWN_AUTOSETTLE_FAILED drawdown=${f.drawdownNo} deal=${f.companyCode}/${f.deal}: ${f.error}`);
  return result;
}

/* Starts the sweeps (at once, then every SWEEP_MS), unless switched off or SAP is not set up.
   Returns a stop function, or null when not started. */
export function startDrawdownSettler({ env = process.env, every = SWEEP_MS, log = console } = {}) {
  if (String(env.DRAWDOWN_AUTO_SETTLE || "").toLowerCase() === "off") return null;
  let services;
  try {
    const all = loadServices();
    services = { drawdown: all.get("lasDrawdown"), instrument: all.get("trmIrate"), flowPost: all.get("trmFlowPost") };
  } catch {
    return null;
  }
  if (!services.drawdown || !services.instrument || services.drawdown.unavailable || services.instrument.unavailable) return null;
  if (services.flowPost?.unavailable) services.flowPost = undefined;
  let running = false;
  const sweep = async () => {
    if (running) return;
    running = true;
    try {
      await settleDrawdowns(services, log);
    } catch (e) {
      log.error(`SAP_DRAWDOWN_AUTOSETTLE_FAILED sweep: ${e.message}`);
    } finally {
      running = false;
    }
  };
  sweep();
  const timer = setInterval(sweep, every);
  timer.unref();
  log.log(`Drawdown auto-settle: on, every ${Math.round(every / 60000)} min`);
  return () => clearInterval(timer);
}
