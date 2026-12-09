import { sendJson } from "../http/response.mjs";
import { cachedLookup } from "../services/lookup-cache.mjs";
import { readCustomerDetails } from "../integrations/sap/bp-details.mjs";
import { readCustomerIdentity } from "../integrations/tpi-collateral.mjs";
import { optionalSapService, sapService } from "../integrations/sap/customer.mjs";
import { readDrawdowns } from "../integrations/sap/drawdown.mjs";
import { readTrmDeal } from "../integrations/sap/trm-deal.mjs";
import { readTrmFacility } from "../integrations/sap/trm-facility.mjs";
import { readFeeFlowTypes } from "../integrations/sap/fees.mjs";
import { readBook } from "../integrations/sap/allocation.mjs";
import { readPrepaymentBook, readPrepaymentPosting } from "../integrations/sap/prepayment.mjs";
import { pendingDrawdowns } from "../services/commands/loans.mjs";
import { drawingPower, valuation } from "../services/valuation.mjs";
import { loadWorkspace } from "../workspace/sap-workspace.mjs";
import {
  lasSancService,
  readBusinessPartners,
  readCompanyCodes,
} from "../integrations/sap/lookups.mjs";
import {
  readAll,
  readCollateralMaster,
  readDrawdownProductTypes,
  readProductTypes,
  SANCTION_COLLATERAL_CATEGORIES,
} from "../integrations/sap/security-class.mjs";

/* GET /api/sap/customer-details?partner=[&identity=1] — a business partner's name, address and GSTIN,
   for its invoice PDF (bp-details.mjs). identity=1 (the Sanction Dossier) adds `identity`: its PAN,
   Aadhaar, Udyam and demat numbers from T009, masked (tpi-collateral.mjs readCustomerIdentity); null
   when T009 has no row or could not be read, and the details still answer. */
export async function getCustomerDetails({ res, url }) {
  const partner = url.searchParams.get("partner");
  const details = await readCustomerDetails(sapService("bp"), partner);
  if (url.searchParams.get("identity") !== "1") return sendJson(res, 200, { source: "sap", ...details });
  const identity = await readCustomerIdentity(sapService("lasWeb"), partner).catch((e) => {
    console.error(`CUSTOMER_IDENTITY_UNREAD partner=${partner}: ${e.message}`);
    return null;
  });
  return sendJson(res, 200, { source: "sap", ...details, identity });
}

/* GET /api/sap/product-type?code= — one TRM product type and its name (ZFS_SD_TRMMASTER
   ProductType), e.g. the sanction's LoanType for its Sanction Memo. */
export async function getProductType({ res, url }) {
  const code = String(url.searchParams.get("code") || "").trim().toUpperCase();
  if (!/^[A-Z0-9]{1,3}$/.test(code)) return sendJson(res, 400, { error: "Enter the product type (up to 3 characters)." });
  const rows = await readAll(sapService("trmMaster"), "ProductType", `$filter=${encodeURIComponent(`ProductType eq '${code}'`)}`, "product type");
  const r = rows.find((x) => String(x.ProductType || "").trim() === code);
  return sendJson(res, 200, { source: "sap", code, name: String(r?.ProductTypeName ?? "").trim() });
}

/* GET /api/sap/trm-deal?companyCode=&deal= — a drawdown's TRM deal as FTR_DISPLAY shows it,
   for the Drawdown No pop-up (trm-deal.mjs). trmPosVal is optional: without it the deal
   comes from the services LAS made it with. */
export async function getTrmDeal({ res, url }) {
  const optional = (key) => {
    try {
      return sapService(key);
    } catch {
      return null;
    }
  };
  const services = {
    position: optional("trmPosVal"),
    instrument: sapService("trmIrate"),
    dealItem: optional("trmDealItem"),
    flows: optional("trmFlowPost"),
    master: optional("trmMaster"),
    // A collateral line's purchase deal (the Purchase Transaction No.), human 2026-11-04.
    securityDeal: optional("trmSecDeal"),
  };
  const input = { companyCode: url.searchParams.get("companyCode"), deal: url.searchParams.get("deal") };
  return sendJson(res, 200, await readTrmDeal(services, input));
}

/* GET /api/sap/trm-facility?companyCode=&facility= — a sanction's TRM facility, for the
   Facility No / Sanction No pop-up (trm-facility.mjs), from the service LAS creates it with. */
export async function getTrmFacility({ res, url }) {
  const optional = (key) => {
    try {
      return sapService(key);
    } catch {
      return null;
    }
  };
  const input = { companyCode: url.searchParams.get("companyCode"), facility: url.searchParams.get("facility") };
  return sendJson(res, 200, await readTrmFacility(sapService("trmFac"), input, { flows: optional("trmFlowPost"), master: optional("trmMaster") }));
}

/* GET /api/sap/company-codes — SAP companyCodeSet, for the loan application. */
/* The pick lists below are SAP master data, shared for a few minutes (services/lookup-cache.mjs). */
export async function getCompanyCodes({ res }) {
  return sendJson(res, 200, { records: await cachedLookup("companyCodes", () => readCompanyCodes()) });
}

/* GET /api/sap/business-partners — SAP businessPartnerSet, the Customer list. */
export async function getBusinessPartners({ res }) {
  return sendJson(res, 200, { records: await cachedLookup("businessPartners", () => readBusinessPartners()) });
}

/* GET /api/sap/product-types — SAP's product types (ZFS_SD_TRMMASTER ProductType) a
   collateral master record can be created with. */
export async function getProductTypes({ res }) {
  return sendJson(res, 200, { records: await cachedLookup("productTypes", () => readProductTypes(sapService("trmMaster"))) });
}

/* GET /api/sap/sanction-collateral-types — SAP's product types of the categories the loan
   application's Collateral type picks from (the form keeps Equity and MF's). */
export async function getSanctionCollateralTypes({ res }) {
  return sendJson(res, 200, {
    records: await cachedLookup("sanctionCollateralTypes", () => readProductTypes(sapService("trmMaster"), SANCTION_COLLATERAL_CATEGORIES)),
  });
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

/* GET /api/sap/collateral-master — SAP's security classes with their ISIN and LTV
   (ZFS_LAS_WEB_T002). A read, like the pick lists. */
export async function getCollateralMaster({ res }) {
  return sendJson(res, 200, {
    records: await cachedLookup("collateralMaster", () => readCollateralMaster(null, sapService("trmSecClass"), lasSancService())),
  });
}

/*
 * GET /api/sap/drawdowns — the drawdowns: SAP's LasDrawdown rows with their facility and
 * partner from SAP (drawdown.mjs readDrawdowns). Utilised is the facility's outstanding; Available is
 * what it may draw before this request (drawing power is net of it while pending).
 */
export async function getDrawdowns({ res }) {
  const s = await loadWorkspace();
  const figures = {
    utilisation: (p) => valuation(s, p.id).outstanding,
    available: (p, r) =>
      Math.max(0, drawingPower(s, p) - pendingDrawdowns(s, p.id)) + (r?.status === "Pending" ? r.amount : 0),
  };
  const records = await readDrawdowns(
    s,
    // The User Defined schedules too, when ZFS_SD_LASREPAYSCH is configured.
    { drawdown: sapService("lasDrawdown"), facility: sapService("trmFac"), partners: lasSancService(), repaySchedule: optionalSapService("lasRepaySch") },
    figures,
  );
  return sendJson(res, 200, { source: "sap", records });
}

/*
 * GET /api/sap/allocation-book?companyCode= — the open dues of a company code that SAP's
 * action can pay (allocation.mjs readBook), for the checker's Confirm dialog.
 */
export async function getAllocationBook({ res, url }) {
  const s = await loadWorkspace();
  const flows = await readBook(s, { companyCode: url.searchParams.get("companyCode") }, { allocation: sapService("lasAllocation"), flows: optionalSapService("trmFlowPost") });
  return sendJson(res, 200, { source: "sap", flows });
}


/*
 * GET /api/sap/prepayment-book?companyCode= — a company code's disbursements, their
 * principal and interest dues (T008), the receipts with excess (T007) and the requests
 * pending (prepayment.mjs): everything the Prepayment screen works on.
 */
export async function getPrepaymentBook({ res, url }) {
  const s = await loadWorkspace();
  const book = await readPrepaymentBook(
    s,
    // asOf: the Prepayment Date, the dues a receipt's balance is kept for (today when none).
    // includeFuture=1: the Refund page also lists approved receipts dated after asOf (the Prepayment page does not).
    { companyCode: url.searchParams.get("companyCode"), asOf: url.searchParams.get("asOf"), includeFuture: url.searchParams.get("includeFuture") === "1" },
    { allocation: sapService("lasAllocation"), master: sapService("trmMaster"), request: sapService("lasPrepay"), flows: optionalSapService("trmFlowPost") },
  );
  // The receipts' SAP keys and the dues queue stay on the server.
  const bare = ({ sapKey, sapKeys, ...r }) => r;
  const { queue, ...shown } = book;
  return sendJson(res, 200, { source: "sap", ...shown, receipts: book.receipts.map(bare), requests: book.requests.map(bare), pending: book.pending.map(bare) });
}

/*
 * GET /api/sap/prepayment-posting?companyCode=&prepaymentNo= — what an approved prepayment
 * posted: its 1108 MainFlows on the TRM deal and the due each prepaid (prepayment.mjs).
 */
export async function getPrepaymentPosting({ res, url }) {
  const q = url.searchParams;
  const s = await loadWorkspace();
  const posting = await readPrepaymentPosting(
    s,
    { companyCode: q.get("companyCode"), prepaymentNo: q.get("prepaymentNo") },
    { allocation: sapService("lasAllocation"), master: sapService("trmMaster"), request: sapService("lasPrepay"), dealItem: sapService("trmDealItem") },
  );
  return sendJson(res, 200, { source: "sap", ...posting });
}
