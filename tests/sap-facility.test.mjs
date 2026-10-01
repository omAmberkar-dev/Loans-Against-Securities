import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { startFakeSap } from "./helpers/fake-sap.mjs";
import {
  buildFacilityPayload,
  facilityErrorMessage,
} from "../server/integrations/sap/facility.mjs";
import { prepareCommand } from "../server/integrations/sap/customer.mjs";
import { seed } from "../server/db/seed.mjs";
import { command } from "../server/services/index.mjs";
import { maxLoanAmount, parseAmount } from "../src/utils/amount.js";

const maker = { username: "maker", role: "maker" };
const lists = {
  companyCodeSet: [{ Companycode: "1000", Companyname: "NIIF IFL" }],
  businessPartnerSet: [
    { BusinessPartner: "0700000121", PartnerCategory: "2", PartnerType: "", Name1: "Acme Infra", Name2: "Limited" },
  ],
  // ZFS_SD_TRMSECCLASS: the collateral master's security classes, one page each.
  Stock: () => ({
    status: 200,
    body: {
      value: [
        { SecurityClass: "100010", ProductCategory: "010", ProductType: "01A", ShortName: "Reliance Indus", LongName: "Reliance Industries Ltd", Issuer: "700000121", NominalValue: 10, IssueCurrency: "INR", IssueStart: "2020-01-01", Status: "0" },
        { SecurityClass: "100011", ProductCategory: "010", ProductType: "01A", ShortName: "Infosys", LongName: "Infosys Ltd", Issuer: "700000121", NominalValue: 5, IssueCurrency: "INR", IssueStart: "2020-01-01", Status: "0" },
      ],
    },
  }),
  InvestmentCertificate: () => ({ status: 200, body: { value: [] } }),
  Bond: () => ({ status: 200, body: { value: [] } }),
};
/* The LTVs LAS keeps for those classes (Collateral Master Maintenance). */
const withMaster = (s) => {
  s.collateralMaster = [
    { id: "Stock/100010", entitySet: "Stock", securityClass: "100010", productType: "01A", isin: "INE002A01018", ltvPercent: 50 },
    { id: "Stock/100011", entitySet: "Stock", securityClass: "100011", productType: "01A", isin: "INE009A01021", ltvPercent: 40 },
  ];
  return s;
};
/* The application exactly as the form sends it: the BP code, normalised amounts,
   YYYY-MM-DD dates and the fixed loan type. */
const application = () => ({
  companyCode: "1000",
  partner: "0700000121",
  requested: 25000000,
  startDate: "2026-10-01",
  endDate: "2027-09-30",
  penalCharges: 2,
  collateralLines: [
    { productType: "01A", entitySet: "Stock", securityClass: "100010", quantity: 20000, collateralValue: 30000000, ltvPercent: 50 },
    { productType: "01A", entitySet: "Stock", securityClass: "100011", quantity: 10000, collateralValue: 18000000, ltvPercent: 40 },
  ],
  loanType: "LAS",
});

/* A registry aiming both the lookups and the facility service at one fake gateway. */
function config(fake) {
  const file = path.join(mkdtempSync(path.join(tmpdir(), "las-fac-test-")), "sap-services.json");
  const svc = { kind: "odata", auth: "a", client: "100", tlsVerify: false, timeoutMs: 300, base: fake.base };
  writeFileSync(
    file,
    JSON.stringify({
      auth: { a: { kind: "basic", user: "test", passwordEnv: "SAP_DS4_100_NIIF_PASSWORD" } },
      services: { lasSanc: svc, trmFac: svc, trmSecClass: svc },
    }),
  );
  return file;
}
/* SAP's 201 for a create: the entity back, with its generated number. */
const created = (payload) => ({
  status: 201,
  body: { ...payload, FinancialTransaction: "100352", CreditLineCount: 1, ActiveStatus: "0", ActivityCategory: "10", SAP__Messages: [] },
});
async function live(fn, options) {
  process.env.SAP_MODE = "live";
  process.env.SAP_DS4_100_NIIF_PASSWORD = "secret";
  const fake = await startFakeSap({ sets: lists, respond: created, ...options });
  try {
    await fn(fake, config(fake));
  } finally {
    process.env.SAP_MODE = "simulation";
    await fake.close();
  }
}

test("the form's shorthand amounts are plain numbers before they reach SAP", () => {
  for (const [typed, value] of [["10L", 1000000], ["10T", 10000], ["5H", 500], ["1Cr", 10000000], ["2.5Cr", 25000000], ["2.5L", 250000], ["10 lacs", 1000000], ["3 lakhs", 300000], ["2 crores", 20000000], ["4K", 4000]])
    assert.equal(parseAmount(typed).value, value, typed);
  assert.equal(maxLoanAmount(10100000, 50), 5050000);
});

test("the application maps onto the Facility entity's own properties", () => {
  const payload = buildFacilityPayload({
    companyCode: "1000",
    partner: "0700000121",
    requested: 25000000,
    startDate: "2026-10-01",
    endDate: "2027-09-30",
    currency: "",
    loanType: "LAS",
    penalCharges: 2,
    collateralValue: 48000000,
    ltvPercent: 45,
    maxLoanAmount: 21600000,
  });
  assert.deepEqual(payload, {
    CompanyCode: "1000",
    ProductType: "FAC",
    TransactionType: "100",
    Partner: "0700000121",
    ContractDate: "2026-10-01",
    StartTerm: "2026-10-01",
    EndTerm: "2027-09-30",
    Currency: "INR",
    CreditLineValidFrom: "2026-10-01",
    CreditLineAmount: 25000000,
  });
  // Nothing the service does not define, and nothing SAP computes.
  for (const k of ["loanType", "LoanType", "FinancialTransaction", "CreditLineCount", "ActiveStatus", "ActivityCategory"])
    assert.ok(!(k in payload), k);
});

test("OData V4 errors are read from message and details, each once", () => {
  assert.equal(
    facilityErrorMessage({
      error: {
        code: "FTR/001",
        message: "Business partner 0700000121 has no role for product type PSL",
        details: [
          { code: "FTR/001", message: "Business partner 0700000121 has no role for product type PSL" },
          { code: "FTR/017", message: "Facility could not be created" },
        ],
      },
    }),
    "Business partner 0700000121 has no role for product type PSL Facility could not be created",
  );
  assert.equal(facilityErrorMessage({ error: { message: { value: "V2 style" } } }), "V2 style");
  assert.match(facilityErrorMessage({}), /without a readable message/);
});

/* The checker's sanction approval: where the SAP facility is created. */
const checker = { username: "checker", role: "checker" };
/* An application raised from SAP's lists and walked by the maker to stage 30. */
async function pendingApproval(s, cfg) {
  withMaster(s);
  const b = application();
  const pre = await prepareCommand(s, maker, "proposalCreate", b, cfg);
  const { id } = command(s, maker, "proposalCreate", b, pre);
  command(s, maker, "collateralAdd", { proposalId: id, securityId: "SEC02", quantity: 60000, depository: "NSDL", reference: "PLEDGE-1", expiry: "2030-01-01" });
  for (const stage of [10, 20]) {
    assert.equal(await prepareCommand(s, maker, "proposalAdvance", { id }, cfg), undefined, `stage ${stage} is local`);
    command(s, maker, "proposalAdvance", { id });
  }
  const p = s.proposals.find((x) => x.id === id);
  assert.equal(p.stage, 30);
  return p;
}
const approve = (s, id, cfg, u = checker) => prepareCommand(s, u, "proposalAdvance", { id, reference: "Sanction approved" }, cfg);

test("the maker's save creates no facility: the application waits for the checker", async () => {
  await live(async (fake, cfg) => {
    const s = seed();
    const p = await pendingApproval(s, cfg);
    assert.equal(fake.state.posts.length, 0);
    assert.equal(p.sanctionNo, "", "no Sanction No before approval");
  });
});

test("the checker's approval creates one facility and SAP's number is the Sanction No", async () => {
  await live(async (fake, cfg) => {
    const s = seed();
    const p = await pendingApproval(s, cfg);
    const before = structuredClone(s);
    const pre = await approve(s, p.id, cfg);
    assert.equal(fake.state.posts.length, 1);
    assert.deepEqual(fake.state.posts[0], {
      CompanyCode: "1000",
      ProductType: "FAC",
      TransactionType: "100",
      Partner: "0700000121",
      ContractDate: "2026-10-01",
      StartTerm: "2026-10-01",
      EndTerm: "2027-09-30",
      Currency: "INR",
      CreditLineValidFrom: "2026-10-01",
      CreditLineAmount: 25000000,
    });
    assert.deepEqual(pre.facility, { number: "100352", companyCode: "1000", messages: [] });
    // The throwaway validation run left the workspace untouched.
    assert.deepEqual(s.proposals, before.proposals);

    command(s, checker, "proposalAdvance", { id: p.id, reference: "Sanction approved" }, pre);
    assert.equal(p.stage, 31);
    assert.equal(p.sanctionNo, "100352");
    assert.equal(p.approvedBy, "checker");
    // Not in the Facility contract, so kept on the LAS record.
    assert.equal(p.penalCharges, 2);
    assert.ok(s.audit.some((a) => a.action === "SAP_FACILITY_CREATED" && a.entity === p.id && /Sanction No 100352/.test(a.detail)));
  });
});

test("SAP's refusal reaches the checker and the application stays pending", async () => {
  await live(
    async (fake, cfg) => {
      const s = seed();
      const p = await pendingApproval(s, cfg);
      await assert.rejects(
        approve(s, p.id, cfg),
        (e) => e.status === 502 && e.audit === "SAP_FACILITY_FAILED" && /Fill the following required field: VTBFHA-RCOMVALCL/.test(e.message) && /No payment details/.test(e.message),
      );
      assert.equal(fake.state.posts.length, 1, "no retry");
      assert.equal(p.stage, 30);
      assert.equal(p.sanctionNo, "");
    },
    {
      respond: () => ({
        status: 400,
        body: { error: { code: "X", message: "Fill the following required field: VTBFHA-RCOMVALCL", details: [{ message: "No payment details entered for transaction" }] } },
      }),
    },
  );
});

test("an approval LAS would refuse never reaches SAP", async () => {
  await live(async (fake, cfg) => {
    const s = seed();
    const p = await pendingApproval(s, cfg);
    await assert.rejects(approve(s, p.id, cfg, maker), (e) => /Sanction requires a checker/.test(e.message) && e.audit === "SAP_FACILITY_FAILED");
    // The checker who assessed it cannot also sanction it.
    p.createdBy = "checker";
    await assert.rejects(approve(s, p.id, cfg), /Maker and checker must be different users/);
    p.createdBy = "maker";
    // A LAS-only customer has no SAP business partner to create a facility for.
    p.partner = "SIM-C-1001";
    await assert.rejects(approve(s, p.id, cfg), /has no SAP business partner/);
    assert.equal(fake.state.posts.length, 0);
  });
});

test("a 201 without a facility number is not an approval", async () => {
  await live(
    async (fake, cfg) => {
      const s = seed();
      const p = await pendingApproval(s, cfg);
      await assert.rejects(approve(s, p.id, cfg), /without a facility number/);
    },
    { respond: (payload) => ({ status: 201, body: { ...payload, FinancialTransaction: "" } }) },
  );
});

test("a second Approve while the first is at SAP is refused, not posted", async () => {
  let release;
  const gate = new Promise((r) => (release = r));
  await live(
    async (fake, cfg) => {
      const s = seed();
      const p = await pendingApproval(s, cfg);
      const first = approve(s, p.id, cfg);
      while (fake.state.posts.length === 0) await new Promise((r) => setTimeout(r, 5));
      await assert.rejects(approve(s, p.id, cfg), (e) => e.status === 409);
      release();
      assert.equal((await first).facility.number, "100352");
      assert.equal(fake.state.posts.length, 1);
    },
    { respond: async (payload) => (await gate, created(payload)) },
  );
});

test("simulation approves with a SIM-SAN reference and posts nothing", async () => {
  process.env.SAP_MODE = "simulation";
  const fake = await startFakeSap({ sets: lists, respond: created });
  try {
    const s = seed();
    const p = await pendingApproval(s, config(fake));
    const pre = await approve(s, p.id, config(fake));
    assert.equal(pre, undefined);
    command(s, checker, "proposalAdvance", { id: p.id }, pre);
    assert.equal(fake.state.posts.length, 0);
    assert.match(p.sanctionNo, /^SIM-SAN-/);
  } finally {
    await fake.close();
  }
});

test("collateral lines are the collateral master's securities, lent against at their own LTV", async () => {
  await live(async (fake, cfg) => {
    const s = withMaster(seed());
    const b = application();
    const pre = await prepareCommand(s, maker, "proposalCreate", b, cfg);
    // The same records Collateral Master Maintenance lists, with the LTVs LAS keeps.
    assert.deepEqual(
      pre.collateralMaster.map((r) => [r.id, r.productType, r.ltvPercent]),
      [["Stock/100010", "01A", 50], ["Stock/100011", "01A", 40]],
    );
    const next = structuredClone(s);
    const { id } = command(next, maker, "proposalCreate", b, pre);
    const p = next.proposals.find((x) => x.id === id);
    // The SAP key is stored, never only the name; 3Cr × 50% + 1.8Cr × 40%.
    assert.deepEqual(
      p.collateralLines.map((l) => [l.entitySet, l.securityClass, l.name, l.quantity, l.value, l.ltvPercent, l.maxLoanAmount]),
      [
        ["Stock", "100010", "Reliance Industries Ltd", 20000, 30000000, 50, 15000000],
        ["Stock", "100011", "Infosys Ltd", 10000, 18000000, 40, 7200000],
      ],
    );
    assert.deepEqual([p.collateralType, p.collateralValue, p.maxLoanAmount, p.ltvPercent], ["01A", 48000000, 22200000, 46.25]);
    const refused = (lines, message, state = s) =>
      assert.throws(() => command(structuredClone(state), maker, "proposalCreate", { ...b, collateralLines: lines }, pre), message);
    const [line] = b.collateralLines;
    // The LTV is the master's: a typed one is refused, and none is never assumed.
    refused([{ ...line, ltvPercent: 80 }], /now 50% in the collateral master/);
    const noLtv = withMaster(seed());
    noLtv.collateralMaster[0].ltvPercent = null;
    refused([{ ...line, ltvPercent: undefined }], /has no LTV in the collateral master/, noLtv);
    refused([{ ...line, securityClass: "999999" }], /select a security from the collateral master/);
    refused([{ ...line, productType: "26B" }], /not of product type 26B/);
    refused([line, line], /already listed/);
    refused([{ ...line, collateralValue: 0 }], /collateral value above zero/);
    refused([{ ...line, quantity: 0 }], /quantity above zero/);
    refused([{ ...line, quantity: 1.2345 }], /up to 3 decimals/);
    // Without SAP's confirmation of the master, nothing is saved.
    assert.throws(() => command(structuredClone(s), maker, "proposalCreate", b, { businessPartner: pre.businessPartner }), /could not be confirmed in SAP/);
  });
});
