/*
 * A customer's drawdown request from the Customer Onboarding portal (human, 2026-11-16): Customer →
 * LAS maker (verifies) → checker (approves). There is no second drawdown mechanism: the request is
 * LAS's own drawdownRequest (services/commands/loans.mjs: the sanction drawable, its dates, the
 * terms and their codes, the product's rules and blocks, the drawing power) run by the same
 * pipeline as the maker's (prepareCommand → createDrawdownRow → one LasDrawdown row, ZFS_LAS_WEB_T004,
 * Status 01; then command(), which audits it), as the portal pseudo-user PORTAL (a maker for this
 * one command). On top of LAS's checks, a portal request may not take the sanction's drawdowns past
 * its sanctioned amount (every drawdown not rejected, this one included).
 *
 * What SAP has no field for (that it came from the portal, whether the maker has forwarded it, a
 * return to the customer, the round and the remarks) is LAS's store (workspace/portal-drawdown-store.mjs).
 *
 *   maker    forward → stage "checker"; return to the customer (remark required) → SAP Status 04
 *            with the remark (LasDrawdown's Status / Remark, when configured), stage "returned";
 *            reject (reason required) → SAP Status 03, the existing reject path (decideDrawdownRow)
 *   customer resubmit of a returned request: LAS's drawdownResubmit rules, then a PATCH of the SAME
 *            LasDrawdown row (never a second POST) with the corrected terms and Status 01, stage
 *            "maker", round + 1
 *   checker  the existing Approve / Reject, refused while the request is with the maker or returned
 *            (integrations/portal-drawdown-guard.mjs)
 *
 * In relay mode the portal's SAP calls go through the job relay as the technical user, in the portal's
 * write scope (sap/client.mjs runPortalLoanWrite: LasDrawdown POST / PATCH only); the maker's through
 * their own tab.
 */
import { DRAWDOWN_PRODUCT_OPTIONS, drawdownBlock, productByKey, productOfLoanType, sanctionDrawdownProduct } from "../../src/utils/productTypes.js";
import { PORTAL_STAGES, portalDrawdownEndDate } from "../../src/utils/portalDrawdowns.js";
import { DomainError, command, round } from "../services/index.mjs";
import {
  CALC_METHODS,
  DRAWDOWN_FREQUENCIES,
  INTEREST_CATEGORIES,
  INTEREST_FREQUENCY,
  MONTH_END,
  REPAYMENT_FREQUENCIES,
  REPAYMENT_TYPES,
  drawable,
  keyOf,
  pendingDrawdowns,
} from "../services/commands/loans.mjs";
import { drawingPower } from "../services/valuation.mjs";
import { feesOf } from "../services/fees.mjs";
import { BELONGS_TO, buildFeeRow, checkOneFee, createFeeRow } from "./sap/fee-register.mjs";
import { loadWorkspace } from "../workspace/sap-workspace.mjs";
import { keyOfRequestId, loadPortalDrawdowns, portalDrawdownKey, updatePortalDrawdown } from "../workspace/portal-drawdown-store.mjs";
import { findSapCustomerForApplication } from "./portal-customer.mjs";
import { odataErrorMessage, sapRequest } from "./sap/client.mjs";
import { prepareCommand, sapService } from "./sap/customer.mjs";
import { closeCustomerRound, closeOpenRound, logPushback, PUSHBACK_TYPES, withdrawOpenRound } from "./sap/pushback-log.mjs";
import {
  buildLasDrawdownPayload,
  decideDrawdownRow,
  drawdownRowPath,
  remarksPropertyOf,
  repaymentFreqPropertyOf,
  repaymentTypePropertyOf,
  statusPropertyOf,
} from "./sap/drawdown.mjs";

/* What the routes read: replaced by the tests (a seeded workspace, a known partner). */
export const deps = {
  loadWorkspace: () => loadWorkspace(),
  findPartner: (portalId) => findSapCustomerForApplication(portalId),
};
/* Who raises a portal request in LAS: a maker for drawdownRequest / drawdownResubmit only. */
export const PORTAL_USER = Object.freeze({ username: "PORTAL", role: "maker" });

const text = (v) => String(v ?? "").trim();
const unpadded = (n) => text(n).replace(/^0+(?=\d)/, "");
/* A refusal the customer may read as it is (400, 404, 409, 422); anything else becomes a plain 503. */
const refuse = (message, status = 400) => Object.assign(new DomainError(message, status), { customerSafe: true });
const STATUS_TEXT = { "01": "Pending", "02": "Approved", "03": "Rejected", "04": "Returned for Correction" };
const list = (map) => Object.entries(map).map(([key, label]) => ({ key, label }));

/* The terms the portal sends, in the order LAS's own drawdown form asks them (forms/workflowForms.js). */
export const FIELDS = [
  { key: "drawdownProduct", label: "Product Type", type: "select", required: true },
  { key: "startDate", label: "Drawdown start date", type: "date", required: true },
  { key: "endDate", label: "Drawdown end date", type: "date", required: true },
  { key: "amount", label: "Drawdown amount", type: "amount", required: true },
  { key: "interestCategory", label: "Interest category", type: "select", required: true },
  // The LAS maker's (human, 2026-11-17): never required from the customer; set at Verify & forward.
  { key: "rate", label: "Interest rate (%)", type: "percent", required: false },
  { key: "frequency", label: "Interest frequency", type: "select", required: true },
  { key: "interestCalc", label: "Interest calculation method", type: "select", required: false },
  { key: "monthEnd", label: "Month end", type: "select", required: true },
  { key: "repaymentType", label: "Principal repayment type", type: "select", required: true },
  { key: "repaymentFreq", label: "Principal repayment frequency", type: "select", required: false },
];
/* LAS's form's defaults (forms/workflowForms.js): Fixed, Monthly, ACT/365, month end No. */
export const DEFAULTS = { interestCategory: "1", frequency: INTEREST_FREQUENCY, interestCalc: "3", monthEnd: "02", repaymentType: "", repaymentFreq: "" };
export const CHOICES = {
  interestCategories: list(INTEREST_CATEGORIES),
  // Every drawdown's interest is Monthly (human, 2026-11-12): the only one LAS takes.
  frequencies: [{ key: INTEREST_FREQUENCY, label: DRAWDOWN_FREQUENCIES[INTEREST_FREQUENCY] }],
  calcMethods: list(CALC_METHODS),
  monthEnd: list(MONTH_END),
  // User Defined needs a schedule grid LAS's form does not offer either; no product takes it.
  repaymentTypes: list(REPAYMENT_TYPES).filter((o) => o.key !== "04"),
  repaymentFrequencies: list(REPAYMENT_FREQUENCIES),
  products: DRAWDOWN_PRODUCT_OPTIONS.map((o) => ({ key: o.value, label: o.label, repaymentTypes: productByKey(o.value)?.repaymentTypes || [] })),
};

export function portalIdOf(v) {
  const id = text(v);
  if (!/^\d{1,10}$/.test(id)) throw refuse("portalId must be the portal's customer id (a number).");
  return id;
}

/* The customer's own applications (their SAP business partner's), and the sanctions among them (a Sanction No). */
const ownProposals = (s, partner) => s.proposals.filter((p) => unpadded(p.partner) === unpadded(partner));
const ownSanctions = (s, partner) => ownProposals(s, partner).filter((p) => p.sanctionNo);
const sanctionIdOf = (p) => p.id.replace("/", "-");
const earlierOf = (s, p, except) => s.requests.filter((r) => r.type === "Drawdown" && r.proposalId === p.id && r.status !== "Rejected" && r.id !== except);
const sanctioned = (p) => Number(p.sanction ?? p.requested) || 0;
const workspaceId = (key) => text(key).replace("-", "/");

/* A portal request on this sanction neither approved nor rejected in SAP. */
function openPortalRequest(s, store, p, except = "") {
  return Object.entries(store).some(([key, rec]) => {
    if (rec?.sanctionId !== p.id || key === except) return false;
    const r = s.requests.find((x) => x.id === workspaceId(key));
    return r && !["Approved", "Rejected"].includes(r.status);
  });
}

/*
 * What the customer never chooses (human, 2026-11-17): the interest rate and the interest calculation method are
 * the LAS maker's, set at Verify & forward (makerPortalDrawdownAction); the end date is 36 months from the
 * sanction's start date (portalDrawdownEndDate). A new request starts at the sanction's rate (its product's when SAP
 * holds none, as proposalCreate does) and LAS's default method, ACT/365; whatever the portal sends for them is ignored.
 */
export function makerTermsOf(s, p) {
  const product = (s.products || []).find((x) => x.id === p.productId);
  const rate = Number(p.rate) > 0 ? Number(p.rate) : Number(product?.rate) > 0 ? Number(product.rate) : null;
  return { rate, interestCalc: DEFAULTS.interestCalc, endDate: portalDrawdownEndDate(p.startDate, p.endDate) };
}

/* A sanction as the portal's form shows it. */
function sanctionOf(s, store, p) {
  const earlier = earlierOf(s, p);
  const drawn = round(earlier.reduce((a, r) => a + (Number(r.amount) || 0), 0));
  const first = sanctionDrawdownProduct(earlier, p.id);
  const product = first || productOfLoanType(p.loanType);
  let power = 0;
  if (drawable(p)) {
    try {
      power = drawingPower(s, p) - pendingDrawdowns(s, p.id);
    } catch (e) {
      console.error(`PORTAL_DRAWDOWN_POWER_FAILED sanction=${p.id}: ${e.message}`);
    }
  }
  // A request returned to the customer is theirs to correct: its resubmit replaces it, so it is not counted twice.
  const returned = earlier.filter((r) => store[keyOfRequestId(r.id)]?.stage === PORTAL_STAGES.returned).reduce((a, r) => a + (Number(r.amount) || 0), 0);
  const available = Math.max(0, round(Math.min(sanctioned(p) - drawn + returned, power)));
  const blockReason = !drawable(p)
    ? "This sanction is not open for drawdowns."
    : drawdownBlock(first, earlier.length) ||
      (openPortalRequest(s, store, p) ? "You already have a drawdown request in progress on this sanction." : "") ||
      (available <= 0 ? "Nothing is left to draw on this sanction." : "");
  return {
    id: sanctionIdOf(p),
    sanctionNo: unpadded(p.sanctionNo),
    productType: { key: product?.key || "", label: product?.label || "" },
    currency: p.currency || "INR",
    sanctionedAmount: sanctioned(p),
    drawnAmount: drawn,
    availableAmount: available,
    startDate: p.startDate || "",
    endDate: p.endDate && p.endDate < "2999-12-31" ? p.endDate : "",
    // Shown, never entered, by the customer: the maker sets the rate and the method (makerTermsOf).
    rate: makerTermsOf(s, p).rate,
    interestCalc: CALC_METHODS[DEFAULTS.interestCalc],
    drawdownEndDate: makerTermsOf(s, p).endDate,
    drawable: !blockReason,
    blockReason,
  };
}

/* A workspace drawdown (drawdownFromSap) → the portal's Dd. */
export function ddOf(s, r, rec) {
  const p = s.proposals.find((x) => x.id === r.proposalId);
  const companyCode = p?.companyCode || text(r.id).split("/")[0];
  let stage, status;
  if (r.status === "Approved") [stage, status] = ["approved", "02"];
  else if (r.status === "Rejected") [stage, status] = ["rejected", "03"];
  else if (rec?.stage === PORTAL_STAGES.returned) [stage, status] = ["returned", "04"];
  // Pending (or pushed back by the checker to LAS's maker, which the customer sees as pending with the maker).
  else [stage, status] = [r.status === "Reversed" ? "maker" : rec?.stage === PORTAL_STAGES.checker || !rec ? "checker" : "maker", "01"];
  const t = r.terms || {};
  const last = (action) => [...(rec?.history || [])].reverse().find((h) => h.action === action)?.remark || "";
  return {
    id: portalDrawdownKey(companyCode, r.sapSrNo),
    sanctionId: p ? sanctionIdOf(p) : "",
    sanctionNo: unpadded(p?.sanctionNo || r.sanctionNo),
    amount: r.amount,
    currency: p?.currency || "INR",
    startDate: t.startDate || "",
    endDate: t.endDate || "",
    terms: {
      drawdownProduct: t.drawdownProduct || "",
      startDate: t.startDate || "",
      endDate: t.endDate || "",
      amount: r.amount,
      interestCategory: keyOf(INTEREST_CATEGORIES, t.interestCategory) || "",
      rate: t.rate ?? null,
      frequency: keyOf(DRAWDOWN_FREQUENCIES, t.frequency) || "",
      interestCalc: keyOf(CALC_METHODS, t.interestCalc) || "",
      monthEnd: keyOf(MONTH_END, t.monthEnd) || "",
      repaymentType: keyOf(REPAYMENT_TYPES, t.repaymentType) || "",
      repaymentFreq: keyOf(REPAYMENT_FREQUENCIES, t.repaymentFreq) || "",
    },
    status,
    statusText: STATUS_TEXT[status],
    stage,
    returnRemark: stage === "returned" ? last("return") : "",
    // A portal request's rejection reason, as the customer's loan applications give theirs; never an LAS-raised one's.
    decisionRemark: stage === "rejected" && rec ? text(r.reason) || last("reject") : "",
    transactionNo: r.sapInstrument?.number || "",
    // The Drawdown Memo, once approved: GET /api/customer-portal/documents/drawdown/<documentId>.
    documentId: stage === "approved" ? portalDrawdownKey(companyCode, r.sapSrNo) : "",
    submittedAt: rec?.submittedAt || r.createdAt || "",
    round: rec?.round || 1,
    source: rec ? "portal" : "las",
  };
}

/* The customer's body → drawdownRequest's, on their sanction. Fees & Charges are the LAS maker's, never the
   customer's (human, 2026-11-16: "don't show fees and charges for the customer, show it in the maker of LAS"):
   any fee the portal sends is dropped here; so are its rate, interest calculation method and end date
   (human, 2026-11-17: the maker's, and the sanction's start + 36 months: makerTermsOf). */
function lasBody(b, p, s) {
  const code = (k) => text(b?.[k]);
  const own = makerTermsOf(s, p);
  if (!own.endDate) throw refuse("This sanction has no start date in LAS yet, so the drawdown end date cannot be worked out. Please contact your relationship manager.", 422);
  return {
    proposalId: p.id,
    drawdownProduct: code("drawdownProduct"),
    startDate: code("startDate"),
    endDate: own.endDate,
    amount: b?.amount,
    interestCategory: code("interestCategory"),
    rate: own.rate,
    frequency: code("frequency"),
    interestCalc: own.interestCalc,
    monthEnd: code("monthEnd"),
    repaymentType: code("repaymentType"),
    ...(code("repaymentFreq") && { repaymentFreq: code("repaymentFreq") }),
  };
}

/* LAS's own rules on a throwaway copy (their message is the customer's 400), then the sanctioned
   limit. Returns the copy's request as LAS would save it (the resubmit's corrected one). */
function validate(s, p, b, action, requestId) {
  if (!b.drawdownProduct) throw refuse("Select the Product Type: Term Loan, Credit Line – Regular or Credit Line – Tranche Based.");
  const draft = structuredClone(s);
  if (requestId) {
    // The corrected request, as LAS's own Edit & Resubmit takes it: one returned for correction.
    const r = draft.requests.find((x) => x.id === requestId);
    r.status = "Reversed";
  }
  let id;
  try {
    ({ id } = command(draft, PORTAL_USER, action, requestId ? { ...b, id: requestId } : b));
  } catch (e) {
    if (e instanceof DomainError && (e.status || 400) === 400) throw refuse(e.message);
    throw e;
  }
  const amount = Number(b.amount);
  const drawn = earlierOf(s, p, requestId).reduce((a, r) => a + (Number(r.amount) || 0), 0);
  if (round(drawn + amount) > sanctioned(p))
    throw refuse(`The amount exceeds the sanctioned limit: ${round(drawn)} of ${sanctioned(p)} is already drawn or requested on this sanction, so at most ${Math.max(0, round(sanctioned(p) - drawn))} can be requested.`);
  return draft.requests.find((x) => x.id === (requestId || id));
}

/* Requests being handled, by customer: a double click cannot make two rows or two PATCHes. */
const inFlight = new Set();
async function once(portalId, fn) {
  if (inFlight.has(portalId)) throw refuse("Your drawdown request is already being submitted.", 409);
  inFlight.add(portalId);
  try {
    return await fn();
  } finally {
    inFlight.delete(portalId);
  }
}

async function customerOf(portalId) {
  const partner = await deps.findPartner(portalId);
  if (!partner) throw refuse("Your customer account is not set up for loans yet. Please try again once your onboarding is approved.", 422);
  return partner;
}

/* GET options */
export async function portalDrawdownOptions(portalId) {
  const partner = await deps.findPartner(portalId);
  const s = partner ? await deps.loadWorkspace() : null;
  const store = s ? await loadPortalDrawdowns() : {};
  return {
    sanctions: s ? ownSanctions(s, partner).map((p) => sanctionOf(s, store, p)) : [],
    choices: CHOICES,
    defaults: DEFAULTS,
    fields: FIELDS,
  };
}

/* GET list: every drawdown on the customer's sanctions, raised in the portal or in LAS, newest first. */
export async function listPortalDrawdowns(portalId) {
  const partner = await deps.findPartner(portalId);
  if (!partner) return [];
  const s = await deps.loadWorkspace();
  const store = await loadPortalDrawdowns();
  const own = new Set(ownSanctions(s, partner).map((p) => p.id));
  return s.requests
    .filter((r) => r.type === "Drawdown" && own.has(r.proposalId) && r.sapSrNo)
    .map((r) => ddOf(s, r, store[keyOfRequestId(r.id)]))
    .sort((a, b) => b.submittedAt.localeCompare(a.submittedAt) || Number(unpadded(b.id.split("-")[1])) - Number(unpadded(a.id.split("-")[1])));
}

/* POST: LAS's drawdownRequest, as PORTAL; its row's workflow in the store. */
export async function createPortalDrawdown(body) {
  const portalId = portalIdOf(body?.portalId);
  return once(portalId, async () => {
    const partner = await customerOf(portalId);
    const s = await deps.loadWorkspace();
    // Any of their own: one not approved is refused by LAS's own rule ("Only an approved sanction can be drawn.").
    const p = ownProposals(s, partner).find((x) => sanctionIdOf(x) === text(body?.sanctionId) || x.id === text(body?.sanctionId));
    if (!p) throw refuse("Select one of your approved sanctions.");
    if (openPortalRequest(s, await loadPortalDrawdowns(), p)) throw refuse("You already have a drawdown request in progress on this sanction.", 409);
    const b = lasBody(body, p, s);
    validate(s, p, b, "drawdownRequest");
    // The maker's own pipeline: SAP's row first (prepareCommand), then the command on the workspace (audit).
    const pre = await prepareCommand(s, PORTAL_USER, "drawdownRequest", b);
    const { id } = command(s, PORTAL_USER, "drawdownRequest", b, pre);
    const { companyCode, srNo } = pre.lasDrawdown;
    const key = portalDrawdownKey(companyCode, srNo);
    const now = new Date().toISOString();
    const record = {
      portalId,
      partner: unpadded(partner),
      sanctionId: p.id,
      sanctionNo: unpadded(p.sanctionNo),
      stage: PORTAL_STAGES.maker,
      round: 1,
      submittedAt: now,
      terms: b,
      history: [{ at: now, by: `portal:${portalId}`, action: "submit", remark: "", round: 1 }],
    };
    try {
      await updatePortalDrawdown(key, () => record);
    } catch (e) {
      // The row is in SAP (Status 01) all the same; without its record it looks LAS-raised to the checker.
      console.error(`PORTAL_DRAWDOWN_NOT_RECORDED las=${key} portal=${portalId}: the drawdown is in SAP (Status 01) but its portal workflow was not recorded: ${e.message} Record: ${JSON.stringify(record)}`);
    }
    console.log(`PORTAL_DRAWDOWN_CREATED las=${key} portal=${portalId} partner=${record.partner} sanction=${record.sanctionNo}`);
    const r = s.requests.find((x) => x.id === id);
    return ddOf(s, { ...r, id: `${companyCode}/${srNo}` }, record);
  });
}

/* The same LasDrawdown row, brought to the corrected request, with its ETag (a 412 is read and written once more). */
async function patchDrawdownRow(service, companyCode, srNo, body) {
  const path = drawdownRowPath(companyCode, srNo);
  for (let attempt = 1; ; attempt++) {
    const read = await sapRequest(service, "GET", path);
    const etag = read.body?.["@odata.etag"];
    if (read.status !== 200 || !etag) throw new DomainError(`SAP did not return drawdown ${srNo} with an ETag (HTTP ${read.status}).`, 502);
    const res = await sapRequest(service, "PATCH", path, "", body, { "if-match": etag });
    if (res.status >= 200 && res.status <= 299) return;
    if (res.status === 412 && attempt === 1) continue;
    throw new DomainError(`SAP did not take the corrected drawdown ${srNo}: ${odataErrorMessage(res.body, `HTTP ${res.status}.`)}`, 502);
  }
}

/* PUT: the customer's correction of a request returned to them. */
export async function resubmitPortalDrawdown(id, body) {
  const portalId = portalIdOf(body?.portalId);
  const key = keyOfRequestId(decodeURIComponent(text(id)));
  return once(portalId, async () => {
    const rec = (await loadPortalDrawdowns())[key];
    if (!rec || rec.portalId !== portalId) throw refuse("This drawdown request cannot be changed.", 409);
    if (rec.stage !== PORTAL_STAGES.returned) throw refuse("This drawdown request is not returned to you for correction.", 409);
    const partner = await customerOf(portalId);
    const s = await deps.loadWorkspace();
    const r = s.requests.find((x) => x.id === workspaceId(key));
    const p = r && ownSanctions(s, partner).find((x) => x.id === r.proposalId);
    if (!r || !p || ["Approved", "Rejected"].includes(r.status)) throw refuse("This drawdown request cannot be changed.", 409);
    const b = lasBody(body, p, s);
    // What LAS's own Edit & Resubmit saves (drawdownResubmit), PATCHed onto the same row: Status 01, remark answered.
    const corrected = validate(s, p, b, "drawdownResubmit", r.id);
    const service = sapService("lasDrawdown");
    const row = buildLasDrawdownPayload(p, corrected, statusPropertyOf(service), repaymentTypePropertyOf(service), repaymentFreqPropertyOf(service));
    delete row.CompanyCode;
    if (remarksPropertyOf(service) && statusPropertyOf(service)) row[remarksPropertyOf(service)] = "";
    await patchDrawdownRow(service, p.companyCode, r.sapSrNo, row);
    const nextRound = (rec.round || 1) + 1;
    const entry = { at: new Date().toISOString(), by: `portal:${portalId}`, action: "resubmit", remark: "", round: nextRound };
    const resubmitted = (cur) => ({ ...cur, stage: PORTAL_STAGES.maker, round: nextRound, terms: b, history: [...(cur.history || []), entry] });
    let saved;
    try {
      saved = await updatePortalDrawdown(key, (cur) => resubmitted(cur || rec));
    } catch (e) {
      saved = resubmitted(rec);
      console.error(`PORTAL_DRAWDOWN_NOT_RECORDED las=${key} portal=${portalId}: SAP holds the corrected drawdown (Status 01) but its resubmission was not recorded: ${e.message}`);
    }
    // The customer answered the maker's pushback: its round in SAP closes (03).
    await closeCustomerRound(PUSHBACK_TYPES.drawdown, r.id).catch((e) => console.error(`PUSHBACK_CLOSE_FAILED DRAWDOWN ${r.id}: ${e.message}`));
    console.log(`PORTAL_DRAWDOWN_RESUBMITTED las=${key} portal=${portalId} round=${saved.round}`);
    return ddOf(s, { ...corrected, status: "Pending" }, saved);
  });
}

/* For LAS's screens: every portal drawdown's record, by the workspace's id (<companyCode>/<SrNo>). */
export async function portalDrawdownOrigins() {
  return Object.fromEntries(Object.entries(await loadPortalDrawdowns()).map(([key, rec]) => [workspaceId(key), rec]));
}

/*
 * The maker's action on a portal request still with them: "forward" (verified, to the checker),
 * "return" (to the customer, remark required) or "reject" (reason required). The return and the
 * reject are LAS's existing decision on the row (decideDrawdownRow: Status 04 / 03 with the remark),
 * which runs requestDecide's rules on a throwaway copy; the maker takes it here for a portal request
 * only, so it is run under a checker's role for that one call.
 */
export async function makerPortalDrawdownAction(user, b) {
  if (!["maker", "admin"].includes(user?.role)) throw new DomainError("Only a maker can verify, return or reject a portal drawdown request.", 403);
  const action = text(b?.action);
  if (!["forward", "return", "reject"].includes(action)) throw new DomainError("Choose forward, return or reject.");
  const key = keyOfRequestId(b?.id);
  const rec = (await loadPortalDrawdowns())[key];
  if (!rec) throw new DomainError("This drawdown was not requested through the portal.", 404);
  if (rec.stage !== PORTAL_STAGES.maker) throw new DomainError("This portal drawdown request is no longer with the maker. Refresh the list.", 409);
  const remark = text(b?.remark);
  if (action === "return" && !remark) throw new DomainError("Enter the remark for the customer: a request is returned only with a remark.");
  if (action === "reject" && !remark) throw new DomainError("Enter the rejection reason.");
  const s = await deps.loadWorkspace();
  const r = s.requests.find((x) => x.id === workspaceId(key));
  if (!r) throw new DomainError(`SAP has no drawdown ${workspaceId(key)}.`, 404);
  if (r.status !== "Pending") throw new DomainError(`This drawdown is ${r.status} in SAP, so it cannot be ${action === "forward" ? "forwarded" : action === "return" ? "returned" : "rejected"}. Refresh the list.`, 409);
  const service = sapService("lasDrawdown");
  if (action === "reject" && !statusPropertyOf(service)) throw new DomainError("Rejecting a drawdown is not available yet: SAP's LasDrawdown has no status field to record it.");
  const now = new Date().toISOString();
  const entry = { at: now, by: user.username, action, remark, round: rec.round || 1 };
  const next = { ...rec, stage: { forward: PORTAL_STAGES.checker, return: PORTAL_STAGES.returned, reject: "rejected" }[action], history: [...(rec.history || []), entry] };
  const decider = { username: user.username, role: "checker" };
  if (action === "forward") {
    /* The Fee/Charges are the maker's (human, 2026-11-16: "don't show fees and charges for the customer, show
       it in the maker of LAS"): entered with Verify & forward, kept in ZFS_LAS_WEB_T005 under the Drawdown
       Request ID exactly as LAS's own drawdown form keeps them (fee-register.mjs), and posted on the deal at the
       checker's Approve. None is fine. */
    /* The interest rate and the interest calculation method are the maker's alone (human, 2026-11-17): set here,
       written to the same LasDrawdown row (only those two properties, so nothing else on it changes). */
    /* The rate and method the request sends; when it sends none (the maker's screen sends what it shows), the ones the
       drawdown already holds in SAP: the customer's own request carried them (human, 2026-11-21: the rate is passed from
       the portal, so Verify & forward must not ask for it again). */
    const t = r.terms || {};
    const sentRate = b?.rate === undefined || b?.rate === null || b?.rate === "" ? t.rate : b.rate;
    const rate = Number(sentRate);
    if (!Number.isFinite(rate) || rate < 0.01 || rate > 50) throw new DomainError("Enter the interest rate: above 0% and at most 50%.");
    const calcKey = text(b?.interestCalc) || keyOf(CALC_METHODS, t.interestCalc);
    if (!CALC_METHODS[calcKey]) throw new DomainError("Select the interest calculation method.");
    const fees = feesOf(b?.fees);
    checkOneFee(fees);
    if (Number(t.rate) !== rate || keyOf(CALC_METHODS, t.interestCalc) !== calcKey) {
      const p = s.proposals.find((x) => x.id === r.proposalId);
      if (!p) throw new DomainError(`The sanction of drawdown ${r.sapSrNo} is not in SAP.`, 404);
      await patchDrawdownRow(service, p.companyCode, r.sapSrNo, { InterestRate: rate, InterestCalculationMethod: calcKey });
      entry.terms = { rate, interestCalc: CALC_METHODS[calcKey], before: { rate: t.rate ?? null, interestCalc: t.interestCalc || "" } };
    }
    next.terms = { ...(rec.terms || {}), rate, interestCalc: calcKey };
    if (fees.length && (r.fees || []).length) throw new DomainError("This drawdown already has its Fee/Charge in SAP (ZFS_LAS_WEB_T005 holds one per drawdown).", 409);
    let fee = null;
    if (fees.length) {
      const p = s.proposals.find((x) => x.id === r.proposalId);
      await createFeeRow(sapService("lasFee"), buildFeeRow({ srNo: r.sapSrNo, belongsTo: BELONGS_TO.drawdown, sanctionNo: p?.sanctionNo, fee: fees[0], user }));
      fee = fees[0];
      entry.fee = fee;
    }
    try {
      await updatePortalDrawdown(key, (cur) => {
        if (cur?.stage !== PORTAL_STAGES.maker) throw new DomainError("This portal drawdown request is no longer with the maker. Refresh the list.", 409);
        return next;
      });
    } catch (e) {
      if (fee) console.error(`PORTAL_DRAWDOWN_FEE_SAVED_NOT_FORWARDED las=${key}: its Fee/Charge is in T005 but the request was not forwarded: ${e.message}`);
      throw e;
    }
    // A checker's pushback the maker answered by forwarding: its round closes.
    await closeOpenRound(PUSHBACK_TYPES.drawdown, r.id).catch((e) => console.error(`PUSHBACK_CLOSE_FAILED DRAWDOWN ${r.id}: ${e.message}`));
    return { message: `Verified and forwarded to the checker${fee ? " with its Fee/Charge" : ""} — Drawdown Request No. ${r.sapSrNo}`, record: next };
  }
  if (action === "return") {
    // The pushback is logged first (SAP's return round, MAKER -> CUSTOMER): SAP refusing it leaves everything as it was.
    await logPushback(PUSHBACK_TYPES.drawdown, r.id, { from: "MAKER", to: "CUSTOMER", by: user.username, remark });
    // The store next, so the checker is held at once; both put back if SAP does not take the return.
    await updatePortalDrawdown(key, () => next);
    try {
      await decideDrawdownRow(s, decider, { id: r.id, decision: "Pushback", reason: remark }, service);
    } catch (e) {
      await updatePortalDrawdown(key, () => rec).catch((x) => console.error(`PORTAL_DRAWDOWN_RESTORE_FAILED las=${key}: ${x.message}`));
      await withdrawOpenRound(PUSHBACK_TYPES.drawdown, r.id);
      throw e;
    }
    return {
      message: `Returned to the customer for correction — Drawdown Request No. ${r.sapSrNo}${statusPropertyOf(service) ? " (SAP Status 04)" : ""}`,
      record: next,
    };
  }
  await decideDrawdownRow(s, decider, { id: r.id, decision: "Reject", reason: remark }, service);
  await updatePortalDrawdown(key, () => next).catch((e) => console.error(`PORTAL_DRAWDOWN_NOT_RECORDED las=${key}: rejected in SAP, not recorded: ${e.message}`));
  return { message: `Drawdown Request No. ${r.sapSrNo} rejected`, record: next };
}
