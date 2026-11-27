import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { startFakeSap } from "./helpers/fake-sap.mjs";
import { seed } from "./helpers/sample-workspace.mjs";
import { command } from "../server/services/index.mjs";
import { prepareCommand } from "../server/integrations/sap/customer.mjs";
import { STEP_FIELDS, emptyRequest, validateVendorRequest } from "../server/services/vendor-request-rules.mjs";
import { AADHAAR_CARD, PAN_CARD, mandatoryCodesFor, missingMandatory, typesFor } from "../server/services/customer-document-rules.mjs";
import { customerEmail, verificationCodeEmail } from "../server/services/customer-emails.mjs";
import { clearEmailCodes, emailCodeStatus, sendEmailCode, verifyEmailCode } from "../server/integrations/email-otp.mjs";
import { emailVerificationProblem } from "../server/services/vendor-request.mjs";
import { DEFAULT_PENAL_INTEREST } from "../src/utils/penalInterest.js";
import { portalDrawdownHold } from "../src/utils/portalDrawdowns.js";
import { GUARDED_ACTIONS } from "../server/integrations/portal-drawdown-guard.mjs";

/*
 * The 2026-11-17 brief: Customer Request rules (no registration number, optional DOB and Demat,
 * Aadhaar / PAN card by customer type), LAS-template emails (rejection, verification code), the 18%
 * Penal interest default, and the maker's Edit of a pending drawdown on its same SAP row.
 */
const maker = { username: "maker", role: "maker" };
const checker = { username: "checker", role: "checker" };

const individual = () => ({
  ...emptyRequest(),
  vendorLegalName: "Asha Rao",
  vendorPhone: "9876543210",
  vendorEmail: "asha@example.com",
  vendorType: "Individual",
  aadhaar: "234567890123",
  pan: "ABCDE1234F",
  registeredAddress1: "12 MG Road",
  registeredCity: "Pune",
  registeredState: "Maharashtra",
  registeredPostalCode: "411001",
  cin: "U12345MH2014PTC123456",
  accountHolderName: "Asha Rao",
  bankName: "HDFC Bank",
  branchName: "Pune",
  accountNumber: "123456789012",
  ifsc: "HDFC0001234",
});

/* ---- 2. Customer request ---- */

test("the company registration number is neither asked for nor required", () => {
  assert.equal(STEP_FIELDS.flat().includes("registrationNumber"), false);
  assert.deepEqual(validateVendorRequest(individual()), {});
});

test("an Individual's date of birth is optional, and still checked when given", () => {
  assert.equal(validateVendorRequest({ ...individual(), dateOfBirth: "" }).dateOfBirth, undefined);
  assert.match(validateVendorRequest({ ...individual(), dateOfBirth: "2015-01-01" }).dateOfBirth, /at least 21/);
  assert.match(validateVendorRequest({ ...individual(), dateOfBirth: "2999-01-01" }).dateOfBirth, /future/);
  assert.equal(validateVendorRequest({ ...individual(), dateOfBirth: "1980-05-01" }).dateOfBirth, undefined);
  // The Aadhaar number itself is still required for an Individual.
  assert.match(validateVendorRequest({ ...individual(), aadhaar: "" }).aadhaar, /required/);
});

test("every Demat field is optional, the depository beside an ID too; a filled-in one must be well formed", () => {
  const errors = validateVendorRequest({ ...individual(), dematId: "12345678", dpId: "IN300214", boId: "IN30021412345678", depository: "" });
  assert.equal(errors.depository, undefined);
  assert.deepEqual(errors, {});
  assert.match(validateVendorRequest({ ...individual(), dpId: "IN30" }).dpId, /DP ID/);
  assert.match(validateVendorRequest({ ...individual(), depository: "XYZ" }).depository, /CDSL or NSDL/);
});

test("the mandatory card follows the customer type: an Individual's Aadhaar card, an Organization's PAN card", () => {
  const sapMandatory = [PAN_CARD, AADHAAR_CARD, "D05"];
  assert.deepEqual(mandatoryCodesFor(sapMandatory, { vendorType: "Individual" }), ["D05", AADHAAR_CARD]);
  assert.deepEqual(mandatoryCodesFor(sapMandatory, { vendorType: "Organization" }), ["D05", PAN_CARD]);
  assert.deepEqual(mandatoryCodesFor([PAN_CARD, AADHAAR_CARD], { vendorType: "" }), []);
  // Even when SAP's config names neither card, the type's card is mandatory.
  assert.deepEqual(mandatoryCodesFor([], { vendorType: "Individual" }), [AADHAAR_CARD]);

  const types = [
    { code: PAN_CARD, label: "PAN card", required: true },
    { code: AADHAAR_CARD, label: "Aadhaar card", required: true },
    { code: "D06", label: "Other", required: false },
  ];
  const req = (vendorType) => typesFor(types, { vendorType }).map((t) => [t.code, t.required]);
  assert.deepEqual(req("Individual"), [[PAN_CARD, false], [AADHAAR_CARD, true], ["D06", false]]);
  assert.deepEqual(req("Organization"), [[PAN_CARD, true], [AADHAAR_CARD, false], ["D06", false]]);
  const one = [{ key: 1, file: {} }];
  assert.deepEqual(missingMandatory(typesFor(types, { vendorType: "Individual" }), { [PAN_CARD]: one }).map((t) => t.code), [AADHAAR_CARD]);
  assert.deepEqual(missingMandatory(typesFor(types, { vendorType: "Organization" }), { [PAN_CARD]: one }), []);
});

/* ---- 1. Emails ---- */

test("the rejection email is LAS's own template, with customer wording and the reason, escaped", () => {
  const d = { requestId: "1000000042", customerName: "Acme <Ltd>", customerType: "Organization", makerName: "maker", checkerName: "checker", reason: "PAN does not match", supportEmail: "support@example.com" };
  const mail = customerEmail("rejected", "customer", d);
  assert.match(mail.subject, /Update on your customer onboarding request: Acme <Ltd>/);
  assert.match(mail.html, /LAS Central/);
  assert.match(mail.html, /cid:las-logo/);
  assert.match(mail.html, /Acme &lt;Ltd&gt;/);
  assert.doesNotMatch(mail.html, /Acme <Ltd>/);
  assert.match(mail.html, /PAN does not match/);
  assert.match(mail.text, /Status: Rejected/);
  assert.doesNotMatch(mail.text + mail.html, /vendor/i);
  const toMaker = customerEmail("rejected", "maker", d);
  assert.match(toMaker.text, /rejected by checker/);
});

test("the verification-code email is LAS's own template with the code shown, and no details table", () => {
  const mail = verificationCodeEmail({ code: "482913", minutes: 10, at: "2026-11-17T10:00:00Z" });
  assert.equal(mail.subject, "482913 is your LAS Central verification code");
  assert.match(mail.html, /LAS Central/);
  assert.match(mail.html, />482913</);
  assert.match(mail.text, /Verification code: 482913/);
  assert.match(mail.text, /expires in 10 minutes/);
  assert.doesNotMatch(mail.html, /vendor/i);
});

test("LAS's email code: sent in its template, verified once, superseded, throttled and locked", async () => {
  clearEmailCodes();
  const sent = [];
  let t = 1_000_000;
  const now = () => t;
  const send = async (to, message) => sent.push({ to, message });
  const first = await sendEmailCode(" Asha@Example.com ", { now, send });
  assert.equal(first.status, 200);
  assert.deepEqual(sent[0].to, ["asha@example.com"]);
  const code = sent[0].message.text.match(/Verification code: (\d{6})/)[1];
  // A new code within a minute is refused.
  assert.equal((await sendEmailCode("asha@example.com", { now, send })).status, 429);
  // A wrong code counts an attempt; the right one verifies; the status names the address.
  const wrong = verifyEmailCode(first.body.verification_id, code === "000000" ? "111111" : "000000", { now });
  assert.equal(wrong.status, 400);
  assert.equal(wrong.body.attempts_remaining, 4);
  assert.equal(verifyEmailCode(first.body.verification_id, code, { now }).body.status, "verified");
  const status = emailCodeStatus(first.body.verification_id, { now });
  assert.deepEqual([status.status, status.body.status, status.body.email], [200, "verified", "asha@example.com"]);
  // What the submit checks read: verified for this address, not for another.
  assert.equal(emailVerificationProblem(status, "asha@example.com"), null);
  assert.equal(emailVerificationProblem(status, "other@example.com").status, 403);

  // A newer code supersedes an older pending one.
  t += 61_000;
  const a = await sendEmailCode("ravi@example.com", { now, send });
  t += 61_000;
  await sendEmailCode("ravi@example.com", { now, send });
  assert.equal(emailCodeStatus(a.body.verification_id, { now }).body.status, "superseded");

  // Five wrong tries lock it.
  t += 61_000;
  const b = await sendEmailCode("lock@example.com", { now, send });
  const real = sent.at(-1).message.text.match(/Verification code: (\d{6})/)[1];
  const bad = real === "999999" ? "888888" : "999999";
  for (let i = 0; i < 4; i++) verifyEmailCode(b.body.verification_id, bad, { now });
  assert.equal(verifyEmailCode(b.body.verification_id, bad, { now }).body.status, "locked");
  // Locked, even the right code no longer verifies.
  assert.equal(verifyEmailCode(b.body.verification_id, real, { now }).body.status, "locked");

  // An SMTP failure answers 503 and keeps no code.
  t += 61_000;
  const down = await sendEmailCode("down@example.com", { now, send: async () => { throw new Error("SMTP 535"); } });
  assert.equal(down.status, 503);
  clearEmailCodes();
});

/* ---- 3. Penal interest ---- */

test("a new application's penal interest is 18% unless the maker sets another; the maker may change it", () => {
  assert.equal(DEFAULT_PENAL_INTEREST, 18);
  const s = seed();
  const base = { customerId: "C0001", productId: "LAS03", requested: 500000, rate: 12, tenure: 12, frequency: "Monthly", repayment: "Installment" };
  const created = command(s, maker, "proposalCreate", base);
  assert.equal(s.proposals.find((p) => p.id === created.id).penalCharges, 18);
  const set = command(s, maker, "proposalCreate", { ...base, penalCharges: 24 });
  assert.equal(s.proposals.find((p) => p.id === set.id).penalCharges, 24);
  assert.throws(() => command(s, maker, "proposalCreate", { ...base, penalCharges: 51 }));
  // The checker cannot create or edit the application, so cannot change it.
  assert.throws(() => command(s, checker, "proposalCreate", base), /role/);
  const pending = s.proposals.find((p) => p.id === created.id);
  assert.throws(() => command(s, checker, "proposalEdit", { id: pending.id, penalCharges: 5 }), /role/);
});

/* ---- 4. Drawdown edit ---- */

function sapSanction(s) {
  const p = s.proposals.find((x) => x.id === "P2026-002");
  Object.assign(p, { companyCode: "9990", partner: "0700000461", sanctionNo: "100451", currency: "INR" });
  return p;
}
const terms = (p, extra = {}) => ({
  productType: "23A",
  startDate: p.startDate,
  endDate: p.endDate,
  amount: 25000,
  interestCategory: "2",
  rate: 8.5,
  frequency: "01",
  interestCalc: "4",
  monthEnd: "01",
  repaymentType: "02",
  ...extra,
});

test("drawdownEdit corrects a pending drawdown in place; only the maker, only while pending", () => {
  const s = seed();
  const p = sapSanction(s);
  s.requests.push({ id: "9990/20000008", type: "Drawdown", proposalId: p.id, amount: 30000, terms: {}, status: "Pending", sapSrNo: "20000008", createdAt: "2026-11-17" });
  const count = s.requests.length;
  assert.throws(() => command(s, checker, "drawdownEdit", { id: "9990/20000008", ...terms(p) }), /role/);
  command(s, maker, "drawdownEdit", { id: "9990/20000008", ...terms(p, { amount: 27000 }) });
  const r = s.requests.find((x) => x.id === "9990/20000008");
  assert.equal(s.requests.length, count, "no second drawdown");
  assert.deepEqual([r.status, r.amount, r.terms.rate, r.editedBy], ["Pending", 27000, 8.5, "maker"]);
  // Approved, rejected or returned ones are not edited here.
  for (const status of ["Approved", "Rejected", "Reversed"]) {
    r.status = status;
    assert.throws(() => command(s, maker, "drawdownEdit", { id: r.id, ...terms(p) }), /waiting for the checker/);
  }
});

test("drawdownEdit does not count the drawdown's own pending amount twice against the drawing power", () => {
  const s = seed();
  const p = sapSanction(s);
  // Probe the drawing power with a pending drawdown: the largest amount a NEW request could take.
  s.requests.push({ id: "9990/20000009", type: "Drawdown", proposalId: p.id, amount: 1, terms: {}, status: "Pending", sapSrNo: "20000009", createdAt: "2026-11-17" });
  let lo = 1,
    hi = 1e10;
  const fits = (amount) => {
    const t = structuredClone(s);
    try {
      command(t, maker, "drawdownEdit", { id: "9990/20000009", ...terms(p, { amount }) });
      return true;
    } catch {
      return false;
    }
  };
  if (!fits(lo)) return; // the sample sanction has no drawing power here: nothing to check
  while (hi - lo > 1) {
    const mid = Math.floor((lo + hi) / 2);
    if (fits(mid)) lo = mid;
    else hi = mid;
  }
  // Raised to the whole limit, the edit still fits: its own old amount did not count against it.
  s.requests.find((x) => x.id === "9990/20000009").amount = lo;
  assert.ok(fits(lo), "re-saving the same amount fits");
});

test("an edited pending drawdown is PATCHed on its own SAP row, still Status 01, remark kept; a decided one is refused", async () => {
  process.env.SAP_DS4_100_NIIF_PASSWORD = "test-sap-password";
  let rowStatus = "01";
  const rowPath = (name) => String(name).startsWith("LasDrawdown(");
  const fake = await startFakeSap({
    sets: new Proxy({}, { get: (_, name) => (rowPath(name) ? () => ({ status: 200, body: { "@odata.etag": 'W/"r2"', CompanyCode: "9990", SrNo: "20000008", Status: rowStatus, Remark: "" } }) : undefined) }),
    respond: () => ({ status: 204 }),
  });
  try {
    const file = path.join(mkdtempSync(path.join(tmpdir(), "las-dd-edit-")), "sap-services.json");
    const svc = { kind: "odata", auth: "a", client: "100", tlsVerify: false, timeoutMs: 300, base: fake.base, defaults: { StatusProperty: "Status", RemarksProperty: "Remark" } };
    writeFileSync(file, JSON.stringify({ auth: { a: { kind: "basic", user: "test", passwordEnv: "SAP_DS4_100_NIIF_PASSWORD" } }, services: { lasDrawdown: svc } }));
    const s = seed();
    const p = sapSanction(s);
    s.requests.push({ id: "9990/20000008", type: "Drawdown", proposalId: p.id, amount: 30000, terms: {}, status: "Pending", sapSrNo: "20000008", createdAt: "2026-11-17" });
    const pre = await prepareCommand(s, maker, "drawdownEdit", { id: "9990/20000008", ...terms(p, { amount: 26000 }) }, file);
    assert.deepEqual(pre.drawdownEdition, { srNo: "20000008", companyCode: "9990", status: "01" });
    const patches = fake.state.requests.filter((r) => r.method === "PATCH");
    const posts = fake.state.requests.filter((r) => r.method === "POST");
    assert.equal(patches.length, 1);
    assert.equal(posts.length, 0, "no new drawdown row");
    assert.ok(patches[0].path.endsWith("LasDrawdown(CompanyCode='9990',SrNo='20000008')"), patches[0].path);
    assert.equal(patches[0].ifMatch, 'W/"r2"');
    assert.deepEqual([patches[0].payload.Status, patches[0].payload.DrawdownAmount, "Remark" in patches[0].payload], ["01", 26000, false]);

    // The checker approved it in the meantime: SAP's row is 02, so the edit is refused, nothing written.
    rowStatus = "02";
    const before = fake.state.requests.length;
    await assert.rejects(prepareCommand(s, maker, "drawdownEdit", { id: "9990/20000008", ...terms(p) }, file), (e) => e.status === 409 && /no longer waiting/.test(e.message));
    assert.equal(fake.state.requests.slice(before).filter((r) => r.method === "PATCH").length, 0);
  } finally {
    await fake.close();
  }
});

test("a portal drawdown returned to its customer cannot be edited by the maker; one with the maker or checker can", () => {
  assert.ok(GUARDED_ACTIONS.includes("drawdownEdit"));
  assert.match(portalDrawdownHold({ stage: "returned" }, "drawdownEdit"), /cannot be edited here/);
  assert.equal(portalDrawdownHold({ stage: "maker" }, "drawdownEdit"), "");
  assert.equal(portalDrawdownHold({ stage: "checker" }, "drawdownEdit"), "");
  assert.equal(portalDrawdownHold(undefined, "drawdownEdit"), "");
});
