import test from "node:test";
import assert from "node:assert/strict";
import { createReturn, itemPath, openRound, readItems, resubmitReturn, roundPath, withdrawReturn } from "../server/integrations/sap/returns.mjs";

/*
 * Field-wise returns in SAP (integrations/sap/returns.mjs, the generic T024/T025 set) against injected fakes: the round number is
 * max + 1 and sent by the caller, one round open per record (409), a remark on every flagged field (400), the header first and then
 * its items, and a refused item takes the rows already written back out. No SAP is called.
 */
const service = { key: "lasReturn" };
const input = (extra = {}) => ({
  entityType: "LOAN_APP",
  entityKey: "9990/10000265",
  fromRole: "CHECKER",
  toRole: "CUSTOMER",
  byUser: "checker1",
  overallRemark: "Please correct the amount.",
  items: [
    { fieldKey: "requestedAmount", fieldLabel: "Loan amount", fieldGroup: "Loan", remark: "Does not match the securities", valueShown: "5000000" },
    { fieldKey: "purpose", fieldLabel: "Purpose", remark: "Too vague" },
  ],
  ...extra,
});
const fakeSap = ({ rounds = [], refuseItem = 0, mode = "flat" } = {}) => {
  const calls = [];
  let items = 0;
  return {
    calls,
    deps: {
      mode,
      now: () => "2026-11-27T10:00:00.000Z",
      readAll: async () => rounds,
      request: async (_svc, method, path, _query, body, headers) => {
        calls.push({ method, path, body, headers });
        if (method === "POST" && path === "LasReturnItem" && ++items === refuseItem) return { status: 400, body: { error: { message: { value: "Field refused" } } } };
        return { status: method === "DELETE" ? 204 : 201, body: { "@odata.etag": 'W/"1"' } };
      },
    },
  };
};

test("a first return to the customer: round 001, status 02, header first then the items", async () => {
  const { calls, deps } = fakeSap();
  const result = await createReturn(service, input(), deps);
  assert.deepEqual(result, { entityType: "LOAN_APP", entityKey: "9990/10000265", roundNo: 1, status: "02", items: [1, 2] });
  assert.deepEqual(calls.map((c) => [c.method, c.path]), [["POST", "LasReturn"], ["POST", "LasReturnItem"], ["POST", "LasReturnItem"]]);
  const head = calls[0].body;
  assert.equal(head.round_no, "001");
  assert.equal(head.status, "02");
  assert.equal(head.item_count, "002");
  assert.equal(head.returned_to_role, "CUSTOMER");
  assert.equal(head.returned_at, "2026-11-27T10:00:00.000Z");
  assert.deepEqual(
    [calls[1].body.item_no, calls[1].body.field_key, calls[1].body.remark, calls[1].body.value_shown, calls[1].body.fixed],
    ["001", "requestedAmount", "Does not match the securities", "5000000", false],
  );
});

test("a return to an internal role is status 05, and the next round is max + 1", async () => {
  const { deps } = fakeSap({ rounds: [{ round_no: "001", status: "03" }, { round_no: "002", status: "06" }] });
  const result = await createReturn(service, input({ toRole: "MAKER" }), deps);
  assert.equal(result.roundNo, 3);
  assert.equal(result.status, "05");
});

test("one open round per record: a second return is refused with 409 and nothing is written", async () => {
  const { calls, deps } = fakeSap({ rounds: [{ round_no: "001", status: "02" }] });
  await assert.rejects(createReturn(service, input(), deps), (e) => e.status === 409 && /open return \(round 1\)/.test(e.message));
  assert.equal(calls.length, 0);
});

test("every flagged field needs a remark, a key and to be listed once; a return needs a remark or a field", async () => {
  const { calls, deps } = fakeSap();
  await assert.rejects(createReturn(service, input({ items: [{ fieldKey: "purpose", fieldLabel: "Purpose", remark: " " }] }), deps), (e) => e.status === 400 && /every flagged field needs a remark/.test(e.message));
  await assert.rejects(createReturn(service, input({ items: [{ fieldKey: "a", remark: "x" }, { fieldKey: "a", remark: "y" }] }), deps), (e) => e.status === 400 && /twice/.test(e.message));
  await assert.rejects(createReturn(service, input({ items: [], overallRemark: "" }), deps), (e) => e.status === 400);
  assert.equal(calls.length, 0);
  // A remark alone, with no field, is a return.
  const alone = await createReturn(service, input({ items: [] }), deps);
  assert.deepEqual(alone.items, []);
});

test("a refused item takes the written rows back out, newest first, header last with its ETag", async () => {
  const { calls, deps } = fakeSap({ refuseItem: 2 });
  await assert.rejects(createReturn(service, input(), deps), (e) => e.status === 502 && /Field refused/.test(e.message) && /taken back out/.test(e.message));
  const deletes = calls.filter((c) => c.method === "DELETE");
  assert.deepEqual(deletes.map((c) => c.path), [itemPath("LOAN_APP", "9990/10000265", 1, 1), roundPath("LOAN_APP", "9990/10000265", 1)]);
  assert.equal(deletes[1].headers["If-Match"], 'W/"1"');
});

test("paths quote the key; the open round and items are read for the entity", async () => {
  assert.equal(roundPath("LOAN_APP", "9990/1", 2), "LasReturn(entity_type='LOAN_APP',entity_key='9990/1',round_no='002')");
  let seen;
  const readAll = async (_s, set, query) => {
    seen = { set, query: decodeURIComponent(query) };
    return set === "LasReturn" ? [{ round_no: "002", status: "02" }, { round_no: "001", status: "03" }] : [{ item_no: "002" }, { item_no: "001" }];
  };
  assert.equal((await openRound(service, "LOAN_APP", "9990/1", { readAll })).round_no, "002");
  assert.deepEqual((await readItems(service, "LOAN_APP", "9990/1", 2, { readAll })).map((i) => i.item_no), ["001", "002"]);
  assert.match(seen.query, /round_no eq '002'/);
});

test("deep create: one POST with the items inside, no round_no or item_no sent, SAP's numbers read back", async () => {
  const calls = [];
  const deps = {
    now: () => "2026-11-27T10:00:00.000Z",
    request: async (_s, method, path, _q, body) => {
      calls.push({ method, path, body });
      return { status: 201, body: { round_no: "004", status: "02", _Items: [{ item_no: "001" }, { item_no: "002" }] } };
    },
  };
  const result = await createReturn(service, input(), deps);
  assert.deepEqual(result, { entityType: "LOAN_APP", entityKey: "9990/10000265", roundNo: 4, status: "02", items: [1, 2] });
  assert.equal(calls.length, 1);
  assert.deepEqual([calls[0].method, calls[0].path], ["POST", "LasReturn"]);
  assert.ok(!("round_no" in calls[0].body) && !("status" in calls[0].body) && !("item_count" in calls[0].body));
  assert.ok(calls[0].body._Items.every((i) => !("item_no" in i) && i.fixed === false));
  assert.deepEqual(calls[0].body._Items.map((i) => i.field_key), ["requestedAmount", "purpose"]);
  assert.equal(calls[0].body.returned_to_role, "CUSTOMER");
});

test("deep create: SAP's ROUND_OPEN is a 409 and MISSING_REQUIRED a 400; the caller's own checks run before SAP", async () => {
  const refuse = (value) => ({ request: async () => ({ status: 400, body: { error: { message: { value } } } }) });
  await assert.rejects(createReturn(service, input(), refuse("ROUND_OPEN: round 1 is open")), (e) => e.status === 409);
  await assert.rejects(createReturn(service, input(), refuse("MISSING_REQUIRED: remark")), (e) => e.status === 400);
  await assert.rejects(createReturn(service, input({ items: [{ fieldKey: "a", fieldLabel: "A", remark: "" }] }), refuse("never reached")), (e) => e.status === 400 && /needs a remark/.test(e.message));
});

test("resubmit and withdraw: the round is read for its ETag, then the bound action is posted with it; a missing round is 404, UNANSWERED_ITEMS 409", async () => {
  const calls = [];
  const deps = (mode) => ({
    request: async (_s, method, path, _q, _b, headers) => {
      calls.push({ method, path, headers });
      if (method === "GET") return mode === "missing" ? { status: 404, body: {} } : { status: 200, body: { "@odata.etag": 'W/"R"' } };
      return mode === "unanswered" ? { status: 400, body: { error: { message: { value: "UNANSWERED_ITEMS" } } } } : { status: 200, body: { status: "03" } };
    },
  });
  assert.deepEqual(await resubmitReturn(service, "LOAN_APP", "9990/1", 2, deps("ok")), { status: "03" });
  assert.equal(calls[1].path, "LasReturn(entity_type='LOAN_APP',entity_key='9990/1',round_no='002')/SAP__self.resubmit");
  assert.equal(calls[1].headers["If-Match"], 'W/"R"');
  await withdrawReturn(service, "LOAN_APP", "9990/1", 2, deps("ok"));
  assert.match(calls[3].path, /SAP__self\.withdraw$/);
  await assert.rejects(resubmitReturn(service, "LOAN_APP", "9990/1", 2, deps("missing")), (e) => e.status === 404);
  await assert.rejects(resubmitReturn(service, "LOAN_APP", "9990/1", 2, deps("unanswered")), (e) => e.status === 409);
});
