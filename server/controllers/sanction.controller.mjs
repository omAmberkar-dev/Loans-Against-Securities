import { sendJson } from "../http/response.mjs";
import { sanctionRecords } from "../integrations/sap/loan-sanction.mjs";
import { valuation } from "../services/valuation.mjs";
import { loadWorkspace } from "../workspace/sap-workspace.mjs";

/* GET /api/sanctions — the Applications & sanctions records (SanctionSet shape): SAP's
   rows (ZFS_LAS_WEB_T001 through LasSanction). */
export async function getSanctions({ res }) {
  const s = await loadWorkspace();
  return sendJson(res, 200, {
    source: "sap",
    records: sanctionRecords(s.sapRows.applications, s, (p) => valuation(s, p.id).outstanding),
  });
}
