import test from "node:test";
import assert from "node:assert/strict";
import { groupRequests, listChangeRequestsFromSap, queryFor } from "../server/integrations/sap/change-requests.mjs";

/*
 * The change-request queue read from SAP (integrations/sap/change-requests.mjs, view ZFS_I_LASCHGREQ = T044 + T045): one request per
 * ChangeReqID with its changed fields, SAP's status in the page's words, the queue a status belongs to, and a SAP failure that
 * stays a 503 (not a 404). No SAP is called.
 */
const row = (extra = {}) => ({
  ChangeReqID: "UR000000001",
  CustomerID: "C100",
  BusinessPartner: "0700000800",
  Kind: "PROFILE",
  Origin: "portal",
  Status: "REQUESTED",
  RequestedBy: "customer@example.com",
  RequestedAt: "2026-11-27T10:00:00.0000000Z",
  CustomerReason: "",
  FieldKey: "",
  ...extra,
});

test("the rows of one request become one request with its changed fields", () => {
  const out = groupRequests([row({ FieldKey: "phone" }), row({ FieldKey: "email" }), row({ FieldKey: "phone" })]);
  assert.equal(out.length, 1);
  assert.deepEqual(out[0].changed_fields, ["phone", "email"]);
  assert.equal(out[0].id, "UR000000001");
  assert.equal(out[0].customer_no, "0700000800");
});

test("a request with no values still appears once, with no fields", () => {
  const out = groupRequests([row({ Kind: "CORRECTION" })]);
  assert.equal(out.length, 1);
  assert.deepEqual(out[0].changed_fields, []);
});

test("status words and the queue a status belongs to", () => {
  const by = (Status) => groupRequests([row({ Status })])[0];
  assert.deepEqual([by("REQUESTED").status, by("REQUESTED").queue], ["update requested", "maker"]);
  assert.deepEqual([by("FORWARDED").status, by("FORWARDED").queue], ["sent for approval", "checker"]);
  assert.deepEqual([by("APPLIED").status, by("APPLIED").queue], ["approved", ""]);
  assert.equal(by("RETURNED").status, "returned");
  assert.equal(by("REJECTED").status, "rejected");
});

test("the newest request comes first", () => {
  const out = groupRequests([row({ ChangeReqID: "UR000000001", RequestedAt: "2026-11-01T00:00:00Z" }), row({ ChangeReqID: "UR000000002", RequestedAt: "2026-11-20T00:00:00Z" })]);
  assert.deepEqual(out.map((r) => r.id), ["UR000000002", "UR000000001"]);
});

test("each queue asks SAP for its own status, and LAS's own details requests are left out", () => {
  const decode = (q) => decodeURIComponent(queryFor(q));
  assert.match(decode("maker"), /Status eq 'REQUESTED'/);
  assert.match(decode("checker"), /Status eq 'FORWARDED'/);
  assert.doesNotMatch(decode("all"), /Status eq/);
  for (const q of ["maker", "checker", "all"]) assert.match(decode(q), /Kind ne 'DEMAT' and Kind ne 'BANK'/);
  assert.throws(() => queryFor("everyone"), /queue must be/);
});

test("an empty T044 is an empty list, not an error", async () => {
  assert.deepEqual(await listChangeRequestsFromSap({}, "all", { readAll: async () => [] }), []);
});

test("a SAP failure is passed on as it is (a 503 from the reader), not turned into a 404", async () => {
  const failing = async () => Object.assign(new Error("SAP could not be reached"), { status: 503 });
  await assert.rejects(
    () => listChangeRequestsFromSap({}, "all", { readAll: async () => { throw await failing(); } }),
    (e) => e.status === 503,
  );
});
