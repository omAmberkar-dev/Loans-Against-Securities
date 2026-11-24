/*
 * LAS's New loan application and New drawdown forms, run by the Customer Onboarding portal (human,
 * 2026-11-16; integrations/portal-las-forms.mjs). The portal's backend calls these with X-Portal-Key
 * and the signed-in customer's portal id:
 *
 *   GET  /api/customer-portal/las/<path>?portalId=…&…   one of LAS's own read APIs the forms call
 *                                                         (src/api/endpoints.js), answered by LAS's own
 *                                                         handler, so the answer is exactly what LAS's
 *                                                         screens get (MIRRORED below; any other 404).
 *                                                         The customer list holds only this customer.
 *   GET  /api/customer-portal/las-drawdown-context?portalId=   the drawdown form's workspace, theirs only
 *   POST /api/customer-portal/sanctions   { portalId, body }   LAS's proposalCreate as PORTAL → 201 { application }
 *
 * GETs run in the portal's read scope (app.mjs runPortalRead); the POST in its write scope (runPortalLoanWrite).
 */
import { readJsonBody } from "../http/request.mjs";
import { sendJson } from "../http/response.mjs";
import { createPortalSanction, mappedCompanyCode, portalDrawdownFormContext, portalPartner } from "../integrations/portal-las-forms.mjs";
import { portalReadFailure, runPortalLoanWrite } from "../integrations/sap/client.mjs";
import { DomainError } from "../services/index.mjs";
import { DEFAULT_COMPANY_CODE } from "../../src/utils/companyCode.js";
import { getFsdbRates, getFsdbTickers } from "./fsdb.controller.mjs";
import {
  getBusinessPartners,
  getCollateralMaster,
  getCompanyCodes,
  getFeeFlowTypes,
  getProductTypes,
  getSanctionCollateralTypes,
} from "./sap-lookup.controller.mjs";

export const LAS_MIRROR_PREFIX = "/api/customer-portal/las/";
const LOOKUPS_UNAVAILABLE = "This list cannot be loaded right now. Please try again in a little while.";
const SANCTION_NOT_SUBMITTED = "Your loan application could not be submitted right now. Please try again in a little while.";
const CONTEXT_UNAVAILABLE = "Your sanctions cannot be loaded right now. Please try again in a little while.";

const unpadded = (n) => String(n ?? "").trim().replace(/^0+(?=\d)/, "");

/* A LAS handler's JSON answer, without sending it: { status, body }. */
async function answerOf(handler, url) {
  const out = { status: 200, body: null };
  const res = {
    headersSent: false,
    writeHead(status) {
      out.status = status;
      return res;
    },
    setHeader() {},
    end(text) {
      out.body = text ? JSON.parse(text) : null;
    },
  };
  await handler({ res, url });
  return out;
}

/* The collateral master's ISINs: the only securities the forms price or name (FSDB). */
async function masterIsins(url) {
  const { body } = await answerOf(getCollateralMaster, url);
  return new Set((body?.records || []).map((r) => String(r.isin ?? "").trim().toUpperCase()).filter(Boolean));
}
async function ownIsinsOnly(handler, url) {
  const known = await masterIsins(url);
  const asked = url.searchParams.getAll("isin").map((i) => String(i).trim().toUpperCase());
  if (asked.some((i) => !known.has(i))) throw Object.assign(new DomainError("Only the collateral master's securities can be priced here.", 400), { customerSafe: true });
  return answerOf(handler, url);
}

/* LAS's read APIs the two forms call, by their path under /api/ (src/api/endpoints.js). */
export const MIRRORED = Object.freeze({
  // The Company code list holds only the one this customer's applications are booked under (the form shows it fixed, never as a choice).
  "sap/company-codes": async (url, partner) => {
    const [out, mapped] = await Promise.all([answerOf(getCompanyCodes, url), mappedCompanyCode(partner)]);
    return { ...out, body: { ...out.body, records: (out.body?.records || []).filter((c) => String(c.code ?? "").trim() === mapped) } };
  },
  // The form's Customer list: SAP's business partners, this customer's own record only.
  "sap/business-partners": async (url, partner) => {
    const out = await answerOf(getBusinessPartners, url);
    return { ...out, body: { ...out.body, records: (out.body?.records || []).filter((p) => unpadded(p.partner) === unpadded(partner)) } };
  },
  "sap/product-types": (url) => answerOf(getProductTypes, url),
  "sap/sanction-collateral-types": (url) => answerOf(getSanctionCollateralTypes, url),
  "sap/fee-flow-types": (url) => answerOf(getFeeFlowTypes, url),
  "sap/collateral-master": (url) => answerOf(getCollateralMaster, url),
  "fsdb/rates": (url) => ownIsinsOnly(getFsdbRates, url),
  "fsdb/tickers": (url) => ownIsinsOnly(getFsdbTickers, url),
});

/* The customer-safe refusal as it is; anything else logged and answered with `plain` (503). */
async function forCustomer(what, portalId, plain, fn) {
  try {
    return await fn();
  } catch (e) {
    if (e.customerSafe) throw e;
    // LAS's own validation of a request (e.g. "Ask for at most 50 ISINs") is the caller's to read.
    if (e instanceof DomainError && e.status === 400) throw e;
    console.error(`CUSTOMER_PORTAL_FAILED ${what} portal=${String(portalId ?? "").slice(0, 12)} reason=${portalReadFailure() || "SAP_ERROR"}: ${e.message}`);
    throw new DomainError(plain, 503);
  }
}

/* GET /api/customer-portal/las/<path>?portalId=… */
export async function getLasMirror({ res, url }) {
  const path = url.pathname.slice(LAS_MIRROR_PREFIX.length).replace(/\/+$/, "");
  const mirror = Object.hasOwn(MIRRORED, path) ? MIRRORED[path] : null;
  if (!mirror) throw new DomainError("Not found.", 404);
  const portalId = url.searchParams.get("portalId");
  const { status, body } = await forCustomer(`las-mirror ${path}`, portalId, LOOKUPS_UNAVAILABLE, async () => {
    const partner = await portalPartner(portalId);
    // LAS's handler sees the same query, less the portal's own parameter.
    const inner = new URL(url.href);
    inner.searchParams.delete("portalId");
    return mirror(inner, partner);
  });
  return sendJson(res, status, body);
}

/* GET /api/customer-portal/las-drawdown-context?portalId= */
export async function getLasDrawdownContext({ res, url }) {
  const portalId = url.searchParams.get("portalId");
  return sendJson(res, 200, await forCustomer("las-drawdown-context", portalId, CONTEXT_UNAVAILABLE, () => portalDrawdownFormContext(portalId)));
}

/* POST /api/customer-portal/sanctions — 201 { application } */
export async function postPortalSanction({ req, res }) {
  const body = await readJsonBody(req);
  const application = await runPortalLoanWrite(() => forCustomer("sanction", body?.portalId, SANCTION_NOT_SUBMITTED, () => createPortalSanction(body)));
  return sendJson(res, 201, { application });
}
