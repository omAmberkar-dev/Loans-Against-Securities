/* /api/admin (admin.controller.mjs): grants decide, and an admin cannot lock themselves out. */
import test from "node:test";
import assert from "node:assert/strict";
import { Readable } from "node:stream";
import { adminApi } from "../server/controllers/admin.controller.mjs";
import { legacyGrants } from "../server/services/authorizations.mjs";

const admin = { username: "rohan.it", roles: ["ADMIN"], grants: legacyGrants("admin") };
const maker = { username: "ananya.ops", roles: ["MAKER"], grants: legacyGrants("maker") };

function call(user, method, path, body, deps = {}) {
  const req = Readable.from(body === undefined ? [] : [Buffer.from(JSON.stringify(body))]);
  req.method = method;
  req.headers = { "content-type": "application/json" };
  const res = { statusCode: 0, body: "", writeHead(s) { this.statusCode = s; return this; }, setHeader() {}, end(b) { this.body = b; } };
  return adminApi({ req, res, url: new URL(`http://x${path}`), user }, deps).then(() => ({ status: res.statusCode, body: JSON.parse(res.body || "null") }));
}

const fakes = () => {
  const calls = [];
  return {
    calls,
    deps: {
      listUsers: async () => [{ userId: "ananya.ops", name: "Ananya" }],
      allAssignments: async () => new Map([["ananya.ops", [{ roleId: "MAKER", validFrom: "2026-12-09", validTo: "9999-12-31" }]]]),
      updateUser: async (id, f) => (calls.push(["update", id, f]), { userId: id, ...f }),
      setUserRoles: async (id, r) => (calls.push(["roles", id, r]), r),
      createUser: async (u) => (calls.push(["create", u.userId]), { userId: u.userId }),
      listRoles: async () => [],
      saveRole: async (r) => r,
    },
  };
};

test("an admin lists users with their roles; a maker is refused", async () => {
  const { deps } = fakes();
  const ok = await call(admin, "GET", "/api/admin/users", undefined, deps);
  assert.equal(ok.status, 200);
  assert.equal(ok.body.users[0].roles[0].roleId, "MAKER");
  await assert.rejects(call(maker, "GET", "/api/admin/users", undefined, deps), { status: 403 });
});

test("an admin cannot deactivate themselves or change their own roles", async () => {
  const { deps, calls } = fakes();
  await assert.rejects(call(admin, "DELETE", "/api/admin/users/rohan.it", undefined, deps), /cannot deactivate yourself/);
  await assert.rejects(call(admin, "PATCH", "/api/admin/users/rohan.it", { roles: [] }, deps), /cannot change your own roles/);
  await assert.rejects(call(admin, "PATCH", "/api/admin/users/system", { name: "x" }, deps), /backend's own user/);
  assert.equal(calls.length, 0);
});

test("deactivating someone else sets active = false; a role change goes to their assignments", async () => {
  const { deps, calls } = fakes();
  await call(admin, "DELETE", "/api/admin/users/ananya.ops", undefined, deps);
  await call(admin, "PATCH", "/api/admin/users/ananya.ops", { roles: [{ roleId: "CHECKER" }] }, deps);
  assert.deepEqual(calls, [["update", "ananya.ops", { active: false }], ["roles", "ananya.ops", [{ roleId: "CHECKER" }]]]);
});

test("the screens' admin calls reach /api/admin/… once (apiUrl adds /api), with the right methods", async (t) => {
  const admin = await import("../src/api/admin.js");
  const seen = [];
  t.mock.method(globalThis, "fetch", async (url, init = {}) => {
    seen.push(`${init.method || "GET"} ${new URL(String(url), "http://x").pathname}`);
    return { ok: true, status: 200, json: async () => ({ roles: [], users: [], role: {}, user: {} }) };
  });
  await admin.loadCatalog();
  await admin.loadRoles();
  await admin.saveRole({ roleId: "SENIOR_OPS" });
  await admin.loadUsers();
  await admin.createUser({});
  await admin.updateUser("ananya.ops", {});
  await admin.deactivateUser("ananya.ops");
  assert.deepEqual(seen, [
    "GET /api/admin/catalog",
    "GET /api/admin/roles",
    "PUT /api/admin/roles/SENIOR_OPS",
    "GET /api/admin/users",
    "POST /api/admin/users",
    "PATCH /api/admin/users/ananya.ops",
    "DELETE /api/admin/users/ananya.ops",
  ]);
});
