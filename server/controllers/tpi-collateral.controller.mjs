/*
 * A sanction's collateral as TPI receives it (human, 2026-11-02; 2026-11-03: sent only by
 * collateral pledging, pledging.controller.mjs):
 *
 *   GET  /api/tpi/collateral?companyCode=&srNo=   the body, read only (SanctionNo: SAP's
 *                                                 Sanction No, omitted when there is none)
 *
 * The POST that sent it to a "COLLATERAL" URL is gone (2026-11-03): the Collateral Pledging
 * stage sends this same body to TPI's pledging API, the one flow that sends collateral to TPI.
 *
 * The application is named by its SAP key (ZFS_LAS_WEB_T001 CompanyCode + SrNo), so one still
 * without a Sanction No can be named too. The body is always built here, from SAP as it is now
 * (services/tpi-collateral.mjs): nothing the screen sends goes into it.
 *
 * The market rate: no FSDB feed is connected (docs/integrations.md, FS DataBridge: no feed),
 * so a line's rate is the collateral value of one unit SAP holds on it (T003 CollateralValue,
 * the value the maker entered). RATE_SOURCE says so with every answer.
 */
import { sendJson } from "../http/response.mjs";
import { sapService } from "../integrations/sap/customer.mjs";
import { readCustomerDemat } from "../integrations/tpi-collateral.mjs";
import { DomainError } from "../services/index.mjs";
import { buildTpiCollateralRequest } from "../services/tpi-collateral.mjs";
import { loadWorkspace } from "../workspace/sap-workspace.mjs";

export const RATE_SOURCE = "ZFS_LAS_WEB_T003 CollateralValue (no FSDB market-rate feed is connected)";

const text = (v) => String(v ?? "").trim();
const unpadded = (v) => text(v).replace(/^0+(?=\d)/, "");

/* The checked body of application `p` with the customer's demat `account` (null when SAP holds
   none): buildTpiCollateralRequest, its 422 saying where the demat was looked for. `options`
   go to the builder (collateral pledging's sanctionNo). */
export function checkedCollateral(p, account, options = {}) {
  try {
    return buildTpiCollateralRequest(p, { ...options, dematOf: () => account?.dematId || "" });
  } catch (e) {
    if (e.status === 422 && !account)
      e.message += ` No customer request in SAP (LasWebTP) holds a Demat ID for customer ${unpadded(p.partner) || "(none)"}.`;
    throw e;
  }
}

/* The customer's demat account, read from SAP (LasWebTP). */
export const readDemat = (partner) => readCustomerDemat(sapService("lasWeb"), partner);

/*
 * The checked request for one application: { body, sanctionNoOmitted, sources, application }.
 * `deps` are the reads (the tests give their own): the workspace and the customer's demat
 * account. `options` go to the builder. `application` is the workspace's proposal, for the
 * caller; it is never sent.
 */
export async function tpiCollateralFor({ companyCode, srNo }, deps = {}, options = {}) {
  const { workspace = loadWorkspace, demat = readDemat } = deps;
  if (!text(companyCode) || !text(srNo)) throw new DomainError("Name the application by its company code and SAP request number (srNo).");
  const s = await workspace();
  const p = s.proposals.find((x) => x.companyCode === text(companyCode) && unpadded(x.sapSrNo) === unpadded(srNo));
  if (!p) throw new DomainError(`SAP holds no LAS application ${text(companyCode)}/${text(srNo)}.`, 404);
  const account = await demat(p.partner);
  const built = checkedCollateral(p, account, typeof options === "function" ? options(p) : options);
  return { ...built, sources: { rate: RATE_SOURCE, dematRequest: account?.requestId || "" }, application: p };
}

/* GET /api/tpi/collateral — the body, unsent. */
export async function getTpiCollateral({ res, url }) {
  const q = url.searchParams;
  const { application, ...out } = await tpiCollateralFor({ companyCode: q.get("companyCode"), srNo: q.get("srNo") });
  return sendJson(res, 200, out);
}
