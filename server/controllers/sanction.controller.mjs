import { readWorkspace } from "../db/workspace.repository.mjs";
import { sendJson } from "../http/response.mjs";
import { readSanctions } from "../integrations/sap/sanctions.mjs";

/* GET /api/sanctions — the Applications & sanctions records (SanctionSet shape). */
export function getSanctions({ res }) {
  return sendJson(res, 200, readSanctions(readWorkspace()));
}
