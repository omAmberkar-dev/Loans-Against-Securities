/*
 * A portal customer's request to update their Demat or Bank details (2026-11-21): the customer is missing the Demat
 * details (needed before a sanction) or the Bank details (needed before a drawdown) and asks LAS to add them. The
 * request waits as "Requested" for a LAS maker, who applies it (the existing completeDetails: the customer's T009 row,
 * only the fields it holds empty) or declines it with a reason. The portal reads LAS's record (readiness) and opens its
 * Apply buttons only once LAS holds the details.
 *
 *   portalReadiness(portalId)             { found, demat: { missing, request }, bank: { missing, request } }
 *   createDetailsRequest(body)            a new request, status Requested
 *   listDetailsRequests(status)           the maker's list
 *   detailsRequestAction(user, b)         { id, action: forward | approve | decline, remark }
 *
 * SECURITY BOUNDARY: the portal's key may write nothing to SAP but its customer's loan application rows
 * (sap/client.mjs runPortalLoanWrite), so a request made with it is only STORED here (data/customer-details-requests.json,
 * CUSTOMER_DETAILS_REQUEST_STORE; the same safe write as the refund requests). The T009 write is the maker's, under
 * their own session. The values include bank account numbers: they are never logged and never sent back to the portal.
 * Refusals the customer may read are `customerSafe` (as portal-drawdowns.mjs); anything SAP did is a plain 503 in the controller.
 */
import { randomUUID } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { rootDir } from "../config.mjs";
import { DomainError, permissions } from "../services/index.mjs";
import { READINESS } from "../services/customer-readiness-rules.mjs";
import { writeStore } from "../workspace/collateral-monitoring-store.mjs";
import { completeDetails, readiness } from "./customer-readiness.mjs";
import { findSapCustomerForApplication } from "./portal-customer.mjs";
import { portalIdOf } from "./portal-drawdowns.mjs";

export { portalIdOf };

/* What the routes read: replaced by the tests (a known partner, a fake T009). */
export const deps = {
  findPartner: (portalId) => findSapCustomerForApplication(portalId),
  readiness: (partner, kind) => readiness(partner, kind),
  completeDetails: (partner, kind, values, by) => completeDetails(partner, kind, values, by),
};

export const STATUS = { requested: "Requested", forwarded: "Forwarded", returned: "Returned", applied: "Applied", declined: "Declined" };
export const KINDS = Object.keys(READINESS);

const text = (v) => String(v ?? "").trim();
const refuse = (message, status = 400, extra = {}) => Object.assign(new DomainError(message, status), { customerSafe: true, ...extra });
const storeFile = () => process.env.CUSTOMER_DETAILS_REQUEST_STORE || path.join(rootDir, "data", "customer-details-requests.json");

export function readRequests(file = storeFile()) {
  if (!existsSync(file)) return { requests: [] };
  try {
    const data = JSON.parse(readFileSync(file, "utf8"));
    return { ...data, requests: Array.isArray(data.requests) ? data.requests : [] };
  } catch (e) {
    throw new DomainError(`The customer details request store ${file} could not be read (${e.message}). It was left as it is.`, 500);
  }
}
export const saveRequests = (data) => writeStore(data, storeFile());

const kindOf = (v) => {
  const kind = text(v);
  if (!KINDS.includes(kind)) throw refuse("kind must be demat or bank.");
  return kind;
};
const unpadded = (n) => text(n).replace(/^0+(?=\d)/, "");

/* The most recent request of `kind` for the customer, as the portal sees it: never the values, never the LAS user. */
export function portalRequestOf(r) {
  return r ? { id: r.id, status: r.status, requestedAt: r.requestedAt, remark: [STATUS.declined, STATUS.returned].includes(r.status) ? text(r.remark) : "" } : null;
}
function latest(data, portalId, kind) {
  return data.requests
    .filter((r) => r.portalId === portalId && r.kind === kind)
    .sort((a, b) => text(b.requestedAt).localeCompare(text(a.requestedAt)))[0];
}

/* GET readiness: what LAS's record of the customer lacks, by kind, and the latest request of each kind. */
export async function portalReadiness(portalId) {
  const none = { found: false, demat: { missing: [], request: null }, bank: { missing: [], request: null } };
  const partner = await deps.findPartner(portalId);
  if (!partner) return none;
  const data = readRequests();
  const out = { found: false, demat: { missing: [], request: portalRequestOf(latest(data, portalId, "demat")) }, bank: { missing: [], request: portalRequestOf(latest(data, portalId, "bank")) } };
  for (const kind of KINDS) {
    const r = await deps.readiness(partner, kind);
    // No T009 row: nothing LAS can read or fill, so it holds the customer back from nothing.
    if (r.found) {
      out.found = true;
      out[kind].missing = r.missing.map(({ key, label }) => ({ key, label }));
    }
  }
  if (!out.found) {
    out.demat.missing = [];
    out.bank.missing = [];
  }
  return out;
}

/* The body's values: only the fields of `kind`, cleaned and checked (400 with the field's own message), at least one given. */
function valuesOfBody(kind, raw) {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) throw refuse("Enter the details to add.");
  const values = {};
  for (const f of READINESS[kind].fields) {
    const given = raw[f.key];
    if (given === undefined || given === null || text(given) === "") continue;
    if (typeof given === "object") throw refuse(`${f.label} is not valid.`, 400, { field: f.key });
    const value = f.clean(given);
    const problem = f.check(value);
    if (problem) throw refuse(problem, 400, { field: f.key });
    values[f.key] = value;
  }
  if (!Object.keys(values).length) throw refuse("Enter at least one of the details to add.");
  return values;
}

/* POST: one request, one customer, one kind, status Requested. Nothing is written to SAP. */
export async function createDetailsRequest(body) {
  const portalId = portalIdOf(body?.portalId);
  const kind = kindOf(body?.kind);
  const values = valuesOfBody(kind, body?.values);
  const partner = await deps.findPartner(portalId);
  if (!partner) throw refuse("Your customer account is not set up for loans yet. Please try again once your onboarding is approved.", 404);
  const data = readRequests();
  const title = READINESS[kind].title.toLowerCase();
  if (data.requests.some((r) => r.portalId === portalId && r.kind === kind && [STATUS.requested, STATUS.forwarded].includes(r.status)))
    throw refuse(`You already have a request to update your ${title} waiting for review. Please wait for it to be dealt with.`, 409);
  const held = await deps.readiness(partner, kind);
  if (!held.found) throw refuse("Your customer record is not available to update yet. Please try again once your onboarding is approved.", 404);
  const empty = new Set(held.missing.map((m) => m.key));
  // What the record already holds is never replaced, so it is not kept either.
  const fill = Object.fromEntries(Object.entries(values).filter(([key]) => empty.has(key)));
  if (!Object.keys(fill).length) throw refuse(`Nothing to update: those ${title} are already held on your record.`, 409);
  const now = new Date().toISOString();
  const r = {
    id: `DU-${randomUUID().slice(0, 8).toUpperCase()}`,
    portalId,
    partner: unpadded(partner),
    kind,
    values: fill,
    status: STATUS.requested,
    requestedAt: now,
    requestedBy: "customer portal",
    history: [{ at: now, by: "customer portal", action: "Requested by customer" }],
  };
  data.requests.unshift(r);
  await saveRequests(data);
  console.log(`PORTAL_DETAILS_REQUESTED ${r.id} portal=${portalId} kind=${kind} fields=${Object.keys(fill).length}`);
  return { id: r.id, kind, status: r.status, requestedAt: r.requestedAt };
}

/* A request as the maker's screen reads it (values included: the maker applies them). */
export const makerRequestOf = (r) => ({
  id: r.id,
  portalId: r.portalId,
  partner: r.partner,
  customerName: text(r.customerName),
  kind: r.kind,
  values: r.values || {},
  status: r.status,
  requestedAt: r.requestedAt,
  remark: text(r.remark),
  makerRemark: text(r.makerRemark),
  history: r.history || [],
});

const canView = (role) => permissions.portalMakerAct.includes(role) || permissions.portalCheckerAct.includes(role);

/* GET (session): status Requested | Applied | Declined | all (default all), newest first. */
export function listDetailsRequests(user, status = "all") {
  if (!canView(user?.role)) throw new DomainError(`You are signed in as ${user?.role}: you cannot see customers' details updates.`, 403);
  const want = text(status) || "all";
  if (want !== "all" && !Object.values(STATUS).includes(want)) throw new DomainError("status: Requested, Applied, Declined or all.");
  return readRequests()
    .requests.filter((r) => want === "all" || r.status === want)
    .sort((a, b) => text(b.requestedAt).localeCompare(text(a.requestedAt)))
    .map(makerRequestOf);
}

/* The maker's and the checker's actions, in maker-checker order (2026-11-21): the maker forwards a Requested update to the
   checker, or declines it with a reason; the checker approves a Forwarded one, the only step that writes to SAP (completeDetails,
   under the checker's own session), or declines it with a reason. The maker who forwarded it cannot approve it. */
export async function detailsRequestAction(user, b) {
  const action = text(b?.action);
  if (!["forward", "approve", "decline", "send_back"].includes(action)) throw new DomainError("Choose forward, approve, decline or send back.");
  const isMaker = permissions.customerCreate.includes(user?.role);
  const isChecker = permissions.portalCheckerAct.includes(user?.role);
  const remark = text(b?.remark);
  const id = text(b?.id);
  const find = (data) => {
    const r = data.requests.find((x) => x.id === id);
    if (!r) throw new DomainError("That details update request no longer exists.", 404);
    return r;
  };
  const at = new Date().toISOString();
  const notWaiting = (r, status) => new DomainError(`Details update ${r.id} is ${r.status}, not ${status.toLowerCase()}. Refresh the list.`, 409);

  if (action === "forward") {
    if (!isMaker) throw new DomainError(`You are signed in as ${user?.role}: only a maker forwards a customer's details update to the checker.`, 403);
    const data = readRequests();
    const r = find(data);
    if (r.status !== STATUS.requested) throw notWaiting(r, STATUS.requested);
    r.status = STATUS.forwarded;
    r.forwardedBy = user.username;
    r.forwardedAt = at;
    r.history.push({ at, by: user.username, action: "Forwarded to checker" });
    await saveRequests(data);
    return makerRequestOf(r);
  }

  if (action === "decline") {
    if (!isMaker && !isChecker) throw new DomainError(`You are signed in as ${user?.role}: you cannot decline a customer's details update.`, 403);
    if (!remark) throw new DomainError("Enter the reason for declining: the customer is told it.");
    const data = readRequests();
    const r = find(data);
    if (r.status === STATUS.requested && !isMaker) throw new DomainError("Only the maker declines a request not yet forwarded to the checker.", 403);
    if (r.status === STATUS.forwarded && !isChecker) throw new DomainError("Only the checker declines a request the maker has forwarded.", 403);
    if (![STATUS.requested, STATUS.forwarded].includes(r.status)) throw notWaiting(r, STATUS.forwarded);
    r.status = STATUS.declined;
    r.declinedBy = user.username;
    r.declinedAt = at;
    r.remark = remark;
    r.history.push({ at, by: user.username, action: "Declined", note: remark });
    await saveRequests(data);
    return makerRequestOf(r);
  }

  if (action === "send_back") {
    if (!remark) throw new DomainError("Enter the reason for sending it back: the reader is told it.");
    const data = readRequests();
    const r = find(data);
    // The checker sends a forwarded request back to the maker (it waits as Requested again); the maker sends a request
    // back to the customer (Returned: the customer sees the reason and may send the details again).
    if (r.status === STATUS.forwarded) {
      if (!isChecker) throw new DomainError("Only the checker sends a forwarded request back to the maker.", 403);
      if (r.forwardedBy === user.username) throw new DomainError("Maker and checker must be different users: you forwarded this update.", 403);
      r.status = STATUS.requested;
      r.makerRemark = remark;
      delete r.forwardedBy;
      delete r.forwardedAt;
      r.history.push({ at, by: user.username, action: "Sent back to maker", note: remark });
    } else if (r.status === STATUS.requested) {
      if (!isMaker) throw new DomainError("Only the maker sends a request back to the customer.", 403);
      r.status = STATUS.returned;
      r.remark = remark;
      r.returnedBy = user.username;
      r.returnedAt = at;
      r.history.push({ at, by: user.username, action: "Returned to customer", note: remark });
    } else {
      throw notWaiting(r, STATUS.requested);
    }
    await saveRequests(data);
    return makerRequestOf(r);
  }

  // approve: the checker's, on a forwarded request, by someone other than the maker who forwarded it.
  if (!isChecker) throw new DomainError(`You are signed in as ${user?.role}: only a checker approves a customer's details update.`, 403);
  const snapshot = find(readRequests());
  if (snapshot.status !== STATUS.forwarded) throw notWaiting(snapshot, STATUS.forwarded);
  if (snapshot.forwardedBy === user.username) throw new DomainError("Maker and checker must be different users: you forwarded this update.", 403);
  // The SAP write first, under the checker's own session: a failure leaves the request Forwarded (the error is the caller's).
  const { filled } = await deps.completeDetails(snapshot.partner, snapshot.kind, snapshot.values, user.username);
  const data = readRequests();
  const r = find(data);
  r.status = STATUS.applied;
  r.appliedBy = user.username;
  r.appliedAt = at;
  r.filled = filled;
  r.history.push({ at, by: user.username, action: "Approved and applied", ...(filled.length ? {} : { note: "The customer's record already held these details, so nothing was written." }) });
  await saveRequests(data);
  return makerRequestOf(r);
}
