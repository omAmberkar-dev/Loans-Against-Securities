/*
 * Settles LAS drawdown deals that are still contracts (InterestRateInstrument
 * ActivityCategory "10"), one at a time, through the same Settle action the checker's
 * Approve now calls (server/integrations/sap/irate.mjs). Prints each deal's flows' posting
 * block before and after, so you can see SAP release them for posting (TBB1).
 * A deal that is no longer a contract is left as it is. WRITES TO SAP.
 *
 *   node --env-file-if-exists=.env tools/settle-deals.mjs 9990 70000010
 *   node --env-file-if-exists=.env tools/settle-deals.mjs 9990 70000000-70000015
 *
 * Needs the NIIF VPN tunnel, like every live call (the SAP password is built into server/integrations/sap/client.mjs).
 */
import { loadServices, odataErrorMessage, sapRequest } from "../server/integrations/sap/client.mjs";
import { instrumentPath, SETTLE_ACTION } from "../server/integrations/sap/irate.mjs";

const [companyCode, ...args] = process.argv.slice(2);
if (!companyCode || !args.length) {
  console.error("Usage: node --env-file-if-exists=.env tools/settle-deals.mjs <company code> <deal | from-to> ...");
  process.exit(1);
}
const deals = args.flatMap((a) => {
  const [from, to] = a.split("-").map(Number);
  return to ? Array.from({ length: to - from + 1 }, (_, i) => String(from + i)) : [a];
});
const services = loadServices();
const irate = services.get("trmIrate"),
  flows = services.get("trmFlowPost");
for (const s of [irate, flows]) if (s.unavailable) throw new Error(s.unavailable);

async function blocks(deal) {
  const filter = encodeURIComponent(`CompanyCode eq '${companyCode}' and FinancialTransaction eq '${deal}'`);
  const r = await sapRequest(flows, "GET", "TreasuryFlow", `$select=FinTransFlowPostingBlkgReason,FinTransFlowPostingRelease&$filter=${filter}`);
  const by = {};
  for (const x of r.body?.value || []) {
    const k = `block ${x.FinTransFlowPostingBlkgReason}, released ${x.FinTransFlowPostingRelease}`;
    by[k] = (by[k] || 0) + 1;
  }
  return Object.entries(by)
    .map(([k, n]) => `${n} flows ${k}`)
    .join("; ") || "no flows";
}

for (const deal of deals) {
  const path = instrumentPath(companyCode, deal);
  const before = await sapRequest(irate, "GET", path, "$select=ActivityCategory,ActiveStatus");
  if (before.status !== 200) {
    console.log(`${deal}: not read (HTTP ${before.status}) ${odataErrorMessage(before.body)}`);
    continue;
  }
  console.log(`${deal}: category ${before.body.ActivityCategory}, status ${before.body.ActiveStatus}; ${await blocks(deal)}`);
  if (before.body.ActivityCategory !== "10") {
    console.log(`${deal}: not a contract any more, left as it is`);
    continue;
  }
  const res = await sapRequest(irate, "POST", `${path}/${SETTLE_ACTION}`, "", {});
  if (res.status < 200 || res.status > 299) {
    console.log(`${deal}: SAP refused the settlement (HTTP ${res.status}): ${odataErrorMessage(res.body)}`);
    continue;
  }
  const notes = (res.body?.SAP__Messages || []).map((m) => m.message).join(" | ");
  console.log(`${deal}: settled, category ${res.body?.ActivityCategory}, status ${res.body?.ActiveStatus}${notes ? ` (${notes})` : ""}`);
  console.log(`${deal}: after: ${await blocks(deal)}`);
}
