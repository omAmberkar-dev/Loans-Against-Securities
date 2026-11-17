import test from "node:test";
import assert from "node:assert/strict";
import { badgeText, navBadges } from "../src/layout/navBadges.js";

const data = {
  proposals: [{ stage: 30 }, { stage: 30 }, { stage: 30, returned: true }, { stage: 10, returned: true }],
  requests: [{ status: "Pending" }, { status: "Approved" }],
  margins: [{ status: "Open" }, { status: "Resolved" }],
  closures: [{ status: "Pending Approval" }, { status: "Completed" }],
};

test("a checker's badges count what waits on a decision", () => {
  assert.deepEqual(navBadges({ data, maker: false, checker: true }), { proposals: 2, loans: 1, limits: 1, closure: 1 });
});
test("a maker's badges count what was sent back; pages with nothing get none", () => {
  assert.deepEqual(navBadges({ data, maker: true, checker: false }), { proposals: 2, limits: 1 });
  assert.deepEqual(navBadges({ data: {}, maker: true, checker: true }), {});
});
test("long counts read 99+", () => {
  assert.equal(badgeText(7), "7");
  assert.equal(badgeText(120), "99+");
});
