/*
 * LAS's own New loan application and New drawdown forms in the Customer Onboarding portal (human,
 * 2026-11-16: "replicate the new sanction creation form and the new drawdown creation form exactly as
 * they are in LAS, even the dropdowns; the only field that differs is the customer: I am the customer,
 * so my name passes from the portal. The customer fills the form in the portal, it sits with the maker,
 * the maker passes it to the checker: the same cycle as LAS").
 *
 * The portal runs LAS's form code itself (supplier-portal-frontend/src/las/, a copy of src/forms and the
 * components they use); this file gives it what LAS's workspace gives LAS's screens, for one customer:
 *
 *   drawdown form context   the customer's approved sanctions (as the workspace's drawableSanctions), what
 *                           each may still draw (the snapshot's drawingPower), their earlier drawdowns (the
 *                           Product Type a further one inherits), the products and the customer record
 *   sanction                LAS's own proposalCreate, run by the same pipeline as the maker's
 *                           (controllers/command.controller.mjs runCommand: prepareCommand writes SAP's
 *                           T001 row, its T003 lines and its T005 fee, then command() applies the rules)
 *                           as the portal pseudo-user PORTAL (a maker for this one command), the customer
 *                           forced to the portal customer's SAP business partner, never Initiate Pledging:
 *                           the application waits at the maker's stage, as one a maker saved, and goes on
 *                           through LAS's own cycle (the maker's edit / Initiate Pledging, the checker).
 *                           LAS's rules run first on a throwaway copy, so a refused application writes
 *                           nothing to SAP. Its portal origin is kept as the other portal applications'
 *                           (workspace/portal-loan-origin-store.mjs): the Portal badge, "Applied through Portal".
 *
 * LAS's read APIs the forms call are mirrored for the portal by controllers/customer-portal-las-forms.controller.mjs.
 * In relay mode every SAP call here goes through the job relay as the technical user, in the portal's scope
 * (sap/client.mjs runPortalRead / runPortalLoanWrite).
 */
import { DomainError, command } from "../services/index.mjs";
import { drawable, pendingDrawdowns } from "../services/commands/loans.mjs";
import { cachedLookup } from "../services/lookup-cache.mjs";
import { drawingPower } from "../services/valuation.mjs";
import { loadWorkspace } from "../workspace/sap-workspace.mjs";
import { originKey, recordOrigin } from "../workspace/portal-loan-origin-store.mjs";
import { findSapCustomerForApplication } from "./portal-customer.mjs";
import { DEFAULT_PENAL_INTEREST } from "../../src/utils/penalInterest.js";
import { DEFAULT_COMPANY_CODE } from "../../src/utils/companyCode.js";
import { DEFAULTS, PORTAL_USER, makerTermsOf, portalIdOf } from "./portal-drawdowns.mjs";
import { OPEN, appOf, ownApplications, portalCompanyCode } from "./portal-loan-applications.mjs";
import { prepareCommand, sapLasSanctionService, sapService } from "./sap/customer.mjs";
import { lasSancService, prepareApplication, readBusinessPartners } from "./sap/lookups.mjs";
import { readCollateralMaster } from "./sap/security-class.mjs";

/* What the routes read: replaced by the tests (a seeded workspace, a known partner). */
export const deps = {
  loadWorkspace: () => loadWorkspace(),
  findPartner: (portalId) => findSapCustomerForApplication(portalId),
};

const text = (v) => String(v ?? "").trim();
const unpadded = (n) => text(n).replace(/^0+(?=\d)/, "");
/* A refusal the customer may read as it is (400, 409, 422); anything else becomes a plain 503. */
const refuse = (message, status = 400) => Object.assign(new DomainError(message, status), { customerSafe: true });
const NOT_SET_UP = "Your customer account is not set up for loans yet. Please try again once your onboarding is approved.";

/* The portal customer's SAP business partner, or a 422. Kept a few minutes: the forms ask for it on
   every pick list and price. */
const PARTNER_TTL_MS = 5 * 60 * 1000;
const partners = new Map();
export async function portalPartner(portalId) {
  const id = portalIdOf(portalId);
  const kept = partners.get(id);
  if (kept && Date.now() - kept.at < PARTNER_TTL_MS) return kept.partner;
  const partner = await deps.findPartner(id);
  if (!partner) throw refuse(NOT_SET_UP, 422);
  partners.set(id, { partner: String(partner), at: Date.now() });
  return String(partner);
}

const isOwn = (partner) => (p) => unpadded(p.partner) === unpadded(partner);

/*
 * The company code a customer's sanction application is booked under (Fees & Charges brief, 2026-11-23): the one their existing applications and
 * sanctions already carry in LAS, else the portal's configured one (portal-loan-applications.mjs portalCompanyCode). The customer never picks it:
 * the form shows it fixed, and createPortalSanction forces it again whatever the request says.
 */
export async function mappedCompanyCode(partnerNo, workspace) {
  const s = workspace || (await deps.loadWorkspace());
  const booked = (s?.proposals || []).filter(isOwn(partnerNo)).map((p) => text(p.companyCode)).find(Boolean);
  return booked || portalCompanyCode();
}
/* Mirrors the workspace model's drawableSanctions (src/state/workspaceModel.js) and the server's drawable. */
const isDrawable = (p) => drawable(p);

/* A sanction as LAS's drawdown form reads it (forms/workflowForms.js drawdown, forms/DrawdownCollateral.jsx). */
/* The sanction as the portal's drawdown form shows it. Its rate, calculation method and the drawdown's end date are
   LAS's, shown read-only (human, 2026-11-17): the same values createPortalDrawdown saves (makerTermsOf). */
const sanctionForForm = (p, s) => ({
  id: p.id,
  companyCode: p.companyCode,
  productId: p.productId,
  customerId: p.customerId,
  partner: p.partner,
  partnerDesc: p.partnerDesc,
  sanctionNo: p.sanctionNo,
  sanctionName: p.sanctionName,
  startDate: p.startDate,
  endDate: p.endDate,
  rate: makerTermsOf(s, p).rate,
  interestCalc: DEFAULTS.interestCalc,
  drawdownEndDate: makerTermsOf(s, p).endDate,
  frequency: p.frequency,
  stage: p.stage,
  returned: !!p.returned,
  currency: p.currency,
  loanType: p.loanType,
  requested: p.requested,
  sanction: p.sanction,
  collateralLines: (p.collateralLines || []).map((l) => ({ ...l })),
});

/*
 * GET drawdown form context: { proposals, requests, products, customers, drawingPower }, the workspace's
 * own shapes (src/state/workspaceModel.js reads them), for this customer's approved sanctions only.
 */
export async function portalDrawdownFormContext(portalId) {
  const partner = await portalPartner(portalId);
  const s = await deps.loadWorkspace();
  const own = s.proposals.filter(isOwn(partner));
  const open = own.filter(isDrawable);
  const ids = new Set(own.map((p) => p.id));
  const customerIds = new Set(own.map((p) => p.customerId).filter(Boolean));
  return {
    proposals: open.map((p) => sanctionForForm(p, s)),
    // Only what the form reads of the earlier drawdowns: the Product Type a further one inherits.
    requests: s.requests
      .filter((r) => r.type === "Drawdown" && ids.has(r.proposalId))
      .map((r) => ({ id: r.id, type: r.type, proposalId: r.proposalId, status: r.status, terms: { drawdownProduct: r.terms?.drawdownProduct || "" } })),
    products: (s.products || []).map((p) => ({ id: p.id, name: p.name })),
    customers: (s.customers || []).filter((c) => customerIds.has(c.id)).map((c) => ({ id: c.id, name: c.name, customerCode: c.customerCode })),
    // As the workspace snapshot (services/workspace.mjs snapshot): what each may still draw after the pending drawdowns.
    drawingPower: Object.fromEntries(
      open.map((p) => {
        try {
          return [p.id, Math.max(0, drawingPower(s, p) - pendingDrawdowns(s, p.id))];
        } catch (e) {
          console.error(`PORTAL_DRAWDOWN_POWER_FAILED sanction=${p.id}: ${e.message}`);
          return [p.id, 0];
        }
      }),
    ),
  };
}

/* Two submissions of one customer at once must not both pass the open-application check. */
const inFlight = new Set();

/* LAS's form body as proposalCreate takes it: the portal never chooses the customer, never initiates
   pledging and never edits an existing application. The customer's Purpose of loan (human, 2026-11-16) is
   the portal's own field: SAP's application row has no field for it, so it is kept with the portal origin
   (shown under "Applied through Portal") and never reaches proposalCreate. */
const PURPOSE_MAX = 500;
function formBody(form, partner, companyCode) {
  if (!form || typeof form !== "object" || Array.isArray(form)) throw refuse("The application is missing.");
  // Fees & Charges are the LAS maker's (human, 2026-11-16): never taken from the customer; the maker adds them in LAS.
  // So is the Penal interest (2026-11-17): the customer's value is ignored and the application takes the
  // default (utils/penalInterest.js), which the maker may change in LAS.
  const { id: _id, initiatePledging: _pledge, portalLoanApplicationId: _portal, partner: _partner, purpose: rawPurpose, fees: _fees, penalCharges: _penal, ...rest } = form;
  if (JSON.stringify(rest).length > 200000) throw refuse("The application is too large.");
  if (rawPurpose != null && typeof rawPurpose !== "string") throw refuse("The purpose of the loan must be text.");
  const purpose = text(rawPurpose).replace(/\s+/g, " ");
  if (purpose.length < 3) throw refuse("Enter the purpose of the loan (at least 3 characters).");
  if (purpose.length > PURPOSE_MAX) throw refuse(`The purpose of the loan can be at most ${PURPOSE_MAX} characters.`);
  // Customer and Company code are fixed (2026-11-23): whatever the request carried is replaced by the customer's own partner and mapped code.
  // The company code LAS lends in (9990), never the portal's: its form once sent SAP's first company code (0001),
  // where SAP has no TRM setup, so the facility could not be created.
  return { b: { ...rest, partner, companyCode, companyCode: DEFAULT_COMPANY_CODE, penalCharges: DEFAULT_PENAL_INTEREST }, purpose };
}

/* A DomainError of LAS's own rules (400) is the customer's to read; anything else is SAP's or ours. */
function asRefusal(e) {
  if (e instanceof DomainError && (e.status || 400) === 400) return refuse(e.message);
  return e;
}

/*
 * POST sanction: { portalId, body: <LAS's New loan application, as its form submits it> } → the App
 * (portal-loan-applications.mjs appOf). 400 LAS's own message, 409 one already open, 422 not set up.
 */
export async function createPortalSanction(request) {
  const portalId = portalIdOf(request?.portalId);
  if (inFlight.has(portalId)) throw refuse("Your loan application is already being submitted.", 409);
  inFlight.add(portalId);
  try {
    const partnerNo = await portalPartner(portalId);
    const service = sapLasSanctionService();
    const open = (await ownApplications(portalId, service)).find((x) => OPEN.includes(text(x.row.Status)));
    if (open) throw refuse("You already have a loan application in progress. You can apply again once it is decided.", 409);

    const s = await deps.loadWorkspace();
    // The partner as SAP's customer list (the form's Customer list) holds it.
    const known = s.sapRows?.partners ?? (await cachedLookup("businessPartners", () => readBusinessPartners()));
    const bp = (known || []).find(isOwn(partnerNo));
    if (!bp) throw refuse("Your customer record is not in SAP's customer list yet. Please try again later or contact your relationship manager.", 422);
    const { b, purpose } = formBody(request?.body, bp.partner, await mappedCompanyCode(partnerNo, s));

    // LAS's rules first, on a throwaway copy, with what prepareCommand would confirm, read without writing.
    const lines = Array.isArray(b.collateralLines) && b.collateralLines.length;
    let dryPre;
    try {
      const [found, collateralMaster] = await Promise.all([
        prepareApplication(b, lasSancService(), s.sapRows?.partners),
        lines ? (s.sapRows?.securities ?? readCollateralMaster(s, sapService("trmSecClass"), lasSancService(), s.sapRows?.partners)) : undefined,
      ]);
      dryPre = lines ? { ...found, collateralMaster } : found;
      command(structuredClone(s), PORTAL_USER, "proposalCreate", b, dryPre);
    } catch (e) {
      throw asRefusal(e);
    }

    // The maker's own pipeline: SAP first (T001, T003, T005), then the command on the workspace (audit).
    let pre;
    try {
      pre = await prepareCommand(s, PORTAL_USER, "proposalCreate", b);
    } catch (e) {
      console.error(`${e.audit || "SAP_COMMAND_FAILED"} proposalCreate portal=${portalId}: ${e.message}`);
      throw asRefusal(e);
    }
    if (!pre?.lasSanction?.srNo) throw new Error("SAP is not configured for loan applications (lasSanction): nothing was saved.");
    command(s, PORTAL_USER, "proposalCreate", b, pre);

    const { companyCode, srNo } = pre.lasSanction;
    const key = originKey(companyCode, srNo);
    const origin = {
      portalId,
      submittedAt: new Date().toISOString(),
      form: "las-proposal",
      purpose,
      collateral: [],
      remarks: "",
      requestedAmount: Number(b.requested) || null,
      tenureMonths: null,
      startDate: text(b.startDate),
      penalInterest: b.penalCharges,
    };
    try {
      await recordOrigin(key, origin);
    } catch (e) {
      // The application is in SAP and in the maker's queue all the same; only "Applied through Portal" is lost.
      console.error(`PORTAL_LOAN_ORIGIN_NOT_SAVED las=${key} portal=${portalId}: the application is in SAP (Status 01, maker's queue) but its portal origin was not recorded: ${e.message} Origin: ${JSON.stringify(origin)}`);
    }
    console.log(`PORTAL_SANCTION_CREATED las=${key} portal=${portalId} partner=${unpadded(bp.partner)} lines=${lines || 0} fee=${pre.feeRegistered ? "yes" : "no"}`);
    return appOf(key, origin, {
      Status: "01",
      Currency: "INR",
      StartDate: text(b.startDate),
      RequestedAmount: Number(b.requested) || 0,
      LoanType: "",
      PenalInterest: b.penalCharges,
    });
  } finally {
    inFlight.delete(portalId);
  }
}
