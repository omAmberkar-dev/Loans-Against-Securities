import test from "node:test";
import assert from "node:assert/strict";
import { writeFile, mkdtemp } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { startFakeSap } from "./helpers/fake-sap.mjs";
import {
  loadServices,
  sapRequest,
  resetSession,
  UNREACHABLE_MESSAGE,
  NON_JSON_MESSAGE,
} from "../server/integrations/sap/client.mjs";

// Only the "password unset" case (and any malformed-config case) needs a real config file on
// disk — it is loadServices() itself under test. Every test that exercises sapRequest() uses
// fake.service directly (Ruling B), never a temp sap-services.json.
async function passwordUnsetRegistry(base) {
  const dir = await mkdtemp(path.join(os.tmpdir(), "las-sap-"));
  const file = path.join(dir, "services.json");
  await writeFile(
    file,
    JSON.stringify({
      auth: { t: { kind: "basic", user: "u", passwordEnv: "LAS_TEST_SAP_PASSWORD" } },
      services: {
        bp: { kind: "odata", auth: "t", client: "100", base, timeoutMs: 1500 },
      },
    }),
  );
  return file;
}

test("a write fetches a CSRF token first and retries once on 403", async () => {
  const fake = await startFakeSap({ rejectFirstWrite: true });
  try {
    resetSession(fake.service.key);
    const res = await sapRequest(fake.service, "POST", "A_BusinessPartner", "", { x: 1 });
    assert.equal(res.status, 201);
    assert.equal(fake.state.csrfFetches, 2, "fetched, rejected, refetched");
  } finally {
    await fake.close();
  }
});

test("an unreachable service reports 502 and never leaks the host", async () => {
  // Port 1 is reserved and refuses immediately. Shaped like startFakeSap()'s service, but
  // constructed as a literal (Ruling D) rather than via a temp registry.
  const unreachable = {
    key: "bp-unreachable",
    base: "http://127.0.0.1:1",
    client: "100",
    authHeader: "Basic test",
    rejectUnauthorized: false,
    timeoutMs: 500,
  };
  resetSession(unreachable.key);
  const res = await sapRequest(unreachable, "GET", "A_BusinessPartner", "$format=json");
  assert.equal(res.status, 502, "502 is the only status meaning never completed");
  // The cause in plain words, then the fixed sentence.
  assert.equal(
    res.body.error.message.value,
    "VPN not connected: no connection to the SAP server could be opened. Connect FortiVPN and try again (if it is connected, SAP itself may be down).",
  );
  const serialized = JSON.stringify(res.body);
  assert.doesNotMatch(serialized, /127\.0\.0\.1/, "must not leak the address");
  assert.doesNotMatch(serialized, /ECONN|ENOTFOUND|ETIMEDOUT|EHOSTUNREACH/, "must not leak a Node error code");
});

test("a non-JSON body is replaced with a fixed sentence", async () => {
  const fake = await startFakeSap({
    rawBody: { status: 500, body: "<html>SAP logon vhnlqds4ap01</html>" },
  });
  try {
    resetSession(fake.service.key);
    const res = await sapRequest(fake.service, "GET", "A_BusinessPartner", "$format=json");
    assert.equal(res.body.error.message.value, NON_JSON_MESSAGE);
    assert.doesNotMatch(JSON.stringify(res.body), /vhnlqds4ap01/);
  } finally {
    await fake.close();
  }
});

test("SAP's 401 logon page says the logon was refused, and what to check, never the page or the password", async () => {
  const fake = await startFakeSap({
    rawBody: { status: 401, body: "<html><title>Anmeldung fehlgeschlagen</title>vhnlqds4ap01</html>" },
  });
  try {
    resetSession(fake.service.key);
    // As loadServices sets them: the user and the .env variable, both top-level and as logon.
    const logon = { user: "FS_DEV", passwordEnv: "SAP_DS4_100_NIIF_PASSWORD" };
    const service = { ...fake.service, ...logon, logon };
    const res = await sapRequest(service, "GET", "FlowType", "$top=1");
    assert.equal(res.status, 401);
    assert.equal(
      res.body.error.message.value,
      "SAP login failed: SAP rejected the password for SAP user FS_DEV (HTTP 401). Correct SAP_DS4_100_NIIF_PASSWORD in .env and restart the LAS server. Do not retry with the same password: SAP locks the user after repeated failures.",
    );
    assert.doesNotMatch(JSON.stringify(res.body), /vhnlqds4ap01|Anmeldung/);
  } finally {
    await fake.close();
  }
});

test("a service whose password is unset is unavailable, not fatal", async () => {
  delete process.env.LAS_TEST_SAP_PASSWORD;
  const file = await passwordUnsetRegistry("http://127.0.0.1:1");
  const bp = loadServices(file).get("bp");
  assert.ok(bp.unavailable, "marked unavailable");
  assert.match(bp.unavailable, /LAS_TEST_SAP_PASSWORD/);
});

test("an unreachable request says why in words, never with the host or the Node code", async () => {
  const { unreachableReason } = await import("../server/integrations/sap/client.mjs");
  assert.match(unreachableReason({ code: "ENOTFOUND", message: "getaddrinfo ENOTFOUND vhnlqds4ap01" }), /VPN not connected: the SAP server name could not be resolved/);
  assert.match(unreachableReason({ code: "ETIMEDOUT", message: "connect ETIMEDOUT 10.40.1.33:44300" }), /VPN not connected: no connection to the SAP server could be opened/);
  assert.equal(unreachableReason({ message: "SAP request timed out after 30000ms" }), "SAP did not answer in time: the VPN may have dropped, or SAP is busy. Check that FortiVPN is connected and try again.");
  assert.equal(unreachableReason({ code: "ECONNRESET", message: "read ECONNRESET" }), "The connection to SAP was dropped mid-request (the VPN may have disconnected). Check FortiVPN and try again.");
  assert.equal(unreachableReason({ message: "something else" }), "");
});

test("a read SAP fails on its side is retried once without the session it was sent with", async () => {
  const http = await import("node:http");
  const seen = [];
  // SAP answers 500 to the session it handed out first, and 200 to a request without it.
  const server = http.createServer((req, res) => {
    seen.push(req.headers.cookie || "");
    const broken = /SAP_SESSIONID=stuck/.test(req.headers.cookie || "");
    res.writeHead(broken ? 500 : 200, { "content-type": "application/json", ...(seen.length === 1 && { "set-cookie": "SAP_SESSIONID=stuck; path=/" }) });
    res.end(JSON.stringify(broken ? { error: { message: "Text hidden for information disclosure" } } : { value: [] }));
  });
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  const service = { key: "read-retry", base: `http://127.0.0.1:${server.address().port}`, client: "100", authHeader: "Basic test", rejectUnauthorized: false, timeoutMs: 2000 };
  resetSession(service.key);
  try {
    assert.equal((await sapRequest(service, "GET", "ProductType")).status, 200, "first read: no session yet");
    // The next read carries the session SAP handed out, fails, and is retried without it.
    assert.equal((await sapRequest(service, "GET", "ProductType")).status, 200);
    assert.deepEqual(seen, ["", "SAP_SESSIONID=stuck", ""]);
  } finally {
    server.close();
  }
});
