import test from "node:test";
import assert from "node:assert/strict";
import { JSDOM, VirtualConsole } from "jsdom";
import { build } from "esbuild";
import { fileURLToPath } from "node:url";
import { verificationRequest, verificationResult } from "../server/services/identity-verification.mjs";

/*
 * The Request customer account screen's PAN, GSTIN and Aadhaar checks (human, 2026-10-16): a
 * Verify button beside each, the GSTIN first; only a verified GSTIN fills the form (the legal
 * name, shown and editable, the PAN, the customer type and the address); the mandatory PAN must verify
 * before Continue; a GSTIN or Aadhaar that does not verify says so but does not block.
 * The screen is rendered on its own; /api/verification answers through the server's own
 * mapping (services/identity-verification.mjs) from the TPI sandbox's documented answers.
 */
const SRC = fileURLToPath(new URL("../src", import.meta.url));
const bundle = build({
  stdin: {
    contents: `
      import React from "react";
      import { createRoot } from "react-dom/client";
      import { WorkspaceContext } from "./context/WorkspaceContext.jsx";
      import { VendorRequestScreen } from "./pages/customers/VendorRequestScreen.jsx";
      createRoot(document.getElementById("root")).render(
        <WorkspaceContext.Provider value={{ reload() {} }}>
          <VendorRequestScreen onClose={() => {}} />
        </WorkspaceContext.Provider>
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

/* The sandbox's records: the human's examples. */
const RECORDS = {
  "PAN:AQAPP7250M": {
    name: "OSPREY SECURITY SOLUTIONS",
    mobile: "8369503883",
    email: "sahil2.s@gmail.com",
    address: "",
    city: "Bangalore",
    state: "Karnataka",
    pincode: "",
    pan_number: "AQAPP7250M",
    entity_type: "Individual",
  },
  "GSTIN:29AQAPP7250M1ZC": {
    name: "OSPREY SECURITY SOLUTIONS",
    address: "No 156, 1st A Main Road,11th C Cross,West Of Chord Road, 2nd Stage, Mahalakshmipuram",
    city: "Bangalore",
    state: "Karnataka",
    pincode: "560086",
    gstin_number: "29AQAPP7250M1ZC",
    pan_number: "AQAPP7250M",
    constitution: "Partnership",
  },
  "AADHAAR:234567896012": {
    name: "Crestline Global",
    address: "OM CHS LTD, A-602, Off Vakola, Dhobighat, Santacruz East",
    city: "Mumbai",
    state: "Maharashtra",
    pincode: "400055",
    aadhaar_number: "XXXX XXXX 6012",
    // As the service may give it: DD-MM-YYYY.
    birth_date: "14-05-1990",
  },
};
/* The Udyam and bank services' records (2026-11-23): what they hold is never shown on the screen. */
const ACCOUNT_RECORDS = {
  "UDYAM:UDYAM-MH-00-0000001": { udyam_number: "UDYAM-MH-00-0000001", registration_status: "ACTIVE", enterprise_name: "Osprey Security", pan: "AQAPP7250M" },
  "UDYAM:UDYAM-MH-00-0000009": { udyam_number: "UDYAM-MH-00-0000009", registration_status: "ACTIVE", enterprise_name: "Someone Else", pan: "ZZZZZ9999Z" },
  "BANK:50200012345678": {
    account_number: "50200012345678",
    account_status: "ACTIVE",
    ifsc: "HDFC0001234",
    account_holder_name: "OSPREY SECURITY SOLUTIONS PVT LTD",
    holder_pan: "AQAPP7250M",
    branch_name: "Nariman Point",
  },
};
const LABEL = { PAN: "PAN", GSTIN: "GSTIN", AADHAAR: "Aadhaar number" };

async function openScreen() {
  const dom = new JSDOM('<!doctype html><html><body><div id="root"></div></body></html>', {
    url: "http://localhost/",
    runScripts: "outside-only",
    pretendToBeVisual: true,
    virtualConsole: new VirtualConsole(),
  });
  const checks = [];
  const contexts = [];
  const submits = [];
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
      const { type, number } = verificationRequest(body.type, body.value);
      checks.push(`${type}:${number}`);
      // The Udyam and bank services' records answer by number; the context is compared on the server (here, by the same mapping).
      if (type === "UDYAM" || type === "BANK") {
        contexts.push(body.context);
        const record = ACCOUNT_RECORDS[`${type}:${number}`];
        return ok(verificationResult(type, number, { status: 200, body: { verified: Boolean(record), found: Boolean(record), records: record ? [record] : [] } }, body.context));
      }
      const data = RECORDS[`${type}:${number}`];
      return ok(
        verificationResult(type, number, {
          status: 200,
          body: data ? { verified: true, data } : { verified: false, message: `No active record found for this ${LABEL[type] === "Aadhaar number" ? "Aadhaar number" : type}` },
        }),
      );
    }
    if (url.endsWith("/vendor-request/submit")) submits.push(body);
    if (url.startsWith("https://api.postalpincode.in") || url.includes("/pincode")) return ok({ found: false });
    return ok({});
  };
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
  // A field's hint is its tooltip (data-tip) since 2026-10-28, not a line under it.
  const hint = (name) => doc.querySelector(`[data-field="${name}"]`)?.getAttribute("data-tip") || "";
  const pick = async (name, text) => {
    doc.querySelector(`[data-field="${name}"] .combo-trigger`).click();
    await until(() => doc.querySelector(".combo-panel"), `${name} list`);
    [...doc.querySelectorAll(".combo-panel [role=option]")].find((o) => o.textContent === text).click();
    await until(() => !doc.querySelector(".combo-panel"), `${name} picked`);
  };
  return { dom, doc, checks, contexts, submits, until, pause, field, type, button, error, hint, pick };
}

/* Email verified and phone verified on WhatsApp: the customer information opens. */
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
  await a.until(() => !a.doc.querySelector(".vr-fieldset").disabled, "customer information open");
}

test("PAN: Verify beside it; Continue refused until it verifies; a verified PAN fills nothing", async () => {
  const a = await openScreen();
  await contactDone(a);
  // A Verify button beside each of the three, the GSTIN first, then the PAN.
  for (const label of ["PAN", "GSTIN", "Aadhaar number"]) assert.ok(a.button(`Verify ${label}`), label);
  const order = [...a.doc.querySelectorAll(".vr-fieldset [data-field]")].map((f) => f.dataset.field);
  assert.deepEqual(order.slice(0, 3), ["gstin", "pan", "aadhaar"]);
  a.type("cin", "U12345MH2014PTC123456");

  // Not verified: Continue is refused, and says why.
  a.type("pan", "ABCDE1234F");
  a.button("Continue").click();
  await a.until(() => a.error("pan"), "pan required to verify");
  assert.equal(a.error("pan"), "Verify the PAN to continue.");
  // Verified as not found: refused with the service's reason.
  a.button("Verify PAN").click();
  await a.until(() => a.error("pan") === "No active record found for this PAN", "pan not found");
  a.button("Continue").click();
  await a.pause();
  assert.equal(a.error("pan"), "No active record found for this PAN", "still on step 1");
  assert.ok(a.field("pan"), "still on step 1");

  // A PAN on record: verified, and nothing filled in from it (only a GSTIN fills the form).
  a.type("pan", "aqapp7250m");
  a.button("Verify PAN").click();
  await a.until(() => a.doc.querySelector('[data-field="pan"] .vr-verified'), "pan verified");
  assert.deepEqual(a.checks, ["PAN:ABCDE1234F", "PAN:AQAPP7250M"]);
  assert.equal(a.error("pan"), "");
  assert.match(a.hint("pan"), /^PAN verified\./);
  const name = a.field("vendorLegalName");
  assert.equal(name.value, "", "a PAN never fills the legal name");
  assert.equal(name.readOnly, false);
  assert.doesNotMatch(a.doc.querySelector('[data-field="vendorType"]').textContent, /Individual|Organization/, "nor the customer type");
  assert.doesNotMatch(a.doc.body.textContent, /OSPREY|SECURITY SOLUTIONS/);
  // The maker gives what the PAN did not.
  a.type("vendorLegalName", "Osprey Security Solutions");
  await a.pick("vendorType", "Individual");
  // An Individual (human, 2026-11-02): a date of birth, 21 or over, confirmed by a verified
  // Aadhaar; no year of establishment.
  await a.until(() => a.field("dateOfBirth"), "the date of birth field");
  assert.equal(a.field("yearEstablished"), null, "no year for an Individual");
  a.button("Continue").click();
  // The date of birth is optional (2026-11-17); the Aadhaar number is not.
  await a.until(() => a.error("aadhaar"), "aadhaar required");
  assert.equal(a.error("aadhaar"), "Aadhaar number is required");
  assert.equal(a.error("dateOfBirth") || "", "", "no date of birth is not an error");
  a.type("dateOfBirth", "1990-05-15");
  a.type("aadhaar", "2345 6789 6012");
  a.button("Verify Aadhaar number").click();
  await a.until(() => a.doc.querySelector('[data-field="aadhaar"] .vr-verified'), "aadhaar verified");
  a.button("Continue").click();
  await a.until(() => a.error("dateOfBirth") === "The date of birth does not match the Aadhaar record", "a day out is refused");
  assert.ok(a.field("pan"), "still on step 1");
  a.type("dateOfBirth", "1990-05-14");
  assert.match(a.hint("dateOfBirth"), /Matches the Aadhaar record/);
  a.button("Continue").click();
  await a.until(() => a.field("registeredAddress1"), "step 2");
  assert.deepEqual(
    ["registeredAddress1", "registeredCity", "registeredPostalCode"].map((n) => [a.field(n).value, a.field(n).readOnly]),
    [["", false], ["", false], ["", false]],
    "nor the address",
  );
  a.dom.window.close();
});

test("GSTIN not on record: its PAN is still taken from the number itself, and then verifies", async () => {
  const a = await openScreen();
  await contactDone(a);
  // A real GSTIN the verification service does not hold (human, 2026-11-02).
  a.type("gstin", "24AAAGM0289C1ZP");
  await a.until(() => a.field("pan").value === "AAAGM0289C", "the PAN filled as the GSTIN is typed");
  a.button("Verify GSTIN").click();
  await a.until(() => /No active record found for this GSTIN/.test(a.error("gstin")), "gstin not found");
  assert.match(a.error("gstin"), /Its PAN, AAAGM0289C, is filled in from the GSTIN./);
  // The PAN filled is checked on its own, as a typed one is.
  await a.until(() => a.checks.includes("PAN:AAAGM0289C"), "the PAN checked");
  // Corrected to another GSTIN, the PAN follows it; a mistyped one fills nothing.
  a.type("gstin", "29AQAPP7250M1ZC");
  await a.until(() => a.field("pan").value === "AQAPP7250M", "the PAN follows the GSTIN");
  a.type("gstin", "");
  a.type("pan", "");
  a.type("gstin", "24AAAGM0289C1ZQ");
  await a.pause();
  assert.equal(a.field("pan").value, "", "a GSTIN with a wrong check digit fills nothing");
  a.dom.window.close();
});

test("GSTIN: verified, it fills the legal name (shown, editable), the PAN, the customer type and the address; Aadhaar fills nothing; neither blocks when not found", async () => {
  const a = await openScreen();
  await contactDone(a);
  a.type("cin", "U12345MH2014PTC123456");

  // An optional GSTIN not on record: its reason under it, nothing filled.
  a.type("gstin", "27AAACH7409R1ZX");
  a.button("Verify GSTIN").click();
  await a.until(() => a.error("gstin") === "No active record found for this GSTIN", "gstin not found");
  assert.equal(a.field("pan").value, "");

  // A GSTIN on record: the legal name as it is, editable; the PAN; the customer type.
  a.type("gstin", "29AQAPP7250M1ZC");
  a.button("Verify GSTIN").click();
  await a.until(() => a.doc.querySelector('[data-field="gstin"] .vr-verified'), "gstin verified");
  const name = a.field("vendorLegalName");
  assert.equal(name.value, "OSPREY SECURITY SOLUTIONS", "shown, not masked");
  assert.equal(name.readOnly, false, "not locked");
  assert.match(a.hint("vendorLegalName"), /Filled from GSTIN verification; you can edit it\./);
  assert.equal(a.field("pan").value, "AQAPP7250M", "the GSTIN's PAN");
  assert.match(a.doc.querySelector('[data-field="vendorType"]').textContent, /Organization/, "a partnership");
  // The PAN it filled verifies itself, as the PAN must be verified, and is then locked.
  await a.until(() => a.doc.querySelector('[data-field="pan"] .vr-verified'), "pan verified");
  assert.ok(a.field("pan").readOnly, "a verified PAN cannot be edited");
  // The maker may correct the name.
  a.type("vendorLegalName", "Osprey Security Solutions");
  assert.equal(a.field("vendorLegalName").value, "Osprey Security Solutions");
  // An Organization gives its year of establishment.
  assert.equal(a.field("dateOfBirth"), null, "no date of birth for an Organization");
  a.type("yearEstablished", "2014");

  // An optional Aadhaar not on record: does not block.
  a.type("aadhaar", "2345 6789 0000");
  a.button("Verify Aadhaar number").click();
  await a.until(() => a.error("aadhaar") === "No active record found for this Aadhaar number", "aadhaar not found");
  a.button("Continue").click();
  await a.until(() => a.field("registeredAddress1"), "step 2");
  // The GSTIN's address, PIN code and state, locked; its city, editable.
  assert.equal(a.field("registeredAddress1").value, RECORDS["GSTIN:29AQAPP7250M1ZC"].address);
  assert.ok(a.field("registeredAddress1").readOnly);
  assert.match(a.hint("registeredAddress1"), /Filled from GSTIN verification/);
  assert.equal(a.field("registeredPostalCode").value, "560086");
  assert.equal(a.field("registeredCity").value, "Bangalore");
  assert.match(a.doc.querySelector('[data-field="registeredState"]').textContent, /Karnataka/);

  // Back to step 1, an Aadhaar on record: verified, and it changes nothing the GSTIN filled.
  a.button("Back").click();
  await a.until(() => a.field("aadhaar"), "step 1 again");
  assert.ok(a.doc.querySelector('[data-field="gstin"] .vr-verified'), "the checks survive moving between steps");
  a.type("aadhaar", "2345 6789 6012");
  a.button("Verify Aadhaar number").click();
  await a.until(() => a.doc.querySelector('[data-field="aadhaar"] .vr-verified'), "aadhaar verified");
  assert.equal(a.field("vendorLegalName").value, "Osprey Security Solutions");
  a.button("Continue").click();
  await a.until(() => a.field("registeredAddress1"), "step 2 again");
  assert.equal(a.field("registeredAddress1").value, RECORDS["GSTIN:29AQAPP7250M1ZC"].address);
  assert.equal(a.field("registeredPostalCode").value, "560086");
  assert.doesNotMatch(a.doc.body.textContent, /Vakola|Dhobighat|Crestline/);

  // A changed GSTIN releases the address and the PAN it filled; the name, edited, stays the
  // maker's. The PAN, typed again, verifies itself.
  a.button("Back").click();
  await a.until(() => a.field("gstin"), "step 1, third time");
  a.type("gstin", "27AAACH7409R1ZX");
  await a.until(() => a.button("Verify GSTIN"), "gstin check released");
  assert.equal(a.field("vendorLegalName").value, "Osprey Security Solutions");
  await a.until(() => a.field("pan").value === "", "the GSTIN's PAN cleared");
  assert.equal(a.field("pan").readOnly, false);
  a.type("pan", "AQAPP7250M");
  await a.until(() => a.doc.querySelector('[data-field="pan"] .vr-verified'), "pan verified again");
  a.button("Continue").click();
  await a.until(() => a.field("registeredAddress1"), "step 2, third time");
  assert.deepEqual([a.field("registeredAddress1").value, a.field("registeredAddress1").readOnly], ["", false]);
  a.dom.window.close();
});

test("Udyam and bank account: Verify beside each; one entered must verify before Continue (a blank one never held up); an edit of the number or what it was checked against drops it", async () => {
  const a = await openScreen();
  await contactDone(a);
  // An Individual with a verified PAN and Aadhaar, MSME status Registered: the Udyam number takes the place of the CIN.
  a.type("pan", "aqapp7250m");
  a.button("Verify PAN").click();
  await a.until(() => a.doc.querySelector('[data-field="pan"] .vr-verified'), "pan verified");
  a.type("vendorLegalName", "Osprey Security Solutions");
  await a.pick("vendorType", "Individual");
  await a.until(() => a.field("dateOfBirth"), "the date of birth field");
  a.type("dateOfBirth", "1990-05-14");
  a.type("aadhaar", "2345 6789 6012");
  a.button("Verify Aadhaar number").click();
  await a.until(() => a.doc.querySelector('[data-field="aadhaar"] .vr-verified'), "aadhaar verified");
  await a.pick("msmeStatus", "Registered");
  await a.until(() => a.field("udyamNumber"), "the Udyam field");
  assert.ok(a.button("Verify Udyam registration number"), "a Verify beside the Udyam number");
  assert.equal(a.field("cin"), null);

  // Blank: its own rule (required while Registered) is what says so, not the verification.
  a.button("Continue").click();
  await a.until(() => a.error("udyamNumber"), "udyam required");
  assert.equal(a.error("udyamNumber"), "Udyam registration number is required");
  // Entered and not verified: Continue is refused, and says why.
  a.type("udyamNumber", "udyam-mh-00-0000001");
  a.button("Continue").click();
  await a.until(() => a.error("udyamNumber") === "Verify the Udyam registration number to continue.", "udyam to verify");
  assert.ok(a.field("pan"), "still on step 1");
  // A registration under another PAN: not verified, said so without quoting the record.
  a.type("udyamNumber", "UDYAM-MH-00-0000009");
  a.button("Verify Udyam registration number").click();
  await a.until(() => a.error("udyamNumber") === "The PAN on this Udyam registration does not match the customer's PAN.", "udyam pan mismatch");
  assert.doesNotMatch(a.doc.body.textContent, /Someone Else|ZZZZZ9999Z/);
  // The right one: verified, with the customer's PAN as the context.
  a.type("udyamNumber", "UDYAM-MH-00-0000001");
  a.button("Verify Udyam registration number").click();
  await a.until(() => a.doc.querySelector('[data-field="udyamNumber"] .vr-verified'), "udyam verified");
  assert.deepEqual(a.checks.slice(-2), ["UDYAM:UDYAM-MH-00-0000009", "UDYAM:UDYAM-MH-00-0000001"]);
  assert.deepEqual(a.contexts.at(-1), { pan: "AQAPP7250M" });
  assert.match(a.hint("udyamNumber"), /^Udyam registration number verified\./);
  // Editing the number drops the verification.
  a.type("udyamNumber", "UDYAM-MH-00-0000002");
  await a.until(() => !a.doc.querySelector('[data-field="udyamNumber"] .vr-verified'), "udyam check dropped");
  a.type("udyamNumber", "UDYAM-MH-00-0000001");
  assert.ok(a.button("Verify Udyam registration number"), "typed back, it is to be verified again");
  a.button("Verify Udyam registration number").click();
  await a.until(() => a.doc.querySelector('[data-field="udyamNumber"] .vr-verified'), "udyam verified again");
  a.button("Continue").click();
  await a.until(() => a.field("registeredAddress1"), "step 2");

  // Step 2, then the bank details (step 3).
  a.type("registeredAddress1", "1 Test Street");
  a.type("registeredCity", "Mumbai");
  a.type("registeredPostalCode", "400001");
  await a.pick("registeredState", "Maharashtra");
  a.type("registeredCountry", "India");
  a.button("Continue").click();
  await a.until(() => a.field("accountNumber"), "step 3");
  assert.ok(a.button("Verify account number"), "a Verify beside the account number");
  // Blank: nothing to verify, nothing held up by it.
  a.button("Review request").click();
  await a.until(() => !a.field("accountNumber"), "the review step: a blank account number is not held up");
  a.button("Back").click();
  await a.until(() => a.field("accountNumber"), "step 3 again");
  // Entered and not verified: Continue is refused, and says why.
  a.type("accountHolderName", "Osprey Security Solutions Private Limited");
  a.type("ifsc", "HDFC0001234");
  a.type("accountNumber", "50200012345678");
  a.type("confirmAccountNumber", "50200012345678");
  a.button("Review request").click();
  await a.until(() => a.error("accountNumber") === "Verify the bank account to continue.", "bank to verify");
  assert.ok(a.field("accountNumber"), "still on step 3");
  // Verified, with the IFSC, holder name and PAN as the context.
  a.button("Verify account number").click();
  await a.until(() => a.doc.querySelector('[data-field="accountNumber"] .vr-verified'), "bank verified");
  assert.equal(a.checks.at(-1), "BANK:50200012345678");
  assert.deepEqual(a.contexts.at(-1), { ifsc: "HDFC0001234", accountHolderName: "Osprey Security Solutions Private Limited", pan: "AQAPP7250M" });
  assert.doesNotMatch(a.doc.body.textContent, /Nariman|OSPREY SECURITY SOLUTIONS PVT/, "the record is not shown");
  // What it was checked against changed (the IFSC, the holder name): no longer verified.
  a.type("ifsc", "HDFC0001299");
  await a.until(() => !a.doc.querySelector('[data-field="accountNumber"] .vr-verified'), "bank check dropped by the IFSC");
  a.button("Verify account number").click();
  await a.until(() => a.error("accountNumber") === "The IFSC code does not match the bank's record.", "ifsc mismatch");
  a.type("ifsc", "HDFC0001234");
  a.button("Verify account number").click();
  await a.until(() => a.doc.querySelector('[data-field="accountNumber"] .vr-verified'), "bank verified again");
  a.type("accountHolderName", "Somebody Unrelated");
  await a.until(() => !a.doc.querySelector('[data-field="accountNumber"] .vr-verified'), "bank check dropped by the holder name");
  a.dom.window.close();
});
