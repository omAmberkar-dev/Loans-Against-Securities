import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

/*
 * A portal customer's Loan Closure request (2026-11-23; integrations/portal-closures.mjs): LAS's own dues test decides what can be asked
 * (a fixed check stands in for SAP), a customer sees only their own loans and requests, a request is with the maker until the maker's
 * Initiate (whose remark starts with the request's id) makes the closure, and from there its status is SAP's closure row.
 */
const dir = mkdtempSync(path.join(tmpdir(), "las-portal-closures-"));
process.env.PORTAL_CLOSURE_STORE = path.join(dir, "portal-closure-requests.json");
const { blockerOf, closureOptions, createPortalClosure, deps, listPortalClosures, makerPortalClosureAction, makerPortalClosures, statusOf } = await import("../server/integrations/portal-closures.mjs");
const { closureOfRequest, closureRefOf, markedRemark, requestIdOfClosure } = await import("../server/services/portal-closure-ref.mjs");
const { eventsOfCommand } = await import("../server/integrations/portal-events.mjs");
const { closureDocumentsNotice } = await import("../server/integrations/approval-mail.mjs");
const { closureFromSap } = await import("../server/services/closure.mjs");
const { readClosureRequests } = await import("../server/workspace/portal-closure-store.mjs");
const { CLOSURE_STATUS } = await import("../src/utils/closure.js");

const FAC = (o) => ({ id: "1000/5", partner: "0000000100", partnerDesc: "Acme", sanctionNo: "0000000009", stage: 80, companyCode: "1000", sanction: 500000, currency: "INR", startDate: "2026-01-01", endDate: "2028-01-01", ...o });
const OTHER = FAC({ id: "1000/6", partner: "0000000200", partnerDesc: "Other", sanctionNo: "0000000010" });
const CLEAR = { dues: 0, principal: 0, excess: 0, futureFlows: false };
const WS = { proposals: [FAC(), OTHER, FAC({ id: "1000/7", sanctionNo: "0000000011", stage: 90 })], closures: [] };
const PARTNERS = { 7: "0000000100", 8: "0000000200", 9: null };
const sent = [];
let check = CLEAR;
Object.assign(deps, {
  loadWorkspace: async () => WS,
  findPartner: async (id) => PARTNERS[id] ?? null,
  readCheck: async () => check,
  announce: async (partner, notices) => (sent.push({ partner, notices }), { notices: [{ pushed: true }] }),
});
const reset = () => {
  rmSync(process.env.PORTAL_CLOSURE_STORE, { force: true });
  WS.closures = [];
  check = CLEAR;
  sent.length = 0;
};
const MAKER = { username: "maker1", role: "maker" };
const post = (o) => createPortalClosure({ portalId: "7", facilityId: "1000-5", ...o });
const refused = async (fn, status, re) => {
  const e = await fn().then(() => null, (x) => x);
  assert.ok(e, "expected a refusal");
  assert.equal(e.status, status, e.message);
  if (re) assert.match(e.message, re);
  assert.equal(e.customerSafe, true);
};
/* A closure of the facility as closureFromSap shapes it, made from request `id` when given. */
const closure = (o = {}) => ({ id: "1000/0000000007", closureNo: "7", companyCode: "1000", proposalId: "1000/5", status: CLOSURE_STATUS.pending, initRemarks: "", remarks: "", approvedOn: "", steps: {}, ...o });

test("options: only the customer's own active facilities, with LAS's own test deciding eligible and why not", async () => {
  reset();
  const ok = await closureOptions("7");
  assert.deepEqual(ok.facilities.map((f) => f.sanctionNo), ["9"]);
  assert.deepEqual(ok.facilities[0], { facilityId: "1000-5", sanctionNo: "9", companyCode: "1000", amount: 500000, currency: "INR", startDate: "2026-01-01", endDate: "2028-01-01", eligible: true, reason: "", openRequestId: "" });
  check = { ...CLEAR, dues: 10 };
  const owing = (await closureOptions("7")).facilities[0];
  assert.equal(owing.eligible, false);
  assert.match(owing.reason, /Dues are still payable/);
  assert.deepEqual((await closureOptions("8")).facilities.map((f) => f.sanctionNo), ["10"]);
  assert.deepEqual((await closureOptions("9")).facilities, []);
});

test("blockerOf words each of LAS's four rules in the order it tests them, and never reads no check as clear", () => {
  assert.equal(blockerOf(CLEAR), "");
  assert.match(blockerOf({ ...CLEAR, dues: 1, principal: 1 }), /Dues/);
  assert.match(blockerOf({ ...CLEAR, principal: 1 }), /Principal/);
  assert.match(blockerOf({ ...CLEAR, futureFlows: true }), /repayments ahead/);
  assert.match(blockerOf({ ...CLEAR, excess: 5 }), /excess balance/);
  assert.match(blockerOf(null), /could not check/);
});

test("create: with the maker, source recorded, audit row, response shape; the note is cleaned and cut to LAS's remark limit", async () => {
  reset();
  const r = await post({ note: `  ${"x".repeat(300)}\n\tend ` });
  assert.match(r.id, /^CR-[A-Z0-9]{8}$/);
  assert.equal(r.status, "Pending with Maker");
  assert.equal(r.sanctionNo, "9");
  assert.equal(r.note.length, 200);
  const kept = readClosureRequests().requests[0];
  assert.equal(kept.proposalId, "1000/5");
  assert.equal(kept.portalId, "7");
  assert.equal(kept.history[0].action, "Requested by customer");
  assert.deepEqual((await listPortalClosures("7")).map((x) => x.id), [r.id]);
});

test("create: refused for another customer's loan, an inactive one, a loan with dues, an unreadable check, bad input", async () => {
  reset();
  await refused(() => post({ facilityId: "1000-6" }), 409, /not available for closure/);
  await refused(() => post({ facilityId: "1000-7" }), 409, /not available|active/);
  await refused(() => post({ facilityId: "" }), 400);
  await refused(() => post({ note: 5 }), 400);
  await refused(() => createPortalClosure({ portalId: "x", facilityId: "1000-5" }), 400);
  await refused(() => createPortalClosure({ portalId: "9", facilityId: "1000-5" }), 422);
  check = { ...CLEAR, dues: 10 };
  await refused(post, 409, /Dues are still payable/);
  check = null;
  await refused(post, 503, /could not check/);
  assert.equal(readClosureRequests().requests.length, 0);
});

test("create: no second request while one is with the maker or its closure is under way; allowed again after a rejection or a decline", async () => {
  reset();
  const first = await post();
  await refused(post, 409, /already in progress/);
  // The maker initiates: the closure carries the request's mark and is pending with the checker.
  WS.closures = [closure({ initRemarks: markedRemark(first.id, "please close") })];
  await refused(post, 409, /already in progress/);
  // The checker rejects it: the facility may be asked for again.
  WS.closures = [closure({ initRemarks: markedRemark(first.id), status: CLOSURE_STATUS.rejected, remarks: "Dues pending in SAP" })];
  const second = await post();
  assert.notEqual(second.id, first.id);
  await makerPortalClosureAction(MAKER, { id: second.id, action: "decline", remark: "Not eligible" });
  assert.ok(await post());
});

test("status follows SAP's closure row through the maker's mark: maker, checker, pushed back, rejected with its reason, approved, closed", async () => {
  reset();
  const r = await post();
  const mark = markedRemark(r.id, "x");
  assert.equal(requestIdOfClosure({ initRemarks: mark }), r.id);
  const status = async (o) => {
    WS.closures = o ? [closure({ initRemarks: mark, ...o })] : [];
    return (await listPortalClosures("7")).find((x) => x.id === r.id);
  };
  assert.equal((await status()).status, "Pending with Maker");
  assert.equal((await status({})).status, "Pending with Checker");
  assert.equal((await status({ status: CLOSURE_STATUS.returned })).status, "Pending with Maker");
  const rejected = await status({ status: CLOSURE_STATUS.rejected, remarks: "Collateral still pledged" });
  assert.deepEqual([rejected.status, rejected.remark], ["Rejected", "Collateral still pledged"]);
  const approved = await status({ status: CLOSURE_STATUS.running, approvedOn: "2026-11-23" });
  assert.deepEqual([approved.status, approved.stage, approved.approvedOn], ["Approved", "Closure In Progress", "2026-11-23"]);
  const closed = await status({ status: CLOSURE_STATUS.completed, approvedOn: "2026-11-23", steps: { documents: { at: "2026-11-25" } } });
  assert.deepEqual([closed.status, closed.closedOn], ["Approved", "2026-11-25"]);
  // A mark naming another facility's request never links, and the checker's pushback remark is never shown.
  WS.closures = [closure({ proposalId: "1000/6", initRemarks: mark })];
  assert.equal(closureOfRequest(readClosureRequests().requests[0], WS.closures), undefined);
});

test("a closure the maker started alone shows to the customer only once approved, under its own id", async () => {
  reset();
  WS.closures = [closure()];
  assert.deepEqual(await listPortalClosures("7"), []);
  WS.closures = [closure({ status: CLOSURE_STATUS.rejected })];
  assert.deepEqual(await listPortalClosures("7"), []);
  WS.closures = [closure({ status: CLOSURE_STATUS.running, approvedOn: "2026-11-23" })];
  const [row] = await listPortalClosures("7");
  assert.deepEqual([row.id, row.source, row.status], ["CLS-1000-7", "las", "Approved"]);
  assert.deepEqual(await listPortalClosures("8"), []);
});

test("a customer sees only their own requests", async () => {
  reset();
  await post();
  assert.deepEqual(await listPortalClosures("8"), []);
  assert.equal((await listPortalClosures("7")).length, 1);
  assert.deepEqual(await listPortalClosures("9"), []);
});

test("maker's list: the loan, the customer's words and whether LAS would let the Initiate through", async () => {
  reset();
  const r = await post({ note: "closing the account" });
  let [row] = await makerPortalClosures(MAKER);
  assert.deepEqual([row.id, row.waiting, row.blocker, row.note, row.customerName, row.proposalId], [r.id, true, "", "closing the account", "Acme", "1000/5"]);
  check = { ...CLEAR, excess: 20 };
  [row] = await makerPortalClosures(MAKER);
  assert.match(row.blocker, /excess balance/);
  WS.closures = [closure({ initRemarks: markedRemark(r.id) })];
  [row] = await makerPortalClosures({ username: "checker1", role: "checker" });
  assert.deepEqual([row.waiting, row.status, row.closureNo], [false, "Pending with Checker", "7"]);
  await assert.rejects(() => makerPortalClosures({ username: "x", role: "viewer" }), /cannot see/);
});

test("maker's decline: a reason is required, the customer is told it, no history leak, and only while it is with the maker", async () => {
  reset();
  const r = await post();
  await assert.rejects(() => makerPortalClosureAction({ username: "c", role: "checker" }, { id: r.id, action: "decline", remark: "no" }), /only a maker/);
  await assert.rejects(() => makerPortalClosureAction(MAKER, { id: r.id, action: "decline", remark: " " }), /reason/);
  await assert.rejects(() => makerPortalClosureAction(MAKER, { id: r.id, action: "forward" }), /decline/);
  await assert.rejects(() => makerPortalClosureAction(MAKER, { id: "CR-NOPE0000", action: "decline", remark: "x" }), /no longer exists/);
  const done = await makerPortalClosureAction(MAKER, { id: r.id, action: "decline", remark: "Loan has an open drawdown" });
  assert.match(done.message, /declined/);
  assert.equal(sent.length, 1);
  assert.equal(sent[0].partner, "100");
  const [n] = sent[0].notices;
  assert.equal(n.type, "closure");
  assert.equal(n.application_ref, r.id);
  assert.match(n.summary, /Reason: Loan has an open drawdown/);
  assert.equal(n.sent_by, "maker1");
  const mine = (await listPortalClosures("7"))[0];
  assert.deepEqual([mine.status, mine.remark], ["Rejected", "Loan has an open drawdown"]);
  assert.ok(!JSON.stringify(mine).includes("maker1"), "the maker's name never reaches the customer");
  await assert.rejects(() => makerPortalClosureAction(MAKER, { id: r.id, action: "decline", remark: "again" }), /no longer with the maker/);
  // A request the maker has already turned into a closure cannot be declined any more.
  const r2 = await post();
  WS.closures = [closure({ initRemarks: markedRemark(r2.id) })];
  await assert.rejects(() => makerPortalClosureAction(MAKER, { id: r2.id, action: "decline", remark: "late" }), /no longer with the maker/);
});

test("the checker's decision is told to the customer: approval always, rejection (with its reason) only for a closure they asked for", () => {
  const asked = closure({ initRemarks: markedRemark("CR-ABCD1234", "x") });
  const alone = closure();
  const run = (c, decision, reference = "") => eventsOfCommand({ action: "closureDecide", s: { closures: [c], proposals: WS.proposals }, payload: { id: c.id, decision, reference }, by: "checker1" });
  const approved = run(asked, "Approve");
  assert.equal(approved[0].partner, "100");
  assert.deepEqual([approved[0].notices[0].type, approved[0].notices[0].application_ref, approved[0].notices[0].source_key], ["closure", "CR-ABCD1234", "closure-approved:1000-CR-ABCD1234"]);
  const rejected = run(asked, "Reject", "Pledge not released");
  assert.match(rejected[0].notices[0].summary, /was not approved\. Reason: Pledge not released/);
  assert.deepEqual(run(alone, "Reject", "x"), []);
  assert.equal(run(alone, "Approve")[0].notices[0].application_ref, "CLS-1000-7");
  assert.deepEqual(run(asked, "Pushback", "fix it"), []);
});

test("closureDocumentsNotice keys the documents' notice by the closure and names the request; closureFromSap keeps the Initiate remark apart", () => {
  const c = closure({ initRemarks: markedRemark("CR-ABCD1234") });
  const n = closureDocumentsNotice({ sanctionNo: "0000000009", companyCode: "1000" }, c, "LAS");
  assert.deepEqual([n.type, n.source_key, n.sanction_no, n.application_ref], ["closure", "closure:1000-CR-ABCD1234", "9", "CR-ABCD1234"]);
  assert.deepEqual(closureRefOf(closure()), { ref: "CLS-1000-7", fromCustomer: false });
  const row = closureFromSap({ Zbukrs: "1000", ZclosureNo: "0000000007", Zsrno: "5", ZsanctionNo: "9", Zstatus: "03", ZinitRemarks: "Customer request CR-ABCD1234: hi", ZapprRemarks: "no dues certificate yet" });
  assert.equal(row.initRemarks, "Customer request CR-ABCD1234: hi");
  assert.equal(row.remarks, "no dues certificate yet");
  assert.equal(requestIdOfClosure(row), "CR-ABCD1234");
  assert.equal(markedRemark("CR-ABCD1234", "y".repeat(500)).length, 200);
});

test("statusOf: with the maker until a closure exists; a decline shows the maker's reason", () => {
  assert.equal(statusOf({ status: "Requested" }, undefined).status, "Pending with Maker");
  assert.equal(statusOf({ status: "Declined", remarks: "r" }, undefined).remark, "r");
});
