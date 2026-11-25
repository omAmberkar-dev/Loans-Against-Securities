import test from "node:test";
import assert from "node:assert/strict";
import { createServer, request } from "node:http";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

/*
 * A customer's loan application from the portal (human, 2026-11-16, final): POST
 * /api/customer-portal/loan-applications makes a ZFS_LAS_WEB_T001 row with Status 01 for the
 * customer's business partner (the maker's queue) and records its portal origin in LAS's store;
 * GET lists only the rows in that store for the portal id, with SAP's current status. In relay mode
 * the SAP calls go through the job relay as the technical user, and inside the portal's write scope
 * only T001 / T003 rows may be written (integrations/sap/client.mjs runPortalLoanWrite). "SAP" is a
 * stand-in gateway and the relays recorders in front of it: never real SAP nor a real relay.
 */
const KEY = "test-journey-key";
const PASSWORD = "loan-intake-test-pw";
const TECH_USER = "Basic " + Buffer.from(`tech:${PASSWORD}`).toString("base64");
const today = new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Kolkata" }).format(new Date());

/* The stand-in SAP: business partners by external id, and LasSanction rows (created by POST, read by key). */
const sap = { rows: new Map(), next: 1, csrfFetches: 0, writes: [], partners: { "PORTAL-84": "100440", "PORTAL-85": "100441" } };
const keyOf = (cc, sr) => `${cc}/${sr}`;
sap.server = createServer(async (req, res) => {
  const url = new URL(req.url, "http://sap");
  const json = (status, body, headers = {}) => {
    res.writeHead(status, { "content-type": "application/json", ...headers });
    res.end(body === undefined ? "" : JSON.stringify(body));
  };
  if (req.headers["x-csrf-token"] === "Fetch") {
    sap.csrfFetches++;
    return json(200, {}, { "x-csrf-token": "tok" });
  }
  let raw = "";
  for await (const c of req) raw += c;
  const p = decodeURIComponent(url.pathname);
  if (req.method !== "GET") sap.writes.push({ method: req.method, path: p, body: raw ? JSON.parse(raw) : undefined });
  if (req.method === "GET" && p === "/bp/A_BusinessPartner") {
    const id = /eq '(.*)'/.exec(decodeURIComponent(url.searchParams.get("$filter") || ""))?.[1];
    const bp = sap.partners[id];
    return json(200, { d: { results: bp ? [{ BusinessPartner: bp }] : [] } });
  }
  const one = /^\/bp\/A_BusinessPartner\('(\d+)'\)$/.exec(p);
  if (req.method === "GET" && one) return json(200, { d: { BusinessPartner: one[1], BusinessPartnerFullName: "Osprey Security Solutions", BusinessPartnerCategory: "2" } });
  if (req.method === "POST" && p === "/lasSanction/LasSanction") {
    if (req.headers["x-csrf-token"] !== "tok") return json(403, { error: { message: { value: "CSRF token validation failed" } } });
    const body = JSON.parse(raw);
    const row = { ...body, SrNo: String(sap.next++).padStart(8, "0"), "@odata.etag": "W/1" };
    sap.rows.set(keyOf(row.CompanyCode, row.SrNo), row);
    return json(201, row);
  }
  // The collateral master (ZFS_SD_TRMSECCLASS): one stock class.
  const master = /^\/trmSecClass\/(Bond|InvestmentCertificate|Stock)$/.exec(p);
  if (req.method === "GET" && master)
    return json(200, { value: master[1] === "Stock" ? [{ SecurityClass: "INFY01", LongName: "Infosys Ltd", ShortName: "INFY", Isin: "INE009A01021", Ltv: 50, Status: "01" }] : [] });
  const row = /^\/lasSanction\/LasSanction\(CompanyCode='(\w+)',SrNo='(\w+)'\)$/.exec(p);
  if (req.method === "GET" && row) {
    const r = sap.rows.get(keyOf(row[1], row[2]));
    return r ? json(200, r) : json(404, { error: { message: { value: "Not found" } } });
  }
  return json(400, { error: { message: { value: `stand-in SAP has no ${req.method} ${p}` } } });
});
await new Promise((r) => sap.server.listen(0, "127.0.0.1", r));
sap.base = `http://127.0.0.1:${sap.server.address().port}`;

/* A recorder in front of the stand-in: what reached it. */
async function recorder() {
  const r = { seen: [] };
  r.server = createServer((req, res) => {
    r.seen.push({ method: req.method, url: req.url, authorization: req.headers.authorization });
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
const direct = await recorder();
const jobRelay = await recorder();
const tabRelay = await recorder();
const closedPort = await new Promise((done) => {
  const s = createServer().listen(0, "127.0.0.1", () => {
    const p = s.address().port;
    s.close(() => done(p));
  });
});

const dir = mkdtempSync(path.join(tmpdir(), "las-portal-loan-"));
const store = path.join(dir, "portal-loan-origin.json");
const saved = Object.fromEntries(["SAP_TRANSPORT", "SAP_JOB_RELAY_URL", "SAP_RELAY_URL", "SAP_SERVICES_CONFIG", "PORTAL_JOURNEY_KEY", "PORTAL_LOAN_ORIGIN_STORE", "PORTAL_LOAN_COMPANY_CODE"].map((k) => [k, process.env[k]]));
process.env.SAP_SERVICES_CONFIG = path.join(dir, "sap-services.json");
process.env.SAP_LOAN_INTAKE_TEST_PASSWORD = PASSWORD;
process.env.PORTAL_JOURNEY_KEY = KEY;
process.env.PORTAL_LOAN_ORIGIN_STORE = store;
delete process.env.PORTAL_LOAN_COMPANY_CODE;
const service = (name) => ({ kind: "odata", auth: "tech", client: "100", tlsVerify: false, timeoutMs: 2000, base: `${direct.base}/${name}` });
writeFileSync(
  process.env.SAP_SERVICES_CONFIG,
  JSON.stringify({
    auth: { tech: { kind: "basic", systemId: "TEST", user: "tech", passwordEnv: "SAP_LOAN_INTAKE_TEST_PASSWORD" } },
    services: { bp: service("bp"), lasSanction: service("lasSanction"), lasDrawdown: service("lasDrawdown"), trmSecClass: service("trmSecClass"), lasSanc: service("lasSanc") },
  }),
);
const relayMode = (jobRelayUrl = jobRelay.base) => {
  process.env.SAP_TRANSPORT = "relay";
  process.env.SAP_RELAY_URL = tabRelay.base;
  process.env.SAP_JOB_RELAY_URL = jobRelayUrl;
};
const serverMode = () => {
  delete process.env.SAP_TRANSPORT;
  delete process.env.SAP_JOB_RELAY_URL;
};
const reset = () => {
  [direct, jobRelay, tabRelay].forEach((r) => (r.seen.length = 0));
  sap.writes.length = 0;
  sap.csrfFetches = 0;
};
const clean = () => {
  rmSync(store, { force: true });
  sap.rows.clear();
};

const client = await import("../server/integrations/sap/client.mjs");
const { handleRequest } = await import("../server/app.mjs");
const las = createServer(handleRequest);
await new Promise((r) => las.listen(0, "127.0.0.1", r));
const base = `http://127.0.0.1:${las.address().port}/api/customer-portal/loan-applications`;
const post = (body) => fetch(base, { method: "POST", headers: { "X-Portal-Key": KEY, "Content-Type": "application/json" }, body: JSON.stringify(body) });
const list = (portalId) => fetch(`${base}?portalId=${portalId}`, { headers: { "X-Portal-Key": KEY } });
const origins = () => (existsSync(store) ? JSON.parse(readFileSync(store, "utf8")).origins : {});
/* What the portal sends (its form's payload): a float amount, snake_case securities with quantity as text. */
const COLLATERAL = [{ security_name: "Infosys Ltd", isin: "INE009A01021", quantity: "1500" }, { security_name: "Some Fund", isin: null, quantity: "12.5" }];
const APPLY = { portalId: "84", requestedAmount: 2500000.0, currency: "INR", tenureMonths: 12, startDate: "2027-01-31", purpose: "Working capital", collateral: COLLATERAL, remarks: "" };

test.after(() => {
  for (const [k, v] of Object.entries(saved)) {
    if (v === undefined) delete process.env[k];
    else process.env[k] = v;
  }
  las.close();
  for (const r of [direct, jobRelay, tabRelay, sap]) r.server.close();
  rmSync(dir, { recursive: true, force: true });
});

test("relay mode: POST creates a Status 01 T001 row for the customer's partner through the job relay, records its origin and returns the App", async () => {
  relayMode();
  clean();
  reset();
  const r = await post(APPLY);
  const body = await r.json();
  assert.equal(r.status, 201, JSON.stringify(body));
  const writes = sap.writes.filter((w) => w.method === "POST");
  assert.equal(writes.length, 1, "one row, no collateral lines");
  const row = writes[0];
  assert.equal(row.path, "/lasSanction/LasSanction");
  assert.deepEqual(
    { ...row.body },
    {
      CompanyCode: "9990",
      Status: "01",
      ProposalDate: today,
      CustomerCode: "0000100440",
      CustomerName: "Osprey Security Solutions",
      CustomerType: "Organization",
      PenalInterest: 0,
      LoanType: "",
      RequestedAmount: 2500000,
      StartDate: "2027-01-31",
      EndDate: "2028-01-31",
      CollateralType: "",
      Security: "",
      Quantity: 0,
      Currency: "INR",
      CollateralValue: 0,
      LtvPct: 0,
      MaxLoanAmount: 0,
      SanctionNo: "",
    },
  );
  assert.ok(jobRelay.seen.length >= 3 && jobRelay.seen.every((s) => s.authorization === TECH_USER), "every call through the job relay, as the technical user");
  assert.ok(jobRelay.seen.some((s) => s.method === "POST"), "the write went through the job relay");
  assert.equal(direct.seen.length + tabRelay.seen.length, 0, "never SAP straight nor a tab's relay");
  const app = body.application;
  assert.equal(app.id, "9990-00000001");
  assert.deepEqual(
    { status: app.status, statusLabel: app.statusLabel, statusText: app.statusText, sanctionNo: app.sanctionNo, decisionRemark: app.decisionRemark },
    { status: "01", statusLabel: "Pending", statusText: "Pending", sanctionNo: "", decisionRemark: "" },
  );
  assert.equal(app.requestedAmount, 2500000);
  assert.equal(app.tenureMonths, 12);
  assert.equal(app.endDate, "2028-01-31");
  assert.deepEqual(app.collateral, COLLATERAL, "the securities verbatim");
  assert.equal(app.remarks, "");
  assert.ok(!Number.isNaN(Date.parse(app.submittedAt)));
  const o = origins()["9990-00000001"];
  assert.deepEqual({ ...o, submittedAt: "" }, { portalId: "84", submittedAt: "", purpose: "Working capital", collateral: COLLATERAL, remarks: "", requestedAmount: 2500000, tenureMonths: 12 });
});

test("a customer may have several open applications (01 or 04) at once: each is its own row and origin, none is refused", async () => {
  relayMode();
  const first = sap.rows.get("9990/00000001");
  assert.ok(first, "the row from the test before");
  const made = ["9990-00000001"];
  // Another application while the first is Pending (01), then while the first is Correction Required (04), then once it is decided (03).
  for (const [status, extra] of [
    ["01", {}],
    ["04", { remarks: "third" }],
    ["03", { tenureMonths: null, startDate: null, remarks: "fourth" }],
  ]) {
    first.Status = status;
    reset();
    const r = await post({ ...APPLY, ...extra });
    const body = await r.json();
    assert.equal(r.status, 201, `${status}: ${JSON.stringify(body)}`);
    assert.deepEqual(Object.keys(body), ["application"], "the response shape is unchanged");
    assert.equal(body.application.status, "01");
    assert.ok(!made.includes(body.application.id), "its own number, never one already in use");
    made.push(body.application.id);
    const w = sap.writes.filter((x) => x.method === "POST");
    assert.equal(w.length, 1, "one new row written, none of the existing ones touched");
    assert.equal(w[0].body.CustomerCode, "0000100440", "for the same business partner");
    if (extra.startDate === null) assert.ok(!("StartDate" in w[0].body) && !("EndDate" in w[0].body), "no dates without a start date");
  }
  assert.equal(new Set(made).size, 4);
  // Every application is the customer's own in the origin store, and the three made here are open together (the first was decided meanwhile).
  const mine = Object.entries(origins()).filter(([, o]) => o.portalId === "84").map(([k]) => k);
  assert.deepEqual(mine.sort(), [...made].sort(), "each application has its own origin");
  const open = [...sap.rows.values()].filter((r) => ["01", "04"].includes(r.Status));
  assert.equal(open.length, 3, "three applications of one customer are open side by side");
});

test("422 when the customer has no SAP business partner yet; nothing is written", async () => {
  relayMode();
  reset();
  const r = await post({ ...APPLY, portalId: "99" });
  assert.equal(r.status, 422);
  assert.ok(!/SAP|relay/i.test((await r.json()).error));
  assert.equal(sap.writes.length, 0);
});

test("400 on bad input, before anything reaches SAP", async () => {
  relayMode();
  reset();
  for (const bad of [
    { ...APPLY, portalId: "abc" },
    { ...APPLY, requestedAmount: 0 },
    { ...APPLY, requestedAmount: "2500000" },
    { ...APPLY, requestedAmount: 10.001 },
    { ...APPLY, currency: "USD" },
    { ...APPLY, tenureMonths: 0 },
    { ...APPLY, tenureMonths: 361 },
    { ...APPLY, tenureMonths: 1.5 },
    { ...APPLY, startDate: "2027-02-30" },
    { ...APPLY, collateral: "Infosys" },
    { ...APPLY, purpose: 5 },
  ]) {
    const r = await post(bad);
    assert.equal(r.status, 400, JSON.stringify(bad));
    assert.ok((await r.json()).error);
  }
  assert.equal(jobRelay.seen.length + direct.seen.length, 0);
});

test("503 with a customer-safe text when the job relay is down, the reason in the log", async (t) => {
  const errors = [];
  t.mock.method(console, "error", (...m) => errors.push(m.join(" ")));
  relayMode(`http://127.0.0.1:${closedPort}`);
  reset();
  const r = await post({ ...APPLY, portalId: "85" });
  assert.equal(r.status, 503);
  const { error } = await r.json();
  assert.ok(!/SAP|relay|HTTP/i.test(error), error);
  assert.ok(errors.some((m) => m.includes("CUSTOMER_PORTAL_FAILED") && m.includes("reason=JOB_RELAY_UNREACHABLE")), errors.join(" | "));
  const g = await list("84");
  assert.equal(g.status, 503);
  assert.equal(direct.seen.length + tabRelay.seen.length, 0);
});

test("inside the portal write scope, a write to any other entity set, service or method is refused and not sent", async () => {
  relayMode();
  reset();
  const services = client.loadServices();
  const las = services.get("lasSanction"),
    bp = services.get("bp"),
    dd = services.get("lasDrawdown");
  for (const [svc, method, p] of [
    [las, "POST", "LasDrawdown"],
    [las, "POST", "LasSanctionFee"],
    [las, "DELETE", "LasSanction(CompanyCode='9990',SrNo='00000001')"],
    [las, "PUT", "LasSanction(CompanyCode='9990',SrNo='00000001')"],
    [las, "POST", "LasSanction(CompanyCode='9990',SrNo='00000001')/_Other"],
    [bp, "POST", "A_BusinessPartner"],
    [dd, "POST", "LasSanction"],
  ]) {
    let reason = "";
    await assert.rejects(
      client.runPortalLoanWrite(async () => {
        try {
          await client.sapRequest(svc, method, p, "", {});
        } finally {
          reason = client.portalReadFailure();
        }
      }),
      (e) => e.code === "PORTAL_WRITE_REFUSED" && e.message === client.PORTAL_WRITE_REFUSED,
      `${method} ${svc.key} ${p}`,
    );
    assert.equal(reason, "PORTAL_WRITE_REFUSED");
  }
  assert.equal(jobRelay.seen.length + direct.seen.length + tabRelay.seen.length, 0, "nothing reached any relay or SAP");
  assert.equal(sap.csrfFetches, 0, "not even a CSRF fetch");
  // The read scope stays read only: the loan row's own POST is refused there.
  await assert.rejects(client.runPortalRead(() => client.sapRequest(las, "POST", "LasSanction", "", {})), (e) => e.code === "PORTAL_READ_ONLY");
  assert.equal(jobRelay.seen.length, 0);
});

test("GET lists only the portal customer's rows from the origin store, newest first, with SAP's current status in LAS's words", async () => {
  relayMode();
  clean();
  const row = (sr, extra) => sap.rows.set(`9990/${sr}`, { CompanyCode: "9990", SrNo: sr, Status: "01", Currency: "INR", RequestedAmount: 1, StartDate: "2027-01-01", EndDate: "2027-07-01", SanctionNo: "", ...extra });
  row("00000010", {
    Status: "02",
    SanctionNo: "100352",
    LoanType: "LAS",
    PenalInterest: 2.5,
    _Collateral: [{ LineNum: "1", Security: "INFY01", Quantity: 1500, CollateralValue: 1400.5, LtvPct: 50, MaxLoanAmount: 1050375, Currency: "INR" }],
  });
  row("00000011", { Status: "04" });
  row("00000012", {}); // the other customer's
  row("00000013", {}); // raised in LAS: not in the origin store
  const origin = (portalId, at) => ({ portalId, submittedAt: at, purpose: "p", collateral: [], remarks: "", requestedAmount: 500000, tenureMonths: 6 });
  writeFileSync(
    store,
    JSON.stringify({
      version: 1,
      origins: {
        "9990-00000010": origin("84", "2026-11-10T10:00:00.000Z"),
        "9990-00000011": origin("84", "2026-11-12T10:00:00.000Z"),
        "9990-00000012": origin("85", "2026-11-13T10:00:00.000Z"),
        "9990-00000099": origin("84", "2026-11-14T10:00:00.000Z"), // SAP no longer holds it
      },
    }),
  );
  reset();
  const r = await list("84");
  const body = await r.json();
  assert.equal(r.status, 200, JSON.stringify(body));
  assert.deepEqual(
    body.applications.map((a) => [a.id, a.status, a.statusLabel, a.statusText, a.sanctionNo, a.requestedAmount]),
    [
      ["9990-00000011", "04", "Reversed", "Correction Required", "", 500000],
      ["9990-00000010", "02", "Approved", "Approved", "100352", 500000],
    ],
  );
  assert.ok(jobRelay.seen.every((s) => s.method === "GET") && direct.seen.length === 0, "read through the job relay, GETs only");
  const [, approved] = body.applications;
  assert.deepEqual(approved.loanType.code, "LAS");
  assert.ok(approved.loanType.label);
  assert.equal(approved.penalInterest, 2.5);
  assert.deepEqual(approved.lasCollateral, [
    { lineNo: "1", security: "Infosys Ltd", securityClass: "INFY01", isin: "INE009A01021", quantity: 1500, unitValue: 1400.5, value: 2100750, ltvPct: 50, maxLoanAmount: 1050375, currency: "INR" },
  ]);
  assert.deepEqual(body.applications[0].lasCollateral, [], "none while the maker has added none");
  assert.deepEqual(body.applications[0].loanType, { code: "", label: "" });
  const none = await (await list("12345")).json();
  assert.deepEqual(none, { applications: [] });
  assert.equal((await list("x")).status, 400);
});

test("outside relay mode the POST goes to SAP straight, never through a relay", async () => {
  serverMode();
  clean();
  reset();
  const r = await post({ ...APPLY, portalId: "85" });
  assert.equal(r.status, 201, await r.text());
  assert.ok(direct.seen.some((s) => s.method === "POST"));
  assert.equal(jobRelay.seen.length + tabRelay.seen.length, 0);
  assert.equal(Object.values(origins())[0].portalId, "85");
});

test("an origin that cannot be recorded is logged loudly; the application still stands (201)", async (t) => {
  serverMode();
  clean();
  const errors = [];
  t.mock.method(console, "error", (...m) => errors.push(m.join(" ")));
  // Another save holds the store's lock throughout: the write gives up (after about 5 s).
  writeFileSync(`${store}.lock`, "");
  t.after(() => rmSync(`${store}.lock`, { force: true }));
  const r = await post({ ...APPLY, portalId: "85" });
  assert.equal(r.status, 201);
  assert.equal((await r.json()).application.status, "01");
  assert.ok(errors.some((m) => m.includes("PORTAL_LOAN_ORIGIN_NOT_SAVED") && m.includes("9990-")), errors.join(" | "));
  assert.equal(sap.rows.size, 1, "the row is in SAP all the same");
});

test("the request without the portal's key is refused", async () => {
  const r = await fetch(base, { method: "POST", body: JSON.stringify(APPLY) });
  assert.equal(r.status, 401);
});
