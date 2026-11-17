import "./helpers/portal-env.mjs";
import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { mask, verificationRequest, verificationResult } from "../server/services/identity-verification.mjs";
import { callVerification, serviceUrl } from "../server/integrations/identity-verification.mjs";
import { submitVendorRequest, verifyIdentity } from "../server/controllers/vendor-request.controller.mjs";
/* The customer type's mandatory card (2026-11-17: an Individual's Aadhaar card D02, an Organization's PAN card D01), so a
   request is refused for what each test checks, not for a missing document. */
const IDENTITY_CARDS = { D01: [{ name: "pan.pdf", size: 10 }], D02: [{ name: "aadhaar.pdf", size: 10 }] };
import { emptyRequest } from "../server/services/vendor-request-rules.mjs";
import { sendPhoneCode } from "../server/integrations/phone-verification.mjs";

/*
 * PAN, GSTIN and Aadhaar verification (human, 2026-10-16): the TPI sandbox's answers, as the
 * human gave them, mapped to what the form is filled with; the registered name of a PAN and an
 * Aadhaar's address only ever shown masked, a GSTIN's name as it is; the URLs read from
 * config/verification-services.json on every call; and the mandatory PAN checked again on submit.
 */
const PAN_OK = {
  verified: true,
  data: {
    id: "TPI-PAN-00006",
    partner_code: "100000475",
    name: "OSPREY SECURITY SOLUTIONS",
    mobile: "8369503883",
    email: "sahil2.s@gmail.com",
    address: "",
    city: "Bangalore",
    state: "Karnataka",
    pincode: "",
    reason: "PAN",
    pan_number: "AQAPP7250M",
    entity_type: "Individual",
    father_name: "Osprey",
    birth_date: "2004-03-19",
    status: "Active",
  },
};
const GST_OK = {
  verified: true,
  data: {
    id: "TPI-GST-00002",
    name: "OSPREY SECURITY SOLUTIONS",
    mobile: "8369503883",
    email: "sahil2.s@gmail.com",
    address: "No 156, 1st A Main Road,11th C Cross,West Of Chord Road, 2nd Stage, Mahalakshmipuram",
    city: "Bangalore",
    state: "Karnataka",
    pincode: "560086",
    gstin_number: "29AQAPP7250M1ZC",
    pan_number: "AQAPP7250M",
    trade_name: "",
    constitution: "Partnership",
    registration_status: "Active",
  },
};
const AADHAAR_OK = {
  verified: true,
  data: {
    id: "TPI-AAD-00003",
    name: "Crestline Global Asset Management Pvt. Ltd.",
    mobile: "8369501042",
    email: "ryan.n@fourthsignal.com",
    address: "OM CHS LTD, A-602, Off Vakola, Dhobighat, Santacruz East",
    city: "Mumbai",
    state: "Maharashtra",
    pincode: "400055",
    aadhaar_number: "XXXX XXXX 6012",
    birth_date: "2005-09-19",
    gender: "Male",
  },
};
const NO = (what) => ({ verified: false, message: `No active record found for this ${what}` });
const ok = (body) => ({ status: 200, body });

test("the request: one check by its service name, the number normalized, a malformed one refused before anything is sent", () => {
  assert.deepEqual(verificationRequest("PAN", " aqapp7250m "), { type: "PAN", number: "AQAPP7250M", body: { pan: "AQAPP7250M" } });
  assert.deepEqual(verificationRequest("gstin", "29aqapp7250m1zc"), { type: "GSTIN", number: "29AQAPP7250M1ZC", body: { gstin: "29AQAPP7250M1ZC" } });
  assert.deepEqual(verificationRequest("AADHAAR", "2345 6789 6012"), { type: "AADHAAR", number: "234567896012", body: { aadhaar: "234567896012" } });
  const refused = (t, v) => {
    try {
      verificationRequest(t, v);
    } catch (e) {
      return [e.status, e.message];
    }
  };
  assert.deepEqual(refused("PAN", "ABCDE12345"), [400, "Enter a valid PAN, e.g. ABCDE1234F before verifying."]);
  assert.deepEqual(refused("GSTIN", "29AQAPP7250M1Z"), [400, "Enter a valid 15-character GSTIN before verifying."]);
  assert.deepEqual(refused("AADHAAR", "123456789012"), [400, "Enter a valid 12-digit Aadhaar number before verifying."]);
  assert.deepEqual(refused("VOTER", "X"), [400, 'Unknown verification "VOTER": use PAN, GSTIN, AADHAAR or DEMAT.']);
});

test("a mask keeps each word's first character only", () => {
  assert.equal(mask("OSPREY SECURITY SOLUTIONS"), "O***** S******* S********");
  assert.equal(mask("OM CHS LTD, A-602, Off Vakola"), "O* C** L**, A-6**, O** V*****");
  assert.equal(mask(""), "");
});

test("PAN verified: its details fill the form; its registered name only masked", () => {
  const r = verificationResult("PAN", "AQAPP7250M", ok(PAN_OK));
  assert.equal(r.verified, true);
  assert.equal(r.message, "PAN verified.");
  // Empty details are left out, so they never blank a field.
  assert.deepEqual(r.fill, {
    name: "OSPREY SECURITY SOLUTIONS",
    mobile: "8369503883",
    email: "sahil2.s@gmail.com",
    city: "Bangalore",
    state: "Karnataka",
    pan: "AQAPP7250M",
    entityType: "Individual",
    birthDate: "2004-03-19",
  });
  assert.deepEqual(r.hidden, ["name"]);
  assert.deepEqual(r.masked, { name: "O***** S******* S********" });
});

test("GSTIN verified: name and address shown; Aadhaar verified: its address hidden", () => {
  const g = verificationResult("GSTIN", "29AQAPP7250M1ZC", ok(GST_OK));
  assert.deepEqual([g.fill.gstin, g.fill.pan, g.fill.pincode, g.fill.entityType, g.hidden], ["29AQAPP7250M1ZC", "AQAPP7250M", "560086", "Partnership", []]);
  assert.equal(g.fill.name, "OSPREY SECURITY SOLUTIONS");
  assert.deepEqual(g.masked, {});
  assert.equal(g.fill.address, GST_OK.data.address);
  const a = verificationResult("AADHAAR", "234567896012", ok(AADHAAR_OK));
  assert.deepEqual(a.hidden, ["address"]);
  assert.equal(a.masked.address, "O* C** L**, A-6**, O** V*****, D********, S******** E***");
  assert.deepEqual([a.fill.city, a.fill.state, a.fill.pincode], ["Mumbai", "Maharashtra", "400055"]);
});

test("not verified: the service's reason; no answer, or a server error: 502", () => {
  assert.deepEqual(verificationResult("PAN", "ABCDE1234F", ok(NO("PAN"))), {
    type: "PAN",
    number: "ABCDE1234F",
    verified: false,
    message: "No active record found for this PAN",
  });
  assert.equal(verificationResult("GSTIN", "29AQAPP7250M1ZC", ok({ verified: false })).message, "No active record found for this GSTIN.");
  for (const answer of [null, { status: 503, body: { error: "down" } }, ok({ unexpected: true })])
    assert.throws(
      () => verificationResult("AADHAAR", "234567896012", answer),
      (e) => e.status === 502 && /The Aadhaar number could not be verified right now/.test(e.message),
    );
});

/* A config file of its own, and fetch answering from `answers` by URL (the requests kept). */
/* A WhatsApp verification of the request's phone, asked for through LAS as the screen does. */
const phoneVerified = async (values) => (await sendPhoneCode(`${values.vendorPhoneCode || "+91"}${values.vendorPhone}`)).body.verification_id;

function sandbox(answers) {
  const dir = mkdtempSync(join(tmpdir(), "verification-"));
  const file = join(dir, "verification-services.json");
  writeFileSync(file, JSON.stringify({ PAN: "https://tpi.test/api/pan/verify", GSTIN: "https://tpi.test/api/gstin/verify", AADHAAR: "https://tpi.test/api/aadhaar/verify" }));
  const sent = [];
  const realFetch = globalThis.fetch;
  const before = process.env.VERIFICATION_SERVICES_CONFIG;
  process.env.VERIFICATION_SERVICES_CONFIG = file;
  globalThis.fetch = async (url, init) => {
    // The portal's WhatsApp phone verification answers verified; it is not what these tests look at.
    if (String(url).includes("/vendors/phone-verification/send"))
      return { status: 200, json: async () => ({ success: true, verification_id: `p-${JSON.parse(init.body).phone}` }) };
    if (String(url).includes("/vendors/phone-verification/")) return { status: 200, json: async () => ({ success: true, status: "verified" }) };
    sent.push({ url: String(url), method: init?.method, body: init?.body && JSON.parse(init.body) });
    const answer = answers(String(url), init?.body && JSON.parse(init.body));
    if (!answer) throw new Error("unreachable");
    return { status: answer.status ?? 200, json: async () => answer.body };
  };
  const restore = () => {
    globalThis.fetch = realFetch;
    if (before === undefined) delete process.env.VERIFICATION_SERVICES_CONFIG;
    else process.env.VERIFICATION_SERVICES_CONFIG = before;
  };
  return { file, sent, restore };
}
const reply = () => {
  let out;
  return {
    res: { writeHead: (status) => (out = { status }), setHeader() {}, end: (b) => (out.body = JSON.parse(b)) },
    get out() {
      return out;
    },
  };
};
const bodyReq = (json) => {
  const chunks = [Buffer.from(JSON.stringify(json))];
  return {
    headers: { "content-type": "application/json" },
    [Symbol.asyncIterator]: async function* () {
      yield* chunks;
    },
    on() {},
  };
};

test("the URLs come from the JSON file, read on every call: a change applies at once", async () => {
  const s = sandbox(() => ({ body: PAN_OK }));
  try {
    assert.equal(serviceUrl("PAN"), "https://tpi.test/api/pan/verify");
    await callVerification("PAN", { pan: "AQAPP7250M" });
    assert.deepEqual(s.sent.at(-1), { url: "https://tpi.test/api/pan/verify", method: "POST", body: { pan: "AQAPP7250M" } });
    // Changed while running: the next call goes to the new URL.
    writeFileSync(s.file, JSON.stringify({ ...JSON.parse(readFileSync(s.file, "utf8")), PAN: "https://other.test/pan" }));
    await callVerification("PAN", { pan: "AQAPP7250M" });
    assert.equal(s.sent.at(-1).url, "https://other.test/pan");
    // A service missing from the file: 503, nothing sent.
    writeFileSync(s.file, JSON.stringify({ PAN: "https://other.test/pan" }));
    assert.throws(
      () => serviceUrl("GSTIN"),
      (e) => e.status === 503 && /No verification service is set up for GSTIN/.test(e.message),
    );
    writeFileSync(s.file, "{ not json");
    assert.throws(
      () => serviceUrl("PAN"),
      (e) => e.status === 503,
    );
  } finally {
    s.restore();
  }
});

test("POST /api/verification: verified or not, a 200 with the result; the number reaches the service as its field", async () => {
  const s = sandbox((url, body) => ({ body: url.endsWith("/gstin/verify") ? (body.gstin === "29AQAPP7250M1ZC" ? GST_OK : NO("GSTIN")) : NO("PAN") }));
  try {
    const a = reply();
    await verifyIdentity({ req: bodyReq({ type: "GSTIN", value: "29aqapp7250m1zc" }), res: a.res });
    assert.equal(a.out.status, 200);
    assert.deepEqual([a.out.body.verified, a.out.body.number, a.out.body.masked], [true, "29AQAPP7250M1ZC", {}]);
    assert.deepEqual(s.sent.at(-1).body, { gstin: "29AQAPP7250M1ZC" });
    const b = reply();
    await verifyIdentity({ req: bodyReq({ type: "PAN", value: "ABCDE1234F" }), res: b.res });
    assert.deepEqual([b.out.status, b.out.body.verified, b.out.body.message], [200, false, "No active record found for this PAN"]);
    // A malformed number never reaches the service.
    const sentBefore = s.sent.length;
    await assert.rejects(verifyIdentity({ req: bodyReq({ type: "PAN", value: "123" }), res: reply().res }), (e) => e.status === 400);
    assert.equal(s.sent.length, sentBefore);
  } finally {
    s.restore();
  }
});

test("Send request: a PAN that does not verify is refused (422), before anything is saved", async () => {
  // The email check passes; the PAN check fails: nothing after it (SAP, emails) is reached.
  const s = sandbox((url) => (url.includes("/email-verification/") ? { body: { status: "verified", email: "maker@example.com" } } : { body: NO("PAN") }));
  try {
    // A request that is valid in every other way, so the PAN check is what refuses it.
    const values = {
      ...emptyRequest(),
      vendorLegalName: "Test Person 1",
      vendorPhone: "9876543211",
      vendorEmail: "maker@example.com",
      vendorType: "Individual",
      dateOfBirth: "1990-05-14",
      aadhaar: "234567890123",
      registrationNumber: "REG123",
      cin: "U12345MH2014PTC123456",
      registeredAddress1: "1 Test Street",
      registeredCity: "Mumbai",
      registeredState: "Maharashtra",
      registeredPostalCode: "400001",
      pan: "ABCDE1234F",
      accountHolderName: "Test Person 1",
      bankName: "HDFC Bank",
      branchName: "Fort",
      accountNumber: "123456789012",
      ifsc: "HDFC0001234",
      accurateDeclaration: true,
      termsDeclaration: true,
    };
    await assert.rejects(
      submitVendorRequest({ req: bodyReq({ values, documents: IDENTITY_CARDS, verificationId: "v1", phoneVerificationId: await phoneVerified(values) }), res: reply().res, user: { role: "maker", username: "maker" } }),
      (e) => e.status === 422 && /The PAN could not be verified: No active record found for this PAN/.test(e.message),
    );
    // The email was checked, then the PAN, and nothing more was sent (no SAP call).
    assert.deepEqual(
      s.sent.map((x) => new URL(x.url).pathname),
      ["/api/email-verification/v1/status", "/api/pan/verify"],
    );
  } finally {
    s.restore();
  }
});

/* An Individual (human, 2026-11-02): the Aadhaar must verify on submit, and the date of
   birth match the one its record gives, whatever form the record gives it in. */
const INDIVIDUAL = {
  ...emptyRequest(),
  vendorLegalName: "Test Person 1",
  vendorPhone: "9876543211",
  vendorEmail: "maker@example.com",
  vendorType: "Individual",
  dateOfBirth: "1990-05-14",
  aadhaar: "234567890123",
  registrationNumber: "REG123",
  cin: "U12345MH2014PTC123456",
  registeredAddress1: "1 Test Street",
  registeredCity: "Mumbai",
  registeredState: "Maharashtra",
  registeredPostalCode: "400001",
  pan: "ABCDE1234F",
  accountHolderName: "Test Person 1",
  bankName: "HDFC Bank",
  branchName: "Fort",
  accountNumber: "123456789012",
  ifsc: "HDFC0001234",
  accurateDeclaration: true,
  termsDeclaration: true,
};
const individualSubmit = async (aadhaarAnswer, values = INDIVIDUAL) => {
  const s = sandbox((url) =>
    url.includes("/email-verification/")
      ? { body: { status: "verified", email: "maker@example.com" } }
      : url.includes("/aadhaar/")
        ? { body: aadhaarAnswer }
        : { body: PAN_OK },
  );
  try {
    await submitVendorRequest({ req: bodyReq({ values, documents: IDENTITY_CARDS, verificationId: "v1", phoneVerificationId: await phoneVerified(values) }), res: reply().res, user: { role: "maker", username: "maker" } });
  } finally {
    s.restore();
  }
};

test("Send request, an Individual: an Aadhaar that does not verify is refused (422)", async () => {
  await assert.rejects(individualSubmit(NO("Aadhaar")), (e) => e.status === 422 && /The Aadhaar number could not be verified/.test(e.message));
});

test("Send request, an Individual: a date of birth the Aadhaar record does not match is refused (422)", async () => {
  const aadhaar = { verified: true, data: { name: "Test Person 1", birth_date: "14-05-1985" } };
  await assert.rejects(individualSubmit(aadhaar), (e) => e.status === 422 && /does not match the Aadhaar record/.test(e.message));
});

test("an Individual's date of birth is optional (2026-11-17) but, given, 21 or over; an Organization a year of establishment", async () => {
  const { validateVendorRequest, dateOfBirthProblem, aadhaarBirthMismatch } = await import("../server/services/vendor-request-rules.mjs");
  assert.equal(validateVendorRequest({ ...INDIVIDUAL, dateOfBirth: "" }).dateOfBirth, undefined);
  assert.equal(validateVendorRequest({ ...INDIVIDUAL, dateOfBirth: "2015-01-01" }).dateOfBirth, "The customer must be at least 21 years old");
  assert.equal(validateVendorRequest({ ...INDIVIDUAL, aadhaar: "" }).aadhaar, "Aadhaar number is required");
  assert.equal(dateOfBirthProblem("2005-11-03", "2026-11-02"), "The customer must be at least 21 years old");
  assert.equal(dateOfBirthProblem("2005-11-02", "2026-11-02"), "");
  assert.equal(dateOfBirthProblem("2030-01-01", "2026-11-02"), "The date of birth cannot be in the future");
  assert.equal(dateOfBirthProblem("1990-02-30", "2026-11-02"), "Enter a valid date of birth");
  assert.equal(aadhaarBirthMismatch("1990-05-14", "14/05/1990"), "");
  assert.equal(aadhaarBirthMismatch("1990-05-14", "1990-05-14T00:00:00"), "");
  assert.equal(aadhaarBirthMismatch("1990-05-14", "15-05-1990"), "The date of birth does not match the Aadhaar record");
  assert.equal(aadhaarBirthMismatch("1990-05-14", ""), "", "a record with no date of birth has nothing to compare");
  const organization = { ...INDIVIDUAL, vendorType: "Organization", dateOfBirth: "" };
  assert.equal(validateVendorRequest(organization).yearEstablished, "Year of establishment is required");
  assert.equal(validateVendorRequest({ ...organization, yearEstablished: "1799" }).yearEstablished, "Enter a valid year");
  assert.equal(validateVendorRequest({ ...organization, yearEstablished: "2014" }).yearEstablished, undefined);
});

test("a GSTIN gives its PAN (characters 3–12) only when its check digit is right", async () => {
  const { gstinChecksumOk, panFromGstin } = await import("../server/services/vendor-request-rules.mjs");
  assert.equal(panFromGstin("24AAAGM0289C1ZP"), "AAAGM0289C");
  assert.equal(panFromGstin(" 29aqapp7250m1zc "), "AQAPP7250M");
  assert.equal(gstinChecksumOk("24AAAGM0289C1ZQ"), false, "one character off");
  assert.equal(panFromGstin("24AAAGM0289C1ZQ"), "", "a typo never fills a PAN");
  assert.equal(panFromGstin("24AAAGM0289C1Z"), "", "too short");
});

/* The demat service (POST { demat_account_id }), as it answered on 2026-10-16 for IN12345698171827
   (the record cut to the fields LAS reads, plus a few it must not pass on). */
const DEMAT_RECORD = {
  demat_account_id: "IN12345698171827",
  boid: "IN12345698171827",
  dp_id: "IN123456",
  client_id: "98171827",
  depository: "NSDL",
  first_holder_name: "Holder 1",
  first_holder_pan: "HCVPM5851H",
  bank_account_number: "123456789",
};
const dematBody = (records) => ({ service: "demat", found: records.length > 0, record_count: records.length, records, truncated: false, checked_at: "2026-10-16T14:40:22.335Z" });

test("DEMAT: asked by the Demat ID as demat_account_id; a malformed one is refused before anything is sent", () => {
  assert.deepEqual(verificationRequest("demat", " in1234 5698171827 "), { type: "DEMAT", number: "IN12345698171827", body: { demat_account_id: "IN12345698171827" } });
  assert.throws(() => verificationRequest("DEMAT", "IN-1234"), /Enter a valid Demat ID \(8–16 letters or digits\) before verifying/);
});

test("DEMAT: found with that Demat ID fills only the DP ID, BO ID and depository; otherwise nothing is filled", () => {
  assert.deepEqual(verificationResult("DEMAT", "IN12345698171827", ok(dematBody([DEMAT_RECORD]))), {
    type: "DEMAT",
    number: "IN12345698171827",
    verified: true,
    message: "Demat ID verified. The DP ID, BO ID and depository are filled in.",
    fill: { dpId: "IN123456", boId: "IN12345698171827", depository: "NSDL" },
  });
  const none = { type: "DEMAT", number: "IN12345698171827", verified: false, message: "No Demat details found for this Demat ID." };
  assert.deepEqual(verificationResult("DEMAT", "IN12345698171827", ok(dematBody([]))), none, "found false");
  assert.deepEqual(verificationResult("DEMAT", "IN12345698171827", ok({ ...dematBody([]), found: true })), none, "found, no records");
  assert.deepEqual(verificationResult("DEMAT", "IN12345698171827", ok(dematBody([{ ...DEMAT_RECORD, demat_account_id: "IN99999998171827" }]))), none, "no record with that ID");
  // A field the record lacks, or a depository other than CDSL/NSDL, is left out, never made up.
  assert.deepEqual(verificationResult("DEMAT", "IN12345698171827", ok(dematBody([{ ...DEMAT_RECORD, boid: null, depository: "BSE" }]))).fill, { dpId: "IN123456" });
  assert.throws(
    () => verificationResult("DEMAT", "IN12345698171827", { status: 400, body: { error: "Provide a valid demat account id.", fields: {} } }),
    (e) => e.status === 400 && e.message === "The Demat ID could not be verified: Provide a valid demat account id.",
  );
  for (const answer of [null, { status: 503, body: { error: "down" } }, ok({ unexpected: true })])
    assert.throws(() => verificationResult("DEMAT", "IN12345698171827", answer), (e) => e.status === 502 && /demat service did not answer/.test(e.message));
});
