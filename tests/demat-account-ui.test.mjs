import test from "node:test";
import assert from "node:assert/strict";
import { JSDOM, VirtualConsole } from "jsdom";
import { build } from "esbuild";
import { fileURLToPath } from "node:url";
import { verificationRequest, verificationResult } from "../server/services/identity-verification.mjs";
import { emptyRequest, validateVendorRequest } from "../server/services/vendor-request-rules.mjs";
import { assertValidRequest } from "../server/services/vendor-request.mjs";

/*
 * The Request customer account form's Demat Account Details (human, 2026-10-16): a section of
 * its own on step 1, just after the customer information: Demat ID, DP ID, BO ID and a Depository pick
 * list (CDSL, NSDL). All optional; one filled in needs its depository, whose DP ID and BO ID
 * formats then apply. Kept between steps, shown on the review and in the checker's record, sent
 * with the request, and loaded back when a request is opened for correction. The screen is
 * rendered on its own, as in identity-verification-ui.test.mjs.
 */
const SRC = fileURLToPath(new URL("../src", import.meta.url));
const bundle = build({
  stdin: {
    contents: `
      import React from "react";
      import { createRoot } from "react-dom/client";
      import { WorkspaceContext } from "./context/WorkspaceContext.jsx";
      import { VendorRequestScreen } from "./pages/customers/VendorRequestScreen.jsx";
      import { CustomerRequestDialog } from "./pages/customers/CustomerRequestDialog.jsx";
      const { dialog, request } = window.TEST_PROPS || {};
      createRoot(document.getElementById("root")).render(
        dialog ? (
          <CustomerRequestDialog request={dialog} onClose={() => {}} />
        ) : (
          <WorkspaceContext.Provider value={{ reload() {} }}>
            <VendorRequestScreen onClose={() => {}} request={request} />
          </WorkspaceContext.Provider>
        )
      );`,
    resolveDir: SRC,
    loader: "jsx",
  },
  bundle: true,
  write: false,
  format: "iife",
  loader: { ".png": "dataurl", ".svg": "dataurl" },
  plugins: [{ name: "omit-styles", setup: (b) => b.onLoad({ filter: /\.css$/ }, () => ({ contents: "", loader: "js" })) }],
  define: { "process.env.NODE_ENV": '"test"' },
  logLevel: "silent",
}).then((r) => r.outputFiles[0].text);

/* A request that passes every rule, without demat details. */
const VALID = {
  ...emptyRequest(),
  vendorLegalName: "Acme Industries",
  vendorPhone: "9876543210",
  vendorEmail: "maker@example.com",
  vendorType: "Organization",
  yearEstablished: "2014",
  registrationNumber: "REG123",
  cin: "U12345MH2014PTC123456",
  pan: "AQAPP7250M",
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
};
const demat = (values) => {
  const errors = validateVendorRequest({ ...VALID, ...values });
  return Object.fromEntries(["dematId", "dpId", "boId", "depository"].filter((k) => errors[k]).map((k) => [k, errors[k]]));
};

test("Demat Account Details are optional; one filled in needs its depository; the three IDs are alphanumeric at SAP's lengths", () => {
  assert.deepEqual(demat({}), {}, "all four may be left out");
  assert.deepEqual(demat({ dpId: "IN300214" }), { depository: "Select the depository (CDSL or NSDL)" });
  assert.deepEqual(demat({ boId: "1208160012345678" }).depository, "Select the depository (CDSL or NSDL)");
  // Letters and digits, either depository's shape. Typed in small letters or with spaces is fine.
  assert.deepEqual(demat({ depository: "NSDL", dpId: "in300214", boId: "IN300214 12345678", dematId: "12345678" }), {});
  assert.deepEqual(demat({ depository: "CDSL", dpId: "12081600", boId: "1208160012345678", dematId: "AB12CD34EF" }), {});
  assert.deepEqual(demat({ depository: "NSDL", dpId: "12081600", boId: "1208160012345678" }), {}, "no depository-specific format");
  assert.deepEqual(demat({ depository: "CDSL", dpId: "IN30021", boId: "120816001234567" }), {
    dpId: "Enter a valid DP ID: 8 letters or digits, e.g. IN300214 or 12081600",
    boId: "Enter a valid BO ID: 16 letters or digits",
  });
  assert.deepEqual(demat({ depository: "CDSL", dpId: "IN-30021", boId: "IN3002141234567/" }), {
    dpId: "Enter a valid DP ID: 8 letters or digits, e.g. IN300214 or 12081600",
    boId: "Enter a valid BO ID: 16 letters or digits",
  });
  assert.deepEqual(demat({ depository: "CDSL", dematId: "12-34" }), { dematId: "Enter a valid Demat ID: 8–16 letters or digits" });
  assert.deepEqual(demat({ depository: "BSE" }), { depository: "Select CDSL or NSDL" });
  // The server checks the same rules on Send request.
  assert.throws(() => assertValidRequest({ values: { ...VALID, dpId: "IN300214" } }), /Select the depository \(CDSL or NSDL\)/);
  assert.throws(() => assertValidRequest({ values: { ...VALID, depository: "CDSL", boId: "IN3002141234" } }), /BO ID: 16 letters or digits/);
  assert.doesNotThrow(() => assertValidRequest({ values: { ...VALID, depository: "CDSL", dpId: "12081600", boId: "1208160012345678" } }));
  assert.doesNotThrow(() => assertValidRequest({ values: VALID }));
});

async function open(props = {}) {
  const dom = new JSDOM('<!doctype html><html><body><div id="root"></div></body></html>', {
    url: "http://localhost/",
    runScripts: "outside-only",
    pretendToBeVisual: true,
    virtualConsole: new VirtualConsole(),
  });
  const submits = [];
  const demats = [];
  const uploads = [];
  dom.window.fetch = async (url, init) => {
    const ok = (data, status = 200) => ({ ok: status < 400, status, headers: new dom.window.Headers(), json: async () => data });
    const body = init?.body ? JSON.parse(init.body) : {};
    // The portal's WhatsApp phone verification, relayed by LAS.
    if (url.endsWith("/phone-verification/send")) return ok({ verification_id: "p1", resend_available_at: new Date().toISOString() });
    if (url.endsWith("/phone-verification/verify-otp")) return ok({ status: "verified" });
    if (url.includes("/phone-verification/status")) return ok({ status: "verified" });
    if (url.endsWith("/email-verification/send")) return ok({ verification_id: "v1", resend_available_at: new Date().toISOString() });
    if (url.endsWith("/email-verification/verify-otp")) return ok({ status: "verified" });
    if (url.includes("/email-verification/status")) return ok({ status: "verified", email: "maker@example.com" });
    if (url === "/api/verification") {
      // Every PAN is on record, with the address step's details (the name is typed, so nothing is masked).
      const { type, number } = verificationRequest(body.type, body.value);
      if (type === "DEMAT") {
        demats.push(number);
        const answer = dom.window.TEST_DEMAT || { status: 200, body: { service: "demat", found: false, record_count: 0, records: [], truncated: false } };
        try {
          return ok(verificationResult(type, number, answer));
        } catch (e) {
          return ok({ error: e.message }, e.status || 502);
        }
      }
      const data = { pan_number: number, entity_type: "Individual", address: VALID.registeredAddress1, city: "Mumbai", state: "Maharashtra", pincode: "400093" };
      return ok(verificationResult(type, number, { status: 200, body: { verified: true, data } }));
    }
    if (url.endsWith("/vendor-request/submit")) {
      submits.push(body);
      return ok({ requestId: "CR00000001", vendorName: body.values.vendorLegalName, submittedAt: new Date().toISOString(), status: "Pending" }, 201);
    }
    if (url.includes("/pincode")) return ok({ found: false });
    // SAP's customer document types (one is enough here) and the upload after Send request.
    if (url === "/api/customer-documents/types") return ok({ category: "C67", types: [{ code: "D01", label: "PAN card", hint: "", required: true, max: 1 }] });
    if (url === "/api/customer-documents/upload") {
      uploads.push(body);
      return ok({ ok: true, record: { requestId: body.requestId, docNumber: "10000004100", docVersion: "00", docType: body.docType, fileName: body.fileName, size: body.size } }, 201);
    }
    return ok({});
  };
  dom.window.TEST_PROPS = props;
  dom.window.TEST_DEMAT = props.demat;
  dom.window.eval(await bundle);
  const doc = dom.window.document;
  const pause = () => new Promise((r) => setTimeout(r, 20));
  async function until(fn, what = "") {
    for (let i = 0; i < 250; i++) {
      if (fn()) return;
      await pause();
    }
    throw new Error(`Not reached ${what}: ` + doc.body.textContent.slice(0, 500));
  }
  const field = (name) => doc.getElementById(name);
  const type = (name, value) => {
    const el = field(name);
    Object.getOwnPropertyDescriptor(dom.window.HTMLInputElement.prototype, "value").set.call(el, value);
    el.dispatchEvent(new dom.window.Event("input", { bubbles: true }));
  };
  const button = (text) => [...doc.querySelectorAll("button")].find((b) => (b.getAttribute("aria-label") || b.textContent.trim()) === text);
  const error = (name) => doc.querySelector(`[data-field="${name}"] small[role=alert]`)?.textContent || "";
  const label = (name) => doc.querySelector(`[data-field="${name}"] > span`)?.textContent || "";
  const options = async (name) => {
    doc.querySelector(`[data-field="${name}"] .combo-trigger`).click();
    await until(() => doc.querySelector(".combo-panel"), `${name} list`);
    const shown = [...doc.querySelectorAll(".combo-panel [role=option]")].map((o) => o.textContent);
    doc.querySelector(`[data-field="${name}"] .combo-trigger`).click();
    await until(() => !doc.querySelector(".combo-panel"), `${name} list closed`);
    return shown;
  };
  const pick = async (name, text) => {
    doc.querySelector(`[data-field="${name}"] .combo-trigger`).click();
    await until(() => doc.querySelector(".combo-panel"), `${name} list`);
    [...doc.querySelectorAll(".combo-panel [role=option]")].find((o) => o.textContent === text).click();
    await until(() => !doc.querySelector(".combo-panel"), `${name} picked`);
  };
  const panel = (title) => [...doc.querySelectorAll(".vr-section, .detail-section")].find((s) => s.querySelector("h2, h3, h4")?.textContent.trim() === title);
  return { dom, doc, submits, demats, uploads, until, pause, field, type, button, error, label, options, pick, panel };
}

/* Email verified, phone in: the customer information and the demat details open. */
async function contactDone(a) {
  await a.until(() => a.field("vendorEmail"), "screen");
  a.type("vendorEmail", "maker@example.com");
  await a.until(() => a.button("Send a verification code to this email address") && !a.button("Send a verification code to this email address").disabled, "send enabled");
  a.button("Send a verification code to this email address").click();
  await a.until(() => a.doc.querySelector('input[aria-label="6-digit verification code"]'), "code box");
  const code = a.doc.querySelector('input[aria-label="6-digit verification code"]');
  Object.getOwnPropertyDescriptor(a.dom.window.HTMLInputElement.prototype, "value").set.call(code, "123456");
  code.dispatchEvent(new a.dom.window.Event("input", { bubbles: true }));
  await a.until(() => a.button("Confirm code") && !a.button("Confirm code").disabled, "confirm enabled");
  a.button("Confirm code").click();
  await a.until(() => !a.doc.querySelector('input[aria-label="6-digit verification code"]'), "email verified");
  a.type("vendorPhone", "9876543210");
  // The phone number is verified on WhatsApp (human, 2026-11-04).
  const whatsapp = "Send a verification code to this number on WhatsApp";
  await a.until(() => a.button(whatsapp) && !a.button(whatsapp).disabled, "WhatsApp verify enabled");
  a.button(whatsapp).click();
  await a.until(() => a.doc.querySelector('input[aria-label="6-digit WhatsApp code"]'), "WhatsApp code box");
  const phoneCode = a.doc.querySelector('input[aria-label="6-digit WhatsApp code"]');
  Object.getOwnPropertyDescriptor(a.dom.window.HTMLInputElement.prototype, "value").set.call(phoneCode, "654321");
  phoneCode.dispatchEvent(new a.dom.window.Event("input", { bubbles: true }));
  await a.until(() => a.button("Confirm code") && !a.button("Confirm code").disabled, "phone confirm enabled");
  a.button("Confirm code").click();
  await a.until(() => [...a.doc.querySelectorAll(".vr-fieldset")].every((f) => !f.disabled), "customer information and demat details open");
}

test("step 1 has a Demat Account Details section just after the customer information: four optional fields, CDSL or NSDL; checked, kept between steps, reviewed and sent", async () => {
  const a = await open();
  await a.until(() => a.field("vendorEmail"), "screen");
  // Its place: on step 1, right after the customer information; the Bank step no longer has it.
  const titles = () => [...a.doc.querySelectorAll(".vr-section h2, .vr-section h3")].map((h) => h.textContent.trim());
  assert.deepEqual(titles(), ["Contact details", "Customer information", "Demat Account Details"]);
  // Locked, as the customer information is, until the contact details are done.
  assert.ok(a.panel("Demat Account Details").querySelector("fieldset").disabled, "locked before the contact details");
  await contactDone(a);
  const section = a.panel("Demat Account Details");
  assert.deepEqual(
    [...section.querySelectorAll("[data-field]")].map((f) => f.dataset.field),
    ["dematId", "dpId", "boId", "depository"],
  );
  assert.equal(a.label("dematId"), "Demat ID");
  assert.equal(a.label("dpId"), "Depository Participant ID (DP ID)");
  assert.equal(a.label("boId"), "Beneficial Owner Identification Number (BO ID)");
  assert.equal(a.label("depository"), "Depository");
  assert.equal(section.querySelectorAll("em").length, 0, "none marked required");
  assert.deepEqual(await a.options("depository"), ["Select depository", "CDSL", "NSDL"]);

  // The customer information in, the PAN verified; the demat details left empty do not stop the step.
  a.type("vendorLegalName", VALID.vendorLegalName);
  a.type("registrationNumber", "REG123");
  a.type("cin", "U12345MH2014PTC123456");
  // The customer type is the maker's to give: only a GSTIN check fills it.
  await a.pick("vendorType", VALID.vendorType);
  // An Organization gives its year of establishment (an Individual a date of birth).
  await a.until(() => a.field("yearEstablished"), "the year field");
  a.type("yearEstablished", VALID.yearEstablished);
  a.type("pan", VALID.pan);
  a.button("Verify PAN").click();
  await a.until(() => a.doc.querySelector('[data-field="pan"] .vr-verified'), "pan verified");
  // A DP ID without its depository is refused on Continue, and the depository says why.
  a.type("dpId", "IN300214");
  a.button("Continue").click();
  await a.until(() => a.error("depository"), "depository asked for");
  assert.equal(a.error("depository"), "Select the depository (CDSL or NSDL)");
  assert.ok(a.field("pan"), "still on step 1");
  // A DP ID that is not 8 letters or digits is refused; the depository chosen clears its own error.
  a.type("dpId", "IN3002");
  await a.pick("depository", "NSDL");
  await a.until(() => a.error("dpId"), "dp id checked");
  assert.equal(a.error("dpId"), "Enter a valid DP ID: 8 letters or digits, e.g. IN300214 or 12081600");
  assert.equal(a.error("depository"), "");
  a.type("dpId", "IN300214");
  await a.until(() => !a.error("dpId"), "dp id fits");
  a.type("boId", "IN30021412345678");
  a.type("dematId", "12345678");

  // On to the address and the bank, which no longer asks for them, and back: still there.
  a.button("Continue").click();
  await a.until(() => a.field("registeredAddress1"), "step 2");
  // The address is typed in: no GSTIN was verified to fill it.
  for (const name of ["registeredAddress1", "registeredPostalCode", "registeredCity"]) a.type(name, VALID[name]);
  await a.pick("registeredState", VALID.registeredState);
  a.button("Continue").click();
  await a.until(() => a.field("accountHolderName"), "step 3");
  assert.equal(a.panel("Demat Account Details"), undefined, "not on the Bank step");
  assert.equal(a.field("dpId"), null);
  for (const name of ["accountHolderName", "bankName", "branchName", "accountNumber", "ifsc"]) a.type(name, VALID[name]);
  // One line: holder, bank, IFSC, account number, its confirmation; the branch below.
  assert.deepEqual(
    [...a.doc.querySelectorAll('.vr-section [data-field]')].map((f) => f.dataset.field).filter((n) => ["accountHolderName", "bankName", "ifsc", "branchName", "accountNumber", "confirmAccountNumber"].includes(n)),
    ["accountHolderName", "bankName", "ifsc", "accountNumber", "confirmAccountNumber", "branchName"],
  );
  assert.deepEqual([a.field("accountNumber").maxLength, a.field("confirmAccountNumber").maxLength, a.field("ifsc").maxLength], [17, 17, 11]);
  // The account number is typed again, masked; a different one holds the step back.
  assert.equal(a.field("accountNumber").type, "text");
  assert.equal(a.field("confirmAccountNumber").type, "password");
  // The eye beside the confirmation shows it, and hides it again.
  const eye = a.doc.querySelector('[data-field="confirmAccountNumber"] .icon-button');
  eye.click();
  await a.until(() => a.field("confirmAccountNumber").type === "text", "confirmation shown");
  eye.click();
  await a.until(() => a.field("confirmAccountNumber").type === "password", "confirmation hidden");
  a.type("confirmAccountNumber", "123456789013");
  a.button("Review request").click();
  await a.until(() => /The account numbers do not match/.test(a.doc.querySelector('[data-field="confirmAccountNumber"]').textContent), "mismatch refused");
  assert.ok(a.field("accountHolderName"), "still on the Bank step");
  assert.doesNotMatch(a.doc.querySelector('[data-field="confirmAccountNumber"]').textContent, /12345678901/, "the message never repeats the number");
  a.type("confirmAccountNumber", VALID.accountNumber);
  await a.until(() => !/do not match/.test(a.doc.querySelector('[data-field="confirmAccountNumber"]').textContent), "match accepted");
  a.button("Back").click();
  await a.until(() => a.field("registeredAddress1"), "step 2 again");
  a.button("Back").click();
  await a.until(() => a.field("dpId"), "step 1 again");
  assert.deepEqual(["dematId", "dpId", "boId"].map((n) => a.field(n).value), ["12345678", "IN300214", "IN30021412345678"]);
  assert.match(a.doc.querySelector('[data-field="depository"] .combo-trigger').textContent, /NSDL/);
  a.button("Continue").click();
  await a.until(() => a.field("registeredAddress1"), "step 2, third time");
  a.button("Continue").click();
  await a.until(() => a.field("accountHolderName"), "step 3 again");
  // A supporting document, on SAP's PAN card slot: it stays in the browser until the request is saved.
  await a.until(() => a.doc.querySelector('.vr-doc[data-type="D01"] input[type=file]'), "the PAN card slot");
  const fileInput = a.doc.querySelector('.vr-doc[data-type="D01"] input[type=file]');
  Object.defineProperty(fileInput, "files", { value: [new a.dom.window.File(["%PDF-1.4 pan"], "pan.pdf", { type: "application/pdf" })], configurable: true });
  fileInput.dispatchEvent(new a.dom.window.Event("change", { bubbles: true }));
  await a.until(() => /pan\.pdf/.test(a.doc.querySelector('.vr-doc[data-type="D01"]').textContent), "the file picked");

  // The review shows them as a section of their own, after the customer information; its Edit goes to step 1.
  a.button("Review request").click();
  await a.until(() => a.panel("Demat Account Details") && !a.field("accountHolderName"), "review");
  const panels = [...a.doc.querySelectorAll(".vr-section h2, .vr-section h3")].map((h) => h.textContent.trim());
  assert.equal(panels[panels.indexOf("Customer information") + 1], "Demat Account Details");
  const review = a.panel("Demat Account Details");
  assert.deepEqual(
    [...review.querySelectorAll("dl > div")].map((d) => [d.querySelector("dt").textContent, d.querySelector("dd").textContent]),
    [["Demat ID", "12345678"], ["DP ID", "IN300214"], ["BO ID", "IN30021412345678"], ["Depository", "NSDL"]],
  );

  // Declarations, then Send request: the four are in what is sent.
  const box = (text) => [...a.doc.querySelectorAll(".vr-check")].find((l) => l.textContent.includes(text)).querySelector("input");
  box("The provided information is accurate.").click();
  box("I agree to the customer onboarding terms").click();
  await a.until(() => a.button("Yes, I agree") && !a.button("Yes, I agree").disabled, "terms");
  a.button("Yes, I agree").click();
  await a.until(() => a.button("Send request") && !a.button("Send request").disabled, "send enabled");
  a.button("Send request").click();
  await a.until(() => a.submits.length === 1, "sent");
  const { values } = a.submits[0];
  assert.deepEqual(
    [values.dematId, values.dpId, values.boId, values.depository],
    ["12345678", "IN300214", "IN30021412345678", "NSDL"],
  );
  assert.doesNotThrow(() => assertValidRequest(a.submits[0]), "the server takes what the screen sends");
  // One account number is sent; the confirmation never leaves the screen.
  assert.equal(values.accountNumber, VALID.accountNumber);
  assert.ok(!("confirmAccountNumber" in values), "the confirmation is not sent");
  // Only the files' names and sizes go with the request, for the server's mandatory-document
  // check (human, 2026-11-11); the files themselves go to SAP DMS once it is saved.
  assert.deepEqual(a.submits[0].documents, { D01: [{ name: "pan.pdf", size: 12 }] }, "names only, no file content");
  // Once SAP has the request's id, the file is uploaded for it, and the confirmation says so.
  await a.until(() => a.uploads.length === 1, "the document uploaded");
  assert.deepEqual([a.uploads[0].requestId, a.uploads[0].docType, a.uploads[0].fileName], ["CR00000001", "D01", "pan.pdf"]);
  await a.until(() => /1 document change was saved in SAP/.test(a.doc.body.textContent), "the upload reported");
  a.dom.window.close();
});

test("a request opened for correction loads its demat details back into step 1", async () => {
  const values = { ...VALID, dematId: "87654321", dpId: "12081600", boId: "1208160087654321", depository: "CDSL" };
  const a = await open({ request: { id: "CR00000002", values, email: values.vendorEmail, returnRemarks: "", returnItems: [] } });
  await a.until(() => a.field("dpId"), "step 1");
  assert.deepEqual(["dematId", "dpId", "boId"].map((n) => a.field(n).value), ["87654321", "12081600", "1208160087654321"]);
  assert.match(a.doc.querySelector('[data-field="depository"] .combo-trigger').textContent, /CDSL/);
  a.dom.window.close();
});

test("the checker's customer record shows the Demat Account Details beside the banking details", async () => {
  const request = {
    id: "CR00000003",
    name: "Acme Industries",
    status: "Pending",
    phone: "+919876543210",
    values: { ...VALID, dematId: "12345678", dpId: "IN300214", boId: "IN30021412345678", depository: "NSDL" },
    documents: {},
    history: [],
  };
  const a = await open({ dialog: request });
  // The shared dialog's sections, one under another (2026-10-29): the demat group after banking.
  await a.until(() => a.panel("Demat Account Details"), "demat group");
  const titles = [...a.doc.querySelectorAll(".record-body .detail-section > h3")].map((h) => h.textContent.trim());
  assert.deepEqual(titles.slice(titles.indexOf("Registration & Compliance"), titles.indexOf("Demat Account Details") + 1), ["Registration & Compliance", "Banking Details", "Demat Account Details"]);
  assert.deepEqual(
    [...a.panel("Demat Account Details").querySelectorAll(".details-grid > div")].map((f) => [f.querySelector("dt").textContent, f.querySelector("dd").textContent]),
    [["Demat ID", "12345678"], ["DP ID", "IN300214"], ["BO ID", "IN30021412345678"], ["Depository", "NSDL"]],
  );
  a.dom.window.close();
});

/* The demat service's answer for the Demat ID typed, as it answered on 2026-10-16 (the record cut
   to the fields LAS reads). */
const dematAnswer = (records) => ({ status: 200, body: { service: "demat", found: records.length > 0, record_count: records.length, records, truncated: false, checked_at: "2026-10-16T14:40:22.335Z" } });
const DEMAT_RECORD = { demat_account_id: "IN12345698171827", boid: "IN12345698171827", dp_id: "IN123456", client_id: "98171827", depository: "NSDL", first_holder_name: "Holder 1" };

async function dematReady(props) {
  const a = await open(props);
  await contactDone(a);
  return a;
}
const dematFields = (a) => ["dematId", "dpId", "boId"].map((n) => a.field(n).value);

test("Verify beside the Demat ID: the Demat ID is sent; its account fills the DP ID, BO ID and depository, with a success message", async () => {
  const a = await dematReady({ demat: dematAnswer([DEMAT_RECORD]) });
  assert.ok(a.button("Verify Demat ID").disabled, "nothing to verify yet");
  a.type("dematId", "in1234 5698171827");
  a.button("Verify Demat ID").click();
  a.button("Verify Demat ID")?.click(); // a second click while it runs sends nothing more
  await a.until(() => a.doc.querySelector('[data-field="dematId"] .vr-verified'), "verified");
  assert.deepEqual(a.demats, ["IN12345698171827"], "one request, with the Demat ID as typed, in capitals without spaces");
  assert.deepEqual(dematFields(a), ["IN12345698171827", "IN123456", "IN12345698171827"]);
  assert.match(a.panel("Demat Account Details").textContent, /NSDL/);
  // The outcome is the field's tooltip now (hints became tooltips, 2026-10-28).
  assert.match(a.panel("Demat Account Details").innerHTML, /Demat ID verified\. The DP ID, BO ID and depository are filled in\./);
  // Changing the Demat ID undoes the check: Verify is offered again.
  a.type("dematId", "IN12345698171828");
  await a.until(() => a.button("Verify Demat ID"), "verify again");
});

test("Verify beside the Demat ID: not found, or the service failing, says so and fills nothing", async () => {
  const a = await dematReady();
  a.type("dematId", "IN12345698171827");
  a.button("Verify Demat ID").click();
  const alert = (x) => x.panel("Demat Account Details").querySelector(".vr-verify-error");
  await a.until(() => alert(a), "not found");
  assert.equal(alert(a).textContent, "No Demat details found for this Demat ID.");
  assert.deepEqual(dematFields(a), ["IN12345698171827", "", ""], "nothing filled");

  const b = await dematReady({ demat: { status: 503, body: { error: "down" } } });
  b.type("dematId", "IN12345698171827");
  b.button("Verify Demat ID").click();
  await b.until(() => alert(b), "error said");
  assert.match(alert(b).textContent, /could not be verified right now/);
  assert.deepEqual(dematFields(b), ["IN12345698171827", "", ""]);
});
