import test from "node:test";
import assert from "node:assert/strict";

/*
 * Customers' Demat / Bank details requests (integrations/portal-details-requests.mjs) now decided in SAP's change-request tables (T044 header, T045
 * values; sap/details-requests.mjs): no file store, no portal-facing route. SAP is an in-memory fake of the two entity sets; the customer's record
 * (completeDetails) is a fake behind `deps`. Covers the list and its shape, forward, decline, send back, approve with the four-eyes rule, the
 * answers to a stale row (409, a 412 read again once), and that no value is ever logged. No SAP is called.
 */
const mod = await import("../server/integrations/portal-details-requests.mjs");
const { deps, detailsRequestAction, listDetailsRequests, STATUS } = mod;

const maker = { username: "maker1", role: "maker" };
const checker = { username: "checker1", role: "checker" };
const operations = { username: "ops", role: "operations" };
const DEMAT = { demat_id: "1208160000934521", dp_id: "12081600", bo_id: "1208160000934521", depository: "CDSL" };
const BANK = { bank_account_no: "86053262062", ifsc_code: "UTIB0106728", bank_name: "Axis Bank", branch_name: "Pune", account_holder_name: "Apex" };

const head = (id, over = {}) => ({
  change_req_id: id,
  customer_id: "CR00000107",
  business_partner: "0700000815",
  kind: "DEMAT",
  origin: "portal",
  status: "REQUESTED",
  origin_status: "",
  requested_by_user: "customer@example.com",
  requested_at: "2026-11-30T12:09:43Z",
  maker_user: "",
  maker_at: null,
  checker_user: "",
  checker_at: null,
  applied_at: null,
  customer_reason: "",
  local_last_changed_at: "2026-11-30T12:09:43Z",
  "@odata.etag": 'W/"1"',
  ...over,
});

/* The two entity sets, a GET / PATCH on a header, and the calls made. `conflicts`: PATCHes answered 412 first. */
function fakeSap({ heads = [], values = {}, conflicts = 0, fail } = {}) {
  const table = new Map(heads.map((h) => [h.change_req_id, h]));
  const calls = [];
  let left = conflicts;
  return {
    calls,
    table,
    sap: {
      readAll: async (_s, set, query) => {
        if (set === "LasChangeRequest") return [...table.values()].filter((h) => !/kind eq/.test(decodeURIComponent(query || "")) || ["DEMAT", "BANK"].includes(h.kind));
        return Object.entries(values).flatMap(([id, kv]) => Object.entries(kv).map(([k, v]) => ({ change_req_id: id, field_key: k, t009_field: k, old_value: "", new_value: v })));
      },
      request: async (_s, method, path, _q, body, headers) => {
        calls.push({ method, path, body, headers });
        if (fail?.(method)) return fail(method);
        const id = /change_req_id='([^']+)'/.exec(path)?.[1];
        const row = table.get(id);
        if (method === "GET") return row ? { status: 200, body: row } : { status: 404, body: {} };
        if (left-- > 0) return { status: 412, body: {} };
        Object.assign(row, body, { "@odata.etag": `W/"${calls.length + 1}"` });
        return { status: 200, body: row };
      },
    },
  };
}

/* The generic return set (T024) as the module uses it: one open round per record, 05 with the maker, 03 resubmitted, 06 withdrawn. */
function fakeReturns({ failWithdraw = false } = {}) {
  const rounds = [];
  const log = [];
  const isOpen = (r) => ["01", "02", "05"].includes(r.status);
  return {
    rounds,
    log,
    api: {
      remarks: async () => Object.fromEntries(rounds.filter((r) => r.status === "05").map((r) => [r.entity_key, r.overall_remark])),
      open: async (id) => rounds.find((r) => r.entity_key === id && isOpen(r)) || null,
      create: async (input) => {
        log.push(["create", input]);
        if (rounds.some((r) => r.entity_key === input.entityKey && isOpen(r))) throw Object.assign(new Error("That record already has an open return"), { status: 409 });
        const row = { entity_type: input.entityType, entity_key: input.entityKey, round_no: String(rounds.filter((r) => r.entity_key === input.entityKey).length + 1).padStart(3, "0"), status: input.toRole === "CUSTOMER" ? "02" : "05", overall_remark: input.overallRemark, from: input.fromRole, to: input.toRole, by: input.byUser };
        rounds.push(row);
        return row;
      },
      resubmit: async (id, round) => {
        log.push(["resubmit", id, round]);
        rounds.find((r) => r.entity_key === id && r.round_no === round).status = "03";
      },
      withdraw: async (id, round) => {
        log.push(["withdraw", id, round]);
        if (failWithdraw) throw new Error("SAP could not be reached");
        rounds.find((r) => r.entity_key === id && r.round_no === round).status = "06";
      },
    },
  };
}

function use({ heads, values, failWithdraw, ...rest } = {}) {
  const f = fakeSap({ heads, values, ...rest });
  const ret = fakeReturns({ failWithdraw });
  const filled = [];
  Object.assign(deps, {
    service: () => ({ key: "lasOnb" }),
    names: async () => ({ "700000815": "Chola Tools" }),
    completeDetails: async (partner, kind, vals, by) => (filled.push({ partner, kind, vals, by }), { filled: Object.keys(vals) }),
    now: () => "2026-12-03T10:00:00.000Z",
    sap: f.sap,
    returns: ret.api,
  });
  return { ...f, filled, rounds: ret.rounds, returnLog: ret.log };
}

test("the list: Demat and Bank requests as the screen reads them, newest first, with the customer's name, status words and a history from the columns", async () => {
  const { table } = use({
    heads: [
      head("UR000000002", { requested_at: "2026-11-30T12:09:43Z" }),
      head("UR000000003", { status: "APPLIED", requested_at: "2026-11-30T12:25:23Z", maker_user: "maker", maker_at: "2026-11-30T13:59:22Z", checker_user: "checker", checker_at: "2026-11-30T13:59:54Z", applied_at: "2026-11-30T13:59:54Z" }),
      head("UR000000004", { status: "", requested_at: null }),
      head("UM000000008", { kind: "PROFILE", status: "REJECTED" }),
      head("UR000000006", { kind: "BANK", status: "REJECTED", requested_at: "2026-12-01T09:00:00Z", maker_user: "maker", maker_at: "2026-12-01T09:05:00Z", customer_reason: "No need" }),
    ],
    values: { UR000000002: DEMAT, UR000000003: DEMAT, UR000000006: BANK },
  });
  const all = await listDetailsRequests(checker, "all");
  assert.deepEqual(all.map((r) => [r.id, r.kind, r.status]), [["UR000000006", "bank", "Declined"], ["UR000000003", "demat", "Applied"], ["UR000000002", "demat", "Requested"]], "newest first; a blank status and a PROFILE request are not listed");
  const first = all.find((r) => r.id === "UR000000002");
  assert.deepEqual(first.values, DEMAT);
  assert.equal(first.customerName, "Chola Tools");
  assert.equal(first.partner, "700000815", "the business partner without SAP's leading zero");
  assert.equal(first.portalId, "CR00000107");
  const applied = all.find((r) => r.id === "UR000000003");
  assert.deepEqual(applied.history.map((h) => [h.by, h.action]), [["customer portal", "Requested by customer"], ["maker", "Forwarded to checker"], ["checker", "Approved and applied"]]);
  const declined = all.find((r) => r.id === "UR000000006");
  assert.equal(declined.remark, "No need");
  assert.deepEqual(declined.history.at(-1), { at: "2026-12-01T09:05:00Z", by: "maker", action: "Declined", note: "No need" });
  assert.deepEqual((await listDetailsRequests(maker, "Applied")).map((r) => r.id), ["UR000000003"], "the status filter");
  assert.equal(table.size, 5);
});

test("permissions and the status filter: maker, checker and admin view; operations does not; an unknown status is refused", async () => {
  use({ heads: [head("UR000000002")], values: { UR000000002: DEMAT } });
  await assert.rejects(() => listDetailsRequests(operations, "all"), (e) => e.status === 403);
  assert.equal((await listDetailsRequests({ username: "a", role: "admin" }, "all")).length, 1);
  await assert.rejects(() => listDetailsRequests(maker, "nonsense"), /status:/);
});

test("forward: only a maker, only a Requested one; T044 becomes FORWARDED with the maker and when, sent with the row's ETag", async () => {
  const { calls, table } = use({ heads: [head("UR000000002")], values: { UR000000002: DEMAT } });
  await assert.rejects(() => detailsRequestAction(checker, { id: "UR000000002", action: "forward" }), (e) => e.status === 403);
  const r = await detailsRequestAction(maker, { id: "UR000000002", action: "forward" });
  assert.equal(r.status, "Forwarded");
  const patch = calls.find((c) => c.method === "PATCH");
  assert.equal(patch.headers["if-match"], 'W/"1"');
  assert.deepEqual(patch.body, { status: "FORWARDED", maker_user: "maker1", maker_at: "2026-12-03T10:00:00.000Z" });
  assert.equal(table.get("UR000000002").status, "FORWARDED");
  await assert.rejects(() => detailsRequestAction(maker, { id: "UR000000002", action: "forward" }), (e) => e.status === 409 && /forwarded, not requested/i.test(e.message));
  await assert.rejects(() => detailsRequestAction(maker, { id: "UR000000099", action: "forward" }), (e) => e.status === 404);
});

test("decline: a reason is required and becomes the customer's; the maker declines a Requested one, the checker a Forwarded one, nobody else", async () => {
  const { table } = use({ heads: [head("UR000000002"), head("UR000000003", { status: "FORWARDED", maker_user: "maker1" })], values: {} });
  await assert.rejects(() => detailsRequestAction(maker, { id: "UR000000002", action: "decline" }), /reason/i);
  await assert.rejects(() => detailsRequestAction(checker, { id: "UR000000002", action: "decline", remark: "no" }), (e) => e.status === 403);
  await assert.rejects(() => detailsRequestAction(maker, { id: "UR000000003", action: "decline", remark: "no" }), (e) => e.status === 403);
  const a = await detailsRequestAction(maker, { id: "UR000000002", action: "decline", remark: "Not needed" });
  assert.equal(a.status, "Declined");
  assert.equal(a.remark, "Not needed");
  const row = table.get("UR000000002");
  assert.deepEqual([row.status, row.customer_reason, row.maker_user, row.checker_user], ["REJECTED", "Not needed", "maker1", ""]);
  await detailsRequestAction(checker, { id: "UR000000003", action: "decline", remark: "Wrong holder" });
  const second = table.get("UR000000003");
  assert.deepEqual([second.status, second.customer_reason, second.checker_user], ["REJECTED", "Wrong holder", "checker1"]);
  await assert.rejects(() => detailsRequestAction(maker, { id: "UR000000002", action: "decline", remark: "again" }), (e) => e.status === 409);
});

test("send back: the maker returns a Requested one to the customer with the reason; the checker sends a Forwarded one back to the maker (not their own forward)", async () => {
  const { table } = use({ heads: [head("UR000000002"), head("UR000000003", { status: "FORWARDED", maker_user: "maker1", maker_at: "2026-12-02T08:00:00Z" })], values: {} });
  await assert.rejects(() => detailsRequestAction(maker, { id: "UR000000002", action: "send_back" }), /reason/i);
  const returned = await detailsRequestAction(maker, { id: "UR000000002", action: "send_back", remark: "Send the demat statement" });
  assert.equal(returned.status, "Returned");
  assert.equal(returned.remark, "Send the demat statement");
  assert.equal(table.get("UR000000002").customer_reason, "Send the demat statement");
  await assert.rejects(() => detailsRequestAction({ username: "Maker1", role: "admin" }, { id: "UR000000003", action: "send_back", remark: "x" }), (e) => e.status === 403 && /different users/.test(e.message), "the maker who forwarded it, even in another case");
  const back = await detailsRequestAction(checker, { id: "UR000000003", action: "send_back", remark: "Check the DP id" });
  assert.equal(back.status, "Requested");
  assert.equal(back.makerRemark, "Check the DP id", "the maker reads the note, from the open return round");
  const row = table.get("UR000000003");
  assert.deepEqual([row.status, row.maker_user, row.maker_at, row.customer_reason], ["REQUESTED", "", null, ""], "the forward is withdrawn and the customer-visible reason is untouched");
});

test("send back by the checker is a return round to the MAKER in the generic return set (T024, CHANGE_REQ), never the customer's reason", async () => {
  const { rounds, returnLog, table } = use({ heads: [head("UR000000003", { status: "FORWARDED", maker_user: "maker1" })], values: {} });
  await detailsRequestAction(checker, { id: "UR000000003", action: "send_back", remark: "Check the DP id" });
  assert.deepEqual(returnLog[0], ["create", { entityType: "CHANGE_REQ", entityKey: "UR000000003", fromRole: "CHECKER", toRole: "MAKER", byUser: "checker1", overallRemark: "Check the DP id" }]);
  assert.deepEqual([rounds.length, rounds[0].status, rounds[0].round_no], [1, "05", "001"]);
  assert.equal(table.get("UR000000003").customer_reason, "", "the customer reads customer_reason: the note is not put there");
  // The note reaches the maker in the list, while the request waits as Requested.
  const listed = (await listDetailsRequests(maker, "Requested")).find((r) => r.id === "UR000000003");
  assert.equal(listed.makerRemark, "Check the DP id");
  // Forwarding it again answers the note: the open round is closed (resubmitted), the note no longer shows, and a later send back is round 002.
  await detailsRequestAction(maker, { id: "UR000000003", action: "forward" });
  assert.deepEqual(returnLog.at(-1), ["resubmit", "UR000000003", "001"]);
  assert.equal(rounds[0].status, "03");
  assert.equal((await listDetailsRequests(checker, "Forwarded"))[0].makerRemark, "");
  await detailsRequestAction({ username: "checker2", role: "checker" }, { id: "UR000000003", action: "send_back", remark: "Still wrong" });
  assert.deepEqual([rounds.length, rounds[1].round_no, rounds[1].status], [2, "002", "05"]);
});

test("a send back whose move failed is retried without a second round (SAP allows one open round per record)", async () => {
  const { rounds, returnLog } = use({ heads: [head("UR000000003", { status: "FORWARDED", maker_user: "maker1" })], values: {}, fail: (m) => (m === "PATCH" ? { status: 400, body: { error: { message: "bad value" } } } : null) });
  await assert.rejects(() => detailsRequestAction(checker, { id: "UR000000003", action: "send_back", remark: "Check the DP id" }), /refused the change/);
  assert.equal(rounds.length, 1, "the round was written before the move");
  // The retry: SAP accepts now; the open round is reused, not created again.
  const sap = fakeSap({ heads: [head("UR000000003", { status: "FORWARDED", maker_user: "maker1" })], values: {} });
  deps.sap = sap.sap;
  const r = await detailsRequestAction(checker, { id: "UR000000003", action: "send_back", remark: "Check the DP id" });
  assert.equal(r.status, "Requested");
  assert.equal(returnLog.filter((l) => l[0] === "create").length, 1);
  assert.equal(rounds.length, 1);
});

test("a request declined, or returned to the customer, while the checker's note is open: the round is withdrawn; a failure doing so is logged and never undoes the decision", async () => {
  const one = use({ heads: [head("UR000000003", { status: "FORWARDED", maker_user: "maker1" })], values: {} });
  await detailsRequestAction(checker, { id: "UR000000003", action: "send_back", remark: "Check" });
  await detailsRequestAction(maker, { id: "UR000000003", action: "decline", remark: "Not needed" });
  assert.equal(one.rounds[0].status, "06", "declined: the open round is withdrawn");
  assert.equal(one.table.get("UR000000003").status, "REJECTED");

  const two = use({ heads: [head("UR000000004", { status: "FORWARDED", maker_user: "maker1" })], values: {} });
  await detailsRequestAction(checker, { id: "UR000000004", action: "send_back", remark: "Check" });
  await detailsRequestAction(maker, { id: "UR000000004", action: "send_back", remark: "Send the statement" });
  assert.equal(two.rounds[0].status, "06", "returned to the customer: the open round is withdrawn");
  assert.equal(two.table.get("UR000000004").status, "RETURNED");

  const three = use({ heads: [head("UR000000005", { status: "FORWARDED", maker_user: "maker1" })], values: {}, failWithdraw: true });
  await detailsRequestAction(checker, { id: "UR000000005", action: "send_back", remark: "Check" });
  const logged = [];
  const keep = console.error;
  console.error = (...a) => logged.push(a.join(" "));
  let result;
  try {
    result = await detailsRequestAction(maker, { id: "UR000000005", action: "decline", remark: "No" });
  } finally {
    console.error = keep;
  }
  assert.equal(result.status, "Declined", "the decision stands");
  assert.equal(three.table.get("UR000000005").status, "REJECTED");
  assert.equal(logged.some((l) => /PORTAL_DETAILS_ROUND_NOT_CLOSED UR000000005/.test(l)), true);
});

test("approve: only a checker, not the maker who forwarded it; the record is written first (completeDetails, the checker's name), then T044 is APPLIED", async () => {
  const { calls, table, filled } = use({ heads: [head("UR000000003", { status: "FORWARDED", maker_user: "maker1" })], values: { UR000000003: DEMAT } });
  await assert.rejects(() => detailsRequestAction(maker, { id: "UR000000003", action: "approve" }), (e) => e.status === 403);
  await assert.rejects(() => detailsRequestAction({ username: "MAKER1", role: "admin" }, { id: "UR000000003", action: "approve" }), (e) => e.status === 403 && /different users/.test(e.message));
  assert.equal(filled.length, 0, "nothing was written to the record by the refusals");
  const r = await detailsRequestAction(checker, { id: "UR000000003", action: "approve" });
  assert.equal(r.status, "Applied");
  assert.deepEqual(filled, [{ partner: "700000815", kind: "demat", vals: DEMAT, by: "checker1" }]);
  const patch = calls.filter((c) => c.method === "PATCH").at(-1);
  assert.deepEqual(patch.body, { status: "APPLIED", checker_user: "checker1", checker_at: "2026-12-03T10:00:00.000Z", applied_at: "2026-12-03T10:00:00.000Z" });
  assert.equal(table.get("UR000000003").status, "APPLIED");
  await assert.rejects(() => detailsRequestAction(checker, { id: "UR000000003", action: "approve" }), (e) => e.status === 409);
});

test("approve: a failure writing the record leaves it Forwarded and writes nothing to T044; a failure marking T044 says the record was updated and approving again is safe", async () => {
  const one = use({ heads: [head("UR000000003", { status: "FORWARDED", maker_user: "maker1" })], values: { UR000000003: BANK } });
  deps.completeDetails = async () => {
    throw new Error("SAP refused the customer record");
  };
  await assert.rejects(() => detailsRequestAction(checker, { id: "UR000000003", action: "approve" }), /SAP refused the customer record/);
  assert.equal(one.calls.filter((c) => c.method === "PATCH").length, 0);
  assert.equal(one.table.get("UR000000003").status, "FORWARDED");

  const two = use({ heads: [head("UR000000003", { status: "FORWARDED", maker_user: "maker1" })], values: { UR000000003: BANK }, fail: (m) => (m === "PATCH" ? { status: 400, body: { error: { message: "bad value" } } } : null) });
  await assert.rejects(() => detailsRequestAction(checker, { id: "UR000000003", action: "approve" }), (e) => /record was updated, but SAP did not mark details update UR000000003 Applied/.test(e.message) && /Approve it again/.test(e.message));
  assert.equal(two.filled.length, 1);
});

test("a row changed under us: a 412 is read again once and then goes through; a second one is a 409", async () => {
  const once = use({ heads: [head("UR000000002")], values: {}, conflicts: 1 });
  await detailsRequestAction(maker, { id: "UR000000002", action: "forward" });
  assert.equal(once.table.get("UR000000002").status, "FORWARDED");
  assert.equal(once.calls.filter((c) => c.method === "GET").length >= 2, true, "the row was read again");
  use({ heads: [head("UR000000002")], values: {}, conflicts: 2 });
  await assert.rejects(() => detailsRequestAction(maker, { id: "UR000000002", action: "forward" }), (e) => e.status === 409 && /changed in SAP meanwhile/.test(e.message));
});

test("secrets: the values (account and demat numbers) are never logged", async () => {
  use({ heads: [head("UR000000003", { status: "FORWARDED", maker_user: "maker1", kind: "BANK" })], values: { UR000000003: BANK } });
  const logged = [];
  const keep = { log: console.log, error: console.error, warn: console.warn };
  for (const k of Object.keys(keep)) console[k] = (...a) => logged.push(a.join(" "));
  try {
    await detailsRequestAction(checker, { id: "UR000000003", action: "approve" });
  } finally {
    Object.assign(console, keep);
  }
  assert.equal(logged.some((l) => l.includes(BANK.bank_account_no) || l.includes(BANK.ifsc_code)), false);
  assert.equal(STATUS.declined, "Declined");
});
