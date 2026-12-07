/*
 * What a LAS maker's or checker's action on a customer's receipt, drawdown or sanction tells the Customer Onboarding portal (human,
 * 2026-11-19: "whenever any action takes place in the LAS Maker Portal for a particular customer, the
 * respective customer must receive a notification without manually refreshing"). The emails already
 * reach the portal's Notification Center (approval-mail.mjs customerMail: sanction, drawdown and
 * invoice); a receipt or an allocation has no email, so it is pushed here, on its own:
 *
 *   receiptSubmit    "recorded"   the maker recorded the customer's payment; it waits for the checker
 *   receiptApprove   "approved"   the checker approved it: it counts as received
 *   receiptReject    "rejected"   the checker did not accept it
 *   receiptReturn    "reversed"   the checker sent it back to the maker (LAS's status Reversed)
 *   receiptResubmit  "updated"    the maker corrected it and sent it again
 *   allocationPost / the sale proceeds auto-allocated on approval
 *                    "allocated"  money applied to the customer's dues (an allocation, or a re-allocation)
 *   drawdownRequest / drawdownEdit / drawdownResubmit / requestDecide (Reject, Pushback)      type "drawdown"
 *   proposalCreate / proposalEdit / proposalResubmit / proposalReject / proposalReverse       type "sanction"
 *   Limit Monitoring's three actions against a collateral shortfall, type "collateral" (2026-11-19): a sale of securities
 *   (raised, approved, rejected, settled), collateral added to an approved sanction (added, approved, rejected) and a
 *   repayment by prepayment (initiated, performed). The shortfall notice itself is pushed by collateral-monitor.mjs.
 *                    the maker raising, changing or correcting the customer's drawdown or sanction, and the checker
 *                    turning it down or sending it back. An approval is not told here: it already goes with its
 *                    emailed Drawdown / Sanction Memo (approval-mail.mjs customerMail), the memo itself.
 *
 * A notice is the portal's own shape (notification_center.py POST /las/notifications): type "receipt" or
 * "allocation", keyed so the same event told twice (a retry whose answer was lost) is the portal's
 * duplicate, while the next event on the same receipt is a notice of its own. They go through
 * portal-sync.mjs (the outbox: kept and retried while the portal is down; in relay mode the LAS backend
 * delivers), to the customer the receipt names: its SAP partner's PORTAL-<id> (bp-details.mjs), never a
 * match by name or email, so a notice can only ever reach the customer whose receipt it is.
 *
 * What never goes (as customer-finance.mjs): a checker's remark, a SAP user, an FI document or an Allocation No.
 * (SAP's number only keys the notice, so a repeat is a duplicate). Nothing here ever throws into the command that caused
 * it: the action already happened in SAP, the notice is told, never a condition.
 */
import { purposeLabel, utrTypeLabel } from "../../src/pages/collections/receiptCodes.js";
import { portalSourceKey } from "./approval-mail.mjs";
import { readCustomerDetails } from "./sap/bp-details.mjs";
import { sapService } from "./sap/customer.mjs";
import { notifyPortal } from "./portal-sync.mjs";
import { storeNotice } from "./sap/notice-store.mjs";
import { closureRefOf } from "../services/portal-closure-ref.mjs";
import { attachAdvice, closureInitiatedNotice, prepaymentAdvice } from "./event-notices.mjs";
import { portalIdOfPartner } from "./portal-customer-id.mjs";
import { READINESS, listOf } from "../services/customer-readiness-rules.mjs";

const text = (v) => String(v ?? "").trim();
const unpadded = (n) => text(n).replace(/^0+(?=\d)/, "");
const inr = (v, currency = "INR") => `${currency === "INR" ? "Rs." : `${currency} `}${Number(v || 0).toLocaleString("en-IN", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;

/* The command → the stage the customer is told, and how the receipt reads in that stage. */
export const RECEIPT_STAGES = {
  receiptSubmit: { stage: "recorded", title: "submitted for approval", line: "has been submitted for approval." },
  receiptApprove: { stage: "approved", title: "approved", line: "has been approved. It now counts as received." },
  receiptReject: { stage: "rejected", title: "not accepted", line: "was not accepted." },
  receiptReturn: { stage: "reversed", title: "sent back for correction", line: "was sent back for correction and is not counted yet." },
  receiptResubmit: { stage: "updated", title: "updated", line: "was corrected and sent for approval again." },
};

/*
 * Which receipt stages reach the customer at all. The customer's Receipts screen shows a Reversed receipt
 * as "being verified" (customer-finance.mjs paymentStatus), because to them it is still unconfirmed; the
 * maker-and-checker bounce is LAS's own working. The brief names approved, rejected, reversed and modified
 * as notifications, so every stage goes by default.
 *
 * TODO(human): decide the policy. Return true to tell the customer, false to keep it internal. Consider:
 * a returned receipt followed by a resubmit tells the customer twice about one correction; "recorded" is the
 * customer's first sign their payment was seen; `receipt` is the LAS receipt (amount, status, utrNo, ...).
 */
export function customerFacing(stage, receipt) {
  void receipt;
  return Boolean(stage);
}

/* The receipt's facts as the customer's Receipts screen words them (customer-finance.mjs payments). */
function receiptFacts(r) {
  return [
    ["Receipt No.", text(r.srNo)],
    ["Amount", inr(r.amount, r.currency || "INR")],
    ["Receipt date", text(r.date)],
    ["Payment reference / UTR", text(r.utrNo || r.reference)],
    ["Mode", r.utrType ? utrTypeLabel(r.utrType) : ""],
    ["Purpose", r.purpose ? purposeLabel(r.purpose) : ""],
    ["Sanction No.", unpadded(r.sanctionNo)],
    ["Disbursement No.", unpadded(r.disbursementNo)],
  ].filter(([, value]) => value);
}

/* A moment that makes an event's key its own (a retry of the same push keeps the body, so the same key). */
const moment = () => Date.now().toString(36);

/* The notice for one receipt command, or null when its stage is kept internal. Pure but for the clock. */
export function receiptNotice(action, r, by) {
  const spec = RECEIPT_STAGES[action];
  if (!spec || !r?.srNo || !customerFacing(spec.stage, r)) return null;
  const facts = receiptFacts(r);
  return {
    type: "receipt",
    source_key: portalSourceKey(`receipt:${text(r.companyCode)}-${text(r.srNo)}:${spec.stage}`),
    subject: `Receipt ${text(r.srNo)}: payment of ${inr(r.amount, r.currency || "INR")} ${spec.title}`,
    summary: `Receipt ${text(r.srNo)} for ${inr(r.amount, r.currency || "INR")} ${spec.line}${r.utrNo ? ` (UTR ${text(r.utrNo)})` : ""}`,
    body: [`Your payment receipt ${spec.line.replace(/\.$/, "")}.`, "", ...facts.map(([label, value]) => `${label}: ${value}`), `Status: ${spec.title}`].join("\n"),
    sanction_no: unpadded(r.sanctionNo),
    drawdown_no: unpadded(r.disbursementNo),
    sent_by: by,
  };
}

/* The notice for one SAP allocation of a receipt ({ status "S", allocated, allocationNo, remaining }), or null. */
export function allocationNotice(result, r, by) {
  if (!result || result.status !== "S" || !(Number(result.allocated) > 0) || !r?.srNo || !text(result.allocationNo)) return null;
  const left = Number(result.remaining) > 0 ? ` ${inr(result.remaining, r.currency || "INR")} of the receipt is still unallocated.` : " The receipt is fully allocated.";
  return {
    type: "allocation",
    source_key: portalSourceKey(`allocation:${text(r.companyCode)}-${text(result.allocationNo)}`),
    subject: `Receipt ${text(r.srNo)}: ${inr(result.allocated, r.currency || "INR")} allocated to your dues`,
    summary: `${inr(result.allocated, r.currency || "INR")} from receipt ${text(r.srNo)} was applied to your dues.${left}`,
    body: [`${inr(result.allocated, r.currency || "INR")} from your receipt was applied to your dues.${left}`, "", ...receiptFacts(r).map(([label, value]) => `${label}: ${value}`)].join("\n"),
    sanction_no: unpadded(r.sanctionNo),
    drawdown_no: unpadded(r.disbursementNo),
    sent_by: by,
  };
}

/* The maker's and checker's steps on a drawdown or a sanction, as the customer is told them (the bell's own words, notifications_feed.py). */
export const LOAN_STAGES = {
  drawdownRequest: { type: "drawdown", what: "Drawdown request", stage: "raised", title: "raised by your relationship manager", line: "was raised by your relationship manager and is with the checker for approval." },
  drawdownEdit: { type: "drawdown", what: "Drawdown request", stage: "updated", title: "updated", line: "was updated by your relationship manager and is with the checker for approval." },
  drawdownResubmit: { type: "drawdown", what: "Drawdown request", stage: "resubmitted", title: "corrected and sent to the checker again", line: "was corrected by your relationship manager and sent to the checker again." },
  "requestDecide:Reject": { type: "drawdown", what: "Drawdown request", stage: "rejected", title: "not approved", line: "was not approved." },
  "requestDecide:Pushback": { type: "drawdown", what: "Drawdown request", stage: "returned", title: "returned to your relationship manager for correction", line: "was returned to your relationship manager for correction." },
  proposalCreate: { type: "sanction", what: "Loan application", stage: "raised", title: "raised by your relationship manager", line: "was raised by your relationship manager and is with the checker for approval." },
  // The maker's send to the checker (proposalAdvance without approve). The stage "sent" is read by the portal from the source_key.
  proposalSend: { type: "sanction", what: "Loan application", stage: "sent", title: "submitted for approval", line: "has been submitted for approval by LAS Maker." },
  proposalEdit: { type: "sanction", what: "Loan application", stage: "updated", title: "updated", line: "was updated by your relationship manager." },
  proposalResubmit: { type: "sanction", what: "Loan application", stage: "resubmitted", title: "corrected and sent to the checker again", line: "was corrected by your relationship manager and sent to the checker again." },
  proposalReject: { type: "sanction", what: "Loan application", stage: "rejected", title: "not approved", line: "was not approved." },
  proposalReverse: { type: "sanction", what: "Loan application", stage: "returned", title: "returned to your relationship manager for correction", line: "was returned to your relationship manager for correction." },
};

/*
 * The notice for one step on a drawdown (`request`, its sanction `p`) or a sanction (`p`), or null. `key` is the LAS command
 * (a drawdown decision's is "requestDecide:<decision>"), `srNo` SAP's request number. Only facts the customer's own screens
 * already show: the numbers, the amount or limit and the dates, never a remark, a user, or the maker's name.
 */
export function loanNotice(key, { request, p, srNo }, by) {
  const spec = LOAN_STAGES[key];
  const drawdown = spec?.type === "drawdown";
  // A drawdown is named by its own SAP number, a sanction by its own; never one by the other's.
  const no = text(srNo || (drawdown ? request?.sapSrNo : p?.sapSrNo));
  if (!spec || !no) return null;
  const cc = text(p?.companyCode || request?.sapInstrument?.companyCode);
  const amount = drawdown ? request?.amount : p?.sanction;
  const currency = p?.currency || "INR";
  const sanctionNo = unpadded(p?.sanctionNo || request?.sanctionNo);
  const facts = [
    [drawdown ? "Drawdown request No." : "Application No.", no],
    [drawdown ? "Amount" : "Limit", amount != null && amount !== "" ? inr(amount, currency) : ""],
    ["Sanction No.", sanctionNo],
    ["Start date", text((drawdown ? request?.terms?.startDate : p?.startDate) || "")],
    ["End date", text((drawdown ? request?.terms?.endDate : p?.endDate) || "")],
    ["Status", spec.title],
  ].filter(([, value]) => value);
  return {
    type: spec.type,
    source_key: portalSourceKey(`${spec.type}:${cc}-${no}:${spec.stage}:${moment()}`),
    subject: `${spec.what} ${no} ${spec.title}`,
    summary: `${spec.what} ${no}${amount != null && amount !== "" ? ` for ${inr(amount, currency)}` : ""} ${spec.line}`,
    body: [`Your ${spec.what.toLowerCase()} ${no} ${spec.line}`, "", ...facts.map(([label, value]) => `${label}: ${value}`)].join("\n"),
    sanction_no: sanctionNo,
    drawdown_no: drawdown ? unpadded(request?.sapInstrument?.number) : "",
    ...(cc && { application_ref: `${cc}-${no}` }),
    sent_by: by,
  };
}

/*
 * A Loan Closure the customer asked for, told at the steps the customer cares about (2026-11-23): the maker turning the request down
 * (`declined`, with the maker's reason), the checker rejecting the closure (`rejected`, with the checker's reason) and the checker
 * approving it (`approved`). The Closure Letter and No Dues Certificate go with their own email once the steps after the approval are
 * done (approval-mail.mjs closureNotice), so an approval is told here at once and the documents follow. Keyed by the request (or the
 * closure) and the stage, so a notice told twice is the portal's duplicate. `ref` is the id the portal's Loan Closure screen lists it
 * under (the request's, else CLS-<company code>-<closure no.> for a closure the maker started). Never a SAP user or a pushback remark.
 */
export const CLOSURE_STAGES = {
  declined: { title: "was not accepted", line: "was not accepted." },
  rejected: { title: "was not approved", line: "was not approved." },
  approved: { title: "has been approved", line: "has been approved. The securities pledged against it are being released; your Loan Closure Letter and No Dues Certificate will follow in a separate notification once that is done." },
};
export function closureNotice(stage, { sanctionNo, companyCode, ref, reason = "" }, by) {
  const spec = CLOSURE_STAGES[stage];
  const no = unpadded(sanctionNo);
  if (!spec || !ref || !no) return null;
  const why = text(reason);
  const what = `Your loan closure request for Facility ${no} ${spec.line}`;
  return {
    type: "closure",
    source_key: portalSourceKey(`closure-${stage}:${text(companyCode)}-${text(ref)}`),
    subject: `Loan closure request for Facility ${no} ${spec.title}`,
    summary: `${what}${why ? ` Reason: ${why}` : ""}`.slice(0, 1000),
    body: [what, ...(why ? ["", `Reason: ${why}`] : []), "", `Sanction No.: ${no}`].join("\n"),
    sanction_no: no,
    application_ref: text(ref).slice(0, 40),
    sent_by: by,
  };
}

/*
 * The maker's and checker's steps against a collateral shortfall (Limit Monitoring): the words the customer is told. `what` names
 * the action, `title` the step, `line` the sentence about it. The key of a sale and of a repayment is its own request number plus
 * the step, so a step told twice (a retry whose answer was lost) is the portal's duplicate; collateral added has no number of its
 * own, so each step is a notice of its own.
 */
export const COLLATERAL_STAGES = {
  "sale:initiated": { what: "Collateral sale", title: "initiated", status: "Initiated", line: "has been initiated against your pledged securities to cover the shortfall. It is with the checker for approval." },
  "sale:approved": { what: "Collateral sale", title: "approved", status: "Approved", line: "has been approved. The change of account holder for the securities sold is under way." },
  "sale:rejected": { what: "Collateral sale", title: "not approved", status: "Not approved", line: "was not approved. Your securities stay pledged." },
  "sale:settled": { what: "Collateral sale", title: "completed", status: "Completed", line: "has been completed. The securities were sold and the proceeds applied as recorded by LAS." },
  "addition:added": { what: "Additional collateral", title: "added", status: "Added, awaiting approval", line: "has been added to your sanction and sent to be pledged. It is with the checker for approval." },
  "addition:approved": { what: "Additional collateral", title: "approved", status: "Approved", line: "has been approved and counts toward your sanction." },
  "addition:rejected": { what: "Additional collateral", title: "not approved", status: "Not approved", line: "was not approved and was removed from your sanction." },
  "repayment:initiated": { what: "Repayment", title: "initiated", status: "Initiated, awaiting approval", line: "has been initiated against your facility. It is with the checker for approval." },
  "repayment:performed": { what: "Repayment", title: "performed", status: "Performed", line: "has been performed and applied to your dues." },
};

/*
 * The notice for one step against a shortfall, or null. `facts` is { sanctionNo, reference, scope, details: [[label, value]] }: the
 * sanction, LAS's own request number for the action (the sale request or prepayment number, "" for collateral added), and the
 * lines the customer is shown. The notice carries what the customer's screens already show, never a remark, a user or a SAP id.
 */
export function collateralNotice(stage, { sanctionNo, reference = "", details = [] }, by) {
  const spec = COLLATERAL_STAGES[stage];
  const sanction = unpadded(sanctionNo);
  if (!spec || !sanction) return null;
  const ref = text(reference);
  const [kind] = stage.split(":");
  const when = new Date().toISOString();
  const facts = [["Sanction No.", sanction], ...(ref ? [["Reference", ref]] : []), ...details.filter(([, value]) => text(value)), ["Status", spec.status], ["Date and time", when.replace("T", " ").slice(0, 16) + " UTC"]];
  return {
    // A prepayment is CommType collateral (human, 2026-12-07), so the Notification Center lists it under Prepayment; its key keeps collateral-repayment:.
    type: "collateral",
    source_key: portalSourceKey(ref ? `collateral-${kind}:${sanction}:${ref}:${stage.split(":")[1]}` : `collateral-${kind}:${sanction}:${stage.split(":")[1]}:${moment()}`),
    subject: `${spec.what} ${spec.title} on Sanction ${sanction}`,
    summary: `${spec.what}${ref ? ` ${ref}` : ""} on Sanction ${sanction} ${spec.line}`,
    body: [`${spec.what}${ref ? ` ${ref}` : ""} on your Sanction ${sanction} ${spec.line}`, "", ...facts.map(([label, value]) => `${label}: ${value}`)].join("\n"),
    sanction_no: sanction,
    sent_by: by,
  };
}

/* A sale request as SAP holds it (readSaleRequest, or the payload that made it): the securities and the shortfall it covers. */
export function saleNotice(stage, sale, by) {
  const lines = Array.isArray(sale?.lines) ? sale.lines : [];
  const qty = (l) => Number(l.approvedQty ?? l.proposedQty) || 0;
  const securities = lines.filter((l) => qty(l) > 0).map((l) => `${text(l.security)}${l.isin ? ` (${text(l.isin)})` : ""} × ${qty(l)}`).join("; ");
  return collateralNotice(
    `sale:${stage}`,
    { sanctionNo: sale?.sanctionNo, reference: sale?.saleReqNo, details: [["Shortfall", sale?.shortfall != null && sale.shortfall !== "" ? inr(sale.shortfall, sale.currency || "INR") : ""], ["Securities", securities]] },
    by,
  );
}

/* Tells the customer of a sale request (its `customerNo`), in the background. Returns the promise for the tests. */
export function announceSale(stage, sale, by, deps) {
  try {
    return announce(sale?.customerNo, saleNotice(stage, sale, by), deps);
  } catch (e) {
    console.error(`PORTAL_EVENT_FAILED sale ${stage}: ${e.message}`);
    return Promise.resolve({ error: e.message });
  }
}

/* A partner's PORTAL-<id>, remembered for a while: one SAP read per customer, not one per receipt. */
/*
 * The customer's Demat or Bank details are missing, so a sanction (Demat) or a drawdown (Bank) is held back (human, 2026-11-23):
 * the portal is asked for them. Keyed by customer, kind and day, so the portal gets one such notice a day per kind.
 */
export const DETAILS_TYPE = { demat: "sanction", bank: "drawdown" };
export function detailsNeededNotice(kind, missing, partner, day, by) {
  const spec = READINESS[kind];
  const names = listOf(missing);
  const one = missing.length === 1;
  return {
    type: DETAILS_TYPE[kind],
    source_key: portalSourceKey(`details-needed:${unpadded(partner)}:${kind}:${day}`),
    subject: `Please add your ${spec.title.toLowerCase()}`,
    summary: `${names} ${one ? "is" : "are"} needed before ${spec.before}. Please add ${one ? "it" : "them"} on the portal.`,
    body: [
      `Your ${spec.title.toLowerCase()} must be on your record before ${spec.before}.`,
      "",
      `Missing from your record: ${names}.`,
      "",
      "Please add them on the portal and send them to us; we will update your record.",
    ].join("\n"),
    sanction_no: "",
    drawdown_no: "",
    sent_by: by,
  };
}

const IDS = new Map();
const IDS_TTL_MS = 10 * 60 * 1000;
export async function portalIdOf(partner, { read = (p) => readCustomerDetails(sapService("bp"), p), now = Date.now } = {}) {
  const key = unpadded(partner);
  const hit = IDS.get(key);
  if (hit && now() - hit.at < IDS_TTL_MS) return hit.id;
  const details = await read(key);
  const id = await portalIdOfPartner({ partner: key, externalId: details?.externalId });
  IDS.set(key, { id, at: now() });
  return id;
}
export const forgetPortalIds = () => IDS.clear();

/*
 * Tells the portal's customer: { skipped } for a customer who is not from the portal, else each notice's
 * outcome. Never throws.
 */
export async function announce(partner, notices, { resolve = portalIdOf, notify = notifyPortal, now = () => new Date().toISOString(), store = storeNotice } = {}) {
  const list = [].concat(notices || []).filter(Boolean);
  if (!list.length) return { skipped: "nothing to tell the portal" };
  try {
    const portalId = await resolve(partner);
    if (!portalId) {
      console.debug(`PORTAL_EVENT_SKIPPED partner=${unpadded(partner)}: not a portal customer`);
      return { skipped: "not a portal customer" };
    }
    const outcomes = [];
    for (const n of list) {
      try {
        const body = Object.fromEntries(Object.entries({ portal_id: portalId, sent_at: now(), ...n }).filter(([, v]) => v !== undefined && v !== null && text(v) !== ""));
        // Receipt, allocation and closure notices are also kept in SAP (T033/T034), before the push; a SAP failure is logged, the push goes.
        await store(body, { customerId: portalId, partner });
        const answer = await notify(body);
        outcomes.push(answer?.queued ? { queued: true } : answer?.skipped ? { skipped: answer.skipped } : answer?.duplicate ? { duplicate: true } : { pushed: true });
      } catch (e) {
        console.error(`PORTAL_EVENT_FAILED portal=${portalId} ${n.source_key}: ${e.message}`);
        outcomes.push({ error: e.message });
      }
    }
    return { notices: outcomes };
  } catch (e) {
    console.error(`PORTAL_EVENT_FAILED partner=${unpadded(partner)}: ${e.message}`);
    return { error: e.message };
  }
}

/*
 * The notices one command made, by customer: { partner, notices }[]. `s` is the workspace after the command
 * (its receipts carry the customer, amount, UTR, ...), `pre` what SAP did (prepareCommand), `payload` the
 * command's body. A receipt not found is simply not announced.
 */
export function eventsOfCommand({ action, s, pre, payload = {}, by }) {
  const byCustomer = new Map();
  const addFor = (code, notice) => {
    if (!notice || !unpadded(code)) return;
    const key = unpadded(code);
    byCustomer.set(key, [...(byCustomer.get(key) || []), notice]);
  };
  const add = (r, notice) => addFor(r?.customerCode, notice);
  const receipts = s?.receipts || [];
  const sameReceipt = (srNo, companyCode) => receipts.find((x) => text(x.srNo) === text(srNo) && (!companyCode || text(x.companyCode) === text(companyCode)));
  if (action === "receiptSubmit" && Array.isArray(pre?.receipts)) {
    // The submission's receipts lead the workspace's list, in the order SAP numbered them.
    pre.receipts.forEach((k, i) => {
      const made = receipts[i];
      if (made) add(made, receiptNotice(action, { ...made, srNo: k.srNo, companyCode: k.companyCode || made.companyCode }, by));
    });
  } else if (["receiptApprove", "receiptReject", "receiptReturn"].includes(action)) {
    const r = receipts.find((x) => x.id === payload.id) || sameReceipt(pre?.receiptDecision?.srNo);
    add(r, receiptNotice(action, { ...r, srNo: r?.srNo || pre?.receiptDecision?.srNo }, by));
    // Sale proceeds applied the moment the receipt was approved.
    if (action === "receiptApprove" && pre?.autoAllocation) add(r, allocationNotice(pre.autoAllocation, r, by));
  } else if (action === "receiptResubmit") {
    const r = receipts.find((x) => x.id === payload.id);
    add(r, receiptNotice(action, r, by));
  } else if (action in LOAN_STAGES || action === "requestDecide" || (action === "proposalAdvance" && payload.approve !== true)) {
    const key = action === "requestDecide" ? `requestDecide:${payload.decision}` : action === "proposalAdvance" ? "proposalSend" : action;
    const request = (s?.requests || []).find((x) => x.id === payload.id) || (action === "drawdownRequest" ? (s?.requests || [])[0] : undefined);
    const p = (s?.proposals || []).find((x) => x.id === (request?.proposalId || payload.proposalId || payload.id)) || (action === "proposalCreate" ? (s?.proposals || [])[0] : undefined);
    const srNo = pre?.lasDrawdown?.srNo || pre?.lasDrawdownStatus?.srNo || pre?.drawdownResubmission?.srNo || pre?.drawdownEdition?.srNo || pre?.lasSanction?.srNo;
    addFor(p?.partner, loanNotice(key, { request: key.startsWith("proposal") ? undefined : request, p, srNo }, by));
  } else if (action === "collateralAddition" || action === "collateralAdditionDecide") {
    const p = (s?.proposals || []).find((x) => x.id === payload.id);
    const stage = action === "collateralAddition" ? "added" : payload.decision === "Approve" ? "approved" : payload.decision === "Reject" ? "rejected" : "";
    const names = [...(pre?.collateralAddition?.lines || []), ...(pre?.removed || [])].map(text).filter(Boolean);
    if (stage) addFor(p?.partner, collateralNotice(`addition:${stage}`, { sanctionNo: p?.sanctionNo, details: [["Securities", names.join(", ")]] }, by));
  } else if (action === "prepaymentSubmit" || action === "prepaymentApprove") {
    const prepayment = pre?.prepayment;
    const no = text(prepayment?.prepaymentNo);
    if (no) {
      // Submit names its customer and sanction; an approval names the deal, whose drawdown names both.
      const deal = unpadded(prepayment.deal);
      const request = deal ? (s?.requests || []).find((r) => unpadded(r.sapInstrument?.number) === deal) : null;
      const p = request ? (s?.proposals || []).find((x) => x.id === request.proposalId) : null;
      const submitting = action === "prepaymentSubmit";
      const amount = submitting ? payload.prepaymentAmount : prepayment.postedAmount;
      const outstanding = !submitting && prepayment.outstandingAfter != null ? prepayment.outstandingAfter : null;
      const notice = collateralNotice(submitting ? "repayment:initiated" : "repayment:performed", {
        sanctionNo: submitting ? payload.sanctionNo : p?.sanctionNo,
        reference: no,
        // The loan amount still outstanding after an approved prepayment, with its Prepayment Advice PDF (event-notices.mjs).
        details: [["Amount", amount != null && amount !== "" ? inr(amount) : ""], ["Outstanding loan amount", outstanding != null ? inr(outstanding) : ""], ["Drawdown No.", submitting ? unpadded(payload.disbursementNo) : deal], ["Prepayment date", text(payload.prepaymentDate)]],
      }, by);
      addFor(
        submitting ? payload.customer : p?.partner,
        !submitting && notice
          ? attachAdvice(notice, prepaymentAdvice({ prepaymentNo: no, sanctionNo: p?.sanctionNo, deal, paid: amount, outstandingAfter: outstanding, customerName: p?.partnerDesc }))
          : notice,
      );
    }
  } else if (action === "closureInitiate") {
    // The maker's Initiate: the customer's Notification Center is told the closure was initiated, with its Closure Initiation Notice.
    const p = (s?.proposals || []).find((x) => x.id === payload.id);
    const made = pre?.closureInitiated;
    if (p && made)
      addFor(
        p.partner,
        closureInitiatedNotice(p, { id: `${made.companyCode}/${made.sapClosureNo || made.closureNo}`, closureNo: made.closureNo, companyCode: made.companyCode, initRemarks: payload.reference, initiatedOn: new Date().toISOString().slice(0, 10) }, by),
      );
  } else if (action === "closureDecide") {
    // The checker's decision on a closure: the customer is told of an approval always, and of a rejection only when they asked for the
    // closure (a pushback is the maker's and checker's own working).
    const closure = (s?.closures || []).find((x) => x.id === payload.id);
    const p = (s?.proposals || []).find((x) => x.id === closure?.proposalId);
    const stage = payload.decision === "Approve" ? "approved" : payload.decision === "Reject" ? "rejected" : "";
    if (closure && p && stage) {
      const { ref, fromCustomer } = closureRefOf(closure);
      if (stage === "approved" || fromCustomer)
        addFor(p.partner, closureNotice(stage, { sanctionNo: p.sanctionNo, companyCode: closure.companyCode, ref, reason: stage === "rejected" ? payload.reference : "" }, by));
    }
  } else if (action === "allocationPost") {
    for (const result of pre?.allocationRun?.results || []) {
      const r = sameReceipt(result.srNo, result.companyCode);
      add(r, allocationNotice(result, r, by));
    }
  }
  return [...byCustomer].map(([partner, notices]) => ({ partner, notices }));
}

/*
 * Runs after a command went through in SAP: tells each customer, in the background (the maker's answer never
 * waits for the portal). Returns the promise for the tests; callers may ignore it.
 */
export function announceCommand(args, deps) {
  let events;
  try {
    events = eventsOfCommand(args);
  } catch (e) {
    console.error(`PORTAL_EVENT_FAILED ${args?.action}: ${e.message}`);
    return Promise.resolve([]);
  }
  return Promise.all(events.map(({ partner, notices }) => announce(partner, notices, deps)));
}
