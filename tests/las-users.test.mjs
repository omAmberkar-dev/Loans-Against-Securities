import test from "node:test";
import assert from "node:assert/strict";
import { hashPassword, passwordMatches } from "../server/services/passwords.mjs";
import { createUser, findUser, publicUser, updateUser } from "../server/integrations/sap/las-users.mjs";
import { findSession, issueSession } from "../server/workspace/sessions.mjs";

const service = { base: "https://sap.test/odata" };

test("a password matches only its own salt and hash", () => {
  const { salt, hash } = hashPassword("maker");
  assert.match(salt, /^[0-9a-f]{32}$/);
  assert.match(hash, /^[0-9a-f]{128}$/);
  assert.equal(passwordMatches("maker", salt, hash), true);
  assert.equal(passwordMatches("Maker", salt, hash), false);
  assert.equal(passwordMatches("maker", hashPassword("maker").salt, hash), false, "another salt");
  assert.equal(passwordMatches("maker", "", ""), false);
});

test("the session token carries the user id, roles, grants and name", () => {
  const s = findSession(issueSession("ananya.ops", Date.now() + 60000, "MAKER", "Ananya Banerjee", { roles: ["MAKER"], grants: ["session:login", "proposal:create"] }));
  assert.deepEqual(s, { username: "ananya.ops", role: "MAKER", name: "Ananya Banerjee", designation: "", roles: ["MAKER"], grants: ["session:login", "proposal:create"] });
  // A token from before roles were separate: its role is its username, its grants that role's.
  const old = findSession(issueSession("checker", Date.now() + 60000));
  assert.deepEqual([old.username, old.role, old.roles], ["checker", "checker", ["checker"]]);
  assert.ok(old.grants.includes("proposal:approve") && !old.grants.includes("proposal:create"));
});

test("a new user is sent to SAP hashed, and no response carries the salt or hash", async () => {
  const calls = [];
  const request = async (svc, method, path, query, body) => {
    calls.push({ method, path, body });
    return { status: 201, body };
  };
  const u = await createUser(
    { userId: "Vikram.Fin", name: "Vikram Gupta", email: "v@example.com", role: "checker", phone: "918452012557", password: "checker" },
    "seed-users",
    { service, request },
  );
  assert.equal(calls[0].method, "POST");
  assert.equal(calls[0].body.user_id, "vikram.fin");
  assert.equal(passwordMatches("checker", calls[0].body.salt, calls[0].body.hash), true);
  assert.equal(calls[0].body.password, undefined, "the password itself is never sent");
  assert.equal(u.userId, "vikram.fin");
  assert.equal("salt" in u || "hash" in u, false);
});

test("a role outside the six, or a bad user id, is refused before SAP", async () => {
  const request = async () => assert.fail("SAP must not be called");
  await assert.rejects(createUser({ userId: "x.y", name: "X", role: "operations", password: "p" }, "t", { service, request }), /Role must be one of/);
  await assert.rejects(createUser({ userId: "A B", name: "X", role: "maker", password: "p" }, "t", { service, request }), /User id/);
});

test("an unknown user is null; an update sends the row's ETag", async () => {
  assert.equal(await findUser("nobody", { service, request: async () => ({ status: 404, body: {} }) }), null);
  const sent = [];
  const request = async (svc, method, path, query, body, headers) => {
    sent.push({ method, headers, body });
    return method === "GET" ? { status: 200, body: { user_id: "rohan.it", role: "admin", "@odata.etag": 'W/"1"' } } : { status: 200, body: {} };
  };
  await updateUser("rohan.it", { designation: "Head of IT" }, "rohan.it", { service, request });
  assert.equal(sent[1].method, "PATCH");
  assert.equal(sent[1].headers["If-Match"], 'W/"1"');
  assert.deepEqual(Object.keys(sent[1].body).sort(), ["changed_by", "designation"]);
});

test("publicUser drops the salt and hash", () => {
  const p = publicUser({ user_id: "priya.audits", uname: "Priya Nair", salt: "s", hash: "h", role: "audit", active: true });
  assert.deepEqual(Object.keys(p).sort(), ["active", "department", "designation", "email", "name", "phone", "role", "userId"]);
});

test("findUser: a missing row is null, a missing service is an error", async () => {
  const service = { key: "lasUser" };
  const rowMissing = async () => ({ status: 404, body: { error: { message: "Resource not found for segment 'LasUser'" } } });
  assert.equal(await findUser("ananya.ops", { service, request: rowMissing }), null);
  const unpublished = async () => ({ status: 404, body: { error: { message: "Service group 'ZFS_SB_LASUSER_O4' not published" } } });
  await assert.rejects(findUser("ananya.ops", { service, request: unpublished }), /not published/);
});
