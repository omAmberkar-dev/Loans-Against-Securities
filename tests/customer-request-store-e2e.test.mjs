import test from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { createServer } from "node:http";
import { existsSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { startFakeSap } from "./helpers/fake-sap.mjs";
import { startFakeLasWeb } from "./helpers/fake-lasweb.mjs";
import { emptyRequest } from "../server/services/vendor-request-rules.mjs";
import { sapState } from "../server/controllers/customer-request-sap.controller.mjs";

/*
 * The whole path with SAP as the customer request store (CUSTOMER_STORE=sap): the real LAS server as a
 * child process, a fake SAP customer service, a fake of the LasWebTP service and a fake email service.
 * Checks that the request lives in SAP's table only (LAS writes no database of its own), the queue
 * reads it back from SAP (sapState, what GET /api/state carries), approval creates the business partner and writes its number onto the row, the
 * emails follow only a successful approval, and failures and repeats change nothing. No real system is used.
 */
const goodValues = () => ({
  ...emptyRequest(),
  vendorLegalName: "Acme Industries Private Limited",
  vendorPhone: "9876543210",
  vendorEmail: "customer@acme.example",
  vendorType: "Organization",
  yearEstablished: "2014",
  registrationNumber: "U12345MH2014PTC12",
  cin: "U12345MH2014PTC123456",
  pan: "ABCDE1234F",
  // An Organization's GSTIN is mandatory (2026-11-15).
  gstin: "27ABCDE1234F1Z5",
  registeredAddress1: "Plot 12, MIDC, Andheri East",
  registeredCity: "Mumbai",
  registeredState: "Maharashtra",
  registeredPostalCode: "400093",
  accountHolderName: "Acme",
  bankName: "HDFC Bank",
  branchName: "Andheri East",
  accountNumber: "123456789012",
  ifsc: "HDFC0001234",
  accurateDeclaration: true,
  termsDeclaration: true,
});

async function setup(t, { lasWebOptions = {}, statusFields = false } = {}) {
  const emails = [];
  const shared = createServer((req, res) => {
    let body = "";
    req.on("data", (c) => (body += c));
    req.on("end", () => {
      const json = (status, data) => {
        res.writeHead(status, { "Content-Type": "application/json" });
        res.end(JSON.stringify(data));
      };
      if (req.url === "/api/email/send") {
        emails.push(JSON.parse(body));
        return json(200, { success: true });
      }
      if (req.url === "/api/pan/verify") return json(200, { verified: true, data: { name: "Acme Industries Private Limited" } });
      // An Organization's GSTIN and an Individual's Aadhaar verify too (2026-11-15 / 2026-11-02); the
      // Aadhaar record carries a date of birth, which an optional, blank one (2026-11-17) is not compared with.
      if (req.url === "/api/gstin/verify") return json(200, { verified: true, data: { name: "Acme Industries Private Limited" } });
      if (req.url === "/api/aadhaar/verify") return json(200, { verified: true, data: { name: "Asha Rao", birth_date: "1980-05-01" } });
      // The bank account number entered verifies too (2026-11-23): the account of goodValues, its IFSC and holder (no PAN on the record, so a test may change the request's PAN).
      if (req.url === "/api/v1/verify/bank-account")
        return json(200, {
          service: "bank_account",
          verified: true,
          found: true,
          records: [{ account_number: "123456789012", account_status: "ACTIVE", ifsc: "HDFC0001234", account_holder_name: "Acme" }],
        });
      if (req.url.startsWith("/api/email-verification/")) return json(200, { status: "verified", email: "customer@acme.example" });
      // The Customer Onboarding portal's WhatsApp phone verification (PORTAL_API_URL points here too).
      if (req.url === "/vendors/phone-verification/send") return json(200, { success: true, verification_id: `p-${JSON.parse(body).phone}`, resend_available_at: new Date().toISOString() });
      if (req.url.startsWith("/vendors/phone-verification/")) return json(200, { success: true, status: "verified" });
      json(404, {});
    });
  });
  await new Promise((r) => shared.listen(0, "127.0.0.1", r));
  const sap = await startFakeSap();
  const lasWeb = await startFakeLasWeb(lasWebOptions);
  const dir = mkdtempSync(path.join(tmpdir(), "las-store-"));
  const services = path.join(dir, "sap-services.json");
  const entry = (base) => ({ kind: "odata", auth: "sap-ds4", client: "100", tlsVerify: false, timeoutMs: 2000, base });
  writeFileSync(
    services,
    JSON.stringify({
      auth: { "sap-ds4": { kind: "basic", systemId: "TEST", user: "test", passwordEnv: "SAP_DS4_100_NIIF_PASSWORD" } },
      services: { bp: entry(sap.base), bankMaster: entry(sap.base), bpSiAuth: entry(sap.base), lasWeb: entry(lasWeb.base) },
    }),
  );
  const fields = path.join(dir, "fields.json");
  writeFileSync(
    fields,
    JSON.stringify({
      requestCodes: {
        confirmed: true,
        customerType: { Individual: "1", Organization: "2" },
        msmeStatus: { Registered: "REG", "Not registered": "NRG", "Not applicable": "NA" },
        rm: {},
        ...(statusFields && { status: { Pending: "01", Approved: "02", Rejected: "03", Reversed: "04" } }),
      },
    }),
  );
  const verifications = path.join(dir, "verifications.json");
  const verifyAt = (what) => `http://127.0.0.1:${shared.address().port}/api/${what}/verify`;
  writeFileSync(verifications, JSON.stringify({ PAN: verifyAt("pan"), GSTIN: verifyAt("gstin"), AADHAAR: verifyAt("aadhaar"), BANK: `http://127.0.0.1:${shared.address().port}/api/v1/verify/bank-account` }));
  const dataDir = path.join(dir, "data");
  const port = 3800 + Math.floor(Math.random() * 150);
  const log = [];
  const server = spawn(process.execPath, ["server/index.mjs"], {
    env: {
      ...process.env,
      PORT: String(port),
      SAP_CONNECTION_MODE: "direct",
      LAS_USERS: "demo",
      LAS_DATA_DIR: dataDir,
      CUSTOMER_STORE: "sap",
      SAP_MODE: "live",
      SAP_DS4_100_NIIF_PASSWORD: "test-sap-password",
      SAP_SERVICES_CONFIG: services,
      SAP_CUSTOMER_FIELDS_CONFIG: fields,
      VERIFICATION_SERVICES_CONFIG: verifications,
      SHARED_SERVICES_URL: `http://127.0.0.1:${shared.address().port}`,
      PORTAL_API_URL: `http://127.0.0.1:${shared.address().port}`,
      NOTIFY_CHECKER_EMAILS: "",
      NOTIFY_MAKER_EMAILS: "",
    },
    stdio: ["ignore", "pipe", "pipe"],
  });
  server.stdout.on("data", (d) => log.push(String(d)));
  server.stderr.on("data", (d) => log.push(String(d)));
  t.after(async () => {
    server.kill();
    shared.close();
    await sap.close();
    await lasWeb.close();
  });
  for (let i = 0; i < 100 && !log.join("").includes("running at"); i++) await new Promise((r) => setTimeout(r, 100));
  if (!log.join("").includes("running at")) throw new Error("server did not start: " + log.join(""));
  const base = `http://127.0.0.1:${port}`;
  async function call(method, url, body, cookie) {
    // A submit carries a WhatsApp verification of its phone, asked for through LAS as the screen does.
    if (url === "/api/vendor-request/submit" && body?.values && body.phoneVerificationId === undefined) {
      const sent = await call("POST", "/api/vendor-request/phone-verification/send", { phone: `${body.values.vendorPhoneCode || "+91"}${body.values.vendorPhone}` }, cookie);
      body = { ...body, phoneVerificationId: sent.json.verification_id };
    }
    const r = await fetch(base + url, { method, headers: { "Content-Type": "application/json", ...(cookie && { Cookie: cookie }) }, body: body && JSON.stringify(body) });
    return { r, json: await r.json() };
  }
  async function as(role) {
    const login = await call("POST", "/api/login", { username: role, password: "LasDemo!2026" });
    const cookie = login.r.headers.get("set-cookie").split(";")[0];
    return { post: (u, b) => call("POST", u, b, cookie), get: (u) => call("GET", u, undefined, cookie) };
  }
  return { emails, sap, lasWeb, log, as, dataDir };
}

test("Send request saves the row in SAP's table; the queue reads it from SAP; nothing is kept locally", async (t) => {
  const app = await setup(t);
  const maker = await app.as("maker");
  const sent = await maker.post("/api/vendor-request/submit", { values: goodValues(), documents: {}, verificationId: "v1" });
  assert.equal(sent.r.status, 201);
  assert.match(sent.json.requestId, /^CR[0-9A-F]{8}$/);
  assert.equal(app.lasWeb.state.posts.length, 1, "one row created in SAP");
  assert.equal(app.lasWeb.state.posts[0].RequestID, sent.json.requestId);
  assert.equal(app.lasWeb.state.posts[0].ClientName, "Acme Industries Private Limited");
  assert.equal(app.emails.length, 1, "the checker is told");

  assert.equal(app.lasWeb.state.rows.length, 1);
  assert.equal(app.lasWeb.state.rows[0].RequestID, sent.json.requestId);
  assert.equal(app.lasWeb.state.rows[0].BusinessPartner, "", "pending: no business partner yet");

  // LAS keeps no data of its own: no database was written.
  assert.equal(existsSync(path.join(app.dataDir, "las.sqlite")), false);
});

test("a reversed request appears in the maker queue and can be edited and reapplied to the same SAP row", async (t) => {
  const app = await setup(t, { statusFields: true });
  const maker = await app.as("maker");
  const checker = await app.as("checker");
  const sent = await maker.post("/api/vendor-request/submit", { values: goodValues(), documents: {}, verificationId: "v1" });
  const id = sent.json.requestId;
  const returned = await checker.post("/api/command", {
    action: "customerRequestReturn",
    payload: { id, remarks: "Please correct the address details.", items: ["Address details"] },
  });
  assert.equal(returned.r.status, 200, JSON.stringify(returned.json));
  assert.equal(app.lasWeb.state.rows[0].status, "04");
  assert.equal(app.lasWeb.state.rows[0].Remark, "Please correct the address details. (Areas: Address details)");

  const reapplied = await maker.post("/api/vendor-request/submit", {
    requestId: id,
    values: { ...goodValues(), registeredPostalCode: "400069", branchName: "Nariman Point" },
    documents: {},
  });
  assert.equal(reapplied.r.status, 200, JSON.stringify(reapplied.json));
  assert.equal(reapplied.json.resubmitted, true);
  assert.equal(reapplied.json.requestId, id);
  assert.equal(app.lasWeb.state.rows.length, 1, "reapply updates the same SAP row");
  assert.equal(app.lasWeb.state.rows[0].status, "01");
  assert.equal(app.lasWeb.state.rows[0].Remark, "");
  assert.equal(app.lasWeb.state.rows[0].PostalCode, "400069");
  assert.equal(app.lasWeb.state.rows[0].Branch, "Nariman Point");
});

test("different customer requests can be submitted with the same email address", async (t) => {
  const app = await setup(t);
  const maker = await app.as("maker");
  const first = await maker.post("/api/vendor-request/submit", { values: goodValues(), documents: {}, verificationId: "v1" });
  assert.equal(first.r.status, 201);
  const second = await maker.post("/api/vendor-request/submit", {
    values: { ...goodValues(), pan: "ZYXWV9876Q", vendorEmail: " CUSTOMER@ACME.EXAMPLE " },
    documents: {},
    verificationId: "v1",
  });
  assert.equal(second.r.status, 201, JSON.stringify(second.json));
  assert.notEqual(second.json.requestId, first.json.requestId);
  assert.equal(app.lasWeb.state.rows.length, 2);
  assert.ok(app.lasWeb.state.rows.every((row) => row.Email === "customer@acme.example"));
});

test("a reapplied request may use an email another open request already uses", async (t) => {
  const app = await setup(t, { statusFields: true });
  const maker = await app.as("maker");
  const checker = await app.as("checker");
  const sent = await maker.post("/api/vendor-request/submit", { values: goodValues(), documents: {}, verificationId: "v1" });
  const id = sent.json.requestId;
  await checker.post("/api/command", { action: "customerRequestReturn", payload: { id, remarks: "Please correct the address details.", items: ["Address details"] } });
  app.lasWeb.state.rows.push({ ...app.lasWeb.state.rows[0], RequestID: "CRB0000001", Pan: "ZYXWV9876Q", Email: "customer@acme.example", status: "01", __v: 1 });
  const reapplied = await maker.post("/api/vendor-request/submit", {
    requestId: id,
    values: goodValues(),
    documents: {},
    verificationId: "v2",
  });
  assert.equal(reapplied.r.status, 200, JSON.stringify(reapplied.json));
  assert.equal(reapplied.json.resubmitted, true);
  assert.equal(app.lasWeb.state.rows[0].status, "01");
  assert.equal(app.lasWeb.state.rows[0].Email, "customer@acme.example");
});

test("a SAP failure on Send request is an error: no row, no email, no local copy", async (t) => {
  const app = await setup(t, { lasWebOptions: { noInsert: true } });
  const maker = await app.as("maker");
  const sent = await maker.post("/api/vendor-request/submit", { values: goodValues(), documents: {}, verificationId: "v1" });
  assert.equal(sent.r.status, 501);
  assert.match(sent.json.error, /does not allow this operation/);
  assert.equal(app.lasWeb.state.rows.length, 0);
  assert.equal(app.emails.length, 0);
  // A value SAP's table cannot hold is named, not cut: the length is the one SAP's $metadata gives.
  app.lasWeb.state.noInsert = false;
  const long = await maker.post("/api/vendor-request/submit", { values: { ...goodValues(), branchName: "A".repeat(21) }, documents: {}, verificationId: "v1" });
  assert.equal(long.r.status, 400);
  assert.match(long.json.error, /Branch name is 21 characters; the SAP table holds 20/);
  assert.ok(app.lasWeb.state.metadataReads >= 1, "read from SAP's $metadata");
  assert.equal(app.lasWeb.state.rows.length, 0);
});

test("approval creates the business partner, writes its number onto the row, then emails; a repeat does nothing", async (t) => {
  const app = await setup(t);
  const maker = await app.as("maker");
  const checker = await app.as("checker");
  const sent = await maker.post("/api/vendor-request/submit", { values: goodValues(), documents: {}, verificationId: "v1" });
  const id = sent.json.requestId;
  const approve = (who) => who.post("/api/command", { action: "customerRequestApprove", payload: { id } });

  // Not by the maker, not before it is checked: SAP is never touched.
  const own = await approve(maker);
  assert.equal(own.r.status, 400);
  assert.equal(app.sap.state.writes, 0);
  const done = await approve(checker);
  assert.equal(done.r.status, 200, JSON.stringify(done.json));
  assert.equal(done.json.sapCustomer, "300000001");
  assert.equal(done.json.message, "Successfully created — Customer Id 300000001");
  assert.equal(done.json.warning, undefined, "both emails went");
  assert.equal(app.sap.state.posts.length, 1, "one customer business partner");
  assert.equal(app.sap.state.posts[0].BusinessPartnerIDByExtSystem, id, "the request id is the partner's idempotency key");
  assert.equal(app.lasWeb.state.patches.length, 1);
  assert.equal(app.lasWeb.state.rows[0].BusinessPartner, "300000001");
  assert.equal(app.lasWeb.state.rows[0].RequestID, id, "the request id is not replaced");
  assert.equal(app.emails.length, 3);
  assert.deepEqual(app.emails.slice(1).map((m) => m.template_name), ["vendor_registration_submitted", "vendor_account_activated"]);

  assert.equal(app.lasWeb.state.rows.length, 1);

  const again = await approve(checker);
  assert.equal(again.r.status, 400);
  assert.equal(app.sap.state.posts.length, 1);
  assert.equal(app.lasWeb.state.patches.length, 1);
  assert.equal(app.emails.length, 3, "no duplicate notifications");
});

test("when SAP cannot save the partner's number, the request stays Pending, no emails, and a retry reuses the partner", async (t) => {
  const app = await setup(t, { lasWebOptions: { noUpdate: true } });
  const maker = await app.as("maker");
  const checker = await app.as("checker");
  const { json: sent } = await maker.post("/api/vendor-request/submit", { values: goodValues(), documents: {}, verificationId: "v1" });
  const approve = () => checker.post("/api/command", { action: "customerRequestApprove", payload: { id: sent.requestId } });
  const failed = await approve();
  assert.equal(failed.r.status, 501);
  assert.match(failed.json.error, /created customer 300000001 but its number could not be saved/);
  assert.equal(app.emails.length, 1, "no approval email");
  assert.equal(app.lasWeb.state.rows[0].BusinessPartner, "");
  assert.equal(app.lasWeb.state.rows.length, 1, "still the one pending row");
  // Update is enabled in SAP; approving again finds the existing partner instead of creating another.
  app.lasWeb.state.noUpdate = false;
  const retry = await approve();
  assert.equal(retry.r.status, 200);
  assert.equal(retry.json.sapCustomer, "300000001");
  assert.equal(app.sap.state.posts.length, 1, "still one business partner");
  assert.equal(app.emails.length, 3);
});

test("SAP down when the queue loads: an empty list with the reason, never records from anywhere else", async (t) => {
  const lasWeb = await startFakeLasWeb({ failReads: true });
  t.after(() => lasWeb.close());
  const dir = mkdtempSync(path.join(tmpdir(), "las-store-down-"));
  const services = path.join(dir, "sap-services.json");
  writeFileSync(
    services,
    JSON.stringify({
      auth: { "sap-ds4": { kind: "basic", systemId: "TEST", user: "test", passwordEnv: "SAP_DS4_100_NIIF_PASSWORD" } },
      services: { lasWeb: { kind: "odata", auth: "sap-ds4", client: "100", tlsVerify: false, timeoutMs: 2000, base: lasWeb.base } },
    }),
  );
  const saved = { config: process.env.SAP_SERVICES_CONFIG, password: process.env.SAP_DS4_100_NIIF_PASSWORD };
  process.env.SAP_SERVICES_CONFIG = services;
  process.env.SAP_DS4_100_NIIF_PASSWORD = "test-sap-password";
  t.after(() => {
    for (const [k, v] of [["SAP_SERVICES_CONFIG", saved.config], ["SAP_DS4_100_NIIF_PASSWORD", saved.password]])
      v === undefined ? delete process.env[k] : (process.env[k] = v);
  });
  const down = await sapState();
  assert.deepEqual(down.customerRequests, []);
  assert.match(down.customerStore.error, /could not read the customer requests/);
  lasWeb.state.failReads = false;
  assert.equal((await sapState()).customerStore.error, undefined, "a retry reads SAP again");
});

/* 2026-11-17: the maker edits a request still waiting for the checker, as a sanction's Edit. An Organization
   gives its GSTIN (mandatory since 2026-11-15; goodValues() predates that). */
const orgValues = () => ({ ...goodValues(), gstin: "27ABCDE1234F1Z5" });
test("a maker edits a pending request in place: the same SAP row, still Status 01, nobody emailed again", async (t) => {
  const app = await setup(t, { statusFields: true });
  const maker = await app.as("maker");
  const checker = await app.as("checker");
  const sent = await maker.post("/api/vendor-request/submit", { values: orgValues(), documents: {}, verificationId: "v1" });
  assert.equal(sent.r.status, 201, JSON.stringify(sent.json));
  const id = sent.json.requestId;
  const emailsBefore = app.emails.length;
  // Not the checker.
  const byChecker = await checker.post("/api/vendor-request/submit", { requestId: id, values: { ...orgValues(), branchName: "Fort" }, documents: {} });
  assert.equal(byChecker.r.status, 403);
  const edited = await maker.post("/api/vendor-request/submit", {
    requestId: id,
    values: { ...orgValues(), registeredPostalCode: "400069", branchName: "Nariman Point" },
    documents: {},
  });
  assert.equal(edited.r.status, 200, JSON.stringify(edited.json));
  assert.equal(edited.json.edited, true);
  assert.equal(edited.json.requestId, id);
  assert.equal(edited.json.message, `Successfully updated — Customer RAQ No. ${id}`);
  assert.equal(app.lasWeb.state.rows.length, 1, "no second request");
  assert.equal(app.lasWeb.state.posts.length, 1);
  assert.equal(app.lasWeb.state.rows[0].status, "01", "still with the checker");
  assert.equal(app.lasWeb.state.rows[0].PostalCode, "400069");
  assert.equal(app.lasWeb.state.rows[0].Branch, "Nariman Point");
  assert.equal(app.emails.length, emailsBefore, "an edit emails nobody");

  // The checker then decides it as usual.
  const done = await checker.post("/api/command", { action: "customerRequestApprove", payload: { id } });
  assert.equal(done.r.status, 200, JSON.stringify(done.json));
  // Approved, it can no longer be edited.
  const late = await maker.post("/api/vendor-request/submit", { requestId: id, values: orgValues(), documents: {} });
  assert.equal(late.r.status, 400);
  assert.match(late.json.error, /waiting for the checker/);
});

test("whoever edited a pending request cannot also approve, reject or return it", async (t) => {
  const app = await setup(t, { statusFields: true });
  const maker = await app.as("maker");
  const admin = await app.as("admin");
  const checker = await app.as("checker");
  const sent = await maker.post("/api/vendor-request/submit", { values: orgValues(), documents: {}, verificationId: "v1" });
  const id = sent.json.requestId;
  const edited = await admin.post("/api/vendor-request/submit", { requestId: id, values: { ...orgValues(), branchName: "Fort" }, documents: {} });
  assert.equal(edited.r.status, 200, JSON.stringify(edited.json));
  for (const [action, payload] of [
    ["customerRequestApprove", { id }],
    ["customerRequestReject", { id, reason: "Not eligible here" }],
    ["customerRequestReturn", { id, remarks: "Please fix the branch" }],
  ]) {
    const r = await admin.post("/api/command", { action, payload });
    assert.equal(r.r.status, 400, action);
    assert.match(r.json.error, /You edited this request/, action);
  }
  assert.equal(app.sap.state.writes, 0, "no customer created");
  const done = await checker.post("/api/command", { action: "customerRequestApprove", payload: { id } });
  assert.equal(done.r.status, 200, JSON.stringify(done.json));
});

test("an Individual's request goes through without a date of birth or a registration number (2026-11-17)", async (t) => {
  const app = await setup(t, { statusFields: true });
  const maker = await app.as("maker");
  const values = { ...goodValues(), vendorType: "Individual", vendorLegalName: "Asha Rao", yearEstablished: "", aadhaar: "234567890123", dateOfBirth: "", registrationNumber: "" };
  const sent = await maker.post("/api/vendor-request/submit", { values, documents: {}, verificationId: "v1" });
  assert.equal(sent.r.status, 201, JSON.stringify(sent.json));
  assert.equal(app.lasWeb.state.rows[0].CompRegno ?? "", "");
  // Given, a date of birth must match the Aadhaar record.
  const wrong = await maker.post("/api/vendor-request/submit", { values: { ...values, pan: "ABCDE1235F", dateOfBirth: "1970-01-01" }, documents: {}, verificationId: "v1" });
  assert.equal(wrong.r.status, 422);
  assert.match(wrong.json.error, /does not match the Aadhaar record/);
});
