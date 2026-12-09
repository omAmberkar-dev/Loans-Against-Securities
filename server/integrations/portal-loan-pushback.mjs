/*
 * Pushback to Customer, on a loan application the customer made on the Customer Onboarding portal (2026-11-25).
 * The maker or the checker returns it to the customer for correction, with remarks and the fields to correct;
 * the customer corrects it on the portal and resubmits it, and it is with LAS's maker and checker again.
 *
 *   pushbackToCustomer(user, { id, remarks, items })   POST /api/portal/loan-pushback  (a LAS session)
 *   resubmitPortalLoanApplication(key, body)           PUT /api/customer-portal/loan-applications/<key> (the portal's key)
 *   assertNotWithCustomer(action, payload)             the checker's and maker's moves are held while it is with the customer
 *
 * Where it moves: once the portal has confirmed the pushback, the application's SAP T001 row goes from Pending (01) to Reversed (04,
 * "Correction Required"), with the remarks as its return reason, exactly as the checker's return to the maker leaves it, and it
 * leaves the checker's queue (the "sent to checker" mark is cleared). When the customer resubmits, the row goes back to Pending (01)
 * with the reason cleared and is the maker's again, to send to the checker as usual. The round's detail (who, when, remarks, fields,
 * the portal's answer, history) is on the application's ORIGIN record (workspace/portal-loan-origin-store.mjs) as
 * origin.pushback { status, round, returnedAt, returnedBy, returnedByRole, remarks, items, portalReply, history: [...] }; the portal
 * reads it in its own list (portal-loan-applications.mjs appOf: statusText "Returned to Customer", returnReason, returnedOn).
 *
 * Confirmed or nothing: the notice goes straight to the portal (portal.mjs pushNotification), NOT through the outbox, which
 * would keep a refused push and deliver it later behind LAS's back. LAS records the pushback only after the portal answers
 * `pushed` or `duplicate`; a refusal, a timeout or a portal not connected leaves the application exactly as it was. The notice's
 * source_key is fixed per round, so clicking again after a failure is safe: the portal answers `duplicate` if it did get the first.
 *
 * No SAP posting and no workflow here: the only SAP writes are the T001 row's own Status and remarks (and, on the customer's
 * resubmission, their corrected amount and dates; patchLasSanction, in the portal's write scope). The order is portal first, then
 * SAP, then LAS's record, and each step is repeatable: if SAP or the record fails after the portal confirmed, pressing the button
 * again is answered `duplicate` by the portal and finishes the rest.
 */
import { portalApiUrl, portalLasKey, sapPortalPath } from "../config.mjs";
import { DomainError, permissions } from "../services/index.mjs";
import { LAS_STATUS } from "../../src/utils/lasStatus.js";
import { PUSHBACK_FIELDS, PUSHBACK_ITEM_MAX, PUSHBACK_MAX, PUSHBACK_MIN, PUSHBACK_STATUS } from "../services/portal-loan-pushback-rules.mjs";
import { readOrigins, recordOrigin } from "../workspace/portal-loan-origin-store.mjs";
import { portalSourceKey } from "./approval-mail.mjs";
import { pushNotification } from "./portal.mjs";
import { addMonths, appOf, checkedApplication, readRow } from "./portal-loan-applications.mjs";
import { sapService } from "./sap/customer.mjs";
import { readOriginsFromSap, recordOriginInSap } from "./sap/loan-origin.mjs";
import { createReturn } from "./sap/returns.mjs";
import { closeCustomerRound, closeOpenRound } from "./sap/pushback-log.mjs";
import { patchLasSanction, remarksPropertyOf } from "./sap/loan-sanction.mjs";
import { markSentToChecker } from "../services/sent-to-checker.mjs";
import { invalidateWorkspace } from "../workspace/workspace-cache.mjs";

const text = (v) => String(v ?? "").trim();
const refuse = (message, status = 400) => Object.assign(new DomainError(message, status), { customerSafe: true });

/* What the routes use: replaced by the tests (no SAP, no portal). */
export const deps = {
  // With PORTAL_PATH_SAP=on the origin is T050/T051 and the return is a T024/T025 round the portal reads from SAP; otherwise the file
  // and the portal's HTTP API, as before.
  sapPath: () => sapPortalPath(),
  readOrigins: () => (sapPortalPath() ? readOriginsFromSap(sapService("lasReq")) : readOrigins()),
  recordOrigin: (key, origin) => (sapPortalPath() ? recordOriginInSap(sapService("lasReq"), key, origin) : recordOrigin(key, origin)),
  createReturn: (input) => createReturn(sapService("lasReturn"), input),
  closeOpenRound: (type, key) => closeOpenRound(type, key),
  readRow: (key) => readRow(sapService("lasSanction"), key),
  patchRow: (companyCode, srNo, fields) => patchLasSanction(companyCode, srNo, fields, sapService("lasSanction")),
  remarksProperty: () => remarksPropertyOf(sapService("lasSanction")),
  clearSent: (id, by) => markSentToChecker(id, by, false),
  invalidate: () => invalidateWorkspace(),
  push: (body) => pushNotification(body, { timeout: 15000 }),
  connected: () => !!(portalApiUrl && portalLasKey),
  now: () => new Date().toISOString(),
};

/* "9990/10000254" (the workspace's id) or "9990-10000254" → the origin store's key; a 400 for anything else. */
export function originKeyOf(id) {
  const key = text(id).replace("/", "-");
  if (!/^[A-Za-z0-9]{1,10}-[A-Za-z0-9]{1,20}$/.test(key)) throw new DomainError("Select a loan application.");
  return key;
}

/* The remarks and the fields to correct, cleaned and checked (400 with the field's own message). */
export function checkedPushback(body) {
  const remarks = text(body?.remarks);
  if (remarks.length < PUSHBACK_MIN) throw new DomainError(remarks ? `Enter remarks of at least ${PUSHBACK_MIN} characters: the customer is told them.` : "Enter the remarks: the customer is told them.");
  if (remarks.length > PUSHBACK_MAX) throw new DomainError(`The remarks can have at most ${PUSHBACK_MAX} characters.`);
  const given = body?.items ?? [];
  if (!Array.isArray(given) || given.length > PUSHBACK_FIELDS.length) throw new DomainError("The fields to correct are not a list.");
  const seen = new Set();
  const items = given.map((i) => {
    const field = PUSHBACK_FIELDS.find((f) => f.key === text(i?.field_key ?? i?.field));
    if (!field) throw new DomainError(`"${text(i?.field_key ?? i?.field).slice(0, 40)}" is not a field the customer can correct.`);
    if (seen.has(field.key)) throw new DomainError(`${field.label} is listed twice.`);
    seen.add(field.key);
    const remark = text(i?.remark);
    if (remark.length > PUSHBACK_ITEM_MAX) throw new DomainError(`The remark for ${field.label} can have at most ${PUSHBACK_ITEM_MAX} characters.`);
    return { field_key: field.key, label: field.label, ...(remark && { remark }) };
  });
  return { remarks, items };
}

/* The notice the portal's Notification Center and application screen take: plain words for the customer (no LAS user
   or remark of LAS's own), and the structured pushback beside them. Keyed by application and round. */
export function pushbackNotice({ key, portalId, round, remarks, items, by, at, sanctionNo }) {
  const no = key.slice(key.indexOf("-") + 1);
  const summary = `Loan application ${no} was returned to you for correction: ${remarks}`.slice(0, 1000);
  const corrections = items.map((i) => `- ${i.label}${i.remark ? `: ${i.remark}` : ""}`);
  return {
    portal_id: String(portalId),
    source_key: portalSourceKey(`sanction:${key}:returned-to-customer:r${round}`),
    type: "sanction",
    subject: `Loan application ${no} returned for your correction`,
    summary,
    body: [`Your loan application ${no} was returned to you for correction.`, "", `Remarks: ${remarks}`, ...(corrections.length ? ["", "Please correct:", ...corrections] : []), "", "Update it on the portal and submit it again."].join("\n"),
    application_ref: key,
    ...(text(sanctionNo) && { sanction_no: text(sanctionNo) }),
    sent_at: at,
    sent_by: by,
    pushback: { round, remarks, returned_at: at, items },
  };
}

const inFlight = new Set();

/* The maker's or the checker's Pushback to Customer. Resolves { ok, id, status, round, portalReply, pushback } only once the
   portal has confirmed it; anything else is thrown and nothing is changed. */
export async function pushbackToCustomer(user, body, d = deps) {
  // One step back (human, 2026-12-07): the checker pushes back to the maker (proposalReverse); only the maker sends it on to the customer.
  if (!["maker", "admin"].includes(user?.role) || !permissions.proposalAdvance.includes(user?.role))
    throw new DomainError(`You are signed in as ${user?.role}: only the maker returns a portal application to the customer. A checker pushes it back to the maker.`, 403);
  const key = originKeyOf(body?.id);
  const { remarks, items } = checkedPushback(body);
  const origin = (await d.readOrigins())[key];
  if (!origin || !text(origin.portalId)) throw new DomainError(`Application ${key.replace("-", "/")} was not made on the customer portal, so there is no customer to return it to.`, 409);
  if (origin.pushback?.status === PUSHBACK_STATUS.returned)
    throw new DomainError(`Application ${key.replace("-", "/")} is already with the customer for correction (round ${origin.pushback.round}, since ${origin.pushback.returnedAt}). It comes back when they resubmit it.`, 409);
  if (inFlight.has(key)) throw new DomainError("That pushback is already being sent. Wait for it to finish.", 409);
  inFlight.add(key);
  try {
    const row = await d.readRow(key);
    if (!row) throw new DomainError(`SAP no longer holds application ${key.replace("-", "/")}. Refresh the list.`, 404);
    if (![LAS_STATUS.pending, LAS_STATUS.reversed].includes(text(row.Status)))
      throw new DomainError(`Application ${key.replace("-", "/")} is already decided (status ${text(row.Status)}); it can no longer be returned to the customer.`, 409);
    const viaSap = d.sapPath();
    if (!viaSap && !d.connected()) throw new DomainError("The customer portal is not connected (PORTAL_API_URL, PORTAL_LAS_KEY), so the pushback was not sent. The application is unchanged.", 503);

    let round = (origin.pushback?.round || 0) + 1;
    const at = d.now();
    let portalReply;
    if (viaSap) {
      // The return is a round in SAP (T024/T025, entity LOAN_APP): the portal reads it there and SAP tells it with an event. SAP
      // numbers the round and refuses a second open one. Every flagged field needs a remark in SAP; one with none takes the overall remarks.
      // The checker's pushback the maker is answering is closed first: SAP keeps one open round per record.
      await d.closeOpenRound("LOAN_APP", key.replace("-", "/"));
      const made = await d.createReturn({
        entityType: "LOAN_APP",
        entityKey: key.replace("-", "/"),
        fromRole: "MAKER",
        toRole: "CUSTOMER",
        byUser: user.username,
        entityRound: round - 1,
        overallRemark: remarks,
        items: items.map((i) => ({ fieldKey: i.field_key, fieldLabel: i.label, fieldGroup: "Loan application", remark: i.remark || remarks })),
      });
      round = made.roundNo || round;
      portalReply = "sap";
    } else {
      const notice = pushbackNotice({ key, portalId: origin.portalId, round, remarks, items, by: user.username, at, sanctionNo: row.SanctionNo });
      let reply;
      try {
        reply = await d.push(notice);
      } catch (e) {
        console.error(`PORTAL_LOAN_PUSHBACK_NOT_SENT las=${key} round=${round}: ${e.message}`);
        throw new DomainError(`The portal did not confirm the pushback, so it was not recorded and the application is unchanged: ${e.message} Try again.`, 502);
      }
      portalReply = reply?.duplicate ? "duplicate" : reply?.pushed ? "pushed" : "";
      if (!portalReply) throw new DomainError("The portal did not confirm the pushback, so it was not recorded and the application is unchanged. Try again.", 502);
    }

    // The row moves to Reversed (04) with the remarks as its return reason, as the checker's return leaves it (the remarks field once
    // SAP has one: remarksPropertyOf). Repeating it is harmless, so a failure here is finished by pressing the button again.
    const [companyCode, srNo] = [key.slice(0, key.indexOf("-")), key.slice(key.indexOf("-") + 1)];
    const property = d.remarksProperty();
    try {
      await d.patchRow(companyCode, srNo, { Status: LAS_STATUS.reversed, ...(property && { [property]: remarks.slice(0, 255) }) });
    } catch (e) {
      console.error(`PORTAL_LOAN_PUSHBACK_STATUS_NOT_SET las=${key} round=${round}: ${e.message}`);
      throw new DomainError(`The portal has the pushback, but SAP did not take the status change to Reversed (${e.message}). Press Pushback to Customer again: the portal will not send it twice.`, e.status || 502);
    }
    const pushback = {
      status: PUSHBACK_STATUS.returned,
      round,
      returnedAt: at,
      returnedBy: user.username,
      returnedByRole: user.role,
      remarks,
      items,
      portalReply,
      history: [...(origin.pushback?.history || []), { at, by: user.username, role: user.role, action: "Returned to customer", round, remarks, items, portalReply }],
    };
    try {
      await d.recordOrigin(key, { ...origin, pushback });
    } catch (e) {
      // The portal has it; clicking again is answered `duplicate` and records it then.
      console.error(`PORTAL_LOAN_PUSHBACK_NOT_RECORDED las=${key} round=${round}: ${e.message}`);
      throw new DomainError(`The portal has the pushback, but LAS could not record it (${e.message}). Press Pushback to Customer again: the portal will not send it twice.`, 500);
    }
    // It leaves the checker's queue (the checker's own return clears the same mark); the lists are read again.
    await d.clearSent(key.replace("-", "/"), user.username).catch((e) => console.error(`PORTAL_LOAN_PUSHBACK_SENT_MARK_NOT_CLEARED las=${key}: ${e.message}`));
    d.invalidate();
    console.log(`PORTAL_LOAN_PUSHBACK las=${key} portal=${origin.portalId} round=${round} by=${user.username} portal=${portalReply}`);
    return { ok: true, id: key.replace("-", "/"), status: PUSHBACK_STATUS.returned, round, portalReply, pushback };
  } finally {
    inFlight.delete(key);
  }
}

/* The customer's corrected application, from the portal. Their amount and dates go to the T001 row they made first (so the
   maker and the checker see the correction), then the correction is accepted: the application is with LAS again. */
export async function resubmitPortalLoanApplication(key, body, d = deps) {
  const a = checkedApplication(body);
  const origin = (await d.readOrigins())[key];
  if (!origin || text(origin.portalId) !== a.portalId) throw refuse("Loan application not found.", 404);
  if (origin.pushback?.status !== PUSHBACK_STATUS.returned) throw refuse("This application is not waiting for your correction.", 409);
  const row = await d.readRow(key);
  if (!row) throw refuse("Loan application not found.", 404);
  if (![LAS_STATUS.pending, LAS_STATUS.reversed].includes(text(row.Status))) throw refuse("This application has been decided and can no longer be changed.", 409);
  const [companyCode, srNo] = [key.slice(0, key.indexOf("-")), key.slice(key.indexOf("-") + 1)];
  const endDate = a.startDate && a.tenureMonths ? addMonths(a.startDate, a.tenureMonths) : "";
  // Back to Pending (01) with the return reason cleared, as the maker's own resubmission leaves it, with the customer's corrected terms.
  const property = d.remarksProperty();
  await d.patchRow(companyCode, srNo, {
    Status: LAS_STATUS.pending,
    ...(property && { [property]: "" }),
    RequestedAmount: a.requestedAmount,
    ...(a.startDate ? { StartDate: a.startDate } : {}),
    ...(endDate ? { EndDate: endDate } : {}),
  });
  const at = d.now();
  const previous = origin.pushback;
  const next = {
    ...origin,
    purpose: a.purpose,
    collateral: a.collateral,
    remarks: a.remarks,
    requestedAmount: a.requestedAmount,
    tenureMonths: a.tenureMonths,
    resubmittedAt: at,
    pushback: {
      ...previous,
      status: PUSHBACK_STATUS.resubmitted,
      resubmittedAt: at,
      history: [...(previous.history || []), { at, by: "customer portal", role: "customer", action: "Corrected and resubmitted by customer", round: previous.round }],
    },
  };
  await d.recordOrigin(key, next);
  // The customer answered the maker's pushback: its round in SAP closes (03), when it is there (the SAP path).
  await (d.closeCustomerRound || closeCustomerRound)("LOAN_APP", key.replace("-", "/")).catch((e) => console.error(`PUSHBACK_CLOSE_FAILED LOAN_APP ${key}: ${e.message}`));
  d.invalidate();
  console.log(`PORTAL_LOAN_RESUBMITTED las=${key} portal=${a.portalId} round=${previous.round}`);
  return appOf(key, next, { ...row, Status: LAS_STATUS.pending, ...(property && { [property]: "" }), RequestedAmount: a.requestedAmount, ...(a.startDate ? { StartDate: a.startDate } : {}), ...(endDate ? { EndDate: endDate } : {}) });
}

/*
 * The customer's correction on the SAP path (the event return.resubmitted, obj_type LOAN_APP, obj_key "<companyCode>/<srNo>"): the portal
 * wrote the corrected terms to T050/T051 (the origin) and called the round's resubmit; it does not touch T001. Here LAS does what the
 * HTTP resubmission does: the corrected amount and dates to the T001 row, Status back to Pending (01) with the return reason cleared,
 * then the origin marked "Resubmitted by Customer" with the time. Repeating it is harmless (a resubmitted origin is a duplicate).
 * → { status: "done" | "duplicate" | "error", reason? }: "error" is a bad row (no origin, not with the customer, no application, decided).
 */
export async function resubmittedFromSap(event, d = deps) {
  let key;
  try {
    key = originKeyOf(event.obj_key);
  } catch {
    return { status: "error", reason: `obj_key "${event.obj_key}" is not a loan application` };
  }
  const origin = (await d.readOrigins())[key];
  if (!origin) return { status: "error", reason: `application ${key.replace("-", "/")} has no origin row (T050)` };
  if (origin.pushback?.status === PUSHBACK_STATUS.resubmitted) return { status: "duplicate" };
  if (origin.pushback?.status !== PUSHBACK_STATUS.returned) return { status: "error", reason: `application ${key.replace("-", "/")} is not with the customer for correction` };
  const row = await d.readRow(key);
  if (!row) return { status: "error", reason: `SAP no longer holds application ${key.replace("-", "/")}` };
  if (![LAS_STATUS.pending, LAS_STATUS.reversed].includes(text(row.Status))) return { status: "error", reason: `application ${key.replace("-", "/")} is already decided (status ${text(row.Status)})` };
  const [companyCode, srNo] = [key.slice(0, key.indexOf("-")), key.slice(key.indexOf("-") + 1)];
  const startDate = text(origin.startDate);
  const endDate = startDate && origin.tenureMonths ? addMonths(startDate, origin.tenureMonths) : "";
  const property = d.remarksProperty();
  await d.patchRow(companyCode, srNo, {
    Status: LAS_STATUS.pending,
    ...(property && { [property]: "" }),
    RequestedAmount: origin.requestedAmount,
    ...(startDate ? { StartDate: startDate } : {}),
    ...(endDate ? { EndDate: endDate } : {}),
  });
  const at = d.now();
  await d.recordOrigin(key, { ...origin, resubmittedAt: at, pushback: { ...origin.pushback, status: PUSHBACK_STATUS.resubmitted } });
  d.invalidate();
  console.log(`PORTAL_LOAN_RESUBMITTED_FROM_SAP las=${key} portal=${origin.portalId} round=${origin.pushback?.round}`);
  return { status: "done" };
}

/* The moves LAS's own screens make on an application that is with the customer are refused until they resubmit it. */
// Advance, reject and return are the checker's and the maker's moves; Edit & Resubmit is the maker's own, for a record Reversed to them.
export const HELD = ["proposalAdvance", "proposalReject", "proposalReverse", "proposalResubmit"];
function heldKey(action, payload) {
  if (!HELD.includes(action) || !payload?.id) return "";
  try {
    return originKeyOf(payload.id);
  } catch {
    return "";
  }
}
function assertNotHeld(key, back) {
  // From SAP the origin carries only the round and the state (the rest is in the return round), so the day is told only when known.
  if (back?.status === PUSHBACK_STATUS.returned)
    throw new DomainError(`Application ${key.replace("-", "/")} is with the customer for correction (round ${back.round}${back.returnedAt ? `, since ${back.returnedAt}` : ""}). It comes back to the maker when they resubmit it.`, 409);
}
/* With a synchronous origin source (the file store, the browser guard's copy). */
export function assertNotWithCustomer(action, payload, d = deps) {
  const key = heldKey(action, payload);
  if (key) assertNotHeld(key, d.readOrigins()[key]?.pushback);
}
/* With an origin source that may be asynchronous (SAP): what the server's guard calls. */
export async function assertNotWithCustomerAsync(action, payload, d = deps) {
  const key = heldKey(action, payload);
  if (key) assertNotHeld(key, (await d.readOrigins())[key]?.pushback);
}
