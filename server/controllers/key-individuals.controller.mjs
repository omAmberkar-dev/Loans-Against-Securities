/*
 * GET /api/key-individuals?requestId= : the key individuals of a customer request, read from SAP (ZFS_LAS_WEB_T023,
 * integrations/sap/key-individuals.mjs), for the form's Edit and the request popups. A SAP route, run by the frontend
 * like the customer documents'. They are written with the request itself (vendor-submit.controller.mjs). 200
 * { keyIndividuals: [{ rowNo, pan, name, aadhaar (masked), mobile, address, panVerified, panVerifiedAt, verifiedPan }] }.
 */
import { sendJson } from "../http/response.mjs";
import { listKeyIndividuals } from "../integrations/sap/key-individuals.mjs";
import { sapService } from "../integrations/sap/customer.mjs";

export async function getKeyIndividuals({ res, url }) {
  const rows = await listKeyIndividuals(sapService("lasKeyInd"), url.searchParams.get("requestId") || "");
  // SAP's own ETag and row key are for the save, not the screens.
  return sendJson(res, 200, { keyIndividuals: rows.map(({ etag, sapRowNo, ...row }) => row) });
}
