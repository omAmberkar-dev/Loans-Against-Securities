import test from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { createServer } from "node:http";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { startFakeSap } from "./helpers/fake-sap.mjs";
import { startFakeLasWeb } from "./helpers/fake-lasweb.mjs";
import { emptyRequest } from "../server/services/vendor-request-rules.mjs";

/*
 * The email the maker's Send request triggers (server/integrations/notifications.mjs), against
 * a stand-in for the shared-services API: the real LAS server runs as a child process with
 * SHARED_SERVICES_URL pointed at it, so no email is ever sent, and SAP (the business partner
 * service and LasWebTP, where the requests live) is a stand-in too. Checks the template, recipient,
 * subject and params, that one submit sends one email, that a failed email never fails the
 * saved request, and that the customer's details are never logged.
 */
const goodValues = () => ({
  ...emptyRequest(),
  vendorLegalName: "Acme Industries Private Limited",
  vendorPhone: "9876543210",
  vendorEmail: "customer@acme.example",
  vendorType: "Organization",
  yearEstablished: "2014",
  registrationNumber: "U12345MH2014PTC123456",
  cin: "U12345MH2014PTC123456",
  pan: "ABCDE1234F",
  registeredAddress1: "Plot 12, MIDC, Andheri East",
  registeredCity: "Mumbai",
  registeredState: "Maharashtra",
  registeredPostalCode: "400093",
  accountHolderName: "Acme Industries Private Limited",
  bankName: "HDFC Bank",
  branchName: "Andheri East",
  accountNumber: "123456789012",
  ifsc: "HDFC0001234",
  accurateDeclaration: true,
  termsDeclaration: true,
});

async function setup(t, { emailAnswer, sapOptions = {} }) {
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
        return emailAnswer(json);
      }
      if (req.url.startsWith("/api/email-verification/")) return json(200, { status: "verified", email: "customer@acme.example" });
      // The Customer Onboarding portal's WhatsApp phone verification (PORTAL_API_URL points here too).
      if (req.url === "/vendors/phone-verification/send") return json(200, { success: true, verification_id: `p-${JSON.parse(body).phone}`, resend_available_at: new Date().toISOString() });
      if (req.url.startsWith("/vendors/phone-verification/")) return json(200, { success: true, status: "verified" });
      json(404, {});
    });
  });
  await new Promise((r) => shared.listen(0, "127.0.0.1", r));
  const sap = await startFakeSap(sapOptions);
  const lasWeb = await startFakeLasWeb();
  const dir = mkdtempSync(path.join(tmpdir(), "las-email-"));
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
        status: { Pending: "01", Approved: "02", Rejected: "03", Reversed: "04" },
      },
    }),
  );
  const port = 3800 + Math.floor(Math.random() * 150);
  const log = [];
  const server = spawn(process.execPath, ["server/index.mjs"], {
    env: {
      ...process.env,
      PORT: String(port),
      SAP_CONNECTION_MODE: "direct",
      LAS_USERS: "demo",
      LAS_DATA_DIR: path.join(dir, "data"),
      SAP_MODE: "live",
      SAP_DS4_100_NIIF_PASSWORD: "test-sap-password",
      SAP_SERVICES_CONFIG: services,
      SAP_CUSTOMER_FIELDS_CONFIG: fields,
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
  async function post(url, body, cookie) {
    // A submit carries a WhatsApp verification of its phone, asked for through LAS as the screen does.
    if (url === "/api/vendor-request/submit" && body?.values && body.phoneVerificationId === undefined) {
      const sent = await post("/api/vendor-request/phone-verification/send", { phone: `${body.values.vendorPhoneCode || "+91"}${body.values.vendorPhone}` }, cookie);
      body = { ...body, phoneVerificationId: sent.json.verification_id };
    }
    const r = await fetch(base + url, { method: "POST", headers: { "Content-Type": "application/json", ...(cookie && { Cookie: cookie }) }, body: JSON.stringify(body) });
    return { r, json: await r.json() };
  }
  async function as(role) {
    const login = await post("/api/login", { username: role, password: "LasDemo!2026" });
    const cookie = login.r.headers.get("set-cookie").split(";")[0];
    return (u, b) => post(u, b, cookie);
  }
  const maker = await as("maker");
  return { emails, log, post: maker, as, sap, lasWeb };
}

test("Send request emails only the checker; the customer is not emailed until approval", async (t) => {
  const app = await setup(t, { emailAnswer: (json) => json(200, { success: true }) });
  const { r, json } = await app.post("/api/vendor-request/submit", { values: goodValues(), documents: {}, verificationId: "v1" });
  assert.equal(r.status, 201);
  assert.equal(json.status, "Pending");
  assert.equal(json.notificationError, undefined);
  assert.equal(app.emails.length, 1, "one submit, one email");
  const [mail] = app.emails;
  assert.equal(mail.to, "om.a@fourthsignal.com", "the Checker address");
  assert.equal(mail.template_name, "vendor_registration_maker_approved");
  assert.equal(mail.subject, "Customer onboarding request awaiting your approval: Acme Industries Private Limited");
  assert.deepEqual(Object.keys(mail.params).sort(), ["approved_at", "approved_by", "request_id", "review_url", "vendor_name"]);
  assert.equal(mail.params.approved_by, "maker");
  assert.equal(mail.params.request_id, json.requestId);
  assert.ok(!("cc" in mail));
  // A rejected submit sends nothing.
  await app.post("/api/vendor-request/submit", { values: { ...goodValues(), pan: "bad" }, documents: {}, verificationId: "v1" });
  assert.equal(app.emails.length, 1);
});

test("the checker's Approve emails the customer and the maker, once", async (t) => {
  const app = await setup(t, { emailAnswer: (json) => json(200, { success: true }) });
  const { json: sent } = await app.post("/api/vendor-request/submit", { values: goodValues(), documents: {}, verificationId: "v1" });
  const checker = await app.as("checker");
  const maker = app.post;
  // Pending, and the maker may not approve: no approval email.
  const refused = await maker("/api/command", { action: "customerRequestApprove", payload: { id: sent.requestId } });
  assert.equal(refused.r.status, 400);
  assert.equal(app.emails.length, 1, "only the checker's submit email so far");
  const approved = await checker("/api/command", { action: "customerRequestApprove", payload: { id: sent.requestId } });
  assert.equal(approved.r.status, 200);
  // The notice is the outcome and the number; the emails are checked below, not said in it.
  assert.equal(approved.json.warning, undefined);
  assert.equal(app.emails.length, 3);
  const [customer, makerMail] = app.emails.slice(1);
  assert.equal(customer.to, "customer@acme.example", "the customer's own registered email");
  assert.equal(customer.template_name, "vendor_registration_submitted");
  assert.equal(customer.subject, "Your customer onboarding request has been approved: Acme Industries Private Limited");
  assert.deepEqual(Object.keys(customer.params).sort(), ["request_id", "review_url", "submitted_at", "submitted_by", "vendor_name"]);
  assert.equal(customer.params.submitted_by, "maker");
  assert.equal(makerMail.to, "neekhat.a@fourthsignal.com", "the Maker address");
  assert.equal(makerMail.template_name, "vendor_account_activated");
  assert.equal(makerMail.subject, "Customer onboarding request approved: Acme Industries Private Limited");
  assert.deepEqual(Object.keys(makerMail.params).sort(), ["activated_at", "activated_by", "vendor_id", "vendor_name", "vendor_url"]);
  assert.equal(makerMail.params.activated_by, "checker");
  // Approving again is refused and sends nothing.
  const again = await checker("/api/command", { action: "customerRequestApprove", payload: { id: sent.requestId } });
  assert.equal(again.r.status, 400);
  assert.equal(app.emails.length, 3, "no duplicate notifications");
});

test("a failed email is reported beside the saved request, never as a failed request, and nothing private is logged", async (t) => {
  const app = await setup(t, { emailAnswer: (json) => json(500, { detail: "mail backend down" }) });
  const { r, json } = await app.post("/api/vendor-request/submit", { values: goodValues(), documents: {}, verificationId: "v1" });
  assert.equal(r.status, 201);
  assert.equal(json.status, "Pending");
  assert.match(json.notificationError, /rejected the 'vendor_registration_maker_approved' email \(500\)/);
  const checker = await app.as("checker");
  const approved = await checker("/api/command", { action: "customerRequestApprove", payload: { id: json.requestId } });
  // The approval stands; both emails were tried and their failures are said, not hidden.
  assert.equal(approved.r.status, 200);
  assert.equal(approved.json.message, "Successfully created — Customer Id 300000001");
  assert.match(approved.json.warning, /Customer 300000001 is created, but an email notification failed/);
  assert.match(approved.json.warning, /vendor_registration_submitted/);
  assert.match(approved.json.warning, /vendor_account_activated/);
  assert.equal(app.emails.length, 3);
  const logged = app.log.join("");
  assert.match(logged, /CUSTOMER_REQUEST_EMAIL_FAILED/);
  assert.doesNotMatch(logged, /Acme|customer@acme|ABCDE1234F|123456789012/);
});

test("live SAP: no approval email while SAP refuses; after SAP creates the partner, approval and both emails follow", async (t) => {
  const app = await setup(t, { emailAnswer: (json) => json(200, { success: true }), sapOptions: { failWith: "Region is required" } });
  const fake = app.sap;
  const { json: sent } = await app.post("/api/vendor-request/submit", { values: goodValues(), documents: {}, verificationId: "v1" });
  const checker = await app.as("checker");
  const approve = () => checker("/api/command", { action: "customerRequestApprove", payload: { id: sent.requestId } });
  // SAP refuses: the approval is refused, nothing is saved, and no approval email goes out.
  const refused = await approve();
  assert.equal(refused.r.status, 400);
  assert.match(refused.json.error, /Region is required/);
  assert.equal(app.emails.length, 1, "only the submit email");
  // SAP now accepts: the partner is created once, the request approved, and both emails sent.
  fake.state.failWith = null;
  const ok = await approve();
  assert.equal(ok.r.status, 200);
  assert.equal(ok.json.message, "Successfully created — Customer Id 300000001");
  assert.equal(ok.json.sapCustomer, "300000001");
  assert.equal(fake.state.posts.length, 1);
  assert.equal(app.emails.length, 3);
  // A repeated click creates nothing and sends nothing.
  const again = await approve();
  assert.equal(again.r.status, 400);
  assert.equal(fake.state.posts.length, 1);
  assert.equal(app.emails.length, 3);
});

test("Return emails nobody; resubmission updates the same request and emails the checker; Reject emails the customer the reason", async (t) => {
  const app = await setup(t, { emailAnswer: (json) => json(200, { success: true }) });
  const { json: sent } = await app.post("/api/vendor-request/submit", { values: goodValues(), documents: {}, verificationId: "v1" });
  const checker = await app.as("checker");
  const act = (who, action, payload) => who("/api/command", { action, payload });
  assert.equal(app.emails.length, 1);

  // Return for Correction: no email (the maker is told in LAS, the customer is not a workflow user).
  const back = await act(checker, "customerRequestReturn", { id: sent.requestId, remarks: "Please check the bank details.", items: ["Bank details"] });
  assert.equal(back.r.status, 200);
  assert.match(back.json.message, /returned to maker for correction/);
  assert.equal(app.emails.length, 1);

  // The maker corrects it: same endpoint, naming the request. The email is unchanged, so it needs no
  // new verification; a changed one does.
  const changed = await app.post("/api/vendor-request/submit", { requestId: sent.requestId, values: { ...goodValues(), vendorEmail: "other@acme.example" }, documents: {} });
  assert.equal(changed.r.status, 403);
  assert.match(changed.json.error, /Verify the new email address/);
  const again = await app.post("/api/vendor-request/submit", { requestId: sent.requestId, values: { ...goodValues(), accountNumber: "999999999999" }, documents: {} });
  assert.equal(again.r.status, 200, "an update of the same SAP row");
  assert.equal(again.json.requestId, sent.requestId, "the same request, not a new one");
  assert.equal(again.json.resubmitted, true);
  assert.equal(app.emails.length, 2, "the checker is emailed again");
  assert.equal(app.emails[1].to, "om.a@fourthsignal.com");
  assert.equal(app.emails[1].template_name, "vendor_registration_maker_approved");
  // A second resubmission of the now-pending request is refused.
  const twice = await app.post("/api/vendor-request/submit", { requestId: sent.requestId, values: goodValues(), documents: {} });
  assert.equal(twice.r.status, 400);
  assert.equal(app.emails.length, 2);

  // Reject: final, with the reason, and the customer is emailed it.
  const refused = await act(app.post, "customerRequestReject", { id: sent.requestId, reason: "Not allowed for a maker." });
  assert.equal(refused.r.status, 400);
  assert.equal(app.emails.length, 2, "a refused rejection emails nobody");
  const rejected = await act(checker, "customerRequestReject", { id: sent.requestId, reason: "The registration documents are missing." });
  assert.equal(rejected.r.status, 200);
  assert.match(rejected.json.message, /rejected.*customer has been emailed/);
  assert.equal(app.emails.length, 3);
  const mail = app.emails[2];
  assert.equal(mail.to, "customer@acme.example", "the customer's own registered email");
  assert.equal(mail.template_name, "vendor_registration_rejected");
  assert.equal(mail.subject, "Update on your customer onboarding request: Acme Industries Private Limited");
  assert.deepEqual(Object.keys(mail.params).sort(), ["next_steps", "rejection_reason", "support_email", "vendor_name"]);
  assert.equal(mail.params.rejection_reason, "The registration documents are missing.");
  assert.equal(mail.params.support_email, "om.a@fourthsignal.com");
  assert.match(mail.params.next_steps, /customer onboarding request/);
  // No subject LAS writes uses vendor wording.
  for (const m of app.emails) assert.doesNotMatch(m.subject, /vendor|supplier|registration/i);
  // A repeated Reject click is refused and sends nothing more.
  const repeat = await act(checker, "customerRequestReject", { id: sent.requestId, reason: "The registration documents are missing." });
  assert.equal(repeat.r.status, 400);
  assert.equal(app.emails.length, 3);
});
