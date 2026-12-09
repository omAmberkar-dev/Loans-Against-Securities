/* Role-based authorizations (docs/ROLE-BASED-USERS.md step 3): the catalog, whitelisting checks, composite roles. */
import test from "node:test";
import assert from "node:assert/strict";
import { permissions } from "../server/services/permissions.mjs";
import { AREAS, ACTIVITIES, COMMANDS, can, holds, isSuperuser, legacyGrants, resolveAccess, validGrant, wouldCycle } from "../server/services/authorizations.mjs";

test("every permissions.mjs key has a grant, and every grant names a catalog area and activity", () => {
  for (const key of Object.keys(permissions)) assert.ok(COMMANDS[key], `${key} has no area × activity`);
  for (const [key, [area, activity]] of Object.entries(COMMANDS)) {
    assert.ok(permissions[key], `${key} is not in permissions.mjs`);
    assert.ok(AREAS[area] && ACTIVITIES[activity], `${key}: ${area}:${activity} is not in the catalog`);
  }
});

test("keys sharing a grant have the same role list, so the seeded roles keep today's access exactly", () => {
  const byGrant = new Map();
  for (const [key, [area, activity]] of Object.entries(COMMANDS)) {
    const g = `${area}:${activity}`;
    const roles = [...permissions[key]].sort().join(",");
    if (byGrant.has(g)) assert.equal(roles, byGrant.get(g).roles, `${key} and ${byGrant.get(g).key} share ${g} with different roles`);
    else byGrant.set(g, { key, roles });
  }
});

test("whitelisting: a grant allows its command only; wildcards and the superuser", () => {
  const maker = { grants: legacyGrants("maker") };
  const checker = { grants: legacyGrants("checker") };
  assert.equal(can(maker, "proposalCreate"), true);
  assert.equal(can(maker, "proposalApprove"), false);
  assert.equal(can(checker, "proposalApprove"), true);
  assert.equal(can(checker, "proposalCreate"), false);
  assert.equal(can(maker, "noSuchCommand"), false);
  assert.equal(can({ grants: ["drawdown:*"] }, "requestDecide"), true);
  assert.equal(can({ grants: ["*:*"] }, "userMaintain"), true);
  assert.equal(isSuperuser({ grants: ["*:*"] }), true);
  assert.equal(isSuperuser({ grants: legacyGrants("admin") }), false);
  assert.equal(holds([], "session", "login"), false);
});

test("the system user holds nothing, so it cannot sign in; audit reads and exports only", () => {
  assert.deepEqual(legacyGrants("system"), []);
  const audit = { grants: legacyGrants("audit") };
  assert.equal(holds(audit.grants, "session", "login"), true);
  assert.equal(can(audit, "auditExport"), true);
  assert.equal(can(audit, "proposalCreate"), false);
  assert.equal(can(audit, "userMaintain"), false);
});

test("validGrant: catalog pairs and the superuser wildcard only", () => {
  assert.equal(validGrant("drawdown", "approve"), true);
  assert.equal(validGrant("*", "*"), true);
  assert.equal(validGrant("drawdown", "*"), false);
  assert.equal(validGrant("nope", "approve"), false);
});

test("wouldCycle: a role may not contain itself, directly or through others", () => {
  const children = new Map([["A", ["B"]], ["B", ["C"]]]);
  assert.equal(wouldCycle("C", ["A"], children), true);
  assert.equal(wouldCycle("C", ["C"], children), true);
  assert.equal(wouldCycle("D", ["A"], children), false);
});

test("resolveAccess: valid assignments only, composite roles expanded, inactive roles ignored", () => {
  const roles = new Map([
    ["MAKER", { active: true, composite: false }],
    ["REPORTS", { active: true, composite: false }],
    ["SENIOR", { active: true, composite: true }],
    ["NESTED", { active: true, composite: true }],
    ["OLD", { active: false, composite: false }],
    ["EXPIRED", { active: true, composite: false }],
  ]);
  const auths = new Map([
    ["MAKER", ["session:login", "proposal:create"]],
    ["REPORTS", ["reports:display"]],
    ["OLD", ["proposal:approve"]],
    ["EXPIRED", ["drawdown:approve"]],
  ]);
  const children = new Map([["SENIOR", ["MAKER", "NESTED"]], ["NESTED", ["REPORTS", "SENIOR"]]]); // a cycle must not hang
  const assignments = [
    { role_id: "SENIOR", valid_from: "2026-01-01", valid_to: "9999-12-31" },
    { role_id: "OLD", valid_from: "2026-01-01", valid_to: "9999-12-31" },
    { role_id: "EXPIRED", valid_from: "2026-01-01", valid_to: "2026-06-30" },
  ];
  const access = resolveAccess({ assignments, roles, children, auths, today: "2026-12-09" });
  assert.deepEqual(access.roles, ["SENIOR"]);
  assert.deepEqual(access.grants, ["proposal:create", "reports:display", "session:login"]);
});
