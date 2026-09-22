import test from "node:test";
import assert from "node:assert/strict";
import { startFakeSap } from "./helpers/fake-sap.mjs";
import { buildCustomerPayload, createCustomer, regionFor } from "../server/customer-sap.mjs";

const org = {
  id: "CUS-4A2F9C11",
  name: "Reliance Holdings Private Limited",
  type: "Corporate",
  pan: "AAACR5055K",
  gst: "27AAACR5055K1ZW",
  email: "treasury@example.com",
  phone: "9876500020",
  address: "1 Maker Chambers",
  city: "Mumbai",
  state: "Maharashtra",
  pincode: "400021",
};
const person = { ...org, id: "CUS-8B31D0E2", name: "Anita Sharma", type: "Individual", gst: "" };

test("an organisation payload matches the values observed on DS4", () => {
  const p = buildCustomerPayload(org);
  assert.equal(p.BusinessPartnerCategory, "2");
  assert.equal(p.BusinessPartnerGrouping, "7000");
  assert.equal(p.OrganizationBPName1, "Reliance Holdings Private Limited".slice(0, 40));
  assert.equal(p.BusinessPartnerIDByExtSystem, "CUS-4A2F9C11");
  assert.equal(p.SearchTerm1, "CUS-4A2F9C11");
  assert.deepEqual(p.to_BusinessPartnerRole.results, [{ BusinessPartnerRole: "FLCU00" }]);

  const company = p.to_Customer.to_CustomerCompany.results[0];
  assert.equal(company.CompanyCode, "1000");
  assert.equal(company.ReconciliationAccount, "106040");

  const address = p.to_BusinessPartnerAddress.results[0];
  assert.equal(address.Country, "IN");
  assert.equal(address.Region, "13", "Maharashtra is 13 in SAP, not the GST code 27");
  assert.equal(address.CityName, "Mumbai");
  assert.equal(address.PostalCode, "400021");

  assert.deepEqual(p.to_BusinessPartnerTax.results, [
    { BPTaxType: "IN2", BPTaxNumber: "AAACR5055K" },
    { BPTaxType: "IN3", BPTaxNumber: "27AAACR5055K1ZW" },
  ]);

  assert.equal(p.to_BusinessPartnerBank, undefined, "LAS holds demat details, not a bank account");
  assert.equal(p.to_CustomerSalesArea, undefined, "these customers are FI-only");
  assert.equal(p.CustomerAccountGroup, undefined, "SAP derives it from the grouping");
});

test("a customer with no GST sends only the PAN tax number", () => {
  const p = buildCustomerPayload({ ...org, gst: "" });
  assert.deepEqual(p.to_BusinessPartnerTax.results, [
    { BPTaxType: "IN2", BPTaxNumber: "AAACR5055K" },
  ]);
});

test("a person payload splits the name across FirstName and LastName", () => {
  const p = buildCustomerPayload(person);
  assert.equal(p.BusinessPartnerCategory, "1");
  assert.equal(p.FirstName, "Anita");
  assert.equal(p.LastName, "Sharma");
  assert.equal(p.OrganizationBPName1, undefined);
});

test("an unmapped state is refused by name", () => {
  assert.throws(() => regionFor("Atlantis"), /Atlantis.*sap-regions\.json/s);
});

test("a new customer is created with exactly one POST", async () => {
  const fake = await startFakeSap();
  try {
    const r = await createCustomer(org, fake.service);
    assert.equal(r.adopted, false);
    assert.equal(fake.state.posts.length, 1);
    assert.ok(r.sapCustomer);
  } finally {
    await fake.close();
  }
});

test("an existing partner is adopted without a POST", async () => {
  const fake = await startFakeSap({
    existing: [{ BusinessPartner: "700000042", BusinessPartnerIDByExtSystem: org.id }],
  });
  try {
    const r = await createCustomer(org, fake.service);
    assert.equal(r.adopted, true);
    assert.equal(r.sapCustomer, "700000042");
    assert.equal(fake.state.posts.length, 0, "no POST when one already exists");
  } finally {
    await fake.close();
  }
});

test("two partners for one LAS id stop the run naming both", async () => {
  const fake = await startFakeSap({
    existing: [
      { BusinessPartner: "700000042", BusinessPartnerIDByExtSystem: org.id },
      { BusinessPartner: "700000043", BusinessPartnerIDByExtSystem: org.id },
    ],
  });
  try {
    await assert.rejects(() => createCustomer(org, fake.service), /700000042.*700000043/s);
    assert.equal(fake.state.posts.length, 0);
  } finally {
    await fake.close();
  }
});

test("a failed dedupe query throws and sends no POST", async () => {
  // 127.0.0.1:1 is reserved and refuses immediately, so the GET never completes and
  // sapRequest reports 502 — the "query failed" case that must never be read as
  // "no existing customer". A distinct key keeps this service's session state (and any
  // future CSRF token) separate from the other tests' fake-sap sessions.
  const unreachable = {
    key: "bp-unreachable-dedupe",
    base: "http://127.0.0.1:1",
    client: "100",
    authHeader: "Basic test",
    rejectUnauthorized: false,
    timeoutMs: 300,
  };
  await assert.rejects(() => createCustomer(org, unreachable), /Could not check whether/i);
});

test("an individual is refused while the person grouping is unconfirmed", async () => {
  const fake = await startFakeSap();
  try {
    await assert.rejects(() => createCustomer(person, fake.service), /grouping for an individual/i);
    assert.equal(fake.state.posts.length, 0);
  } finally {
    await fake.close();
  }
});

test("a timeout on create reconciles to the committed business partner rather than reposting", async () => {
  const fake = await startFakeSap({ hangPost: true });
  try {
    const r = await createCustomer(org, fake.service);
    assert.equal(r.adopted, true);
    assert.equal(r.sapCustomer, "300000777");
    // state.posts is only pushed on a completed 201, so with hangPost every write attempt
    // (the original and any buggy repost alike) skips it — posts.length===0 would stay
    // green even if createCustomer reposted on 502 instead of reconciling by GET. writes
    // increments on every write attempt before the early return, so it is the assertion
    // that actually distinguishes "one POST, recovered by GET" from "reposted".
    assert.equal(fake.state.writes, 1, "exactly one POST attempt; recovery must be a GET, not a repost");
    assert.equal(fake.state.posts.length, 0, "the hung write never resolves into state.posts");
  } finally {
    await fake.close();
  }
});
