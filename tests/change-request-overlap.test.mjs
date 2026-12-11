import test from "node:test";
import assert from "node:assert/strict";
import { assertNoOverlap, canonicalField, overlapMap } from "../server/integrations/sap/change-request-overlap.mjs";
import { staleAndPending } from "../server/integrations/sap/change-requests.mjs";

const head = (id, kind, status, partner = "0000700000912", customer_id = "RQ1") => ({ change_req_id: id, kind, status, business_partner: partner, customer_id });
const value = (id, field_key, t009_field = "") => ({ change_req_id: id, field_key, t009_field });

/* The same bank change under two kinds: the portal key on one, SAP's column name on the other. */
const rows = {
  [`LasChangeRequest`]: [
    head("A1", "PROFILE", "REQUESTED"),
    head("B1", "BANK", "REQUESTED"),
    head("C1", "PROFILE", "FORWARDED", "0000700000999", "RQ9"), // another customer
    head("D1", "PROFILE", "REQUESTED"), // address only
  ],
  LasChangeRequestValue: [
    value("A1", "ac_no", "ac_no"),
    value("A1", "ifsc", "ifsc"),
    value("B1", "bank_account_no", "AcNo"),
    value("C1", "bank_account_no"),
    value("D1", "city", "city"),
  ],
};
const deps = { readAll: async (_svc, set) => rows[set] };

test("bank field names meet through one canonical name", () => {
  assert.equal(canonicalField("ac_no"), "bank_account_no");
  assert.equal(canonicalField("bank_account_no"), "bank_account_no");
  assert.equal(canonicalField("city"), "city");
});

test("a PROFILE and a BANK request for the same account number block each other and name the other", async () => {
  await assert.rejects(
    () => assertNoOverlap({}, "A1", deps),
    (e) => e.status === 409 && /Request B1 \(Details update, Bank\) already covers bank account no\. Reject or complete one of them first\./.test(e.message),
  );
  await assert.rejects(() => assertNoOverlap({}, "B1", deps), (e) => e.status === 409 && /Request A1 \(Portal change\)/.test(e.message));
});

test("requests with no shared field, or of another customer, are unaffected", async () => {
  await assertNoOverlap({}, "D1", deps);
  await assertNoOverlap({}, "C1", deps);
  await assertNoOverlap({}, "NOT-OPEN", deps);
});

test("the list flags both rows of a pair and only them", async () => {
  const map = await overlapMap({}, deps);
  assert.deepEqual(Object.keys(map).sort(), ["A1", "B1"]);
  assert.equal(map.A1[0].id, "B1");
  assert.equal(map.B1[0].id, "A1");
});

test("completing or rejecting one lets the other proceed", async () => {
  const closed = { ...rows, LasChangeRequest: rows.LasChangeRequest.map((h) => (h.change_req_id === "A1" ? { ...h, status: "REJECTED" } : h)) };
  await assertNoOverlap({}, "B1", { readAll: async (_s, set) => closed[set] });
});

test("applying: a field already holding the requested value is not written again; a changed record is flagged", () => {
  const changes = [
    { key: "bank_name", t009: "BankName", value: "State Bank", old: "HDFC" },
    { key: "ifsc_code", t009: "Ifsc", value: "SBIN0001", old: "HDFC0001" },
  ];
  const done = staleAndPending(changes, { BankName: "State Bank", Ifsc: "HDFC0001" });
  assert.deepEqual(done.pending.map((c) => c.key), ["ifsc_code"]);
  assert.equal(done.stale.length, 0);
  const moved = staleAndPending(changes, { BankName: "Axis", Ifsc: "HDFC0001" });
  assert.deepEqual(moved.stale.map((s) => s.key), ["bank_name"]);
});
