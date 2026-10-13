import { readWorkspace } from "../db/workspace.repository.mjs";
import { sendJson } from "../http/response.mjs";
import { sapLasSanctionService } from "../integrations/sap/customer.mjs";
import {
  readLasSanctionRows,
  sanctionRecords,
} from "../integrations/sap/loan-sanction.mjs";
import { valuation } from "../services/valuation.mjs";

/* GET /api/sanctions — the Applications & sanctions records (SanctionSet shape): SAP's
   rows (ZFS_LAS_WEB_T001 through LasSanction). */
export async function getSanctions({ res }) {
  const s = readWorkspace();
  const service = sapLasSanctionService();
  const rows = await readLasSanctionRows(service);
  return sendJson(res, 200, {
    source: "sap",
    records: sanctionRecords(rows, s, (p) => valuation(s, p.id).outstanding),
  });
}
