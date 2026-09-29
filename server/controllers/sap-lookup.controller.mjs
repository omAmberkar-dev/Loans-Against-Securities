import { sendJson } from "../http/response.mjs";
import {
  readBusinessPartners,
  readCompanyCodes,
} from "../integrations/sap/lookups.mjs";

/* GET /api/sap/company-codes — SAP companyCodeSet, for the loan application. */
export async function getCompanyCodes({ res }) {
  return sendJson(res, 200, { records: await readCompanyCodes() });
}

/* GET /api/sap/business-partners — SAP businessPartnerSet, the Customer list. */
export async function getBusinessPartners({ res }) {
  return sendJson(res, 200, { records: await readBusinessPartners() });
}
