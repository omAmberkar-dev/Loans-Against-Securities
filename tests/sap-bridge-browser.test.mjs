import test from "node:test";
import assert from "node:assert/strict";

/* The browser's part of SAP Bridge (src/sap/bridge.js, src/api/client.js): the per-browser email, the X-Bridge-User
   header on every API call, and the status the chip reads. A fake window: no browser needed. */
const store = new Map();
const events = new EventTarget();
globalThis.window = {
  localStorage: {
    getItem: (k) => (store.has(k) ? store.get(k) : null),
    setItem: (k, v) => store.set(k, String(v)),
    removeItem: (k) => store.delete(k),
  },
  addEventListener: (...a) => events.addEventListener(...a),
  removeEventListener: (...a) => events.removeEventListener(...a),
  dispatchEvent: (e) => events.dispatchEvent(e),
};
const { BRIDGE_CHANGED_EVENT, bridgeHeaders, fetchBridgeStatus, readBridgeEmail, writeBridgeEmail } = await import("../src/sap/bridge.js");
const { apiFetch, keepSessionToken } = await import("../src/api/client.js");

test("the email is trimmed and lower-cased; a typo is refused and never replaces the saved one", () => {
  let changes = 0;
  window.addEventListener(BRIDGE_CHANGED_EVENT, () => changes++);
  assert.equal(writeBridgeEmail("  Ryan@X.com "), true);
  assert.equal(readBridgeEmail(), "ryan@x.com");
  assert.equal(writeBridgeEmail("ryan at x"), false);
  assert.equal(readBridgeEmail(), "ryan@x.com");
  assert.equal(changes, 1);
  store.set("las-sap-bridge-email", "garbage");
  assert.equal(readBridgeEmail(), null, "a bad stored value is ignored");
  assert.equal(writeBridgeEmail(null), true);
  assert.equal(readBridgeEmail(), null);
});

test("X-Bridge-User rides on every API call only when an email is set, beside the session token", async (t) => {
  const sent = [];
  const realFetch = globalThis.fetch;
  globalThis.fetch = async (url, init) => (sent.push({ url, headers: init.headers }), new Response("{}"));
  globalThis.sessionStorage = { getItem: () => "tok", setItem() {}, removeItem() {} };
  t.after(() => {
    globalThis.fetch = realFetch;
    delete globalThis.sessionStorage;
    writeBridgeEmail(null);
  });
  keepSessionToken("tok");
  await apiFetch("/state");
  assert.deepEqual(sent[0].headers, { Authorization: "Bearer tok" }, "no email, no header");
  writeBridgeEmail("ryan@x.com");
  assert.deepEqual(bridgeHeaders(), { "X-Bridge-User": "ryan@x.com" });
  await apiFetch("/command", { method: "POST", headers: { "Content-Type": "application/json" } });
  assert.deepEqual(sent[1].headers, { "X-Bridge-User": "ryan@x.com", "Content-Type": "application/json", Authorization: "Bearer tok" });
});

test("the chip's status: a real boolean only; a 404, a page answering 200, or no answer is 'no bridge here'", async () => {
  const answer = (status, body, type = "application/json") => async () => new Response(body, { status, headers: { "content-type": type } });
  assert.equal(await fetchBridgeStatus("a@b.co", { fetchImpl: answer(200, '{"connected":true}'), base: "" }), "connected");
  assert.equal(await fetchBridgeStatus(null, { fetchImpl: answer(200, '{"connected":false}'), base: "" }), "disconnected");
  assert.equal(await fetchBridgeStatus("a@b.co", { fetchImpl: answer(404, '{"error":"Not found"}'), base: "" }), "unavailable");
  assert.equal(await fetchBridgeStatus("a@b.co", { fetchImpl: answer(200, "<!doctype html><p>LAS", "text/html"), base: "" }), "unavailable");
  assert.equal(await fetchBridgeStatus("a@b.co", { fetchImpl: answer(200, '{"connected":"yes"}'), base: "" }), "unavailable");
  assert.equal(await fetchBridgeStatus("a@b.co", { fetchImpl: async () => { throw new TypeError("fetch failed"); }, base: "" }), "unavailable");
  let asked = "";
  await fetchBridgeStatus(null, { fetchImpl: async (url) => ((asked = url), new Response('{"connected":false}')), base: "http://api" });
  assert.equal(asked, "http://api/bridge/status?email=-", "no email: only whether the bridge exists");
});
