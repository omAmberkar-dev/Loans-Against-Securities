import test from "node:test";
import assert from "node:assert/strict";
import { createServer, request } from "node:http";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { startFakeSap } from "./helpers/fake-sap.mjs";

/*
 * The customer portal's reads in relay mode (human, 2026-11-16, option A; integrations/sap/client.mjs
 * runPortalRead): with SAP_TRANSPORT=relay a portal request has no browser tab, so its SAP reads go
 * through the job runner's relay (SAP_JOB_RELAY_URL) as the technical user, never through a tab and
 * never to SAP straight; a write in that scope is refused before anything is sent; every other call
 * without a tab is still refused (NO_TAB); a 401 from the job relay stops further calls; and outside
 * relay mode nothing changes. "SAP" and both relays are stand-ins (a fake gateway behind recorders).
 */
const KEY = "test-journey-key";
const PASSWORD = "job-relay-test-pw";
const TECH_USER = "Basic " + Buffer.from(`tech:${PASSWORD}`).toString("base64");
const v4 = (value) => ({ status: 200, body: { value } });

const sap = await startFakeSap({
  existing: [{ BusinessPartner: "100440", BusinessPartnerIDByExtSystem: "PORTAL-84" }],
  sets: {
    LasSanction: () => v4([]),
    LasDrawdown: () => v4([]),
    TreasuryFlow: () => v4([]),
    FlowType: () => v4([]),
    ProductType: () => v4([]),
  },
});

/* A recorder in front of the fake gateway: what reached it, and (refuse401) a 401 for everything. */
async function recorder() {
  const r = { seen: [], refuse401: false };
  r.server = createServer((req, res) => {
    r.seen.push({ method: req.method, url: req.url, authorization: req.headers.authorization, csrf: req.headers["x-csrf-token"] });
    if (r.refuse401) {
      res.writeHead(401, { "content-type": "text/html" });
      return res.end("<html>Anmeldung fehlgeschlagen</html>");
    }
    const target = new URL(sap.base);
    const up = request({ host: target.hostname, port: target.port, method: req.method, path: req.url, headers: req.headers }, (u) => {
      res.writeHead(u.statusCode, u.headers);
      u.pipe(res);
    });
    up.on("error", () => res.writeHead(502).end());
    req.pipe(up);
  });
  await new Promise((done) => r.server.listen(0, "127.0.0.1", done));
  r.base = `http://127.0.0.1:${r.server.address().port}`;
  return r;
}
const direct = await recorder(); // where the registry says SAP is
const jobRelay = await recorder(); // SAP_JOB_RELAY_URL
const tabRelay = await recorder(); // SAP_RELAY_URL (a tab's relay: the server itself never calls it)
const closedPort = await new Promise((done) => {
  const s = createServer().listen(0, "127.0.0.1", () => {
    const p = s.address().port;
    s.close(() => done(p));
  });
});

const dir = mkdtempSync(path.join(tmpdir(), "las-portal-job-relay-"));
process.env.SAP_SERVICES_CONFIG = path.join(dir, "sap-services.json");
process.env.SAP_JOB_RELAY_TEST_PASSWORD = PASSWORD;
process.env.PORTAL_JOURNEY_KEY = KEY;
const service = (name, extra = {}) => ({ kind: "odata", auth: "tech", client: "100", tlsVerify: false, timeoutMs: 2000, base: `${direct.base}/${name}`, ...extra });
writeFileSync(
  process.env.SAP_SERVICES_CONFIG,
  JSON.stringify({
    auth: { tech: { kind: "basic", systemId: "TEST", user: "tech", passwordEnv: "SAP_JOB_RELAY_TEST_PASSWORD" } },
    services: {
      bp: service("bp"),
      lasSanction: service("lasSanction"),
      lasDrawdown: service("lasDrawdown"),
      trmFlowPost: service("trmFlowPost"),
      trmMaster: service("trmMaster"),
      lasReceipt: service("lasReceipt"),
      lasAllocationHistory: service("lasAllocationHistory"),
      lasAllocation: service("lasAllocation", { defaults: { GstFlowTypes: { cgst: "1916", sgst: "1917", igst: "1915" } } }),
      lasWeb: service("lasweb"),
      lasCustomerDoc: service("links"),
      lasDms: service("dms"),
      lasDocTypes: service("types", { defaults: { CustomerCategory: "C67" } }),
    },
  }),
);
const saved = { transport: process.env.SAP_TRANSPORT, job: process.env.SAP_JOB_RELAY_URL, relay: process.env.SAP_RELAY_URL };
const relayMode = (jobRelayUrl = jobRelay.base) => {
  process.env.SAP_TRANSPORT = "relay";
  process.env.SAP_RELAY_URL = tabRelay.base;
  if (jobRelayUrl === null) delete process.env.SAP_JOB_RELAY_URL;
  else process.env.SAP_JOB_RELAY_URL = jobRelayUrl;
};
const serverMode = () => {
  delete process.env.SAP_TRANSPORT;
  delete process.env.SAP_JOB_RELAY_URL;
};
const reset = () => [direct, jobRelay, tabRelay].forEach((r) => (r.seen.length = 0));

const client = await import("../server/integrations/sap/client.mjs");
const { handleRequest } = await import("../server/app.mjs");
const las = createServer(handleRequest);
await new Promise((r) => las.listen(0, "127.0.0.1", r));
const base = `http://127.0.0.1:${las.address().port}/api/customer-portal`;
const call = (p) => fetch(`${base}${p}`, { headers: { "X-Portal-Key": KEY } });
test.after(() => {
  for (const [k, v] of [["SAP_TRANSPORT", saved.transport], ["SAP_JOB_RELAY_URL", saved.job], ["SAP_RELAY_URL", saved.relay]]) {
    if (v === undefined) delete process.env[k];
    else process.env[k] = v;
  }
  las.close();
  for (const r of [direct, jobRelay, tabRelay]) r.server.close();
  sap.close();
});

test("relay mode: the portal's reads with no tab go to the job relay as the technical user, not to a tab's relay nor SAP straight", async () => {
  relayMode();
  reset();
  const r = await call("/journey?portalId=84");
  const body = await r.json();
  assert.equal(r.status, 200, JSON.stringify(body));
  assert.equal(body.onboarded, true);
  assert.equal(body.customerNo, "100440");
  assert.ok(jobRelay.seen.length >= 1, "the job relay carried the reads");
  assert.ok(jobRelay.seen.some((s) => s.url.startsWith("/bp/")), "the business partner lookup, path only");
  assert.ok(jobRelay.seen.every((s) => s.method === "GET" && s.authorization === TECH_USER), "GETs only, as the technical user");
  assert.equal(direct.seen.length, 0, "SAP is never called straight");
  assert.equal(tabRelay.seen.length, 0, "a tab's relay is not used by the server");
  for (const p of ["/finance?portalId=99", "/kyc-documents?portalId=99", "/journey?portalId=99"]) {
    reset();
    const res = await call(p);
    assert.equal(res.status, 200, `${p}: ${await res.text()}`);
    assert.ok(jobRelay.seen.length >= 1 && direct.seen.length === 0, `${p} read through the job relay`);
  }
});

test("relay mode: a write in the portal's scope is refused and nothing is sent (no CSRF fetch either)", async () => {
  relayMode();
  reset();
  const services = client.loadServices();
  const bp = services.get("bp");
  for (const method of ["POST", "PUT", "PATCH", "DELETE"]) {
    await assert.rejects(
      client.runPortalRead(() => client.sapRequest(bp, method, "A_BusinessPartner", "", { BusinessPartnerIDByExtSystem: "PORTAL-1" })),
      (e) => e.code === "PORTAL_READ_ONLY" && e.message === client.PORTAL_READ_ONLY,
    );
  }
  let reason = "";
  await client.runPortalRead(async () => {
    await client.sapRequest(bp, "POST", "A_BusinessPartner", "", {}).catch(() => {});
    reason = client.portalReadFailure();
  });
  assert.equal(reason, "PORTAL_READ_ONLY");
  assert.equal(jobRelay.seen.length + direct.seen.length + tabRelay.seen.length, 0, "nothing reached any relay or SAP");
  assert.equal(sap.state.csrfFetches, 0);
  assert.equal(sap.state.writes, 0);
});

test("relay mode: a LAS call with no tab outside the portal's scope is still refused with NO_TAB, even with a job relay set", async () => {
  relayMode();
  reset();
  const bp = client.loadServices().get("bp");
  const r = await client.sapRequest(bp, "GET", "A_BusinessPartner", "$top=1");
  assert.equal(r.status, 502);
  assert.equal(r.body.error.message.value, client.NO_TAB);
  const raw = await client.sapGetRaw(bp, "$metadata");
  assert.equal(raw.status, 502);
  assert.equal(jobRelay.seen.length + direct.seen.length + tabRelay.seen.length, 0);
});

test("outside relay mode nothing changes: the portal reads SAP straight, never a relay", async () => {
  serverMode();
  reset();
  const r = await call("/journey?portalId=84");
  assert.equal(r.status, 200, await r.text());
  assert.ok(direct.seen.length >= 1, "SAP straight");
  assert.equal(jobRelay.seen.length + tabRelay.seen.length, 0);
});

test("relay mode: no job relay set, or the job relay not answering, is a plain 503 with the reason in the log", async (t) => {
  const errors = [];
  t.mock.method(console, "error", (...m) => errors.push(m.join(" ")));
  for (const [url, reason] of [
    [null, "NO_JOB_RELAY"],
    [`http://127.0.0.1:${closedPort}`, "JOB_RELAY_UNREACHABLE"],
  ]) {
    relayMode(url);
    reset();
    errors.length = 0;
    const r = await call("/journey?portalId=84");
    assert.equal(r.status, 503);
    const { error } = await r.json();
    assert.ok(!/SAP|relay|SAP_JOB/i.test(error), error);
    assert.ok(errors.some((m) => m.includes("CUSTOMER_PORTAL_FAILED") && m.includes(`reason=${reason}`)), `${reason}: ${errors.join(" | ")}`);
    assert.equal(direct.seen.length + tabRelay.seen.length, 0);
  }
  // The documents endpoint says its reason too.
  relayMode(null);
  errors.length = 0;
  assert.equal((await call("/kyc-documents?portalId=84")).status, 503);
  assert.ok(errors.some((m) => m.includes("CUSTOMER_PORTAL_DOCUMENTS_FAILED") && m.includes("reason=NO_JOB_RELAY")), errors.join(" | "));
});

/* Last: the 401 guard holds until LAS restarts (module state). */
test("relay mode: a 401 from the job relay stops every further portal read (the technical user is never locked) and the portal gets 503", async (t) => {
  const errors = [];
  t.mock.method(console, "error", (...m) => errors.push(m.join(" ")));
  relayMode();
  reset();
  jobRelay.refuse401 = true;
  t.after(() => (jobRelay.refuse401 = false));
  const first = await call("/journey?portalId=84");
  assert.equal(first.status, 503);
  const { error } = await first.json();
  assert.ok(!/SAP|401|password/i.test(error), error);
  assert.equal(jobRelay.seen.length, 1, "one call reached the relay, then the guard stopped the rest");
  assert.ok(errors.some((m) => m.includes("SAP_JOB_LOGIN_REFUSED")));
  assert.ok(errors.some((m) => m.includes("CUSTOMER_PORTAL_FAILED") && m.includes("reason=JOB_USER_REFUSED")), errors.join(" | "));
  assert.ok(!errors.join(" ").includes(PASSWORD), "the password is never logged");
  jobRelay.refuse401 = false;
  for (const p of ["/journey?portalId=84", "/finance?portalId=84", "/kyc-documents?portalId=84"]) {
    const r = await call(p);
    assert.equal(r.status, 503, p);
  }
  assert.equal(jobRelay.seen.length, 1, "nothing more was sent after the 401");
  assert.equal(direct.seen.length + tabRelay.seen.length, 0);
});
