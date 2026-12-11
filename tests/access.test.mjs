import test from "node:test";
import assert from "node:assert/strict";
import { withCurrentAccess } from "../server/middleware/access.mjs";

/* Every API call runs with the user's roles as SAP holds them now, so an edit reaches an open page at once. */
const OLD = ["session:login", "onboarding:approve", "customerRequest:display"];
const NEW = ["session:login", "customerRequest:display"];
const user = { username: "vikram.fin", token: "t", role: "CHECKER", roles: ["CHECKER"], grants: OLD };
const sap = (grants, roles = ["CHECKER"]) => ({ usersFromSap: () => true, accessOf: async () => ({ roles, grants }) });

test("a grant removed in SAP is gone on the very next call, and the call says so", async () => {
  const u = await withCurrentAccess(user, sap(NEW));
  assert.deepEqual(u.grants, NEW);
  assert.equal(u.accessChanged, true);
});

test("unchanged access returns the same user, no flag", async () => {
  const u = await withCurrentAccess(user, sap([...OLD].reverse()));
  assert.equal(u, user);
  assert.equal(u.accessChanged, undefined);
});

test("a user who lost session:login is refused with 401", async () => {
  await assert.rejects(withCurrentAccess(user, sap([], [])), { status: 401 });
});

test("SAP unreachable: the call runs with the token's grants", async () => {
  const u = await withCurrentAccess(user, { usersFromSap: () => true, accessOf: async () => { throw new Error("down"); } });
  assert.equal(u, user);
});

test("demo users (no SAP user table) and token-less callers are untouched", async () => {
  assert.equal(await withCurrentAccess(user, { usersFromSap: () => false, accessOf: async () => { throw new Error("not called"); } }), user);
  const bare = { username: "x" };
  assert.equal(await withCurrentAccess(bare, sap(NEW)), bare);
});

test("calls that arrive while a read is in flight share it; nothing is kept afterwards", async () => {
  let reads = 0;
  const deps = { usersFromSap: () => true, accessOf: async () => { reads++; await new Promise((r) => setTimeout(r, 20)); return { roles: ["CHECKER"], grants: OLD }; } };
  await Promise.all([withCurrentAccess(user, deps), withCurrentAccess(user, deps), withCurrentAccess(user, deps)]);
  assert.equal(reads, 1);
  await withCurrentAccess(user, deps);
  assert.equal(reads, 2, "a later call reads SAP again: no stored copy");
});
