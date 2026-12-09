import test from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import net from "node:net";
import { createSapClient, odataErrorMessage } from "../server/integrations/sap/sap-core.mjs";
import { checkedServices } from "../server/integrations/sap/registry.mjs";
import {
  BasicEnvCredentials,
  ConnectionModeError,
  DirectConnector,
  MissingCredentialError,
  RelayConnector,
  SapConnector,
  SapCredentials,
  assertConnectionMode,
  connectionModeFrom,
  connector,
  createConnector,
} from "../server/integrations/sap/connectors/index.mjs";

/*
 * The SAP connectors (docs/SAP-CONNECTION-MODES.md): the shared client core over any transport, the
 * credentials, the mode factory, and the direct and relay connectors against local stand-ins. No SAP
 * system is called.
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


/* ---- credentials ---- */
const AUTH = { kind: "basic", user: "tech", passwordEnv: "LAS_TEST_SAP_PW" };

test("credentials: the password comes from the environment only, and a missing one is a MissingCredentialError", () => {
  assert.equal(new BasicEnvCredentials({ LAS_TEST_SAP_PW: "pw" }).headerFor("a", AUTH), "Basic " + Buffer.from("tech:pw").toString("base64"));
  assert.throws(() => new BasicEnvCredentials({}).headerFor("a", AUTH), (e) => e instanceof MissingCredentialError && e.message.includes("LAS_TEST_SAP_PW"));
  assert.throws(() => new BasicEnvCredentials({}).headerFor("a", { kind: "oauth" }), /only kind "basic"/);
  assert.throws(() => new SapCredentials(), /abstract/);
});

test("credentials: the registry asks them; a missing password marks its services unavailable, never fatal", () => {
  const raw = { auth: { tech: AUTH }, services: { a: { kind: "odata", auth: "tech", client: "100", base: "https://sap.test/a" } } };
  const ok = checkedServices(raw, "test.json", { credentials: new BasicEnvCredentials({ LAS_TEST_SAP_PW: "pw" }) }).get("a");
  assert.equal(ok.authHeader, "Basic " + Buffer.from("tech:pw").toString("base64"));
  assert.equal(ok.unavailable, undefined);
  const missing = checkedServices(raw, "test.json", { credentials: new BasicEnvCredentials({}) }).get("a");
  assert.equal(missing.authHeader, undefined);
  assert.match(missing.unavailable, /LAS_TEST_SAP_PW/);
});

test("credentials: the connector's credentials put the login on every request the core sends", async () => {
  class Stamped extends SapCredentials {
    headerFor() {
      return "unused";
    }
    authorize(service, headers) {
      headers.authorization = `Stamped ${service.key}`;
      return headers;
    }
  }
  const seen = [];
  class Recording extends SapConnector {
    get mode() {
      return "direct";
    }
    async send(url, init) {
      seen.push(init.headers);
      return { status: 200, headers: { "x-csrf-token": "t" }, raw: "{}" };
    }
  }
  const client = createSapClient(new Recording({ credentials: new Stamped() }));
  await client.sapRequest(SERVICE, "POST", "X", "", {});
  await client.sapGetRaw(SERVICE, "$metadata");
  assert.equal(seen.length, 3, "CSRF fetch, the save, the raw read");
  assert.ok(seen.every((h) => h.authorization === "Stamped lasReceipt"), JSON.stringify(seen));
});

/* ---- the mode ---- */
test("mode: direct | bridge | relay, any case; unset is direct outside the server, refused at its start; anything else refused", () => {
  assert.equal(connectionModeFrom({}), "direct");
  assert.equal(connectionModeFrom({ SAP_CONNECTION_MODE: " Relay " }), "relay");
  assert.throws(() => connectionModeFrom({}, { required: true }), (e) => e instanceof ConnectionModeError && /not set/.test(e.message));
  assert.throws(() => connectionModeFrom({ SAP_CONNECTION_MODE: "server" }), /not a connection mode.*direct \| bridge \| relay/);
  assert.throws(() => new SapConnector(), /abstract/);
});

test("mode: the start-up check names the retired settings, and fails on what cannot run", () => {
  const { mode, warnings } = assertConnectionMode({ SAP_CONNECTION_MODE: "direct", SAP_TRANSPORT: "relay", SAP_JOB_RELAY_URL: "http://x:1" });
  assert.equal(mode, "direct");
  assert.equal(warnings.length, 2);
  assert.match(warnings.join(" "), /SAP_TRANSPORT is no longer read.*SAP_JOB_RELAY_URL is no longer read/);
  assert.throws(() => assertConnectionMode({ SAP_CONNECTION_MODE: "relay", SAP_RELAY_URL: "localhost:3001/path" }), /SAP_RELAY_URL must be an http\(s\) origin/);
  assert.equal(assertConnectionMode({ SAP_CONNECTION_MODE: "bridge" }).mode, "bridge", "phase 2: bridge starts");
});

test("mode: connector() follows the environment, one instance per mode and relay address", () => {
  const env = { SAP_CONNECTION_MODE: "direct" };
  const d = connector(env);
  assert.ok(d instanceof DirectConnector);
  assert.equal(connector(env), d, "the same instance while nothing changes");
  env.SAP_CONNECTION_MODE = "relay";
  env.SAP_RELAY_URL = "http://127.0.0.1:1";
  const r = connector(env);
  assert.ok(r instanceof RelayConnector);
  assert.equal(r.relayUrl, "http://127.0.0.1:1");
  env.SAP_RELAY_URL = "http://127.0.0.1:2";
  assert.notEqual(connector(env), r, "a new relay address, a new connector");
  assert.equal(createConnector("relay", { env: {} }).relayUrl, "http://localhost:3001", "the default relay address");
});

/* ---- the connectors against local stand-ins ---- */
const listen = (handler) =>
  new Promise((resolve) => {
    const server = http.createServer(handler);
    server.listen(0, "127.0.0.1", () => resolve({ server, base: `http://127.0.0.1:${server.address().port}` }));
  });
const closedPort = () =>
  new Promise((resolve) => {
    const s = net.createServer().listen(0, "127.0.0.1", () => {
      const port = s.address().port;
      s.close(() => resolve(port));
    });
  });
const SAP_SERVICE = (base) => ({ key: "lasDrawdown", base: `${base}/sap/opu/odata4/x/0001`, client: "100", authHeader: "Basic dDpw", rejectUnauthorized: false, timeoutMs: 2000 });

test("relay: the same SAP path at the relay, with the login and the CSRF token; SAP's answer as is", async (t) => {
  const seen = [];
  const relay = await listen((req, res) => {
    seen.push({ method: req.method, url: req.url, auth: req.headers.authorization, csrf: req.headers["x-csrf-token"] });
    if (req.headers["x-csrf-token"] === "Fetch") {
      res.writeHead(200, { "x-csrf-token": "tok", "set-cookie": "SAP_SESSIONID=1; path=/" });
      return res.end("{}");
    }
    res.writeHead(req.method === "POST" ? 201 : 200, { "content-type": "application/json" });
    res.end(JSON.stringify({ value: [{ SrNo: "7" }] }));
  });
  t.after(() => relay.server.close());
  const c = new RelayConnector({ relayUrl: relay.base, credentials: new BasicEnvCredentials({}) });
  const client = createSapClient(c);
  const service = SAP_SERVICE("https://sap.example:44300"); // the relay adds the host: it is never called
  const read = await client.sapRequest(service, "GET", "LasDrawdown", "$top=1");
  assert.equal(read.status, 200);
  assert.deepEqual(read.body.value, [{ SrNo: "7" }]);
  const save = await client.sapRequest(service, "POST", "LasDrawdown", "", { Amount: 1 });
  assert.equal(save.status, 201);
  assert.deepEqual(
    seen.map((s) => s.url),
    ["/sap/opu/odata4/x/0001/LasDrawdown?$top=1&sap-client=100", "/sap/opu/odata4/x/0001/?sap-client=100", "/sap/opu/odata4/x/0001/LasDrawdown?sap-client=100"],
  );
  assert.ok(seen.every((s) => s.auth === "Basic dDpw"), "the login on every call");
  assert.equal(seen[2].csrf, "tok");
  assert.equal(c.describe().mode, "relay");
});

test("relay: not running, or running without reaching SAP, is a 502 in words that never name the SAP host", async (t) => {
  const service = SAP_SERVICE("https://sap.example:44300");
  const down = createSapClient(new RelayConnector({ relayUrl: `http://127.0.0.1:${await closedPort()}` }), { log: () => {} });
  const r1 = await down.sapRequest(service, "GET", "LasDrawdown", "");
  assert.equal(r1.status, 502);
  const noVpn = await listen((req, res) => {
    res.writeHead(502, { "content-type": "text/plain" });
    res.end("Bad gateway: getaddrinfo ENOTFOUND sap.example");
  });
  t.after(() => noVpn.server.close());
  const r2 = await createSapClient(new RelayConnector({ relayUrl: noVpn.base }), { log: () => {} }).sapRequest(service, "GET", "LasDrawdown", "");
  assert.equal(r2.status, 502);
  for (const r of [r1, r2]) {
    const words = odataErrorMessage(r.body);
    assert.ok(words.length > 10, words);
    assert.ok(!words.includes("sap.example"), words);
  }
  // An OData 502 from SAP itself (JSON) is SAP's answer, passed on as such.
  const sap502 = await listen((req, res) => {
    res.writeHead(502, { "content-type": "application/json" });
    res.end(JSON.stringify({ error: { message: "backend dump" } }));
  });
  t.after(() => sap502.server.close());
  const r3 = await createSapClient(new RelayConnector({ relayUrl: sap502.base })).sapRequest(service, "GET", "LasDrawdown", "");
  assert.equal(odataErrorMessage(r3.body), "backend dump");
});

test("relay probe: any SAP answer (even 401) is reachable; the relay down and the VPN down are told apart", async (t) => {
  const service = SAP_SERVICE("https://sap.example:44300");
  const anyAnswer = await listen((req, res) => {
    res.writeHead(401, { "content-type": "text/html" });
    res.end("<html>logon</html>");
  });
  t.after(() => anyAnswer.server.close());
  assert.deepEqual(await new RelayConnector({ relayUrl: anyAnswer.base }).probe(service), { reachable: true });
  const down = await new RelayConnector({ relayUrl: `http://127.0.0.1:${await closedPort()}` }).probe(service);
  assert.equal(down.reachable, false);
  assert.equal(down.cause, "relay");
  const noVpn = await listen((req, res) => {
    res.writeHead(504, { "content-type": "text/plain" });
    res.end("Gateway timeout");
  });
  t.after(() => noVpn.server.close());
  const vpn = await new RelayConnector({ relayUrl: noVpn.base }).probe(service);
  assert.equal(vpn.reachable, false);
  assert.equal(vpn.cause, "vpn");
});

test("direct probe: one TCP connect to the service's host; a closed port is not reachable", async (t) => {
  const open = await listen((req, res) => res.end());
  t.after(() => open.server.close());
  const c = new DirectConnector();
  assert.deepEqual(await c.probe(SAP_SERVICE(open.base)), { reachable: true });
  const closed = await c.probe(SAP_SERVICE(`http://127.0.0.1:${await closedPort()}`));
  assert.equal(closed.reachable, false);
  assert.equal(closed.cause, "vpn");
  assert.ok(closed.reason);
});
