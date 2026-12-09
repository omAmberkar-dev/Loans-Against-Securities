import test from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import { WebSocket } from "ws";
import { createSapClient, odataErrorMessage } from "../server/integrations/sap/sap-core.mjs";
import { BridgeConnector, BridgeHub, assertConnectionMode, connector } from "../server/integrations/sap/connectors/index.mjs";
import { BridgeRegistry, currentBridgeUser } from "../server/integrations/sap/connectors/bridge/sapBridge.mjs";
import { readJsonBody } from "../server/http/request.mjs";

/*
 * SAP_CONNECTION_MODE=bridge (docs/SAP-CONNECTION-MODES.md, phase 2): the vendored registry, LAS's hub (who a call
 * is for) and the BridgeConnector, against fake SAP Bridge desktop apps that speak protocol v1. No SAP is called.
 */

const SERVICE = { key: "lasDrawdown", base: "https://sap.example:44300/sap/opu/odata4/x/0001", client: "100", authHeader: "Basic dDpw", timeoutMs: 2000 };

/* A server with its own hub and registry, and fake desktop apps that connect to it. */
async function bridgeServer(t) {
  const hub = new BridgeHub({ registry: new BridgeRegistry({ pingIntervalMs: 60_000 }) });
  const server = http.createServer((req, res) =>
    hub.runRequest(req, async () => {
      // A request handler as LAS's: the body read first, then the user asked (after the await).
      const body = await readJsonBody(req);
      res.writeHead(200, { "content-type": "application/json" });
      res.end(JSON.stringify({ user: currentBridgeUser(), body }));
    }),
  );
  hub.install(server);
  clearInterval(hub.timer);
  await new Promise((done) => server.listen(0, "127.0.0.1", done));
  const port = server.address().port;
  const sockets = [];
  t.after(() => {
    for (const ws of sockets) ws.terminate();
    server.closeAllConnections();
    server.close();
  });

  /* A stand-in for the desktop app: says hello as `email`, answers each request with answer(frame). */
  async function desktop(email, answer) {
    const ws = new WebSocket(`ws://127.0.0.1:${port}/bridge/connect`);
    sockets.push(ws);
    await new Promise((resolve, reject) => {
      ws.once("open", resolve);
      ws.once("error", reject);
    });
    const welcomed = new Promise((resolve) => ws.once("message", resolve));
    ws.send(JSON.stringify({ type: "hello", v: 1, email, client: "test", sapReachable: true }));
    await welcomed;
    const seen = [];
    ws.on("message", (data) => {
      const frame = JSON.parse(data.toString());
      if (frame.type !== "request") return;
      seen.push(frame);
      ws.send(JSON.stringify({ id: frame.id, ...answer(frame) }));
    });
    return { ws, seen };
  }
  return { hub, port, desktop, connector: new BridgeConnector({ hub }) };
}

const ok = (json, headers = {}) => ({ type: "response", status: 200, headers: { "Content-Type": "application/json", ...headers }, bodyB64: Buffer.from(JSON.stringify(json)).toString("base64") });
/* A fake request carrying X-Bridge-User, for hub.runRequest. */
const requestOf = (email) => ({ headers: email ? { "x-bridge-user": email } : {} });

test("mode: bridge starts now; the factory makes a BridgeConnector", () => {
  assert.equal(assertConnectionMode({ SAP_CONNECTION_MODE: "bridge" }).mode, "bridge");
  const c = connector({ SAP_CONNECTION_MODE: "bridge" });
  assert.ok(c instanceof BridgeConnector);
  assert.equal(c.mode, "bridge");
  assert.equal(c.stopsOnRefusedLogin, true);
  assert.deepEqual(Object.keys(c.describe()).sort(), ["label", "mode"]);
});

test("a user's call goes through their own machine: CSRF fetched, cookies kept (newline-joined on the wire), the login on every call", async (t) => {
  const { desktop, hub, connector: c } = await bridgeServer(t);
  const ryan = await desktop("ryan@x.com", (f) =>
    f.headers["x-csrf-token"] === "Fetch" ? ok({}, { "x-csrf-token": "tok", "Set-Cookie": "SAP_SESSIONID=s1; path=/\nsap-usercontext=c1; path=/" }) : ok({ value: [{ SrNo: "7" }] }),
  );
  const client = createSapClient(c, { log: () => {} });
  const saved = await hub.runRequest(requestOf("Ryan@X.com"), () => client.sapRequest(SERVICE, "POST", "LasDrawdown", "", { Amount: 1 }));
  assert.equal(saved.status, 200);
  assert.deepEqual(saved.body.value, [{ SrNo: "7" }]);
  assert.equal(ryan.seen.length, 2, "the token fetch, then the save");
  const [fetch, save] = ryan.seen;
  assert.equal(fetch.url, "https://sap.example:44300/sap/opu/odata4/x/0001/?sap-client=100");
  assert.equal(save.method, "POST");
  assert.equal(save.headers["x-csrf-token"], "tok");
  assert.equal(save.headers.cookie, "SAP_SESSIONID=s1; sap-usercontext=c1", "both cookies back, split from the newline");
  assert.ok(ryan.seen.every((f) => f.headers.authorization === "Basic dDpw"));
  assert.deepEqual(JSON.parse(Buffer.from(save.bodyB64, "base64").toString()), { Amount: 1 });
});

test("two users at once: each call goes to its own user's machine", async (t) => {
  const { desktop, hub, connector: c } = await bridgeServer(t);
  const a = await desktop("a@x.com", () => ok({ who: "a" }));
  const b = await desktop("b@x.com", () => ok({ who: "b" }));
  const client = createSapClient(c, { log: () => {} });
  const [ra, rb] = await Promise.all([
    hub.runRequest(requestOf("a@x.com"), () => client.sapRequest(SERVICE, "GET", "X", "")),
    hub.runRequest(requestOf("b@x.com"), () => client.sapRequest(SERVICE, "GET", "X", "")),
  ]);
  assert.equal(ra.body.who, "a");
  assert.equal(rb.body.who, "b");
  assert.equal(a.seen.length, 1);
  assert.equal(b.seen.length, 1);
});

test("a user's request that names no bridge is refused in words, and reaches no machine (Q3b)", async (t) => {
  const { desktop, hub, connector: c } = await bridgeServer(t);
  const someone = await desktop("someone@x.com", () => ok({}));
  const r = await hub.runRequest(requestOf(""), () => createSapClient(c, { log: () => {} }).sapRequest(SERVICE, "GET", "X", ""));
  assert.equal(r.status, 502, "the core's never-completed status: callers read it as such");
  assert.match(odataErrorMessage(r.body), /Enter your SAP Bridge email/);
  assert.equal(someone.seen.length, 0, "never someone else's machine");
});

test("a user whose machine is not connected is told to connect; nobody else's machine is used", async (t) => {
  const { desktop, hub, connector: c } = await bridgeServer(t);
  const other = await desktop("other@x.com", () => ok({}));
  const r = await hub.runRequest(requestOf("me@x.com"), () => createSapClient(c, { log: () => {} }).sapRequest(SERVICE, "GET", "X", ""));
  assert.equal(r.status, 502);
  assert.match(odataErrorMessage(r.body), /Connect your machine in SAP Bridge/);
  assert.equal(other.seen.length, 0);
});

test("work with no user (a scheduler, the portal) rides on the longest-connected machine; nobody connected is said (Q3)", async (t) => {
  const { desktop, hub, connector: c } = await bridgeServer(t);
  const client = createSapClient(c, { log: () => {} });
  const none = await client.sapRequest(SERVICE, "GET", "X", "");
  assert.match(odataErrorMessage(none.body), /Nobody is connected in SAP Bridge/);
  let clock = 1000;
  hub.now = () => clock;
  const first = await desktop("first@x.com", () => ok({ who: "first" }));
  hub.look();
  clock = 2000;
  await desktop("second@x.com", () => ok({ who: "second" }));
  assert.equal((await client.sapRequest(SERVICE, "GET", "X", "")).body.who, "first", "outside a request: the scheduler's case");
  assert.equal((await hub.runRequest(requestOf("second@x.com"), () => hub.runWithoutUser(() => client.sapRequest(SERVICE, "GET", "X", "")))).body.who, "first", "the portal's scope ignores a header");
  first.ws.close();
  await new Promise((done) => first.ws.once("close", done));
  await new Promise((done) => setTimeout(done, 50));
  assert.equal((await client.sapRequest(SERVICE, "GET", "X", "")).body.who, "second", "the next longest once the first is gone");
});

test("what the desktop app reports is said in words that name neither the SAP host nor the machine; the probe tells VPN from bridge", async (t) => {
  const { desktop, hub, connector: c } = await bridgeServer(t);
  let code = "sap_unreachable";
  await desktop("ryan@x.com", () => ({ type: "error", code, message: "getaddrinfo ENOTFOUND sap.example" }));
  const client = createSapClient(c, { log: () => {} });
  const asRyan = (fn) => hub.runRequest(requestOf("ryan@x.com"), fn);
  for (const [c2, words] of [
    ["sap_unreachable", /cannot reach SAP. Connect the VPN/],
    ["host_not_allowed", /not in the app's allowed hosts/],
    ["timeout", /did not answer in time/],
    ["internal", /did not complete/],
  ]) {
    code = c2;
    const r = await asRyan(() => client.sapRequest(SERVICE, "GET", "X", ""));
    const said = odataErrorMessage(r.body);
    assert.match(said, words, c2);
    assert.ok(!said.includes("sap.example") && !said.includes("ryan@"), said);
  }
  code = "sap_unreachable";
  const probe = await asRyan(() => c.probe(SERVICE));
  assert.equal(probe.reachable, false);
  assert.equal(probe.cause, "vpn");
  assert.match(probe.reason, /cannot reach SAP/);
  const noUser = await hub.runRequest(requestOf(""), () => c.probe(SERVICE));
  assert.equal(noUser.cause, "bridge");
  assert.match(noUser.reason, /Enter your SAP Bridge email/);
});

test("the request's X-Bridge-User survives reading the body (the guide's trap): LAS's readJsonBody keeps it", async (t) => {
  const { port } = await bridgeServer(t);
  const r = await fetch(`http://127.0.0.1:${port}/x`, { method: "POST", headers: { "x-bridge-user": " Ryan@X.com ", "content-type": "application/json" }, body: JSON.stringify({ big: "y".repeat(200_000) }) });
  const answer = await r.json();
  assert.equal(answer.user, "ryan@x.com");
  assert.equal(answer.body.big.length, 200_000);
});

test("/bridge/status: a yes or no for that email only, and a 404 in any other mode", async (t) => {
  const { hub, desktop } = await bridgeServer(t);
  const statusOf = (url, headers = {}) => {
    let status = 0;
    let body = "";
    hub.status({ url, headers }, { writeHead: (s) => (status = s), end: (b) => (body = b) });
    return { status, body: JSON.parse(body) };
  };
  assert.deepEqual(statusOf("/bridge/status?email=ryan@x.com").body, { connected: false });
  await desktop("ryan@x.com", () => ok({}));
  assert.deepEqual(statusOf("/bridge/status?email=RYAN@x.com"), { status: 200, body: { connected: true } });
  assert.deepEqual(statusOf("/bridge/status?email=-").body, { connected: false });
  assert.deepEqual(statusOf("/bridge/status", { "x-bridge-user": "ryan@x.com" }).body, { connected: true });

  const saved = process.env.SAP_CONNECTION_MODE;
  process.env.SAP_CONNECTION_MODE = "direct";
  t.after(() => (saved === undefined ? delete process.env.SAP_CONNECTION_MODE : (process.env.SAP_CONNECTION_MODE = saved)));
  const { handleRequest } = await import("../server/app.mjs");
  let status = 0;
  let text = "";
  await handleRequest(
    { method: "GET", url: "/bridge/status?email=x@y.com", headers: { host: "127.0.0.1:3017" }, socket: { remoteAddress: "127.0.0.1" } },
    { headersSent: false, setHeader() {}, writeHead(s) { status = s; this.headersSent = true; }, end(b) { text += b ?? ""; } },
  );
  assert.equal(status, 404);
  assert.ok(JSON.parse(text).error, "JSON, not a page");
});
