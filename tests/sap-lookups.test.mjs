import test from "node:test";
import assert from "node:assert/strict";
import { startFakeSap } from "./helpers/fake-sap.mjs";
import {
  prepareApplication,
  readBusinessPartners,
  readCompanyCodes,
} from "../server/integrations/sap/lookups.mjs";
import { seed } from "./helpers/sample-workspace.mjs";
import { command } from "../server/services/index.mjs";

/* Rows exactly as ZFS_LAS_SANC_2026_SRV returns them ($metadata of 2026-09-29). */
const CODES = [
  { Companycode: "1000", Companyname: "NIIF IFL" },
  { Companycode: "2000", Companyname: "" },
];
const PARTNERS = [
  { BusinessPartner: "1000000042", PartnerCategory: "2", PartnerType: "", Name1: "Acme Infra", Name2: "Limited" },
  { BusinessPartner: "1000000001", PartnerCategory: "1", PartnerType: "", Name1: "Kumar", Name2: "Ravi" },
  { BusinessPartner: "1000000077", PartnerCategory: "3", PartnerType: "", Name1: "Holding Group", Name2: "" },
];
const lists = { companyCodeSet: CODES, businessPartnerSet: PARTNERS };
const maker = { username: "maker", role: "maker" };

test("company codes and business partners map from SAP's own property names", async () => {
  const sap = await startFakeSap({ sets: lists });
  try {
    assert.deepEqual(await readCompanyCodes(sap.service), [
      { code: "1000", name: "NIIF IFL" },
      { code: "2000", name: "" },
    ]);
    assert.deepEqual(await readBusinessPartners(sap.service), [
      { partner: "1000000042", name: "Acme Infra Limited", category: "2", customerType: "Organization" },
      // A person's Name1 is the last name and Name2 the first.
      { partner: "1000000001", name: "Ravi Kumar", category: "1", customerType: "Individual" },
      { partner: "1000000077", name: "Holding Group", category: "3", customerType: "" },
    ]);
  } finally {
    await sap.close();
  }
});

test("an empty list is an empty list, not an error", async () => {
  const sap = await startFakeSap({ sets: { companyCodeSet: [] } });
  try {
    assert.deepEqual(await readCompanyCodes(sap.service), []);
  } finally {
    await sap.close();
  }
});

test("an outage, a refusal and a wrong shape each fail rather than return a list", async () => {
  const down = { key: "las-down", base: "http://127.0.0.1:1", client: "100", rejectUnauthorized: false, timeoutMs: 300 };
  await assert.rejects(readCompanyCodes(down), (e) => e.status === 503 && /could not be reached/.test(e.message) && !/127\.0\.0\.1/.test(e.message));
  const sap = await startFakeSap({
    sets: {
      companyCodeSet: { status: 500, body: { error: { message: { value: "Dump in data provider" } } } },
      businessPartnerSet: { status: 200, body: { value: [] } },
    },
  });
  try {
    await assert.rejects(readCompanyCodes(sap.service), (e) => e.status === 502 && /Dump in data provider/.test(e.message));
    await assert.rejects(readBusinessPartners(sap.service), (e) => e.status === 502 && /unexpected shape/.test(e.message));
  } finally {
    await sap.close();
  }
  const keyless = await startFakeSap({ sets: { businessPartnerSet: [{ Name1: "No key" }] } });
  try {
    await assert.rejects(readBusinessPartners(keyless.service), /without BusinessPartner/);
  } finally {
    await keyless.close();
  }
});

test("the application's partner and company code are confirmed against SAP", async () => {
  const sap = await startFakeSap({ sets: lists });
  try {
    assert.equal(await prepareApplication({ customerId: "C0001" }, sap.service), undefined);
    const pre = await prepareApplication({ partner: "1000000042", companyCode: "1000", partnerName: "Typed Name" }, sap.service);
    // Name and type are SAP's, whatever the request carried.
    assert.equal(pre.businessPartner.name, "Acme Infra Limited");
    assert.equal(pre.businessPartner.customerType, "Organization");
    await assert.rejects(prepareApplication({ partner: "9999999999", companyCode: "1000" }, sap.service), /not in SAP's customer list/);
    await assert.rejects(prepareApplication({ partner: "1000000042", companyCode: "9999" }, sap.service), /not in SAP's company code list/);
    await assert.rejects(prepareApplication({ partner: "1000000042" }, sap.service), /Select a company code/);
    await assert.rejects(prepareApplication({ partner: "1000000077", companyCode: "1000" }, sap.service), /neither an individual nor an organization/);
  } finally {
    await sap.close();
  }
});

const application = (extra) => ({
  partner: "1000000042",
  companyCode: "1000",
  loanType: "LAS",
  requested: 100000,
  startDate: "2026-10-01",
  endDate: "2027-09-30",
  penalCharges: 2,
  ...extra,
});
const bp = { partner: "1000000042", name: "Acme Infra Limited", category: "2", customerType: "Organization" };

test("an application for a business partner reuses its LAS customer, or makes one once", () => {
  const s = seed();
  const before = s.customers.length;
  const first = command(s, maker, "proposalCreate", application(), { businessPartner: bp });
  const p1 = s.proposals.find((p) => p.id === first.id);
  assert.equal(s.customers.length, before + 1);
  const c = s.customers.find((x) => x.id === p1.customerId);
  assert.deepEqual([c.name, c.type, c.status, c.sapCustomer], ["Acme Infra Limited", "Corporate", "Draft", "1000000042"]);
  assert.deepEqual([p1.partner, p1.partnerDesc, p1.customerType, p1.loanType, p1.productId], ["1000000042", "Acme Infra Limited", "Organization", "LAS", "LAS01"]);
  assert.ok(s.audit.some((a) => a.action === "customerLinkedFromSap" && a.entity === c.id));
  const second = command(s, maker, "proposalCreate", application(), { businessPartner: bp });
  assert.equal(s.customers.length, before + 1, "the second application reuses the linked customer");
  assert.equal(s.proposals.find((p) => p.id === second.id).customerId, c.id);
  // A seeded customer already carrying a BP number is the one used for it.
  const seeded = s.customers.find((x) => x.sapCustomer === "0700001001");
  const third = command(s, maker, "proposalCreate", application({ partner: "0700001001" }), {
    businessPartner: { ...bp, partner: "0700001001" },
  });
  assert.equal(s.proposals.find((p) => p.id === third.id).customerId, seeded.id);
});

test("a partner the server did not confirm, or an unknown loan type, is refused", () => {
  const s = seed();
  assert.throws(() => command(s, maker, "proposalCreate", application()), /could not be confirmed in SAP/);
  assert.throws(
    () => command(s, maker, "proposalCreate", application({ partner: "1000000001" }), { businessPartner: bp }),
    /could not be confirmed in SAP/,
  );
  assert.throws(
    () => command(s, maker, "proposalCreate", application({ loanType: "HOME" }), { businessPartner: bp }),
    /valid loan type/,
  );
});

test("a customer linked from SAP keeps its business partner through operations approval", () => {
  const s = seed();
  const r = command(s, maker, "proposalCreate", application(), { businessPartner: bp });
  const c = s.customers.find((x) => x.id === s.proposals.find((p) => p.id === r.id).customerId);
  // No PAN or demat id yet: blanks must not make every such customer a duplicate.
  command(s, maker, "customerDedupe", { id: c.id });
  assert.equal(c.dedupe, "Clear");
  c.status = "Verified";
  c.verifiedBy = "checker";
  command(s, { username: "ops", role: "operations" }, "customerOpsApprove", { id: c.id });
  assert.equal(c.sapCustomer, "1000000042");
});
