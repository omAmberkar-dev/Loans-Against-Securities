import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { startFakeSap } from "./helpers/fake-sap.mjs";
import { buildCustomerPayload, customerFromRequest, prepareCommand } from "../server/integrations/sap/customer.mjs";
import { seed } from "../server/workspace/seed.mjs";
import { command } from "../server/services/index.mjs";
import { emptyRequest } from "../server/services/vendor-request-rules.mjs";

/*
 * The SAP business partner a checker's Approve of a Request customer account request creates
 * (prepareCommand -> createCustomer, then the customerRequestApprove command), against a fake
 * SAP gateway: nothing here reaches a real system. Checks what is sent, that the request is
 * approved only after SAP has the partner, and that no failure, timeout, retry or double-click
 * can create a second one.
 */
const maker = { username: "maker", role: "maker" };
const checker = { username: "checker", role: "checker" };
const values = (over = {}) => ({
  ...emptyRequest(),
  vendorLegalName: "Acme Industries Private Limited",
  vendorPhone: "9876543210",
  vendorEmail: "ops@acme.example",
  vendorType: "Organization",
  yearEstablished: "2014",
  registrationNumber: "U12345MH2014PTC123456",
  cin: "U12345MH2014PTC123456",
  pan: "ABCDE1234F",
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
  ...over,
});
function pendingRequest(over) {
  const s = seed();
  const { id } = command(s, maker, "customerRequestSubmit", { values: values(over), documents: {} });
  return { s, id, request: s.customerRequests.find((r) => r.id === id) };
}
function fakeSapConfig(fake) {
  const dir = mkdtempSync(path.join(tmpdir(), "las-sap-req-"));
  const file = path.join(dir, "sap-services.json");
  writeFileSync(
    file,
    JSON.stringify({
      auth: { "sap-ds4": { kind: "basic", systemId: "TEST", user: "test", passwordEnv: "SAP_DS4_100_NIIF_PASSWORD" } },
      services: {
        bp: { kind: "odata", auth: "sap-ds4", client: "100", tlsVerify: false, timeoutMs: 300, base: fake.base },
        bankMaster: { kind: "odata", auth: "sap-ds4", client: "100", tlsVerify: false, timeoutMs: 300, base: fake.base },
        bpSiAuth: { kind: "odata", auth: "sap-ds4", client: "100", tlsVerify: false, timeoutMs: 300, base: fake.base },
      },
    }),
  );
  return file;
}
async function live(t, options, run) {
  process.env.SAP_MODE = "live";
  process.env.SAP_DS4_100_NIIF_PASSWORD = "test-sap-password";
  const fake = await startFakeSap(options);
  t.after(async () => {
    await fake.close();
    delete process.env.SAP_DS4_100_NIIF_PASSWORD;
    process.env.SAP_MODE = "simulation";
  });
  return run(fake, fakeSapConfig(fake));
}
const approve = (s, id, configPath, user = checker) =>
  prepareCommand(s, user, "customerRequestApprove", { id }, configPath).then((pre) => ({
    pre,
    result: command(s, user, "customerRequestApprove", { id }, pre),
  }));

test("Approve creates one FLCU00 customer partner, keyed by the request id, and keeps the SAP number beside it", async (t) =>
  live(t, {}, async (fake, config) => {
    const { s, id, request } = pendingRequest();
    const { pre } = await approve(s, id, config);
    assert.equal(fake.state.posts.length, 1);
    const sent = fake.state.posts[0];
    // The roles LAS's working customer has (bp-roles.mjs): FI customer and Treasury, never the vendor's FLVN00.
    assert.deepEqual(
      sent.to_BusinessPartnerRole.results.map((r) => r.BusinessPartnerRole),
      ["FLCU00", "TR0150", "TR0151", "CMMF03", "FLVN00"],
    );
    assert.equal(sent.BusinessPartnerIDByExtSystem, id, "the LAS request id is the idempotency key");
    assert.equal(sent.to_BusinessPartnerAddress.results[0].Region, "13");
    assert.deepEqual(sent.to_BusinessPartnerTax.results, [
      { BPTaxType: "IN2", BPTaxNumber: "ABCDE1234F" },
      { BPTaxType: "IN3", BPTaxNumber: "27ABCDE1234F1Z5" },
    ]);
    assert.equal(pre.sapCustomer, "300000001");
    assert.equal(request.status, "Approved");
    assert.equal(request.sapCustomer, "300000001");
    assert.equal(request.sapStatus, "Created");
    assert.equal(request.id, id, "the request id is not replaced by the SAP number");
    assert.ok(s.audit.some((a) => a.action === "SAP_CUSTOMER_CREATED" && a.entity === id));
  }));

test("an SAP refusal leaves the request Pending, with SAP's message", async (t) =>
  live(t, { failWith: "Region is required" }, async (fake, config) => {
    const { s, id, request } = pendingRequest();
    await assert.rejects(() => approve(s, id, config), /Region is required/);
    assert.equal(request.status, "Pending");
    assert.equal(request.sapCustomer, undefined);
  }));

test("a timeout after SAP committed adopts that partner instead of creating another", async (t) =>
  live(t, { hangPost: true }, async (fake, config) => {
    const { s, id, request } = pendingRequest();
    const { pre } = await approve(s, id, config);
    assert.equal(fake.state.writes, 1, "one write, never a repost");
    assert.equal(pre.adopted, true);
    assert.equal(request.sapStatus, "Adopted");
    assert.equal(request.sapCustomer, "300000777");
  }));

test("a double click is refused while the first is in flight: one partner", async (t) =>
  live(t, { hangPost: true }, async (fake, config) => {
    const { s, id } = pendingRequest();
    const first = prepareCommand(s, checker, "customerRequestApprove", { id }, config);
    await assert.rejects(() => prepareCommand(s, checker, "customerRequestApprove", { id }, config), /already in progress/);
    await first;
    assert.equal(fake.state.writes, 1);
  }));

test("a retry after SAP succeeded but the save failed finds the partner by the request id", async (t) =>
  live(t, {}, async (fake, config) => {
    const { s, id, request } = pendingRequest();
    await prepareCommand(s, checker, "customerRequestApprove", { id }, config); // SAP made it; the save never happened
    assert.equal(request.status, "Pending");
    const { pre } = await approve(s, id, config); // the retry
    assert.equal(fake.state.posts.length, 1, "no second partner");
    assert.equal(pre.adopted, true);
    assert.equal(request.status, "Approved");
  }));

test("the new partner is authorized for Securities and Money Market in company code 9990", async (t) =>
  live(t, {}, async (fake, config) => {
    const { s, id, request } = pendingRequest();
    await approve(s, id, config);
    assert.deepEqual(fake.state.siAuth, [
      { BusinessPartner: "300000001", CompanyCode: "9990", ContractType: "2" },
      { BusinessPartner: "300000001", CompanyCode: "9990", ContractType: "5" },
    ]);
    assert.equal(request.status, "Approved");
  }));

test("an SI authorization SAP refuses leaves the request Pending; Approve again reuses the partner and completes it", async (t) =>
  live(t, { siFail: { status: 400, body: { error: { code: "ZFS_TRM_MSG/085", message: "Business partner 300000001 does not exist" } } } }, async (fake, config) => {
    const { s, id, request } = pendingRequest();
    await assert.rejects(() => approve(s, id, config), /did not authorize it for Securities in company code 9990.*does not exist/);
    assert.equal(request.status, "Pending");
    delete fake.state.siFail;
    const { pre } = await approve(s, id, config);
    assert.equal(fake.state.posts.length, 1, "no second partner");
    assert.equal(pre.adopted, true);
    assert.deepEqual(fake.state.siAuth.slice(-2).map((p) => p.ContractType), ["2", "5"]);
    assert.equal(request.status, "Approved");
  }));

test("a request that already carries its SAP number adopts it without a call", async (t) =>
  live(t, {}, async (fake, config) => {
    const { s, id, request } = pendingRequest();
    request.sapCustomer = "1000000042";
    const { pre } = await approve(s, id, config);
    assert.deepEqual(pre, { sapCustomer: "1000000042", adopted: true });
    assert.equal(fake.state.writes, 0);
  }));

test("nobody but a different checker reaches SAP", async (t) =>
  live(t, {}, async (fake, config) => {
    const { s, id } = pendingRequest();
    for (const user of [maker, { username: "auditor", role: "auditor" }, { username: "operations", role: "operations" }, { username: "maker", role: "admin" }])
      await assert.rejects(() => prepareCommand(s, user, "customerRequestApprove", { id }, config), /cannot perform|different users/);
    assert.equal(fake.state.writes, 0);
    assert.equal(fake.state.csrfFetches, 0);
  }));

test("an approved request is not sent to SAP again", async (t) =>
  live(t, {}, async (fake, config) => {
    const { s, id } = pendingRequest();
    await approve(s, id, config);
    await assert.rejects(() => prepareCommand(s, checker, "customerRequestApprove", { id }, config), /pending/);
    assert.equal(fake.state.posts.length, 1);
  }));

test("what the verified payload cannot carry is refused, not guessed", async (t) =>
  live(t, {}, async (fake, config) => {
    const individual = pendingRequest({ vendorType: "Individual", dateOfBirth: "1990-05-14", aadhaar: "234567890123" });
    await assert.rejects(() => prepareCommand(individual.s, checker, "customerRequestApprove", { id: individual.id }, config), /grouping for an individual/);
    const abroad = pendingRequest({ registeredCountry: "Singapore" });
    await assert.rejects(() => prepareCommand(abroad.s, checker, "customerRequestApprove", { id: abroad.id }, config), /Indian address only/);
    const foreignPhone = pendingRequest({ vendorPhoneCode: "+65", vendorPhone: "81234567" });
    await assert.rejects(() => prepareCommand(foreignPhone.s, checker, "customerRequestApprove", { id: foreignPhone.id }, config), /Indian mobile number only/);
    assert.equal(fake.state.writes, 0);
    assert.equal(customerFromRequest(pendingRequest().request).type, "Organization");
  }));

test("every field of the form that SAP can hold is in the payload: founding year, bank row", async (t) =>
  live(t, {}, async (fake, config) => {
    const { s, id } = pendingRequest({ yearEstablished: "2014" });
    await approve(s, id, config);
    const sent = fake.state.posts[0];
    const address = sent.to_BusinessPartnerAddress.results[0];
    assert.equal(address.District, undefined, "the form has no district");
    assert.equal(address.CityName, "Mumbai");
    assert.equal(address.PostalCode, "400093");
    assert.equal(sent.OrganizationFoundationDate, "/Date(" + Date.UTC(2014, 0, 1) + ")/");
    assert.deepEqual(sent.to_BusinessPartnerBank.results, [
      { BankIdentification: "0001", BankCountryKey: "IN", BankNumber: "HDFC0001234", BankAccount: "123456789012", BankAccountHolderName: "Acme" },
    ]);
  }));

test("identification numbers go in only under a configured SAP type code", () => {
  const base = customerFromRequest(pendingRequest({ cin: "U12345MH2014PTC123456", aadhaar: "2345 6789 0123", udyamNumber: "" }).request);
  // The shipped config has no codes yet (they are SAP customizing), so nothing is invented.
  assert.equal(buildCustomerPayload(base).to_BuPaIdentification, undefined);
  const coded = buildCustomerPayload({
    ...base,
    identifications: [
      { type: "ZCIN", number: "U12345MH2014PTC123456" },
      { type: "ZAAD", number: "234567890123" },
      { type: "", number: "unconfigured" },
      { type: "ZUDY", number: "" },
    ],
  });
  assert.deepEqual(coded.to_BuPaIdentification.results, [
    { BPIdentificationType: "ZCIN", BPIdentificationNumber: "U12345MH2014PTC123456" },
    { BPIdentificationType: "ZAAD", BPIdentificationNumber: "234567890123" },
  ]);
});

test("a missing bank key is created before the partner, from the bank and branch names", async (t) => {
  const key = "BankMaster(BankCountry='IN',BankInternalID='HDFC0001234')";
  return live(t, { sets: { [key]: { status: 404, body: {} } }, respond: (payload, url) => url.pathname.endsWith("/BankMaster") ? { status: 201, body: {} } : { status: 201, body: { d: { BusinessPartner: "300000555" } } } }, async (fake, config) => {
    const { s, id, request } = pendingRequest();
    await approve(s, id, config);
    const order = fake.state.requests.map((r) => r.path.split("/").pop());
    assert.deepEqual(order, ["BankMaster", "A_BusinessPartner"], "the bank key first, then the partner");
    assert.deepEqual(fake.state.requests[0].payload, { BankCountry: "IN", BankInternalID: "HDFC0001234", Bank: "HDFC0001234", BankName: "HDFC Bank", BankBranch: "Andheri East" });
    assert.equal(request.sapCustomer, "300000555");
  });
});

test("a bank key SAP refuses stops the approval before any partner is created", async (t) => {
  const key = "BankMaster(BankCountry='IN',BankInternalID='HDFC0001234')";
  return live(t, { sets: { [key]: { status: 404, body: {} } }, respond: (payload, url) => url.pathname.endsWith("/BankMaster") ? { status: 400, body: { error: { message: { value: "Bank name is required" } } } } : { status: 201, body: { d: { BusinessPartner: "300000555" } } } }, async (fake, config) => {
    const { s, id, request } = pendingRequest();
    await assert.rejects(() => approve(s, id, config), /bank key HDFC0001234.*Bank name is required/);
    assert.deepEqual(fake.state.requests.map((r) => r.path.split("/").pop()), ["BankMaster"]);
    assert.equal(request.status, "Pending");
  });
});
