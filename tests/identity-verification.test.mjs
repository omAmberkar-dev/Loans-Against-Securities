import "./helpers/portal-env.mjs";
import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { mask, namesAgree, verificationRequest, verificationResult } from "../server/services/identity-verification.mjs";
import { callVerification, serviceUrl } from "../server/integrations/identity-verification.mjs";
import { submitVendorRequest, verifyIdentity } from "../server/controllers/vendor-request.controller.mjs";
import { checkNewRequest } from "../server/integrations/vendor-checks.mjs";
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
  assert.deepEqual(refused("VOTER", "X"), [400, 'Unknown verification "VOTER": use PAN, GSTIN, AADHAAR, DEMAT, UDYAM or BANK.']);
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
  writeFileSync(file, JSON.stringify({ PAN: "https://tpi.test/api/pan/verify", GSTIN: "https://tpi.test/api/gstin/verify", AADHAAR: "https://tpi.test/api/aadhaar/verify", UDYAM: "https://tpi.test/api/v1/verify/udyam", BANK: "https://tpi.test/api/v1/verify/bank-account" }));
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

/* The Udyam and bank account services (POST { udyam_number } / { account_number }), as they answered on
   2026-11-23 (the records cut to the fields LAS reads, plus the ones it must not pass on). */
const BANK_RECORD = {
  ifsc: "HDFC0000123",
  account_number: "50200012345678",
  account_type: "CURRENT",
  account_status: "ACTIVE",
  account_holder_name: "Tarang Capital Holdings Pvt Ltd",
  holder_pan: "AAKCT1234Q",
  bank_name: "HDFC Bank Ltd",
  branch_name: "Nariman Point, Mumbai",
  verification_status: "VERIFIED",
  bank_response: "Verified",
};
const UDYAM_RECORD = {
  udyam_number: "UDYAM-MH-00-0000001",
  registration_status: "ACTIVE",
  enterprise_name: "Sunrise Engineering Works",
  pan: "AAAAA1234A",
  organisation_type: "PROPRIETORSHIP",
  enterprise_type: "MICRO",
  email: "sunrise@example.com",
  mobile: "9876543210",
  address_line1: "12 Industrial Estate",
  city: "Mumbai",
  state: "Maharashtra",
  pincode: "400001",
};
const recordsBody = (service, records, over = {}) => ({
  service,
  verified: records.length > 0,
  message: "ok",
  found: records.length > 0,
  record_count: records.length,
  records,
  truncated: false,
  checked_at: "2026-11-23T10:00:00.000Z",
  ...over,
});
const bankBody = (records = [BANK_RECORD], over) => recordsBody("bank_account", records, over);
const udyamBody = (records = [UDYAM_RECORD], over) => recordsBody("udyam", records, over);
const BANK_CONTEXT = { ifsc: "HDFC0000123", accountHolderName: "Tarang Capital Holdings Private Limited", pan: "AAKCT1234Q" };

test("UDYAM and BANK: asked by udyam_number / account_number, normalized (spaces out and capitals; digits only), a malformed one refused before anything is sent", () => {
  assert.deepEqual(verificationRequest("udyam", " udyam-mh-00 -0000001 "), { type: "UDYAM", number: "UDYAM-MH-00-0000001", body: { udyam_number: "UDYAM-MH-00-0000001" } });
  assert.deepEqual(verificationRequest("BANK", " 5020 0012-3456 78 "), { type: "BANK", number: "50200012345678", body: { account_number: "50200012345678" } });
  const refused = (t, v) => {
    try {
      verificationRequest(t, v);
    } catch (e) {
      return [e.status, e.message];
    }
  };
  assert.deepEqual(refused("UDYAM", "UDYAM-MH-00-000001"), [400, "Enter a valid Udyam registration number, e.g. UDYAM-MH-12-1234567 before verifying."]);
  assert.equal(refused("UDYAM", "MH-00-0000001")[0], 400);
  assert.deepEqual(refused("BANK", "12345"), [400, "Enter a valid 6–17 digit account number before verifying."]);
  assert.equal(refused("BANK", "123456789012345678")[0], 400, "18 digits");
  assert.equal(refused("BANK", "")[0], 400);
});

test("namesAgree: PVT = PRIVATE, LTD = LIMITED, M/S and punctuation ignored; equal, one inside the other, or half the significant words shared", () => {
  assert.equal(namesAgree("M/s. Tarang Capital Holdings Pvt. Ltd.", "TARANG CAPITAL HOLDINGS PRIVATE LIMITED"), true);
  assert.equal(namesAgree("Tarang Capital", "Tarang Capital Holdings Pvt Ltd"), true, "one inside the other");
  assert.equal(namesAgree("Tarang Holdings", "Tarang Capital Holdings Pvt Ltd"), true, "two of the three significant words");
  assert.equal(namesAgree("Sharma Rajesh Kumar", "Rajesh Sharma"), true, "more than half of the words, in another order");
  assert.equal(namesAgree("Acme Foo Pvt Ltd", "Zeta Bar Private Limited"), false, "sharing only PRIVATE LIMITED is not a match");
  assert.equal(namesAgree("Tarang Capital", "Tarang Holdings Services Pvt Ltd"), false, "one of three");
  assert.equal(namesAgree("", "Tarang"), false);
  assert.equal(namesAgree("Tarang", ""), false);
});

test("BANK verified: an ACTIVE record of that account whose IFSC, holder name (tolerantly) and PAN agree; only verified and a message are given", () => {
  const r = verificationResult("BANK", "50200012345678", ok(bankBody()), BANK_CONTEXT);
  assert.deepEqual(r, { type: "BANK", number: "50200012345678", verified: true, message: "Bank account verified." });
  // The record's details never reach the screen, verified or not.
  for (const result of [r, verificationResult("BANK", "50200012345678", ok(bankBody()), { ...BANK_CONTEXT, accountHolderName: "Someone Else" })]) {
    const shown = JSON.stringify(result);
    for (const secret of ["Tarang", "AAKCT1234Q", "HDFC0000123", "Nariman", "CURRENT", "records", "fill"]) assert.equal(shown.includes(secret), false, secret);
  }
  // The status in any case; the IFSC and PAN in any case.
  assert.equal(verificationResult("BANK", "50200012345678", ok(bankBody([{ ...BANK_RECORD, account_status: "active", ifsc: "hdfc0000123" }])), { ...BANK_CONTEXT, pan: "aakct1234q" }).verified, true);
  // The record asked for is picked out of several.
  assert.equal(verificationResult("BANK", "50200012345678", ok(bankBody([{ ...BANK_RECORD, account_number: "999999999999" }, BANK_RECORD])), BANK_CONTEXT).verified, true);
  // A PAN on either side missing: nothing to compare.
  assert.equal(verificationResult("BANK", "50200012345678", ok(bankBody([{ ...BANK_RECORD, holder_pan: "" }])), BANK_CONTEXT).verified, true);
  assert.equal(verificationResult("BANK", "50200012345678", ok(bankBody()), { ...BANK_CONTEXT, pan: "" }).verified, true);
});

test("BANK not verified: no record, another account's, not found, not verified, inactive, IFSC, holder name or PAN not matching; the record is never quoted", () => {
  const no = (answer, context = BANK_CONTEXT) => verificationResult("BANK", "50200012345678", answer, context);
  const refusal = (message) => ({ type: "BANK", number: "50200012345678", verified: false, message });
  assert.deepEqual(no(ok(bankBody([]))), refusal("No record was found for this bank account."));
  assert.deepEqual(no(ok(bankBody([{ ...BANK_RECORD, account_number: "999999999999" }]))), refusal("No record was found for this bank account."), "a record of another account");
  assert.deepEqual(no(ok(bankBody([BANK_RECORD], { found: false }))), refusal("No record was found for this bank account."), "found false");
  assert.deepEqual(no(ok(bankBody([BANK_RECORD], { verified: false }))), refusal("No record was found for this bank account."), "verified false");
  assert.deepEqual(no(ok(bankBody([{ ...BANK_RECORD, account_status: "CLOSED" }]))), refusal("This bank account is not active."));
  assert.deepEqual(no(ok(bankBody([{ ...BANK_RECORD, account_status: undefined }]))), refusal("This bank account is not active."));
  assert.deepEqual(no(ok(bankBody()), { ...BANK_CONTEXT, ifsc: "HDFC0009999" }), refusal("The IFSC code does not match the bank's record."));
  assert.deepEqual(no(ok(bankBody()), { ...BANK_CONTEXT, accountHolderName: "Sunrise Engineering Works" }), refusal("The account holder name does not match the bank's record."));
  assert.deepEqual(no(ok(bankBody()), { ...BANK_CONTEXT, pan: "ABCDE1234F" }), refusal("The PAN on this bank account does not match the customer's PAN."));
  // The IFSC and the holder name must be entered to verify at all; no context at all is the same.
  const asked = refusal("Enter the IFSC code and the account holder name, then verify the account.");
  assert.deepEqual(no(ok(bankBody()), { ...BANK_CONTEXT, ifsc: "" }), asked);
  assert.deepEqual(no(ok(bankBody()), { ...BANK_CONTEXT, accountHolderName: "  " }), asked);
  assert.deepEqual(no(ok(bankBody()), {}), asked);
  assert.deepEqual(no(ok(bankBody()), null), asked);
});

test("BANK: a refusal with its reason is passed on (4xx); no answer, a 5xx or a body that is not the service's: 502, so the check fails closed", () => {
  assert.throws(
    () => verificationResult("BANK", "50200012345678", { status: 400, body: { error: "account_number must be 6 to 17 digits" } }, BANK_CONTEXT),
    (e) => e.status === 400 && e.message === "The bank account number could not be verified: account_number must be 6 to 17 digits",
  );
  for (const answer of [null, { status: 503, body: { error: "down" } }, { status: 500, body: {} }, ok({ unexpected: true }), ok({ found: true, records: [BANK_RECORD] })])
    assert.throws(() => verificationResult("BANK", "50200012345678", answer, BANK_CONTEXT), (e) => e.status === 502 && /bank account number could not be verified right now/.test(e.message));
});

test("UDYAM: verified for an ACTIVE record of that number whose PAN, when both are given, is the customer's; only verified and a message are given", () => {
  const udyam = (answer, context = { pan: "AAAAA1234A" }) => verificationResult("UDYAM", "UDYAM-MH-00-0000001", answer, context);
  const refusal = (message) => ({ type: "UDYAM", number: "UDYAM-MH-00-0000001", verified: false, message });
  const r = udyam(ok(udyamBody()));
  assert.deepEqual(r, { type: "UDYAM", number: "UDYAM-MH-00-0000001", verified: true, message: "Udyam registration number verified." });
  for (const secret of ["Sunrise", "AAAAA1234A", "MICRO", "Mumbai", "sunrise@example.com", "9876543210", "records", "fill"]) assert.equal(JSON.stringify(r).includes(secret), false, secret);
  // The record's number as the service writes it (lower case), the status in any case, a PAN in any case.
  assert.equal(udyam(ok(udyamBody([{ ...UDYAM_RECORD, udyam_number: "udyam-mh-00-0000001", registration_status: "Active" }])), { pan: "aaaaa1234a" }).verified, true);
  // No PAN on either side: nothing to compare.
  assert.equal(udyam(ok(udyamBody()), {}).verified, true);
  assert.equal(udyam(ok(udyamBody()), null).verified, true);
  assert.equal(udyam(ok(udyamBody([{ ...UDYAM_RECORD, pan: "" }]))).verified, true);
  assert.deepEqual(udyam(ok(udyamBody()), { pan: "ABCDE1234F" }), refusal("The PAN on this Udyam registration does not match the customer's PAN."));
  assert.deepEqual(udyam(ok(udyamBody([{ ...UDYAM_RECORD, registration_status: "CANCELLED" }]))), refusal("This Udyam registration is not active."));
  assert.deepEqual(udyam(ok(udyamBody([]))), refusal("No record was found for this Udyam registration number."));
  assert.deepEqual(udyam(ok(udyamBody([{ ...UDYAM_RECORD, udyam_number: "UDYAM-MH-00-0000002" }]))), refusal("No record was found for this Udyam registration number."));
  assert.deepEqual(udyam(ok(udyamBody([UDYAM_RECORD], { found: false }))), refusal("No record was found for this Udyam registration number."));
  assert.deepEqual(udyam(ok(udyamBody([UDYAM_RECORD], { verified: false }))), refusal("No record was found for this Udyam registration number."));
  assert.throws(
    () => udyam({ status: 404, body: { message: "Udyam number not recognised" } }),
    (e) => e.status === 400 && /could not be verified: Udyam number not recognised/.test(e.message),
  );
  for (const answer of [null, { status: 502, body: {} }, ok({ nothing: 1 })]) assert.throws(() => udyam(answer), (e) => e.status === 502);
});

test("POST /api/verification BANK / UDYAM: the number reaches the service as its field, the context stays on the server, and only verified and a message come back", async () => {
  const s = sandbox((url) => ({ body: url.endsWith("/bank-account") ? bankBody() : udyamBody() }));
  try {
    const a = reply();
    await verifyIdentity({ req: bodyReq({ type: "BANK", value: "5020 0012 345678", context: BANK_CONTEXT }), res: a.res });
    assert.equal(a.out.status, 200);
    assert.deepEqual(a.out.body, { type: "BANK", number: "50200012345678", verified: true, message: "Bank account verified." });
    assert.deepEqual(s.sent.at(-1), { url: "https://tpi.test/api/v1/verify/bank-account", method: "POST", body: { account_number: "50200012345678" } });
    // The context is compared here, never sent on: a holder name that does not match is not verified.
    const b = reply();
    await verifyIdentity({ req: bodyReq({ type: "BANK", value: "50200012345678", context: { ...BANK_CONTEXT, accountHolderName: "Nobody" } }), res: b.res });
    assert.deepEqual([b.out.status, b.out.body.verified, b.out.body.message], [200, false, "The account holder name does not match the bank's record."]);
    assert.deepEqual(Object.keys(s.sent.at(-1).body), ["account_number"]);
    const c = reply();
    await verifyIdentity({ req: bodyReq({ type: "udyam", value: "udyam-mh-00-0000001", context: { pan: "AAAAA1234A" } }), res: c.res });
    assert.deepEqual(c.out.body, { type: "UDYAM", number: "UDYAM-MH-00-0000001", verified: true, message: "Udyam registration number verified." });
    assert.deepEqual(s.sent.at(-1), { url: "https://tpi.test/api/v1/verify/udyam", method: "POST", body: { udyam_number: "UDYAM-MH-00-0000001" } });
    // A malformed number never reaches the service.
    const sentBefore = s.sent.length;
    await assert.rejects(verifyIdentity({ req: bodyReq({ type: "BANK", value: "12", context: BANK_CONTEXT }), res: reply().res }), (e) => e.status === 400);
    assert.equal(s.sent.length, sentBefore);
  } finally {
    s.restore();
  }
  // The service out of reach: 502, nothing verified.
  const down = sandbox(() => null);
  try {
    await assert.rejects(verifyIdentity({ req: bodyReq({ type: "BANK", value: "50200012345678", context: BANK_CONTEXT }), res: reply().res }), (e) => e.status === 502);
  } finally {
    down.restore();
  }
});

/* What Send request runs on the server (checkNewRequest) for a new Individual's request, valid in
   every other way: the services it asked, in order. */
async function newRequestChecks(values, { bank, udyam } = {}) {
  const s = sandbox((url) =>
    url.includes("/email-verification/")
      ? { body: { status: "verified", email: "maker@example.com" } }
      : url.includes("/aadhaar/")
        ? { body: { verified: true, data: { name: "Test Person 1", birth_date: "14-05-1990" } } }
        : url.endsWith("/bank-account")
          ? { body: bank ?? bankBody([{ ...BANK_RECORD, account_number: "123456789012", account_holder_name: "Test Person 1", holder_pan: "ABCDE1234F", ifsc: "HDFC0001234" }]) }
          : url.endsWith("/udyam")
            ? { body: udyam ?? udyamBody([{ ...UDYAM_RECORD, pan: "ABCDE1234F" }]) }
            : { body: PAN_OK },
  );
  try {
    await checkNewRequest({ values, verificationId: "v1", phoneVerificationId: await phoneVerified(values) });
    return s.sent.map((x) => new URL(x.url).pathname.split("/").pop());
  } finally {
    s.restore();
  }
}
const NO_BANK = { accountNumber: "", accountHolderName: "", ifsc: "", bankName: "", branchName: "" };

test("Send request: a bank account number that is entered must verify (422); a blank one is never checked", async () => {
  // Entered and verified: checked, with the IFSC, holder name and PAN of the request.
  assert.deepEqual((await newRequestChecks(INDIVIDUAL)).slice(-1), ["bank-account"]);
  // Entered but not verified, whatever the reason: refused, with the reason.
  await assert.rejects(
    newRequestChecks(INDIVIDUAL, { bank: bankBody([]) }),
    (e) => e.status === 422 && e.message === "The bank account could not be verified: No record was found for this bank account.",
  );
  await assert.rejects(
    newRequestChecks(INDIVIDUAL, { bank: bankBody([{ ...BANK_RECORD, account_number: "123456789012", account_status: "CLOSED" }]) }),
    (e) => e.status === 422 && /This bank account is not active/.test(e.message),
  );
  await assert.rejects(newRequestChecks({ ...INDIVIDUAL, ifsc: "HDFC0009999" }), (e) => e.status === 422 && /IFSC code does not match/.test(e.message));
  await assert.rejects(newRequestChecks({ ...INDIVIDUAL, accountHolderName: "Somebody Else" }), (e) => e.status === 422 && /account holder name does not match/.test(e.message));
  // Blank (or only spaces): the bank service is not even asked, and the request passes as it did.
  for (const blank of ["", "   "]) {
    const asked = await newRequestChecks({ ...INDIVIDUAL, ...NO_BANK, accountNumber: blank });
    assert.equal(asked.includes("bank-account"), false);
    assert.equal(asked.includes("udyam"), false);
  }
});

test("Send request: a Udyam number that is entered (MSME status Registered) must verify (422); a blank one, or one while not Registered, is never checked", async () => {
  const registered = { ...INDIVIDUAL, ...NO_BANK, msmeStatus: "Registered", cin: "", udyamNumber: "UDYAM-MH-00-0000001" };
  assert.deepEqual((await newRequestChecks(registered)).slice(-1), ["udyam"]);
  await assert.rejects(
    newRequestChecks(registered, { udyam: udyamBody([]) }),
    (e) => e.status === 422 && e.message === "The Udyam registration number could not be verified: No record was found for this Udyam registration number.",
  );
  await assert.rejects(
    newRequestChecks(registered, { udyam: udyamBody([{ ...UDYAM_RECORD, pan: "AAAAA1234A" }]) }),
    (e) => e.status === 422 && /does not match the customer's PAN/.test(e.message),
  );
  // Blank: not checked (its own rule, required while Registered, is the form's and unchanged).
  assert.equal((await newRequestChecks({ ...registered, udyamNumber: "" })).includes("udyam"), false);
  // Not Registered: a number left in the field is not checked.
  assert.equal((await newRequestChecks({ ...registered, msmeStatus: "Not registered", cin: "U12345MH2014PTC123456" })).includes("udyam"), false);
  // The shared rules are as they were: neither is mandatory by this check, Udyam is required only while Registered.
  const { validateVendorRequest } = await import("../server/services/vendor-request-rules.mjs");
  const blank = { ...INDIVIDUAL, ...NO_BANK };
  for (const name of ["accountNumber", "accountHolderName", "ifsc", "bankName", "branchName"]) assert.equal(validateVendorRequest(blank)[name], undefined, name);
  assert.equal(validateVendorRequest({ ...blank, msmeStatus: "Registered", udyamNumber: "" }).udyamNumber, "Udyam registration number is required");
  assert.equal(validateVendorRequest({ ...blank, msmeStatus: "Not registered", udyamNumber: "" }).udyamNumber, undefined);
});
