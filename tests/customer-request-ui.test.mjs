import test from "node:test";
import assert from "node:assert/strict";
import { JSDOM, VirtualConsole } from "jsdom";
import { build } from "esbuild";
import { seed } from "../server/workspace/seed.mjs";
import { DomainError, command, snapshot } from "../server/services/index.mjs";
import { COUNTRIES, emptyRequest, validateVendorRequest } from "../server/services/vendor-request-rules.mjs";

/*
 * + Customer on Customer onboarding: the Request customer account dialog, in an in-memory
 * DOM. Checks that it opens as a dialog (the frame the workflow forms use), speaks of
 * customers only, sends the typed email to the verification endpoint, shows that endpoint's
 * answer (a failure as an error, never as success), and asks before discarding. Not a visual
 * check, and no email leaves the test: the verification endpoint is a stub.
 */
const bundle = build({
  entryPoints: ["src/main.jsx"],
  bundle: true,
  write: false,
  format: "iife",
  loader: { ".png": "dataurl", ".svg": "dataurl" },
  plugins: [{ name: "omit-styles", setup: (b) => b.onLoad({ filter: /\.css$/ }, () => ({ contents: "", loader: "js" })) }],
  define: { "process.env.NODE_ENV": '"test"' },
  logLevel: "silent",
}).then((r) => r.outputFiles[0].text);

async function openApp(sendAnswer, phoneAnswers = {}) {
  const state = seed();
  const dom = new JSDOM('<!doctype html><html><body><div id="root"></div></body></html>', {
    url: "http://localhost/#customers",
    runScripts: "outside-only",
    pretendToBeVisual: true,
    virtualConsole: process.env.DEBUG_DOM ? new VirtualConsole().sendTo(console) : new VirtualConsole(),
  });
  const sent = [];
  dom.window.fetch = async (url, init) => {
    const ok = (data) => ({ ok: true, status: 200, json: async () => data });
    if (url === "/api/me") return ok({ user: { username: "maker", role: "maker" } });
    if (url === "/api/state") return ok(snapshot(state));
    if (url === "/api/vendor-request/email-verification/send") {
      sent.push(JSON.parse(init.body));
      return sendAnswer();
    }
    // The portal's WhatsApp phone verification, relayed by LAS: `phoneAnswers[path]` or verified.
    if (url.startsWith("/api/vendor-request/phone-verification/")) {
      const path = url.replace("/api/vendor-request/phone-verification/", "").split("?")[0];
      sent.push({ endpoint: path, ...(init?.body ? JSON.parse(init.body) : {}) });
      return (phoneAnswers[path] || (() => ok({ success: true, status: "verified", verification_id: "p1", resend_available_at: new Date(Date.now() + 60000).toISOString() })))();
    }
    return ok({ records: [] });
  };
  dom.window.eval(await bundle);
  const doc = dom.window.document;
  async function until(fn, what) {
    for (let i = 0; i < 250; i++) {
      if (fn()) return;
      await new Promise((r) => setTimeout(r, 30));
    }
    throw new Error(`Not reached ${what}: ` + doc.body.textContent.slice(0, 400));
  }
  const button = (text) => [...doc.querySelectorAll("button")].find((b) => b.textContent.trim().includes(text));
  const type = (selector, value) => {
    const el = doc.querySelector(selector);
    Object.getOwnPropertyDescriptor(dom.window.HTMLInputElement.prototype, "value").set.call(el, value);
    el.dispatchEvent(new dom.window.Event("input", { bubbles: true }));
  };
  // Add New Customer sits in the queue's one toolbar row (the compact layout, 2026-10-28).
  const add = () => [...doc.querySelectorAll(".cq-toolbar-end .cq-button")].find((b) => /Add New Customer/.test(b.textContent));
  await until(add, "the + Customer button");
  add().click();
  await until(() => doc.querySelector("[role=dialog]"), "dialog");
  return { dom, doc, sent, until, button, type, dialog: () => [...doc.querySelectorAll("[role=dialog]")].at(-1) };
}

test("+ Customer opens Request customer account as a dialog that speaks only of customers", async (t) => {
  const app = await openApp(() => ({ ok: true, status: 200, json: async () => ({}) }));
  t.after(() => app.dom.window.close());
  const dialog = app.dialog();
  assert.equal(dialog.getAttribute("aria-label"), "Request customer account");
  assert.ok(dialog.closest(".overlay"), "inside the shared dialog overlay");
  assert.ok(dialog.querySelector(".modal-head .icon-button"), "a close button in the header");
  assert.doesNotMatch(dialog.textContent, /vendor|supplier/i);
  // The approval queue stays behind the dialog, and the dialog closes only after confirming.
  assert.ok(app.doc.querySelector(".cq-toolbar-end"), "the queue stays behind the dialog");
  assert.ok(![...app.doc.querySelectorAll(".tabs button")].some((b) => /Customer directory/.test(b.textContent)), "no Customer directory tab");
  dialog.querySelector(".modal-head .icon-button").click();
  await app.until(() => app.dialog()?.getAttribute("aria-label") === "Discard this request?", "discard question");
  app.button("Keep editing").click();
  await app.until(() => app.dialog().getAttribute("aria-label") === "Request customer account", "back to the form");
  app.button("Cancel").click();
  await app.until(() => app.dialog()?.getAttribute("aria-label") === "Discard this request?", "discard question");
  app.button("Discard request").click();
  await app.until(() => !app.dialog(), "dialog closed");
});

test("Verify sends the typed email to the verification endpoint and shows its answer", async (t) => {
  const app = await openApp(() => ({
    ok: true,
    status: 200,
    json: async () => ({ success: true, verification_id: "abc123", resend_available_at: new Date(Date.now() + 60000).toISOString() }),
  }));
  t.after(() => app.dom.window.close());
  app.type("#vendorEmail", "Customer.Test@Example.com");
  const verify = () => app.doc.querySelector('[aria-label="Send a verification code to this email address"]');
  await app.until(() => !verify().disabled, "Verify enabled");
  verify().click();
  await app.until(() => /We sent a 6-digit code/.test(app.dialog().textContent), "code panel");
  assert.equal(app.sent.length, 1);
  assert.equal(app.sent[0].email.toLowerCase(), "customer.test@example.com");
  assert.match(app.dialog().textContent, /customer\.test@example\.com/i);
  assert.ok(app.doc.querySelector('input[aria-label="6-digit verification code"]'));
});

test("WhatsApp: the phone's Verify sends the whole number to LAS, the code is confirmed, and a wrong code says how many attempts are left", async (t) => {
  const app = await openApp(() => ({ ok: true, status: 200, json: async () => ({}) }), {
    "verify-otp": (() => {
      let tries = 0;
      return () =>
        ++tries === 1
          ? { ok: false, status: 400, json: async () => ({ success: false, error: "That code is not correct.", status: "pending", attempts_remaining: 4 }) }
          : { ok: true, status: 200, json: async () => ({ success: true, status: "verified" }) };
    })(),
  });
  t.after(() => app.dom.window.close());
  const verify = () => app.doc.querySelector('[aria-label="Send a verification code to this number on WhatsApp"]');
  assert.ok(verify().disabled, "no number yet: nothing to verify");
  app.type("#vendorPhone", "9876543210");
  await app.until(() => !verify().disabled, "WhatsApp Verify enabled");
  verify().click();
  const code = () => app.doc.querySelector('input[aria-label="6-digit WhatsApp code"]');
  await app.until(code, "WhatsApp code panel");
  assert.match(app.dialog().textContent, /We sent a 6-digit code on WhatsApp to \+91 9876543210/);
  assert.equal(app.sent.find((x) => x.endpoint === "send").phone, "+919876543210", "E.164, with its country code");
  app.type('input[aria-label="6-digit WhatsApp code"]', "111111");
  await app.until(() => !app.button("Confirm code").disabled, "confirm enabled");
  app.button("Confirm code").click();
  await app.until(() => /That code is not correct\. 4 attempts left\./.test(app.dialog().textContent), "wrong code");
  app.type('input[aria-label="6-digit WhatsApp code"]', "222222");
  app.button("Confirm code").click();
  await app.until(() => !code(), "verified");
  assert.match(app.doc.querySelector('[data-field="vendorPhone"]').getAttribute("data-tip") || app.dialog().textContent, /verified on WhatsApp|Verified/);
  assert.ok(app.doc.getElementById("vendorPhone").readOnly, "a verified number is locked until Change");
});

test("a failed verification email is shown as an error, never as sent", async (t) => {
  const app = await openApp(() => ({
    ok: false,
    status: 503,
    json: async () => ({ error: "Email verification is unavailable right now. Please try again shortly." }),
  }));
  t.after(() => app.dom.window.close());
  app.type("#vendorEmail", "someone@example.com");
  const verify = () => app.doc.querySelector('[aria-label="Send a verification code to this email address"]');
  await app.until(() => !verify().disabled, "Verify enabled");
  verify().click();
  await app.until(() => /unavailable right now/.test(app.dialog().textContent), "error shown");
  assert.doesNotMatch(app.dialog().textContent, /We sent a 6-digit code/);
});

test("Country is its own required, listed field; the form has no district", () => {
  const values = { ...emptyRequest(), registeredCountry: "" };
  assert.equal(validateVendorRequest(values).registeredCountry, "Country is required");
  assert.equal(validateVendorRequest({ ...values, registeredCountry: "Atlantis" }).registeredCountry, "Select a country from the list");
  assert.equal(validateVendorRequest({ ...values, registeredCountry: "India" }).registeredCountry, undefined);
  assert.equal(emptyRequest().registeredCountry, "India");
  assert.ok(COUNTRIES.includes("United Arab Emirates") && COUNTRIES.includes("India"));
  assert.ok(!("registeredDistrict" in emptyRequest()) && "registeredCountry" in emptyRequest());
  assert.equal(validateVendorRequest({ ...emptyRequest() }).registeredDistrict, undefined);
});

/* A request that passes every rule of the form. */
const goodValues = () => ({
  ...emptyRequest(),
  vendorLegalName: "Acme Industries Private Limited",
  vendorPhone: "9876543210",
  vendorEmail: "Ops@Acme.example",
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
const maker = { username: "maker", role: "maker" };
const checker = { username: "checker", role: "checker" };

test("Send request saves a Pending request; only a different checker can approve it", () => {
  const s = seed();
  const customers = s.customers.length;
  const { id } = command(s, maker, "customerRequestSubmit", { values: goodValues(), documents: { D01: [{ name: "pan.pdf", size: 1000 }] } });
  const r = s.customerRequests.find((x) => x.id === id);
  assert.equal(r.status, "Pending");
  assert.equal(r.createdBy, "maker");
  assert.equal(r.email, "ops@acme.example");
  assert.equal(r.phone, "+919876543210");
  assert.equal(s.customers.length, customers, "a request is not yet a customer");
  assert.equal(snapshot(s).customerRequests.length, 1);
  // The same customer (PAN) again, by a double click or a second try, is refused: one request each.
  assert.throws(() => command(s, maker, "customerRequestSubmit", { values: goodValues() }), /already pending approval \(CR-/);
  assert.equal(s.customerRequests.length, 1);
  // A different PAN is a different customer.
  command(s, maker, "customerRequestSubmit", { values: { ...goodValues(), pan: "ZYXWV9876Q" } });
  assert.equal(s.customerRequests.length, 2);
  // The checker cannot send; the maker cannot approve; an invalid request is refused.
  assert.throws(() => command(s, checker, "customerRequestSubmit", { values: { ...goodValues(), pan: "QWERT1234Y" } }), DomainError);
  assert.throws(() => command(s, maker, "customerRequestApprove", { id }), /role cannot/);
  assert.throws(() => command(s, maker, "customerRequestSubmit", { values: { ...goodValues(), pan: "bad" } }), /PAN/);
  // The same person cannot approve their own request (admin may do both roles).
  assert.throws(() => command(s, { username: "maker", role: "admin" }, "customerRequestApprove", { id }), /different users/);
  command(s, checker, "customerRequestApprove", { id });
  assert.equal(r.status, "Approved");
  assert.equal(r.approvedBy, "checker");
  assert.ok(r.approvedAt);
  assert.throws(() => command(s, checker, "customerRequestApprove", { id }), /pending/);
});

test("the checker sees the Pending request in the Approval queue and approves it", async (t) => {
  const state = seed();
  const { id } = command(state, maker, "customerRequestSubmit", { values: goodValues(), documents: {} });
  const dom = new JSDOM('<!doctype html><html><body><div id="root"></div></body></html>', {
    url: "http://localhost/#customers",
    runScripts: "outside-only",
    pretendToBeVisual: true,
    virtualConsole: process.env.DEBUG_DOM ? new VirtualConsole().sendTo(console) : new VirtualConsole(),
  });
  t.after(() => dom.window.close());
  const sent = [];
  dom.window.fetch = async (url, init) => {
    const ok = (data) => ({ ok: true, status: 200, json: async () => data });
    if (url === "/api/me") return ok({ user: checker });
    // A copy, as JSON over HTTP is: the screen sees a new object after each reload.
    if (url === "/api/state") return ok(structuredClone(snapshot(state)));
    if (url === "/api/command") {
      const b = JSON.parse(init.body);
      sent.push(b);
      return ok({ ok: true, ...command(state, checker, b.action, b.payload) });
    }
    return ok({ records: [] });
  };
  dom.window.eval(await bundle);
  const doc = dom.window.document;
  const until = async (fn, what) => {
    for (let i = 0; i < 250; i++) {
      if (fn()) return;
      await new Promise((r) => setTimeout(r, 30));
    }
    throw new Error(`Not reached ${what}: ` + doc.body.textContent.slice(0, 400));
  };
  const button = (text) => [...doc.querySelectorAll("button")].find((b) => b.textContent.trim().includes(text));
  // A checker lands on the Customer Onboarding Approvals queue, on its Needs Review tab.
  await until(() => doc.querySelector(".cq-table tbody tr .cq-identity"), "the pending row");
  assert.ok(![...doc.querySelectorAll(".cq-toolbar-end .cq-button")].some((b) => /Add New Customer/.test(b.textContent)), "the checker has no + Customer");
  // The checker's one heading: no eyebrow, no description, nothing repeating the title.
  assert.deepEqual([...doc.querySelectorAll("h1, h2")].map((h) => h.textContent), ["Customer Onboarding Approval"]);
  assert.equal(doc.querySelector(".page-heading .eyebrow"), null);
  assert.equal(doc.querySelector(".page-heading p"), null);
  assert.doesNotMatch(doc.body.textContent, /Lending & collateral management|Customer & Lending Management/);
  assert.match(doc.querySelector(".cq-status-tabs .active").textContent, /^Pending/);
  const row = doc.querySelector(".cq-table tbody tr");
  assert.match(row.textContent, /Acme Industries Private Limited/);
  assert.match(row.textContent, /Pending/);
  row.querySelector(".cq-identity").click();
  // The shared dialog: every section one under another, no tabs (2026-10-29).
  await until(() => doc.querySelector(".record-body"), "the customer popup");
  const dialog = doc.querySelector(".record-body").closest("[role=dialog]");
  assert.match(dialog.textContent, /Customer Record/);
  await until(() => /•••• •••• 9012/.test(dialog.textContent), "masked account number");
  assert.doesNotMatch(dialog.textContent, /123456789012/);
  [...dialog.querySelectorAll(".record-foot button")].find((b) => b.textContent.trim() === "Approve").click();
  await until(() => state.customerRequests[0].status === "Approved", "approval saved");
  assert.deepEqual(sent, [{ action: "customerRequestApprove", payload: { id } }]);
  // Approved leaves the Pending view.
  // The status tabs carry the counts.
  const tabs = () => doc.querySelector(".cq-status-tabs").textContent;
  await until(() => !doc.querySelector(".record-body") && /Approved \(1\)/.test(tabs()), "queue refreshed");
  assert.match(tabs(), /All \(1\)/);
  assert.match(tabs(), /Pending \(0\)/);
  assert.ok(!doc.querySelector(".cq-table tbody .cq-identity"), "no pending rows left");
  // Approved stays under its own tab.
  button("Approved").click();
  await until(() => doc.querySelector(".cq-table tbody .cq-identity"), "the approved row");
  assert.match(doc.querySelector(".cq-table tbody tr").textContent, /Approved/);
});
