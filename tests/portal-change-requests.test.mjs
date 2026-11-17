import test from "node:test";
import assert from "node:assert/strict";
import { Readable } from "node:stream";
import { recorder, startFakePortal } from "./helpers/fake-portal.mjs";

/*
 * Customer change requests from the Customer Onboarding portal (portal.controller.mjs, its
 * change_requests_review.py): the queues are the signed-in user's (maker, checker, or all), the
 * acting role must be one they hold, `by` is always their LAS username, the key goes on every call,
 * and the portal's refusals (four eyes, the disbursement lock, stale data) keep its message and status.
 */
const KEY = "test-portal-key";
const REQUEST = { id: 12, portal_customer_id: 84, customer_name: "Osprey Ltd", status: "update requested", queue: "maker", changed_fields: ["city"] };
const portal = await startFakePortal({
  key: KEY,
  answer: (req, url, body) => {
    if (url.pathname === "/las/change-requests") return [200, [{ ...REQUEST, queue: url.searchParams.get("queue") }]];
    if (url.pathname === "/las/change-requests/12") return [200, { ...REQUEST, old_values: { city: "Pune" }, new_values: { city: "Mumbai" }, history: [] }];
    if (url.pathname === "/las/change-requests/12/actions") {
      if (body.role === "checker" && body.by === "admin") return [409, { error: "You forwarded this request as the maker, so another checker must approve it." }];
      return [200, { ...REQUEST, status: body.role === "maker" ? "sent for approval" : "approved" }];
    }
  },
});
process.env.PORTAL_API_URL = `${portal.url}/`;
process.env.PORTAL_LAS_KEY = KEY;
const controller = await import("../server/controllers/portal.controller.mjs");
const { findRoute } = await import("../server/routes/index.mjs");
test.after(() => portal.close());

const maker = { username: "maker", role: "maker" };
const checker = { username: "checker", role: "checker" };
const admin = { username: "admin", role: "admin" };
const ops = { username: "ops", role: "operations" };

const get = async (handler, user, query = "") => {
  const r = recorder();
  await controller[handler]({ res: r, url: new URL(`http://las/x?${query}`), user });
  return r;
};
const act = async (user, body) => {
  const r = recorder();
  await controller.postPortalChangeAction({ req: Readable.from([Buffer.from(JSON.stringify(body))]), res: r, user });
  return r;
};

test("the routes are mounted, signed-in only", () => {
  for (const [method, path, handler] of [
    ["GET", "/api/portal/change-requests", "getPortalChangeRequests"],
    ["GET", "/api/portal/change-request", "getPortalChangeRequest"],
    ["POST", "/api/portal/change-action", "postPortalChangeAction"],
  ]) {
    const route = findRoute(method, path);
    assert.equal(route?.handler, controller[handler], `${method} ${path}`);
    assert.ok(!route.public && !route.portalKey);
  }
});

test("each role reads its own queue or all; another role's queue and a non-reviewer are refused", async () => {
  portal.state.calls.length = 0;
  assert.equal((await get("getPortalChangeRequests", maker, "queue=maker")).json()[0].queue, "maker");
  assert.equal((await get("getPortalChangeRequests", checker, "queue=checker")).json()[0].queue, "checker");
  assert.equal((await get("getPortalChangeRequests", maker, "queue=all")).json()[0].queue, "all");
  assert.equal((await get("getPortalChangeRequests", admin, "queue=checker")).json()[0].queue, "checker");
  assert.deepEqual(portal.state.calls.map((c) => [c.path, c.query, c.key]), [
    ["/las/change-requests", "queue=maker", KEY],
    ["/las/change-requests", "queue=checker", KEY],
    ["/las/change-requests", "queue=all", KEY],
    ["/las/change-requests", "queue=checker", KEY],
  ]);
  await assert.rejects(get("getPortalChangeRequests", maker, "queue=checker"), { status: 403 });
  await assert.rejects(get("getPortalChangeRequests", checker, "queue=maker"), { status: 403 });
  await assert.rejects(get("getPortalChangeRequests", ops, "queue=all"), { status: 403 });
  await assert.rejects(get("getPortalChangeRequests", maker, "queue=everything"), { status: 400 });
});

test("one request, with its old and new values; a bad id never reaches the portal", async () => {
  const r = (await get("getPortalChangeRequest", checker, "id=12")).json();
  assert.deepEqual([r.id, r.new_values.city, r.old_values.city], [12, "Mumbai", "Pune"]);
  await assert.rejects(get("getPortalChangeRequest", ops, "id=12"), { status: 403 });
  portal.state.calls.length = 0;
  await assert.rejects(get("getPortalChangeRequest", maker, "id=12/../13"), { status: 400 });
  assert.equal(portal.state.calls.length, 0);
});

test("an action goes as a role the user holds, by their username, whatever the browser said", async () => {
  portal.state.calls.length = 0;
  const r = await act(maker, { id: 12, role: "maker", action: "Forward", by: "someone-else", remark: "Proof attached" });
  assert.equal(r.status, 200);
  assert.equal(r.json().status, "sent for approval");
  assert.deepEqual(portal.state.calls[0].body, { role: "maker", action: "forward", by: "maker", remark: "Proof attached" });
  assert.equal(portal.state.calls[0].path, "/las/change-requests/12/actions");
  await act(checker, { id: 12, role: "checker", action: "approve" });
  assert.deepEqual(portal.state.calls[1].body, { role: "checker", action: "approve", by: "checker" });
  await assert.rejects(act(maker, { id: 12, role: "checker", action: "approve" }), { status: 403 });
  await assert.rejects(act(checker, { id: 12, role: "maker", action: "forward" }), { status: 403 });
  await assert.rejects(act(ops, { id: 12, role: "maker", action: "forward" }), { status: 403 });
  await assert.rejects(act(maker, { id: 12, action: "forward" }), { status: 403 });
  assert.equal(portal.state.calls.length, 2, "nothing refused reached the portal");
});

test("the portal's refusal (four eyes) passes through with its message and status", async () => {
  await assert.rejects(act(admin, { id: 12, role: "checker", action: "approve" }), {
    status: 409,
    message: "You forwarded this request as the maker, so another checker must approve it.",
  });
});
