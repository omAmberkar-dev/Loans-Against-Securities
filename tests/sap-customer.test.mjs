import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { startFakeSap } from "./helpers/fake-sap.mjs";
import {
  buildCustomerPayload,
  createCustomer,
  regionFor,
  prepareCommand,
} from "../server/integrations/sap/customer.mjs";
import { seed } from "./helpers/sample-workspace.mjs";
import { command, migrate } from "../server/services/index.mjs";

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
  // The roles 700000461 has (bp-roles.mjs), the Treasury ones the sanction's deals need.
  assert.deepEqual(p.to_BusinessPartnerRole.results.map((r) => r.BusinessPartnerRole), ["FLCU00", "TR0150", "TR0151", "CMMF03", "FLVN00"]);
  // FI Supplier in 9990 (human, 2026-11-13): reconciliation account 205000, minority indicator MS.
  assert.deepEqual(p.to_Supplier.to_SupplierCompany.results, [{ CompanyCode: "9990", ReconciliationAccount: "205000", MinorityGroup: "MS" }]);

  const company = p.to_Customer.to_CustomerCompany.results[0];
  assert.equal(company.CompanyCode, "9990");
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

/*
 * prepareCommand tests below. Repeated here rather than shared with tests/policy.test.mjs
 * on purpose — the two files are read independently, and this fixture only needs to walk
 * a customer to "Verified" in a state whose SAP region is mapped (config/sap-regions.json
 * holds exactly nine states; Maharashtra is one of them).
 */
function verifiedCustomerFixture(s) {
  const maker = { username: "maker", role: "maker" };
  const checker = { username: "checker", role: "checker" };
  const r = command(s, maker, "customerCreate", {
    name: "Sap Wire Test Ltd",
    pan: "AAACS1234Q",
    type: "Corporate",
    email: "sapwire@example.com",
    phone: "9876500099",
    address: "3 Wire Street",
    city: "Mumbai",
    state: "Maharashtra",
    pincode: "400002",
    dematBank: "Wire Bank",
    dpId: "IN300099",
    dematId: "10000099",
  });
  command(s, maker, "customerDedupe", { id: r.id });
  for (const type of ["PAN", "Address proof", "COI", "MOA"])
    command(s, maker, "documentAdd", {
      id: r.id,
      name: `${type}.pdf`,
      type,
      mime: "application/pdf",
      content: Buffer.from("%PDF-1.4 test").toString("base64"),
    });
  command(s, maker, "customerSubmit", { id: r.id });
  command(s, checker, "customerApprove", { id: r.id });
  return s.customers.find((c) => c.id === r.id);
}

// Points a temporary sap-services.json registry at a fake SAP so prepareCommand can be
// exercised in "live" mode without ever reaching the real DS4/100 host. A short timeoutMs
// keeps the hangPost concurrency test fast rather than waiting out the 30s production default.
function fakeSapConfig(fake) {
  const dir = mkdtempSync(path.join(tmpdir(), "las-sap-test-"));
  const file = path.join(dir, "sap-services.json");
  writeFileSync(
    file,
    JSON.stringify({
      auth: {
        "sap-ds4": {
          kind: "basic",
          systemId: "TEST",
          user: "test",
          passwordEnv: "SAP_DS4_100_NIIF_PASSWORD",
        },
      },
      services: {
        bp: {
          kind: "odata",
          auth: "sap-ds4",
          client: "100",
          tlsVerify: false,
          timeoutMs: 300,
          base: fake.base,
        },
      },
    }),
  );
  return file;
}

/* The real registry with its login reading a variable nothing sets: SAP_DS4_100_NIIF_PASSWORD is
   built into client.mjs (human, 2026-11-13), so a missing password is shown through another name. */
const NO_PASSWORD = "LAS_TEST_NO_SAP_PASSWORD";
function passwordlessConfig() {
  const reg = JSON.parse(readFileSync(new URL("../config/sap-services.json", import.meta.url), "utf8"));
  for (const a of Object.values(reg.auth)) a.passwordEnv = NO_PASSWORD;
  const file = path.join(mkdtempSync(path.join(tmpdir(), "las-sap-nopw-")), "sap-services.json");
  writeFileSync(file, JSON.stringify(reg));
  return file;
}

test("there is no simulation: without SAP configured, an approval is refused, not faked", async () => {
  delete process.env[NO_PASSWORD];
  {
    const s = seed();
    const c = verifiedCustomerFixture(s);
    await assert.rejects(
      prepareCommand(s, { username: "ops", role: "operations" }, "customerOpsApprove", { id: c.id }, passwordlessConfig()),
      /SAP is not configured/,
    );
  }
});

test("prepareCommand is a no-op for every other action, even in live mode", async () => {
  delete process.env.SAP_DS4_100_NIIF_PASSWORD;
  try {
    const s = seed();
    const c = verifiedCustomerFixture(s);
    const pre = await prepareCommand(
      s,
      { username: "ops", role: "operations" },
      "customerOpsReject",
      { id: c.id, reason: "not relevant here" },
    );
    assert.equal(pre, undefined);
  } finally {
  }
});

test("live mode without a password refuses rather than falling back", async () => {
  delete process.env[NO_PASSWORD];
  const configPath = passwordlessConfig();
  try {
    const s = seed();
    const c = verifiedCustomerFixture(s);
    await assert.rejects(
      () =>
        prepareCommand(
          s,
          { username: "ops", role: "operations" },
          "customerOpsApprove",
          { id: c.id },
          configPath,
        ),
      /not configured|LAS_TEST_NO_SAP_PASSWORD/i,
    );
  } finally {
  }
});

test("a second concurrent approval is refused while one is in flight", async () => {
  process.env.SAP_DS4_100_NIIF_PASSWORD = "FourthSignal@0508";
  const fake = await startFakeSap({ hangPost: true });
  const configPath = fakeSapConfig(fake);
  try {
    const s = seed();
    const c = verifiedCustomerFixture(s);
    const u = { username: "ops", role: "operations" };
    const first = prepareCommand(s, u, "customerOpsApprove", { id: c.id }, configPath);
    await assert.rejects(
      () => prepareCommand(s, u, "customerOpsApprove", { id: c.id }, configPath),
      /already in progress/i,
    );
    // The 409 alone does not prove the second call stopped before SAP: it would also be
    // thrown after a write. The point of the in-flight claim is that ONE business partner
    // exists for one LAS customer, so assert the write count, and assert that the first
    // call still completes — recovering the partner the hung POST committed, by GET.
    const r = await first;
    assert.equal(fake.state.writes, 1, "the refused approval must never reach SAP");
    assert.equal(r.sapCustomer, "300000777");
    assert.equal(r.adopted, true, "recovered by reconciliation, not by a repost");
    assert.equal(fake.state.posts.length, 0, "the hung write never resolves into state.posts");
  } finally {
    await fake.close();
    delete process.env.SAP_DS4_100_NIIF_PASSWORD;
  }
});

test("a customer linked from a loan application adopts its business partner without a POST", async () => {
  process.env.SAP_DS4_100_NIIF_PASSWORD = "FourthSignal@0508";
  const fake = await startFakeSap();
  const configPath = fakeSapConfig(fake);
  try {
    const s = seed();
    const c = verifiedCustomerFixture(s);
    c.sapCustomer = "1000000042";
    const r = await prepareCommand(s, { username: "ops", role: "operations" }, "customerOpsApprove", { id: c.id }, configPath);
    assert.deepEqual(r, { sapCustomer: "1000000042", adopted: true });
    assert.equal(fake.state.writes, 0, "a linked customer must never create a second partner");
  } finally {
    await fake.close();
    delete process.env.SAP_DS4_100_NIIF_PASSWORD;
  }
});

/*
 * C1 and C2 regression guards. Both assert fake.state.writes === 0: an SAP business
 * partner can be blocked or archived but never deleted, so "the command was refused" is
 * not enough — it must be refused BEFORE the irreversible write, not after it. Each of
 * these reached SAP before the fix.
 */
test("an unauthorised role is refused before anything reaches SAP", async () => {
  process.env.SAP_DS4_100_NIIF_PASSWORD = "FourthSignal@0508";
  const fake = await startFakeSap();
  const configPath = fakeSapConfig(fake);
  try {
    const s = seed();
    const c = verifiedCustomerFixture(s);
    for (const role of ["auditor", "maker", "checker"])
      await assert.rejects(
        () =>
          prepareCommand(
            s,
            { username: role, role },
            "customerOpsApprove",
            { id: c.id },
            configPath,
          ),
        /role cannot perform this action/i,
        `${role} must not be able to create an SAP customer`,
      );
    assert.equal(fake.state.writes, 0, "no SAP write for an unauthorised caller");
  } finally {
    await fake.close();
    delete process.env.SAP_DS4_100_NIIF_PASSWORD;
  }
});

test("the maker or checker of a customer cannot also approve it into SAP", async () => {
  process.env.SAP_DS4_100_NIIF_PASSWORD = "FourthSignal@0508";
  const fake = await startFakeSap();
  const configPath = fakeSapConfig(fake);
  try {
    const s = seed();
    const c = verifiedCustomerFixture(s);
    // The fixture's maker and checker, now wearing the operations role.
    for (const username of [c.createdBy, c.verifiedBy])
      await assert.rejects(
        () =>
          prepareCommand(
            s,
            { username, role: "operations" },
            "customerOpsApprove",
            { id: c.id },
            configPath,
          ),
        /must be different users/i,
        `${username} must not be able to create an SAP customer for their own record`,
      );
    assert.equal(fake.state.writes, 0, "no SAP write when four eyes are not satisfied");
  } finally {
    await fake.close();
    delete process.env.SAP_DS4_100_NIIF_PASSWORD;
  }
});

test("a pre-upgrade workspace is migrated before prepareCommand judges the status", async () => {
  process.env.SAP_DS4_100_NIIF_PASSWORD = "FourthSignal@0508";
  const fake = await startFakeSap();
  const configPath = fakeSapConfig(fake);
  try {
    const s = seed();
    const c = verifiedCustomerFixture(s);
    /* A workspace saved before the operations gate existed: policyVersion 2, and a
       customer left at "Verified", which was the end of onboarding then. migrate()
       promotes exactly that customer to "Ops approved". */
    s.policyVersion = 2;
    c.status = "Verified";
    c.opsApprovedBy = "";
    c.customerCode = "";
    assert.equal(
      c.status,
      "Verified",
      "the raw stored status that the command controller must not hand to prepareCommand",
    );
    await assert.rejects(
      () =>
        prepareCommand(
          migrate(s),
          { username: "ops", role: "operations" },
          "customerOpsApprove",
          { id: c.id },
          configPath,
        ),
      /verified by a checker first/i,
    );
    assert.equal(c.status, "Ops approved", "migrate() promoted the pre-upgrade customer");
    assert.equal(
      fake.state.writes,
      0,
      "an un-migrated snapshot would have created a real business partner here",
    );
  } finally {
    await fake.close();
    delete process.env.SAP_DS4_100_NIIF_PASSWORD;
  }
});
