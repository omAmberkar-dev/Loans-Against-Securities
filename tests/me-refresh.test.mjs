import test from "node:test";
import assert from "node:assert/strict";
import { me } from "../server/controllers/auth.controller.mjs";
import { findSession, issueSession } from "../server/workspace/sessions.mjs";

/* GET /api/me re-reads a signed-in user's roles, so a role an admin edits reaches an open session on reload. */
const OLD = ["session:login", "onboarding:approve", "customerRequest:display"];
const CHECKER_WITHOUT_PORTAL = ["session:login", "customerRequest:display"];

const call = async (user, accessOf) => {
  let status, headers, body;
  const res = { writeHead: (s, h) => ((status = s), (headers = h)), end: (b) => (body = JSON.parse(b)) };
  await me({ req: { headers: {} }, res, user }, { accessOf });
  return { status, headers, body };
};
const userOf = (grants, roles = ["CHECKER"]) => {
  const expires = Date.now() + 3600000;
  const token = issueSession("vikram.fin", expires, roles.join(", "), "Vikram", { roles, grants });
  return { ...findSession(token), token };
};

test("a reload picks up the grants an admin removed, and reissues the token with the same expiry", async () => {
  const user = userOf(OLD);
  const { body, headers } = await call(user, async () => ({ roles: ["CHECKER"], grants: CHECKER_WITHOUT_PORTAL }));
  assert.deepEqual(body.user.grants, CHECKER_WITHOUT_PORTAL);
  assert.ok(body.token, "a fresh token is sent");
  const next = findSession(body.token);
  assert.deepEqual(next.grants, CHECKER_WITHOUT_PORTAL);
  assert.equal(next.expires, user.expires, "the session does not live longer than it was signed for");
  assert.match(headers["Set-Cookie"], /^las_session=/);
});

test("unchanged roles send no new token", async () => {
  const user = userOf(OLD);
  const { body, headers } = await call(user, async () => ({ roles: ["CHECKER"], grants: [...OLD].reverse() }));
  assert.equal(body.token, undefined);
  assert.equal(headers["Set-Cookie"], undefined);
  assert.deepEqual(body.user.grants, OLD);
});

test("a user whose roles no longer allow sign-in is signed out", async () => {
  await assert.rejects(call(userOf(OLD), async () => ({ roles: [], grants: [] })), { status: 401 });
});

test("when SAP cannot be read the session carries on with its grants", async () => {
  const { body } = await call(userOf(OLD), async () => {
    throw new Error("SAP unreachable");
  });
  assert.deepEqual(body.user.grants, OLD);
  assert.equal(body.token, undefined);
});
