import { readWorkspace } from "../db/workspace.repository.mjs";
import { sendJson } from "../http/response.mjs";
import { sapLasSanctionService } from "../integrations/sap/customer.mjs";
import {
  readLasSanctionRows,
  sanctionRecords,
} from "../integrations/sap/loan-sanction.mjs";
import { readSanctions } from "../integrations/sap/sanctions.mjs";
import { valuation } from "../services/valuation.mjs";

/* GET /api/sanctions — the Applications & sanctions records (SanctionSet shape). Live
   mode reads SAP's rows (ZFS_LAS_WEB_T001 through LasSanction); simulation serves the
   sample records with the local applications. */
export async function getSanctions({ res }) {
  const s = readWorkspace();
  const service = sapLasSanctionService();
  if (!service) return sendJson(res, 200, readSanctions(s));
  const rows = await readLasSanctionRows(service);
  return sendJson(res, 200, {
    source: "sap",
    records: sanctionRecords(rows, s, (p) => valuation(s, p.id).outstanding),
  });
}
