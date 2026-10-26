import test from "node:test";
import assert from "node:assert/strict";
import { seed } from "./helpers/sample-workspace.mjs";
import { command, today } from "../server/services/index.mjs";
import { remarks } from "../src/forms/fields.js";

/*
 * Every rejection or return carries remarks (human, 2026-10-13): the form asks for them
 * in a multi-line box, the server refuses a decision without them, and the record keeps
 * them, with who decided, for the maker to read.
 */
const checker = { username: "checker", role: "checker" },
  operations = { username: "operations", role: "operations" };
function tx(s, u, a, b) {
  const next = structuredClone(s);
  const r = command(next, u, a, b);
  Object.assign(s, next);
  return r;
}

test("the remarks field: a required multi-line box, or required for one choice only", () => {
  const f = remarks("reason", "Rejection remarks");
  assert.equal(f.type, "textarea");
  assert.notEqual(f.required, false);
  assert.equal(f.check({ reason: "  " }), "A remark is required to reject or reverse: say why, so the maker can see it on the record.");
  assert.equal(f.check({ reason: "PAN mismatch" }), "");
  // Remarks needed to Reject, optional to Approve.
  const g = remarks("reason", "Remarks", { when: (v) => v.decision === "Reject" });
  assert.equal(g.required, false);
  assert.equal(g.check({ decision: "Approve", reason: "" }), "");
  assert.equal(g.check({ decision: "Reject", reason: "" }), "A remark is required to reject or reverse: say why, so the maker can see it on the record.");
});

test("each rejection or return is refused without remarks and keeps them when given", () => {
  const s = seed();

  // Applications: Reject and Pushback (return to the maker).
  for (const [action, field, pid] of [["proposalReject", "rejectionReason", "P2026-004"], ["proposalReverse", "returnReason", "P2026-005"]]) {
    assert.throws(() => tx(s, checker, action, { id: pid, reference: "  " }), /required/);
    tx(s, checker, action, { id: pid, reference: "Valuation report missing" });
    assert.equal(s.proposals.find((p) => p.id === pid)[field], "Valuation report missing");
  }
  const rejected = s.proposals.find((p) => p.id === "P2026-004");
  assert.deepEqual([rejected.rejectedBy, rejected.stage], ["checker", 99]);
  assert.equal(s.proposals.find((p) => p.id === "P2026-005").returnedBy, "checker");

  // Pledges: the depository's rejection, now with who recorded it and when.
  assert.throws(() => tx(s, checker, "pledgeReject", { id: "COL005", reason: "" }), /required/);
  tx(s, checker, "pledgeReject", { id: "COL005", reason: "Pledge request expired at the DP" });
  const c = s.collateral.find((x) => x.id === "COL005");
  assert.deepEqual([c.status, c.rejectionReason, c.rejectedBy, c.rejectedOn], ["DP rejected", "Pledge request expired at the DP", "checker", today()]);

  // Customers: operations' rejection, whose remarks were checked but not kept before.
  const cust = s.customers.find((x) => x.id === "C0004");
  cust.status = "Verified";
  cust.verifiedBy = "checker";
  assert.throws(() => tx(s, operations, "customerOpsReject", { id: "C0004", reason: "" }), /required/);
  tx(s, operations, "customerOpsReject", { id: "C0004", reason: "Address proof is unreadable" });
  const back = s.customers.find((x) => x.id === "C0004");
  assert.deepEqual([back.status, back.opsRejectionReason, back.opsRejectedBy, back.opsRejectedOn], ["Draft", "Address proof is unreadable", "operations", today()]);

  // Drawdown and other requests: remarks required to Reject.
  s.requests.push({ id: "REQ-T1", type: "Drawdown", proposalId: "P2026-001", status: "Pending", amount: 1, createdBy: "maker" });
  assert.throws(() => tx(s, checker, "requestDecide", { id: "REQ-T1", decision: "Reject", reason: " " }), /required/);
  tx(s, checker, "requestDecide", { id: "REQ-T1", decision: "Reject", reason: "Drawing power insufficient" });
  assert.deepEqual([s.requests.find((r) => r.id === "REQ-T1").status, s.requests.find((r) => r.id === "REQ-T1").reason], ["Rejected", "Drawing power insufficient"]);
});
