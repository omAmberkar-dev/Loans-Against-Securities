import test from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import { createSapClient, odataErrorMessage } from "../server/integrations/sap/sap-core.mjs";
import { browserSapConfig, sapTransport, relayUrl as relayUrlOf } from "../server/controllers/sap-config.controller.mjs";
import { MISSING_TOKEN_MESSAGE, createRelayTransport, relayUnreachable } from "../src/sap/relayTransport.js";
import { sapThroughRelay } from "../src/sap/relayHealth.js";
import { health, sapConnectionStatus } from "../server/controllers/health.controller.mjs";

/*
 * SAP through the SAP local relay (human, 2026-11-12; docs/SAP-RELAY-ARCHITECTURE.md): the shared
 * client logic (sap-core.mjs), the browser's relay transport, and the browser's view of the
 * registry. The relay is a local HTTP server that answers as sap-relay.exe forwards SAP's answers;
 * no SAP system is called.
 */

/* ---- the shared core, over a recording transport ---- */
function recorder(answers) {
  const calls = [];
  const transport = {
    cookies: false,
    async send(url, init) {
      calls.push({ url, ...init });
      const a = answers.shift();
      if (a instanceof Error) throw a;
      return { status: a.status, headers: a.headers || {}, raw: a.raw ?? "" };
    },
  };
  return { calls, transport };
}
const SERVICE = { key: "lasReceipt", base: "http://relay.test/sap/opu/odata4/x/0001", client: "100", authHeader: "Basic dTpw", timeoutMs: 5000 };

test("core: a save fetches the CSRF token first, sends it, and keeps no cookies when the transport has none", async () => {
  const { calls, transport } = recorder([
    { status: 200, headers: { "x-csrf-token": "tok-1" } },
    { status: 201, raw: JSON.stringify({ SrNo: "1" }) },
  ]);
  const { sapRequest } = createSapClient(transport);
  const r = await sapRequest(SERVICE, "POST", "LasWebReceipt", "", { Amount: 1 });
  assert.equal(r.status, 201);
  assert.equal(calls[0].headers["x-csrf-token"], "Fetch");
  assert.equal(calls[1].headers["x-csrf-token"], "tok-1");
  assert.equal(calls[1].headers.authorization, "Basic dTpw");
  assert.equal(calls[1].url, "http://relay.test/sap/opu/odata4/x/0001/LasWebReceipt?sap-client=100");
  assert.ok(!("cookie" in calls[1].headers) && !("content-length" in calls[1].headers), "no cookie, no content-length from the core");
});

test("core: an expired token (403) is fetched again once; a second 403 stands", async () => {
  const { calls, transport } = recorder([
    { status: 200, headers: { "x-csrf-token": "old" } },
    { status: 403, raw: JSON.stringify({ error: { message: "CSRF token validation failed" } }) },
    { status: 200, headers: { "x-csrf-token": "new" } },
    { status: 403, raw: JSON.stringify({ error: { message: "No authorization" } }) },
  ]);
  const r = await createSapClient(transport).sapRequest(SERVICE, "PATCH", "X('1')", "", {});
  assert.equal(r.status, 403);
  assert.equal(calls.length, 4);
  assert.equal(calls[3].headers["x-csrf-token"], "new");
});

test("core: a save without a readable token is refused with the transport's reason, never sent blind", async () => {
  const { calls, transport } = recorder([{ status: 200, headers: {} }]);
  transport.missingTokenMessage = () => "no token readable";
  const r = await createSapClient(transport).sapRequest(SERVICE, "POST", "X", "", {});
  assert.equal(r.status, 503);
  assert.equal(odataErrorMessage(r.body), "no token readable");
  assert.equal(calls.length, 1, "only the token fetch went out");
});

test("core: blocked() stops every call before it reaches the transport; 401 is reported to onStatus", async () => {
  const { calls, transport } = recorder([{ status: 401, raw: "<html>Anmeldung fehlgeschlagen</html>" }]);
  const seen = [];
  let stop = "";
  const client = createSapClient(transport, { blocked: () => stop, onStatus: (_s, st) => seen.push(st), loginMessage: () => "login refused", log: () => {} });
  const r = await client.sapRequest(SERVICE, "GET", "X", "");
  assert.equal(r.status, 401);
  assert.equal(odataErrorMessage(r.body), "login refused");
  assert.deepEqual(seen, [401]);
  stop = "stopped";
  const again = await client.sapRequest(SERVICE, "GET", "X", "");
  assert.equal(odataErrorMessage(again.body), "stopped");
  assert.equal(calls.length, 1, "nothing reached SAP once blocked");
});

/* ---- the browser's relay transport, against a fake SAP local relay ---- */
async function fakeRelay(handler) {
  const seen = [];
  const server = http.createServer((req, res) => {
    let body = "";
    req.on("data", (c) => (body += c));
    req.on("end", () => {
      const call = { method: req.method, url: req.url, headers: req.headers, body };
      seen.push(call);
      const a = handler(call, seen.length) || { status: 404 };
      res.writeHead(a.status, { "content-type": a.type || "application/json", ...(a.headers || {}) });
      res.end(a.raw ?? (a.json ? JSON.stringify(a.json) : ""));
    });
  });
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  return { seen, url: `http://127.0.0.1:${server.address().port}`, close: () => new Promise((r) => server.close(r)) };
}
const PATH = "/sap/opu/odata4/sap/zfs_sb_lasdrawdown_o4_api/srvd_a2x/sap/zfs_sd_lasdrawdown/0001";
const viaRelay = (relayUrl) => ({ ...SERVICE, key: "lasDrawdown", base: relayUrl + PATH });

test("relay transport: reads and saves go to the same SAP path at the relay, with the login given and no cookie", async (t) => {
  const relay = await fakeRelay((c) => {
    if (c.headers["x-csrf-token"] === "Fetch") return { status: 200, headers: { "x-csrf-token": "T1" }, json: {} };
    if (c.method === "GET") return { status: 200, json: { value: [] } };
    if (c.method === "POST") return { status: 201, json: { SrNo: "20000001" } };
  });
  t.after(relay.close);
  const client = createSapClient(createRelayTransport({ relayUrl: relay.url }));
  assert.equal((await client.sapRequest(viaRelay(relay.url), "GET", "LasDrawdown", "$top=1")).status, 200);
  const saved = await client.sapRequest(viaRelay(relay.url), "POST", "LasDrawdown", "", { Amount: 100 });
  assert.equal(saved.status, 201);
  assert.equal(relay.seen[0].url, `${PATH}/LasDrawdown?$top=1&sap-client=100`);
  const post = relay.seen.find((c) => c.method === "POST");
  assert.equal(post.headers["x-csrf-token"], "T1");
  assert.equal(post.headers.authorization, "Basic dTpw");
  assert.equal(post.headers.cookie, undefined, "no cookie: the relay keeps SAP's session");
  assert.deepEqual(JSON.parse(post.body), { Amount: 100 });
});

test("relay transport: a relay that hides x-csrf-token refuses saves in words; reads still work", async (t) => {
  // A browser cannot read a header the relay does not expose: the fake leaves it out, as the browser would see it.
  const relay = await fakeRelay((c) => (c.method === "GET" ? { status: 200, json: { value: [] } } : { status: 201, json: {} }));
  t.after(relay.close);
  const client = createSapClient(createRelayTransport({ relayUrl: relay.url }));
  assert.equal((await client.sapRequest(viaRelay(relay.url), "GET", "LasDrawdown", "")).status, 200);
  const save = await client.sapRequest(viaRelay(relay.url), "POST", "LasDrawdown", "", { Amount: 1 });
  assert.equal(save.status, 503);
  assert.equal(odataErrorMessage(save.body), MISSING_TOKEN_MESSAGE);
  assert.ok(!relay.seen.some((c) => c.method === "POST"), "the save was never sent");
});

test("relay transport: the relay not running, or not reaching SAP, is said in words; never the SAP host", async (t) => {
  const down = await fakeRelay(() => ({ status: 200 }));
  const url = down.url;
  await down.close();
  const words = (relayUrl) => createSapClient(createRelayTransport({ relayUrl }), { unreachable: (e) => relayUnreachable(e, relayUrl), log: () => {} });
  const r1 = await words(url).sapRequest(viaRelay(url), "GET", "LasDrawdown", "");
  assert.equal(r1.status, 502);
  assert.match(odataErrorMessage(r1.body), /SAP local relay is not answering at http:\/\/127\.0\.0\.1:\d+: start sap-relay\.exe/);
  const noVpn = await fakeRelay(() => ({ status: 502, type: "text/plain", raw: "connect ETIMEDOUT 10.1.2.3:44300" }));
  t.after(noVpn.close);
  const r2 = await words(noVpn.url).sapRequest(viaRelay(noVpn.url), "GET", "LasDrawdown", "");
  assert.match(odataErrorMessage(r2.body), /relay is running but could not reach SAP: connect the company VPN/);
  assert.doesNotMatch(odataErrorMessage(r2.body), /10\.1\.2\.3|44300/);
});

test("relay transport: a timeout says so", async (t) => {
  const slow = http.createServer(() => {});
  await new Promise((r) => slow.listen(0, "127.0.0.1", r));
  t.after(() => new Promise((r) => (slow.closeAllConnections?.(), slow.close(r))));
  const tr = createRelayTransport({ relayUrl: "x" });
  await assert.rejects(tr.send(`http://127.0.0.1:${slow.address().port}/a`, { method: "GET", headers: {}, timeoutMs: 150 }), (e) => e.code === "RELAY_TIMEOUT");
});

/* ---- GET /api/sap-config ---- */
test("sap-config: paths, client and defaults only; never the SAP host, the user or the password variable", () => {
  const services = new Map([
    ["lasDrawdown", { key: "lasDrawdown", base: "https://vhnlqds4ap01.sap.niififl.in:44300" + PATH, client: "100", timeoutMs: 30000, defaults: { StatusProperty: "Status" }, user: "FS_DEV", passwordEnv: "SAP_DS4_100_NIIF_PASSWORD", authHeader: "Basic secret" }],
  ]);
  const c = browserSapConfig({ services, env: { SAP_TRANSPORT: "relay" } });
  const text = JSON.stringify(c);
  assert.doesNotMatch(text, /vhnlq|niififl|44300|FS_DEV|SAP_DS4|Basic|secret|passwordEnv/);
  assert.deepEqual(c.services.lasDrawdown, { key: "lasDrawdown", path: PATH, client: "100", timeoutMs: 30000, defaults: { StatusProperty: "Status" } });
  assert.equal(c.relayUrl, "http://localhost:3001");
  // One switch: the tunnel moves every SAP call at once (tunnel.mjs).
  assert.equal(c.mode, "relay");
  assert.ok(Object.values(c.transport).every((m) => m === "relay"));
  assert.ok(Object.values(sapTransport("")).every((m) => m === "server"), "server by default");
  assert.equal(browserSapConfig({ services, env: { SAP_TRANSPORT: "reads=relay" } }).mode, "server", "anything but relay is server");
  assert.equal(relayUrlOf("http://localhost:4000/"), "http://localhost:4000");
  assert.equal(relayUrlOf("javascript:alert(1)"), "http://localhost:3001", "only an http(s) address");
});

/* ---- health and the "VPN is down" check in relay mode ---- */
const answered = () => {
  const out = {};
  return { out, res: { headersSent: false, writeHead(status) { out.status = status; return this; }, setHeader() {}, end(body) { out.body = JSON.parse(body || "{}"); } } };
};

test("health: says how the server reaches SAP; in relay mode the SAP check never touches SAP from the server", async () => {
  const before = process.env.SAP_TRANSPORT;
  try {
    process.env.SAP_TRANSPORT = "relay";
    const h = answered();
    health({ res: h.res });
    assert.deepEqual(h.out.body, { status: "ok", sap: "relay", sapConfig: "ok", sapLogin: "ok" });
    const c = answered();
    await sapConnectionStatus({ res: c.res });
    assert.deepEqual(c.out.body, { mode: "relay", configured: false, checkedBy: "browser" }, "answered without any connection to SAP");
    delete process.env.SAP_TRANSPORT;
    const s = answered();
    health({ res: s.res });
    assert.equal(s.out.body.sap, "server");
  } finally {
    if (before === undefined) delete process.env.SAP_TRANSPORT;
    else process.env.SAP_TRANSPORT = before;
  }
});

test("relay health: SAP answering anything (even 401) is reachable; relay not running and VPN down are told apart; no login is sent", async (t) => {
  const up = await fakeRelay(() => ({ status: 401, type: "text/html", raw: "<html>Anmeldung fehlgeschlagen</html>" }));
  t.after(up.close);
  const cfg = (url) => ({ relayUrl: url, mode: "relay", services: { lasDrawdown: { path: PATH, client: "100" } } });
  assert.deepEqual(await sapThroughRelay(cfg(up.url)), { reachable: true });
  assert.equal(up.seen[0].url, `${PATH}/?sap-client=100`);
  assert.equal(up.seen[0].headers.authorization, undefined, "no login: it can never count towards a lock");
  const noVpn = await fakeRelay(() => ({ status: 502, type: "text/plain", raw: "connect ETIMEDOUT" }));
  t.after(noVpn.close);
  const v = await sapThroughRelay(cfg(noVpn.url));
  assert.equal(v.reachable, false);
  assert.equal(v.cause, "vpn");
  const gone = await fakeRelay(() => ({ status: 200 }));
  const url = gone.url;
  await gone.close();
  const r = await sapThroughRelay(cfg(url));
  assert.equal(r.cause, "relay");
  assert.match(r.reason, /start sap-relay\.exe/);
});

test("the page's Content-Security-Policy lets the tab reach the relay (and only it) in relay mode; nothing more otherwise", async () => {
  const { contentSecurityPolicy } = await import("../server/http/static.mjs");
  const relay = contentSecurityPolicy({ SAP_TRANSPORT: "relay", SAP_RELAY_URL: "http://localhost:3001" });
  // LAS itself, the hosted backend the frontend calls (src/api/base.js, 2026-11-13), and the relay.
  const API = "https:\\/\\/fs-las-api-dwadfachgqbpgnfm\\.centralindia-01\\.azurewebsites\\.net";
  assert.match(relay, new RegExp(`(^|; )connect-src 'self' ${API} http:\\/\\/localhost:3001 http:\\/\\/127\\.0\\.0\\.1:3001(;|$)`));
  assert.match(relay, /frame-ancestors 'none'/);
  assert.match(contentSecurityPolicy({}), new RegExp(`(^|; )connect-src 'self' ${API}(;|$)`), "server mode: LAS itself and the hosted backend only");
  // A value that could inject a directive is never used.
  assert.match(contentSecurityPolicy({ SAP_TRANSPORT: "relay", SAP_RELAY_URL: "http://x'; script-src *" }), new RegExp(`connect-src 'self' ${API} http:\\/\\/localhost:3001 `));
  assert.doesNotMatch(contentSecurityPolicy({ SAP_TRANSPORT: "relay", SAP_RELAY_URL: "http://x'; script-src *" }), /script-src \*/);
});
