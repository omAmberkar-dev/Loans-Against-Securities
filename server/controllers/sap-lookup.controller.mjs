import { readWorkspace } from "../db/workspace.repository.mjs";
import { sendJson } from "../http/response.mjs";
import { effectiveSapMode, sapService } from "../integrations/sap/customer.mjs";
import { lasDrawdownRecords, readDrawdowns } from "../integrations/sap/drawdown.mjs";
import { readFeeFlowTypes } from "../integrations/sap/fees.mjs";
import { pendingDrawdowns } from "../services/commands/loans.mjs";
import { drawingPower, valuation } from "../services/valuation.mjs";
import {
  lasSancService,
  readBusinessPartners,
  readCompanyCodes,
} from "../integrations/sap/lookups.mjs";
import {
  readCollateralMaster,
  readDrawdownProductTypes,
  readProductTypes,
  SANCTION_COLLATERAL_CATEGORIES,
} from "../integrations/sap/security-class.mjs";

/* GET /api/sap/company-codes — SAP companyCodeSet, for the loan application. */
export async function getCompanyCodes({ res }) {
  return sendJson(res, 200, { records: await readCompanyCodes() });
}

/* GET /api/sap/business-partners — SAP businessPartnerSet, the Customer list. */
export async function getBusinessPartners({ res }) {
  return sendJson(res, 200, { records: await readBusinessPartners() });
}

/* GET /api/sap/product-types — SAP's product types (ZFS_SD_TRMMASTER ProductType) a
   collateral master record can be created with. */
export async function getProductTypes({ res }) {
  return sendJson(res, 200, { records: await readProductTypes(sapService("trmMaster")) });
}

/* GET /api/sap/sanction-collateral-types — SAP's product types of the categories the loan
   application's Collateral type picks from (the form keeps Equity and MF's). */
export async function getSanctionCollateralTypes({ res }) {
  return sendJson(res, 200, { records: await readProductTypes(sapService("trmMaster"), SANCTION_COLLATERAL_CATEGORIES) });
}

/* GET /api/sap/fee-flow-types — the Fee/Charges flow types: SAP's (FlowType, contract
   type 5) of the codes configured in trmDealItem.defaults.FeeFlowTypes. */
export async function getFeeFlowTypes({ res }) {
  const codes = sapService("trmDealItem").defaults?.FeeFlowTypes || [];
  return sendJson(res, 200, { records: await readFeeFlowTypes(sapService("trmMaster"), codes) });
}

/* GET /api/sap/drawdown-product-types — SAP's loan product types (ZFS_SD_TRMMASTER
   ProductType, category 550) a drawdown is made with. */
export async function getDrawdownProductTypes({ res }) {
  return sendJson(res, 200, { records: await readDrawdownProductTypes(sapService("trmMaster")) });
}

/* GET /api/sap/collateral-master — SAP's security classes with LAS's ISIN and LTV.
   A read, so it goes to SAP whatever SAP_MODE says, like the pick lists. */
export async function getCollateralMaster({ res }) {
  return sendJson(res, 200, {
    records: await readCollateralMaster(readWorkspace(), sapService("trmSecClass"), lasSancService()),
  });
}

/*
 * GET /api/sap/drawdowns — the checker's drawdowns. Live mode: SAP's LasDrawdown rows
 * with their facility and partner from SAP (drawdown.mjs readDrawdowns); simulation: LAS's
 * own requests in the same shape. Utilised is the facility's outstanding; Available is
 * what it may draw before this request (drawing power is net of it while pending).
 */
export async function getDrawdowns({ res }) {
  const s = readWorkspace();
  const figures = {
    utilisation: (p) => valuation(s, p.id).outstanding,
    available: (p, r) =>
      Math.max(0, drawingPower(s, p) - pendingDrawdowns(s, p.id)) + (r?.status === "Pending" ? r.amount : 0),
  };
  if (effectiveSapMode() !== "live")
    return sendJson(res, 200, { source: "las", records: lasDrawdownRecords(s, figures) });
  const records = await readDrawdowns(
    s,
    { drawdown: sapService("lasDrawdown"), facility: sapService("trmFac"), partners: lasSancService() },
    figures,
  );
  return sendJson(res, 200, { source: "sap", records });
}
