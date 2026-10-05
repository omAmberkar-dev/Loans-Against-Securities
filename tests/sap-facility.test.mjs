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
import { buildLasSanctionPayload } from "../server/integrations/sap/las-sanction.mjs";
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
  // A stock: LAS keeps an LTV for it, but stocks have no ZFS_LAS_WEB_T002 row, so it
  // cannot be lent against.
  Stock: () => ({
    status: 200,
    body: {
      value: [
        { SecurityClass: "100010", ProductCategory: "010", ProductType: "01A", ShortName: "Reliance Indus", LongName: "Reliance Industries Ltd", Issuer: "700000121", NominalValue: 10, IssueCurrency: "INR", IssueStart: "2020-01-01", Status: "0" },
      ],
    },
  }),
  InvestmentCertificate: () => ({ status: 200, body: { value: [] } }),
  // Bonds: Isin and Ltv are SAP's, from ZFS_LAS_WEB_T002. 200302 has no T002 row.
  Bond: () => ({
    status: 200,
    body: {
      value: [
        { SecurityClass: "200300", ProductCategory: "40", ProductType: "22B", ShortName: "Prime 8.5% NCD", LongName: "Prime Industries 8.5% NCD 2029", Issuer: "700000121", NominalValue: 1000, IssueCurrency: "INR", IssueStart: "2024-01-01", Status: "1", Isin: "INE002A07018", Ltv: 50 },
        { SecurityClass: "200301", ProductCategory: "40", ProductType: "22B", ShortName: "Acme 9% NCD", LongName: "Acme Infra 9% NCD 2030", Issuer: "700000121", NominalValue: 1000, IssueCurrency: "INR", IssueStart: "2024-01-01", Status: "1", Isin: "INE009A07021", Ltv: 40 },
        { SecurityClass: "200302", ProductCategory: "40", ProductType: "22B", ShortName: "No T002 row", LongName: "No T002 row", Issuer: "700000121", NominalValue: 1000, IssueCurrency: "INR", IssueStart: "2024-01-01", Status: "1", Isin: "", Ltv: 0 },
      ],
    },
  }),
};
/* LAS's own row for the stock (its LTV), which does not make it lendable. */
const withMaster = (s) => {
  s.collateralMaster = [
    { id: "Stock/100010", entitySet: "Stock", securityClass: "100010", productType: "01A", isin: "INE002A01018", ltvPercent: 50 },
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
    { productType: "22B", entitySet: "Bond", securityClass: "200300", quantity: 20000, collateralValue: 30000000, ltvPercent: 50 },
    { productType: "22B", entitySet: "Bond", securityClass: "200301", quantity: 10000, collateralValue: 18000000, ltvPercent: 40 },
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
      services: { lasSanc: svc, trmFac: svc, trmSecClass: svc, lasSanction: svc },
    }),
  );
  return file;
}
/* SAP's 201 for a create: the entity back, with its generated number. The loan
   application's own row (LasSanction) is numbered from ZFS_LAS01. */
const facilityCreated = (payload) => ({
  status: 201,
  body: { ...payload, FinancialTransaction: "100352", CreditLineCount: 1, ActiveStatus: "0", ActivityCategory: "10", SAP__Messages: [] },
});
/* SAP's 201 for the maker's LasSanction deep insert: the header and its lines back,
   with the serial number SAP generated. */
const stored = (payload) => ({
  status: 201,
  body: { ...payload, SrNo: "10000042", Status: "01", SanctionNo: "", SAP__Messages: [] },
});
/* The writes to one entity set, as sent. */
const posts = (fake, set = "Facility") =>
  (fake.state.requests || []).filter((r) => r.path.endsWith("/" + set)).map((r) => r.payload);
/* `respond` answers the Facility create, `store` the LasSanction create. */
async function live(fn, { respond = created, store = stored, ...options } = {}) {
const isRow = (url) => /\/LasSanction/.test(url.pathname);
const rowCreated = (payload) => ({ status: 201, body: { ...payload, SrNo: "10000004", CreatedBy: "FS_DEV3" } });
/* A write to LasSanction answers as that service does; any other is the Facility create. */
const created = (payload, url, method) =>
  isRow(url) ? (method === "POST" ? rowCreated(payload) : { status: method === "DELETE" ? 204 : 200, body: {} }) : facilityCreated(payload);
const facilityPosts = (fake) => (fake.state.requests || []).filter((r) => r.path.endsWith("/Facility")).map((r) => r.payload);
const rowWrites = (fake) => (fake.state.requests || []).filter((r) => /\/LasSanction/.test(r.path));
async function live(fn, options) {
  process.env.SAP_MODE = "live";
  process.env.SAP_DS4_100_NIIF_PASSWORD = "secret";
  const route = (payload, url, method) =>
    (url.pathname.endsWith("/LasSanction") ? store : respond)(payload, url, method);
  const fake = await startFakeSap({ sets: lists, respond: route, ...options });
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
    assert.equal(posts(fake).length, 0);
    // It stores the application itself (T001/T003), nothing more.
    assert.equal(fake.state.posts.length, 1);
    assert.equal(posts(fake, "LasSanction").length, 1);
    assert.equal(facilityPosts(fake).length, 0);
    assert.equal(p.sanctionNo, "", "no Sanction No before approval");
  });
});

test("the checker's approval creates one facility and SAP's number is the Sanction No", async () => {
  await live(async (fake, cfg) => {
    const s = seed();
    const p = await pendingApproval(s, cfg);
    const before = structuredClone(s);
    const pre = await approve(s, p.id, cfg);
    assert.equal(posts(fake).length, 1);
    assert.deepEqual(posts(fake)[0], {
    assert.equal(facilityPosts(fake).length, 1);
    assert.deepEqual(facilityPosts(fake)[0], {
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
      assert.equal(posts(fake).length, 1, "no retry");
      assert.equal(facilityPosts(fake).length, 1, "no retry");
      assert.equal(p.stage, 30);
      assert.equal(p.sanctionNo, "");
    },
    {
      respond: (payload, url, method) => isRow(url) ? created(payload, url, method) : ({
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
    assert.equal(posts(fake).length, 0);
    assert.equal(facilityPosts(fake).length, 0);
  });
});

test("a 201 without a facility number is not an approval", async () => {
  await live(
    async (fake, cfg) => {
      const s = seed();
      const p = await pendingApproval(s, cfg);
      await assert.rejects(approve(s, p.id, cfg), /without a facility number/);
    },
    { respond: (payload, url, method) => (isRow(url) ? created(payload, url, method) : { status: 201, body: { ...payload, FinancialTransaction: "" } }) },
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
      while (posts(fake).length === 0) await new Promise((r) => setTimeout(r, 5));
      await assert.rejects(approve(s, p.id, cfg), (e) => e.status === 409);
      release();
      assert.equal((await first).facility.number, "100352");
      assert.equal(posts(fake).length, 1);
      while (facilityPosts(fake).length === 0) await new Promise((r) => setTimeout(r, 5));
      await assert.rejects(approve(s, p.id, cfg), (e) => e.status === 409);
      release();
      assert.equal((await first).facility.number, "100352");
      assert.equal(facilityPosts(fake).length, 1);
    },
    { respond: async (payload, url, method) => (isRow(url) ? created(payload, url, method) : (await gate, facilityCreated(payload))) },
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
    assert.equal(facilityPosts(fake).length, 0);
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
    // The same records Collateral Master Maintenance lists: only bonds with a T002 row,
    // lent against at the LTV SAP holds. The stock and the bond without a row are not there.
    assert.deepEqual(
      pre.collateralMaster.map((r) => [r.id, r.productType, r.ltvPercent, r.lendable]),
      [["Bond/200300", "22B", 50, true], ["Bond/200301", "22B", 40, true]],
    );
    const next = structuredClone(s);
    const { id } = command(next, maker, "proposalCreate", b, pre);
    const p = next.proposals.find((x) => x.id === id);
    // The SAP key is stored, never only the name; 3Cr × 50% + 1.8Cr × 40%.
    assert.deepEqual(
      p.collateralLines.map((l) => [l.entitySet, l.securityClass, l.name, l.quantity, l.value, l.ltvPercent, l.maxLoanAmount]),
      [
        ["Bond", "200300", "Prime Industries 8.5% NCD 2029", 20000, 30000000, 50, 15000000],
        ["Bond", "200301", "Acme Infra 9% NCD 2030", 10000, 18000000, 40, 7200000],
      ],
    );
    assert.deepEqual([p.collateralType, p.collateralValue, p.maxLoanAmount, p.ltvPercent], ["22B", 48000000, 22200000, 46.25]);
    const refused = (lines, message, state = s) =>
      assert.throws(() => command(structuredClone(state), maker, "proposalCreate", { ...b, collateralLines: lines }, pre), message);
    const [line] = b.collateralLines;
    // The LTV is the master's: a typed one is refused, and none is never assumed.
    refused([{ ...line, ltvPercent: 80 }], /now 50% in the collateral master/);
    // A bond without a T002 row, and a stock even with an LTV LAS keeps, are not in the master.
    refused([{ ...line, securityClass: "200302", ltvPercent: undefined }], /select a security from the collateral master/);
    refused([{ productType: "01A", entitySet: "Stock", securityClass: "100010", quantity: 1, collateralValue: 100 }], /select a security from the collateral master/);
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

/* The maker's save in live mode: the application's own SAP record, through
   ZFS_SD_LASSANCTION. Customer and loan terms are the LasSanction header (T001); each
   collateral line is a LasSanctionCollateral child (T003), in one deep insert. */
test("the maker's save stores the header in T001 and each collateral line in T003", async () => {
  await live(async (fake, cfg) => {
    const s = withMaster(seed());
    const b = application();
    const pre = await prepareCommand(s, maker, "proposalCreate", b, cfg);
    assert.deepEqual(pre.lasSanction, { srNo: "10000042", companyCode: "1000", lines: 2, messages: [] });
    assert.deepEqual(posts(fake, "LasSanction"), [
      {
        CompanyCode: "1000",
        ProposalDate: new Date().toISOString().slice(0, 10),
        CustomerCode: "0700000121",
        CustomerName: "Acme Infra Limited",
        CustomerType: "ORGANIZATION",
        LoanType: "LAS",
        RequestedAmount: 25000000,
        StartDate: "2026-10-01",
        EndDate: "2027-09-30",
        PenalInterest: 2,
        Currency: "INR",
        // The SAP security class, never its name; the LTV is the master's.
        _Collateral: [
          { Security: "100010", Quantity: 20000, CollateralValue: 30000000, LtvPct: 50, MaxLoanAmount: 15000000, Currency: "INR" },
          { Security: "100011", Quantity: 10000, CollateralValue: 18000000, LtvPct: 40, MaxLoanAmount: 7200000, Currency: "INR" },
        ],
      },
    ]);
    const header = posts(fake, "LasSanction")[0];
    // SAP owns the status and the sanction number; collateral is not on the header.
    for (const k of ["Status", "SanctionNo", "SrNo", "CollateralType", "Security", "Quantity", "CollateralValue", "LtvPct", "MaxLoanAmount"])
      assert.ok(!(k in header), k);
    const { id } = command(s, maker, "proposalCreate", b, pre);
    const p = s.proposals.find((x) => x.id === id);
    assert.equal(p.sapSrNo, "10000042");
    assert.equal(p.sanctionNo, "");
    assert.ok(s.audit.some((a) => a.action === "SAP_LAS_SANCTION_CREATED" && a.entity === id && /Sr No 10000042/.test(a.detail)));
  });
});

test("SAP's refusal of the application blocks the save, with SAP's words", async () => {
  await live(
    async (fake, cfg) => {
      const s = withMaster(seed());
      await assert.rejects(
        prepareCommand(s, maker, "proposalCreate", application(), cfg),
        (e) => e.status === 502 && e.audit === "SAP_LAS_SANCTION_FAILED" && /Customer 0700000121 is blocked/.test(e.message),
      );
      assert.equal(posts(fake, "LasSanction").length, 1, "no retry");
    },
    { store: () => ({ status: 400, body: { error: { code: "X", message: "Customer 0700000121 is blocked" } } }) },
  );
});

test("an application LAS would refuse never reaches SAP", async () => {
  await live(async (fake, cfg) => {
    const s = withMaster(seed());
    await assert.rejects(
      prepareCommand(s, maker, "proposalCreate", { ...application(), endDate: "2026-01-01" }, cfg),
      (e) => /End date cannot be before the start date/.test(e.message) && e.audit === "SAP_LAS_SANCTION_FAILED",
    );
    assert.equal(posts(fake, "LasSanction").length, 0);
  });
});

test("a 201 without a serial number is not a save", async () => {
  await live(
    async (fake, cfg) => {
      await assert.rejects(prepareCommand(withMaster(seed()), maker, "proposalCreate", application(), cfg), /without a serial number/);
    },
    { store: (payload) => ({ status: 201, body: { ...payload, SrNo: "" } }) },
  );
});

test("simulation stores nothing in SAP", async () => {
  process.env.SAP_MODE = "simulation";
  const fake = await startFakeSap({ sets: lists, respond: stored });
  try {
    const s = withMaster(seed());
    const pre = await prepareCommand(s, maker, "proposalCreate", application(), config(fake));
    assert.equal(pre.lasSanction, undefined);
    const { id } = command(s, maker, "proposalCreate", application(), pre);
    assert.equal(s.proposals.find((x) => x.id === id).sapSrNo, "");
    assert.equal(fake.state.posts.length, 0);
  } finally {
    await fake.close();
  }
});

test("the LasSanction payload refuses a security SAP cannot hold", () => {
  assert.throws(
    () => buildLasSanctionPayload({ companyCode: "1000", partner: "1", requested: 1, collateralLines: [{ securityClass: "12345678901234" }] }),
    /up to 13 characters/,
  );
});
