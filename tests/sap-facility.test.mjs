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
import { buildSecurityDealPayload } from "../server/integrations/sap/security-deal.mjs";
import { seed } from "./helpers/sample-workspace.mjs";
import { command } from "../server/services/index.mjs";
import { maxLoanAmount, parseAmount } from "../src/utils/amount.js";

const maker = { username: "maker", role: "maker" };
/* The borrower's roles (API_BUSINESS_PARTNER to_BusinessPartnerRole), as 700000461 has
   them: the Approve adds none (bp-roles.mjs). */
const ROLES = ["FLCU00", "TR0150", "TR0151", "CMMF03"].map((BusinessPartnerRole) => ({ BusinessPartnerRole }));
const lists = {
  to_BusinessPartnerRole: ROLES,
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
  // The application's Fee/Charge in ZFS_LAS_WEB_T005, read for its ETag before the approval names its deal.
  "ZC_FS_LAS_WEB_T005(SrNo='10000004')": () => ({ status: 200, body: { SrNo: "10000004", BelongsTo: "SANCTION", TransactionNo: "", "@odata.etag": 'W/"fee"' } }),
  // The application's own row, read for its ETag before the approval's PATCH (stage 3).
  "LasSanction(CompanyCode='1000',SrNo='10000004')": () => ({ status: 200, body: { CompanyCode: "1000", SrNo: "10000004", Status: "01", "@odata.etag": 'W/"20261005"', _Collateral: heldLines } }),
  // Its collateral lines (T003), read for their ETags before each gets its deal number.
  "LasSanctionCollateral(CompanyCode='1000',SrNo='10000004',Security='200300')": () => ({ status: 200, body: { Security: "200300", PurTransaction: "", "@odata.etag": 'W/"line-200300"' } }),
  "LasSanctionCollateral(CompanyCode='1000',SrNo='10000004',Security='200301')": () => ({ status: 200, body: { Security: "200301", PurTransaction: "", "@odata.etag": 'W/"line-200301"' } }),
  // Bonds: Isin and Ltv are SAP's, from ZFS_LAS_WEB_T002. 200302 has no T002 row.
  Bond: () => ({
    status: 200,
    body: {
      value: [
        { SecurityClass: "200300", ProductCategory: "40", ProductType: "23B", ShortName: "Prime 8.5% NCD", LongName: "Prime Industries 8.5% NCD 2029", Issuer: "700000121", NominalValue: 1000, IssueCurrency: "INR", IssueStart: "2024-01-01", Status: "1", Isin: "INE002A07018", Ltv: 50 },
        { SecurityClass: "200301", ProductCategory: "40", ProductType: "23B", ShortName: "Acme 9% NCD", LongName: "Acme Infra 9% NCD 2030", Issuer: "700000121", NominalValue: 1000, IssueCurrency: "INR", IssueStart: "2024-01-01", Status: "1", Isin: "INE009A07021", Ltv: 40 },
        { SecurityClass: "200302", ProductCategory: "40", ProductType: "23B", ShortName: "No T002 row", LongName: "No T002 row", Issuer: "700000121", NominalValue: 1000, IssueCurrency: "INR", IssueStart: "2024-01-01", Status: "1", Isin: "", Ltv: 0 },
      ],
    },
  }),
};
/* The application's T003 lines as SAP holds them: a test sets a PurTransaction on one to
   say SAP already records its deal. */
let heldLines = [];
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
  requested: 20000000, // within the lines' max loan of 2.22Cr
  startDate: "2026-10-01",
  endDate: "2027-09-30",
  penalCharges: 2,
  collateralLines: [
    // collateralValue is per unit: 20,000 × 1,500 = 3Cr and 10,000 × 1,800 = 1.8Cr.
    { productType: "23B", entitySet: "Bond", securityClass: "200300", quantity: 20000, collateralValue: 1500, ltvPercent: 50 },
    { productType: "23B", entitySet: "Bond", securityClass: "200301", quantity: 10000, collateralValue: 1800, ltvPercent: 40 },
  ],
  loanType: "LAS",
});

/* A registry aiming both the lookups and the facility service at one fake gateway. */
function config(fake, lasSanction = {}) {
  const file = path.join(mkdtempSync(path.join(tmpdir(), "las-fac-test-")), "sap-services.json");
  const svc = { kind: "odata", auth: "a", client: "100", tlsVerify: false, timeoutMs: 300, base: fake.base };
  writeFileSync(
    file,
    JSON.stringify({
      auth: { a: { kind: "basic", user: "test", passwordEnv: "SAP_DS4_100_NIIF_PASSWORD" } },
      services: { bp: svc, lasSanc: svc, trmFac: svc, trmSecClass: svc, lasSanction: { ...svc, defaults: lasSanction }, trmDealItem: svc, lasFee: svc, trmSecDeal: { ...svc, defaults: { TransactionType: "100", SecuritiesAccount: "1000", ValuationClass: "3" } } },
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
const isRow = (url) => /\/LasSanction/.test(url.pathname);
/* The application's own row, not one of its collateral lines. */
const isHeader = (url) => /\/LasSanction\(/.test(decodeURIComponent(url.pathname));

const isDeal = (url) => /\/SecurityDeal$/.test(url.pathname);
/* The facility's bound action Settle: SAP answers the facility, now settled (category 20). */
const isSettle = (url) => /\.Settle$/.test(url.pathname);
const settled = { status: 200, body: { CompanyCode: "1000", FinancialTransaction: "100352", ActiveStatus: "0", ActivityCategory: "20" } };
const rowCreated = (payload) => ({ status: 201, body: { ...payload, SrNo: "10000004", CreatedBy: "FS_DEV3" } });
/* SAP numbers each security deal; here "16" + its security class. */
const dealCreated = (payload) => ({ status: 201, body: { ...payload, FinancialTransaction: "16" + payload.SecurityClass, SAP__Messages: [] } });
/* A write answers as its service does: LasSanction, SecurityDeal, the facility's Settle, else the Facility create. */
const created = (payload, url, method) =>
  isRow(url)
    ? method === "POST" ? rowCreated(payload) : { status: method === "DELETE" ? 204 : 200, body: {} }
    : isDeal(url) ? dealCreated(payload) : isSettle(url) ? settled : facilityCreated(payload);
const facilityPosts = (fake) => (fake.state.requests || []).filter((r) => r.path.endsWith("/Facility")).map((r) => r.payload);
const dealPosts = (fake) => (fake.state.requests || []).filter((r) => r.path.endsWith("/SecurityDeal")).map((r) => r.payload);
/* Every write, in order, by what it hit: "SecurityDeal", "Facility", "Settle", "PATCH LasSanction"… */
const writeOrder = (fake) =>
  (fake.state.requests || []).map((r) => (r.method === "POST" ? "" : r.method + " ") + r.path.split("/").pop().replace(/\(.*$/, "").replace(/^com\.sap\.gateway\.srvd_a2x\.\w+\.v\d+\./, ""));
const settlePosts = (fake) => (fake.state.requests || []).filter((r) => r.path.endsWith(".Settle"));
const rowWrites = (fake) => (fake.state.requests || []).filter((r) => /\/LasSanction/.test(r.path));
async function live(fn, options) {
  heldLines = [];
  process.env.SAP_DS4_100_NIIF_PASSWORD = "FourthSignal@0508";
  const fake = await startFakeSap({ sets: lists, respond: created, ...options });
  try {
    await fn(fake, config(fake, options?.lasSanction));
  } finally {
    await fake.close();
  }
}

test("a stock's security deal takes the stock valuation class; any other line the default", () => {
  const p = { companyCode: "9990", partner: "700000690", currency: "INR" };
  const defaults = { TransactionType: "100", SecuritiesAccount: "1000", ValuationClass: "3", ValuationClassBy: { Stock: "7" } };
  const line = (entitySet, productType) => ({ entitySet, productType, securityClass: "400104", quantity: 10, unitValue: 2500, value: 25000 });
  assert.equal(buildSecurityDealPayload(p, line("Stock", "23C"), defaults, "2026-10-27").ValuationClass, "7");
  assert.equal(buildSecurityDealPayload(p, line("InvestmentCertificate", "26B"), defaults, "2026-10-27").ValuationClass, "3");
  assert.equal(buildSecurityDealPayload(p, line("Bond", "22B"), { ...defaults, ValuationClassBy: undefined }, "2026-10-27").ValuationClass, "3");
});

test("the form's shorthand amounts are plain numbers before they reach SAP", () => {
  for (const [typed, value] of [["10L", 1000000], ["10T", 10000], ["5H", 500], ["1Cr", 10000000], ["2.5Cr", 25000000], ["2.5L", 250000], ["10 lacs", 1000000], ["3 lakhs", 300000], ["2 crores", 20000000], ["4K", 4000]])
    assert.equal(parseAmount(typed).value, value, typed);
  assert.equal(maxLoanAmount(10100000, 50), 5050000);
});

test("the sanction is a LAS facility (product type LAS, transaction type 100); the config can override it", () => {
  const p = { companyCode: "9990", partner: "700000461", requested: 1000, startDate: "2026-10-07", endDate: "2028-10-07", loanType: "LAS" };
  // SAP's ZFS_SD_TRMFAC accepts LAS since 2026-10-14: the loan type's own product type.
  assert.equal(buildFacilityPayload(p).ProductType, "LAS");
  assert.equal(buildFacilityPayload(p).TransactionType, "100");
  assert.equal(buildFacilityPayload(p, { ProductType: "LAS" }).ProductType, "LAS");
  assert.equal(buildFacilityPayload(p, { ProductType: " " }).ProductType, "LAS");
  // The configured value wins (config/sap-services.json, trmFac.defaults.ProductType).
  assert.equal(buildFacilityPayload(p, { ProductType: "FAC" }).ProductType, "FAC");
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
    ProductType: "LAS",
    TransactionType: "100",
    Partner: "0700000121",
    ContractDate: "2026-10-01",
    StartTerm: "2026-10-01",
    EndTerm: "2027-09-30",
    Currency: "INR",
    CreditLineValidFrom: "2026-10-01",
    CreditLineAmount: 25000000,
    ValuationClass: "006",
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
    assert.equal(facilityPosts(fake).length, 0);
    assert.equal(p.sanctionNo, "", "no Sanction No before approval");
  });
});

test("a borrower without SAP's Treasury roles gets them first, before any deal; TR0151 refused, nothing is made", async () => {
  // Onboarded before the roles were added: FLCU00 only.
  const fluOnly = { sets: { ...lists, to_BusinessPartnerRole: [{ BusinessPartnerRole: "FLCU00" }] } };
  await live(async (fake, cfg) => {
    const s = seed();
    const p = await pendingApproval(s, cfg);
    const sent = (fake.state.requests || []).length;
    await approve(s, p.id, cfg);
    const writes = fake.state.requests.slice(sent);
    assert.deepEqual(
      writes.filter((r) => r.path.endsWith("/A_BusinessPartnerRole")).map((r) => r.payload),
      ["TR0150", "TR0151", "CMMF03"].map((BusinessPartnerRole) => ({ BusinessPartner: "0700000121", BusinessPartnerRole })),
    );
    assert.deepEqual(writeOrder(fake).slice(sent, sent + 4), ["A_BusinessPartnerRole", "A_BusinessPartnerRole", "A_BusinessPartnerRole", "SecurityDeal"]);
  }, fluOnly);
  // SAP refuses TR0151: the approval stops there, with no deal and no facility.
  await live(async (fake, cfg) => {
    const s = seed();
    const p = await pendingApproval(s, cfg);
    await assert.rejects(approve(s, p.id, cfg), /has no Treasury role \(TR0151\).*SAP did not add it: Role not allowed.*Nothing was approved/);
    assert.equal(dealPosts(fake).length, 0);
    assert.equal(facilityPosts(fake).length, 0);
  }, {
    ...fluOnly,
    respond: (payload, url, method) =>
      url.pathname.endsWith("/A_BusinessPartnerRole") && payload.BusinessPartnerRole === "TR0151"
        ? { status: 400, body: { error: { message: { value: "Role not allowed" } } } }
        : created(payload, url, method),
  });
});

test("the checker's approval: a security deal per collateral line, then the facility, then the LasSanction row", async () => {
  await live(async (fake, cfg) => {
    const s = seed();
    const p = await pendingApproval(s, cfg);
    const before = structuredClone(s);
    const sent = (fake.state.requests || []).length;
    const pre = await approve(s, p.id, cfg);
    // Strictly in order: stage 1 (one deal per line), stage 2 (create, then settle), stage 3.
    assert.deepEqual(writeOrder(fake).slice(sent), ["SecurityDeal", "PATCH LasSanctionCollateral", "SecurityDeal", "PATCH LasSanctionCollateral", "Facility", "Settle", "PATCH LasSanction"]);
    // The facility SAP just numbered, settled through the same service's bound action, no parameters.
    assert.deepEqual(
      settlePosts(fake).map((r) => [r.path.split("/").slice(-2).join("/"), r.payload]),
      [["Facility(CompanyCode='1000',FinancialTransaction='100352')/com.sap.gateway.srvd_a2x.zfs_sd_trmfac.v0001.Settle", {}]],
    );
    assert.equal(pre.facilitySettled, true);
    const today = new Date().toISOString().slice(0, 10);
    // Each deal: the line's units at its per-unit value; PaymentAmount = units × price.
    assert.deepEqual(dealPosts(fake), [
      { CompanyCode: "1000", ProductType: "23B", TransactionType: "100", Partner: "0700000121", SecurityClass: "200300", SecuritiesAccount: "1000", ValuationClass: "3", ContractDate: today, PositionValueDate: today, CalculationDate: today, PaymentDate: today, NumberOfUnits: 20000, Price: 1500, PriceUnit: "INR", PaymentCurrency: "INR", PaymentAmount: 30000000 },
      { CompanyCode: "1000", ProductType: "23B", TransactionType: "100", Partner: "0700000121", SecurityClass: "200301", SecuritiesAccount: "1000", ValuationClass: "3", ContractDate: today, PositionValueDate: today, CalculationDate: today, PaymentDate: today, NumberOfUnits: 10000, Price: 1800, PriceUnit: "INR", PaymentCurrency: "INR", PaymentAmount: 18000000 },
    ]);
    assert.deepEqual(
      pre.securityDeals.map(({ securityClass, number, recorded }) => ({ securityClass, number, recorded })),
      [{ securityClass: "200300", number: "16200300", recorded: true }, { securityClass: "200301", number: "16200301", recorded: true }],
    );
    // Each T003 line, right after its deal: the deal's company code, product type,
    // number and units, as SAP's 201 answered them, with the line's ETag.
    assert.deepEqual(
      fake.state.requests.filter((r) => /LasSanctionCollateral/.test(r.path)).map((r) => [decodeURIComponent(r.path.split("/").pop()), r.payload, r.ifMatch]),
      [
        ["LasSanctionCollateral(CompanyCode='1000',SrNo='10000004',Security='200300')", { PurCoCode: "1000", PurPrdType: "23B", PurTransaction: "16200300", Quantity: 20000, Currency: "INR" }, 'W/"line-200300"'],
        ["LasSanctionCollateral(CompanyCode='1000',SrNo='10000004',Security='200301')", { PurCoCode: "1000", PurPrdType: "23B", PurTransaction: "16200301", Quantity: 10000, Currency: "INR" }, 'W/"line-200301"'],
      ],
    );
    // Stage 3: the facility's number and Status 02, with the row's ETag.
    const patch = fake.state.requests.at(-1);
    assert.deepEqual([patch.payload.SanctionNo, patch.payload.Status, patch.ifMatch], ["100352", "02", 'W/"20261005"']);
    assert.equal(pre.lasSanctionUpdated, true);
    assert.equal(facilityPosts(fake).length, 1);
    assert.deepEqual(facilityPosts(fake)[0], {
      CompanyCode: "1000",
      ProductType: "LAS",
      TransactionType: "100",
      Partner: "0700000121",
      ContractDate: "2026-10-01",
      StartTerm: "2026-10-01",
      EndTerm: "2027-09-30",
      Currency: "INR",
      CreditLineValidFrom: "2026-10-01",
      CreditLineAmount: 20000000,
      ValuationClass: "006",
    });
    assert.deepEqual(pre.facility, { number: "100352", companyCode: "1000", messages: [] });
    // The throwaway validation run left the workspace untouched.
    assert.deepEqual(s.proposals, before.proposals);

    command(s, checker, "proposalAdvance", { id: p.id, reference: "Sanction approved" }, pre);
    assert.equal(p.stage, 31);
    assert.equal(p.sanctionNo, "100352");
    assert.equal(p.approvedBy, "checker");
    assert.deepEqual(p.securityDeals, pre.securityDeals);
    assert.deepEqual(p.securityDeals.map((d) => d.number), ["16200300", "16200301"]);
    assert.ok(s.audit.some((a) => a.action === "SAP_SECURITY_DEAL_CREATED" && /16200300/.test(a.detail) && /16200301/.test(a.detail)));
    // Not in the Facility contract, so kept on the LAS record.
    assert.equal(p.penalCharges, 2);
    assert.ok(s.audit.some((a) => a.action === "SAP_FACILITY_CREATED" && a.entity === p.id && /Sanction No 100352/.test(a.detail)));
  });
});

test("with CollateralSanctionNo, Approve then writes the Sanction No and Currency INR on every collateral line; a refusal is a warning", async () => {
  await live(
    async (fake, cfg) => {
      const s = seed();
      const p = await pendingApproval(s, cfg);
      const sent = (fake.state.requests || []).length;
      const pre = await approve(s, p.id, cfg);
      // After the facility and the LasSanction row: one PATCH per collateral line.
      assert.deepEqual(writeOrder(fake).slice(sent).slice(-3), ["PATCH LasSanction", "PATCH LasSanctionCollateral", "PATCH LasSanctionCollateral"]);
      const stamps = fake.state.requests.slice(-2);
      assert.deepEqual(
        stamps.map((r) => [decodeURIComponent(r.path.split("/").pop()), r.payload]),
        [
          ["LasSanctionCollateral(CompanyCode='1000',SrNo='10000004',Security='200300')", { SanctionNo: "100352", Currency: "INR" }],
          ["LasSanctionCollateral(CompanyCode='1000',SrNo='10000004',Security='200301')", { SanctionNo: "100352", Currency: "INR" }],
        ],
      );
      assert.equal(pre.collateralWarning, undefined);
    },
    { lasSanction: { CollateralSanctionNo: true } },
  );
  // SAP refusing the stamp: the approval stands (facility, T001), the checker is warned.
  const quiet = console.error;
  console.error = () => {};
  try {
    await live(
      async (fake, cfg) => {
        const s = seed();
        const p = await pendingApproval(s, cfg);
        const pre = await approve(s, p.id, cfg);
        assert.deepEqual([pre.facility.number, pre.lasSanctionUpdated], ["100352", true]);
        assert.match(pre.collateralWarning, /^Sanction No 100352 was not written to the collateral lines \(ZFS_LAS_WEB_T003\): Collateral line 200300: Property SanctionNo is unknown/);
      },
      {
        lasSanction: { CollateralSanctionNo: true },
        respond: (payload, url, method) =>
          method === "PATCH" && payload?.SanctionNo && /LasSanctionCollateral/.test(url.pathname)
            ? { status: 400, body: { error: { code: "X", message: "Property SanctionNo is unknown" } } }
            : created(payload, url, method),
      },
    );
  } finally {
    console.error = quiet;
  }
});

test("SAP's refusal reaches the checker and the application stays pending", async () => {
  await live(
    async (fake, cfg) => {
      const s = seed();
      const p = await pendingApproval(s, cfg);
      const sent = (fake.state.requests || []).length;
      await assert.rejects(
        approve(s, p.id, cfg),
        (e) =>
          e.status === 502 &&
          e.audit === "SAP_FACILITY_FAILED" &&
          // Line by line: no Sanction No and why, SAP's words, the deals and their table, T001.
          e.message.split("\n")[0] === "Sanction No not generated: SAP did not create the facility in company code 1000." &&
          e.message.split("\n")[1] === "SAP said: Fill the following required field: VTBFHA-RCOMVALCL No payment details entered for transaction." &&
          e.message.split("\n")[2] === "Security deals created in SAP and saved on ZFS_LAS_WEB_T003: 16200300 (collateral 200300), 16200301 (collateral 200301)." &&
          /^ZFS_LAS_WEB_T001 gets no Sanction No and the application stays pending \(Status 01\)/.test(e.message.split("\n")[3]) &&
          /^Approve again to continue/.test(e.message.split("\n")[4]) &&
          e.sapProgress.securityDeals.length === 2 &&
          e.sapProgress.facility === null,
      );
      assert.equal(facilityPosts(fake).length, 1, "no retry");
      // Stage 3 never ran: the row is not touched (the lines took their deals in stage 1).
      assert.deepEqual(writeOrder(fake).slice(sent), ["SecurityDeal", "PATCH LasSanctionCollateral", "SecurityDeal", "PATCH LasSanctionCollateral", "Facility"]);
      assert.equal(p.stage, 30);
      assert.equal(p.sanctionNo, "");
    },
    {
      respond: (payload, url, method) => isRow(url) || isDeal(url) ? created(payload, url, method) : ({
        status: 400,
        body: { error: { code: "X", message: "Fill the following required field: VTBFHA-RCOMVALCL", details: [{ message: "No payment details entered for transaction" }] } },
      }),
    },
  );
});

test("a security deal SAP refuses fails that line only; the summary names every line and no facility is made", async () => {
  await live(
    async (fake, cfg) => {
      const s = seed();
      const p = await pendingApproval(s, cfg);
      const sent = (fake.state.requests || []).length;
      await assert.rejects(
        approve(s, p.id, cfg),
        (e) =>
          e.audit === "SAP_SECURITY_DEAL_FAILED" &&
          /^Sanction No not generated: 1 of 2 collateral line\(s\) failed at the security deal step in company code 1000, so the facility was not created\./.test(e.message) &&
          e.message.split("\n").includes("✓ collateral line 1, security class 200300: deal 16200300 recorded.") &&
          e.message.split("\n").includes("✗ collateral line 2, security class 200301: SecurityDeal creation failed. Securities account 1000 is not defined.") &&
          /Security deals created in SAP and saved on ZFS_LAS_WEB_T003: 16200300 \(collateral 200300\)\./.test(e.message),
      );
      // Line 1's deal and its line; line 2 refused, so its line stays empty; no facility.
      assert.deepEqual(writeOrder(fake).slice(sent), ["SecurityDeal", "PATCH LasSanctionCollateral", "SecurityDeal"]);
      assert.equal(facilityPosts(fake).length, 0);
      assert.equal(p.stage, 30);
    },
    {
      respond: (payload, url, method) =>
        isDeal(url) && payload.SecurityClass === "200301"
          ? { status: 400, body: { error: { code: "X", message: "Securities account 1000 is not defined" } } }
          : created(payload, url, method),
    },
  );
});

test("a LasSanction update SAP refuses is not an approval; the next Approve reuses what SAP made", async () => {
  let refuse = true;
  await live(
    async (fake, cfg) => {
      const s = seed();
      const p = await pendingApproval(s, cfg);
      let failure;
      await assert.rejects(approve(s, p.id, cfg), (e) => (failure = e) && e.audit === "SAP_LAS_SANCTION_FAILED" && /^Sanction No 100352 generated, but ZFS_LAS_WEB_T001 was not updated with it\.\nSAP said: SAP did not accept the change: Row is locked\./.test(e.message) && /Facility created in SAP: Sanction No 100352, settled\./.test(e.message) && /ZFS_LAS_WEB_T001 row 10000004 \(company code 1000\) still has no Sanction No and Status 01; Approve again writes Sanction No 100352 and Status 02\./.test(e.message));
      assert.equal(p.stage, 30, "not approved");
      // The controller keeps what SAP made on the application (command.controller.mjs).
      p.sapApproval = failure.sapProgress;
      refuse = false;
      const sent = fake.state.requests.length;
      const pre = await approve(s, p.id, cfg);
      // No second deal, line write, facility or settlement: only the row is written again.
      assert.deepEqual(writeOrder(fake).slice(sent), ["PATCH LasSanction"]);
      assert.equal(pre.facility.number, "100352");
      command(s, checker, "proposalAdvance", { id: p.id, approve: true, reference: "Sanction approved" }, pre);
      assert.equal(p.sanctionNo, "100352");
      assert.equal(p.sapApproval, undefined);
    },
    {
      respond: (payload, url, method) =>
        isHeader(url) && method === "PATCH" && refuse
          ? { status: 409, body: { error: { code: "X", message: "Row is locked" } } }
          : created(payload, url, method),
    },
  );
});

test("a settlement SAP refuses is not an approval; the next Approve settles the same facility, never a second one", async () => {
  let refuse = true;
  await live(
    async (fake, cfg) => {
      const s = seed();
      const p = await pendingApproval(s, cfg);
      let failure;
      await assert.rejects(approve(s, p.id, cfg), (e) =>
        (failure = e) &&
        e.audit === "SAP_FACILITY_SETTLE_FAILED" &&
        e.message.split("\n")[0] === "Sanction No 100352 generated, but SAP did not settle the facility." &&
        e.message.split("\n")[1] === "SAP said: Posting period 010 2026 is not open." &&
        e.message.includes("Facility created in SAP: Sanction No 100352.") &&
        e.message.includes("ZFS_LAS_WEB_T001 is not updated yet; Approve again to settle facility 100352 (it is not created again), then Sanction No 100352 is written."),
      );
      assert.equal(p.stage, 30, "not approved");
      assert.equal(rowWrites(fake).filter((r) => r.method === "PATCH" && isHeader(new URL(r.path, "http://x"))).length, 0, "T001 untouched");
      p.sapApproval = failure.sapProgress;
      refuse = false;
      const sent = fake.state.requests.length;
      const pre = await approve(s, p.id, cfg);
      assert.deepEqual(writeOrder(fake).slice(sent), ["Settle", "PATCH LasSanction"]);
      assert.equal(facilityPosts(fake).length, 1);
      assert.equal(pre.facilitySettled, true);
    },
    {
      respond: (payload, url, method) =>
        refuse && isSettle(url)
          ? { status: 400, body: { error: { code: "F5/076", message: "Posting period 010 2026 is not open" } } }
          : created(payload, url, method),
    },
  );
});

test("a facility SAP says is already settled (T4/018) counts as settled: the approval goes on", async () => {
  await live(
    async (fake, cfg) => {
      const s = seed();
      const p = await pendingApproval(s, cfg);
      const sent = fake.state.requests.length;
      const pre = await approve(s, p.id, cfg);
      assert.deepEqual(writeOrder(fake).slice(sent).slice(-3), ["Facility", "Settle", "PATCH LasSanction"]);
      assert.equal(pre.facilitySettled, true);
    },
    {
      respond: (payload, url, method) =>
        isSettle(url)
          ? { status: 400, body: { error: { code: "T4/018", message: "Settlement already carried out", details: [{ code: "FTR0/161", message: "BAPI processing was terminated" }] } } }
          : created(payload, url, method),
    },
  );
});

test("a line SAP already records a deal on is skipped: never a second deal", async () => {
  await live(async (fake, cfg) => {
    const s = seed();
    const p = await pendingApproval(s, cfg);
    heldLines = [{ Security: "200300", PurTransaction: "1000012", PurCoCode: "1000", PurPrdType: "23B", Quantity: 20000 }, { Security: "200301", PurTransaction: "" }];
    const sent = fake.state.requests.length;
    const pre = await approve(s, p.id, cfg);
    assert.deepEqual(dealPosts(fake).map((d) => d.SecurityClass), ["200301"], "one deal, for the line without one");
    assert.deepEqual(writeOrder(fake).slice(sent), ["SecurityDeal", "PATCH LasSanctionCollateral", "Facility", "Settle", "PATCH LasSanction"]);
    assert.deepEqual(pre.securityDeals.map((d) => [d.securityClass, d.number]), [["200300", "1000012"], ["200301", "16200301"]]);
  });
});

test("a deal whose line SAP will not save is kept; the next Approve repeats only that write", async () => {
  let refuse = true;
  await live(
    async (fake, cfg) => {
      const s = seed();
      const p = await pendingApproval(s, cfg);
      let failure;
      await assert.rejects(approve(s, p.id, cfg), (e) =>
        (failure = e) &&
        /✗ collateral line 1, security class 200300: Deal 16200300 created, but saving it to collateral 200300 failed: Line is locked/.test(e.message) &&
        /✓ collateral line 2, security class 200301: deal 16200301 recorded/.test(e.message),
      );
      assert.equal(facilityPosts(fake).length, 0, "no facility while a line is unsaved");
      p.sapApproval = failure.sapProgress;
      refuse = false;
      const sent = fake.state.requests.length;
      await approve(s, p.id, cfg);
      // Retry: line 1's write only (same values), then the facility, its settlement and the row; no deal.
      assert.deepEqual(writeOrder(fake).slice(sent), ["PATCH LasSanctionCollateral", "Facility", "Settle", "PATCH LasSanction"]);
      assert.deepEqual(fake.state.requests[sent].payload, { PurCoCode: "1000", PurPrdType: "23B", PurTransaction: "16200300", Quantity: 20000, Currency: "INR" });
      assert.equal(dealPosts(fake).length, 2);
    },
    {
      respond: (payload, url, method) =>
        refuse && method === "PATCH" && /Security='200300'/.test(decodeURIComponent(url.pathname))
          ? { status: 423, body: { error: { code: "X", message: "Line is locked" } } }
          : created(payload, url, method),
    },
  );
});

test("a line that changed since its ETag was read (412) is read and written once more", async () => {
  let stale = 1;
  await live(
    async (fake, cfg) => {
      const s = seed();
      const p = await pendingApproval(s, cfg);
      const sent = fake.state.requests.length;
      await approve(s, p.id, cfg);
      assert.deepEqual(writeOrder(fake).slice(sent, sent + 3), ["SecurityDeal", "PATCH LasSanctionCollateral", "PATCH LasSanctionCollateral"]);
    },
    {
      respond: (payload, url, method) =>
        method === "PATCH" && /LasSanctionCollateral/.test(url.pathname) && stale-- > 0
          ? { status: 412, body: { error: { code: "X", message: "Precondition failed" } } }
          : created(payload, url, method),
    },
  );
});

test("an approval LAS would refuse never reaches SAP", async () => {
  await live(async (fake, cfg) => {
    const s = seed();
    const p = await pendingApproval(s, cfg);
    await assert.rejects(approve(s, p.id, cfg, maker), (e) => /Sanction requires a checker/.test(e.message) && e.audit === "SAP_APPROVAL_FAILED");
    // The checker who assessed it cannot also sanction it.
    p.createdBy = "checker";
    await assert.rejects(approve(s, p.id, cfg), /Maker and checker must be different users/);
    p.createdBy = "maker";
    // An application with no SAP business partner has nobody to create a facility for.
    p.partner = "";
    await assert.rejects(approve(s, p.id, cfg), /has no SAP business partner/);
    assert.equal(facilityPosts(fake).length, 0);
    assert.equal(dealPosts(fake).length, 0);
  });
});

test("a 201 without a facility number is not an approval", async () => {
  await live(
    async (fake, cfg) => {
      const s = seed();
      const p = await pendingApproval(s, cfg);
      await assert.rejects(approve(s, p.id, cfg), /without a facility number/);
    },
    { respond: (payload, url, method) => (isRow(url) || isDeal(url) ? created(payload, url, method) : { status: 201, body: { ...payload, FinancialTransaction: "" } }) },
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
      while (facilityPosts(fake).length === 0) await new Promise((r) => setTimeout(r, 5));
      await assert.rejects(approve(s, p.id, cfg), (e) => e.status === 409);
      release();
      assert.equal((await first).facility.number, "100352");
      assert.equal(facilityPosts(fake).length, 1);
    },
    { respond: async (payload, url, method) => (isRow(url) || isDeal(url) ? created(payload, url, method) : (await gate, facilityCreated(payload))) },
  );
});

test("there is no simulation: without SAP's facility, nothing is approved", () => {
  const s = seed();
  const p = s.proposals.find((x) => x.stage === 30);
  assert.throws(() => command(s, checker, "proposalAdvance", { id: p.id }), /SAP did not return a facility number/);
  assert.equal(p.stage, 30);
  assert.equal(p.sanctionNo || "", "");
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
      [["Bond/200300", "23B", 50, true], ["Bond/200301", "23B", 40, true]],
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
    assert.deepEqual([p.collateralType, p.collateralValue, p.maxLoanAmount, p.ltvPercent], ["23B", 48000000, 22200000, 46.25]);
    const refused = (lines, message, state = s) =>
      assert.throws(() => command(structuredClone(state), maker, "proposalCreate", { ...b, collateralLines: lines }, pre), message);
    const [line] = b.collateralLines;
    // The LTV is the master's: a typed one is refused, and none is never assumed.
    refused([{ ...line, ltvPercent: 80 }], /now 50% in the collateral master/);
    // A bond without a T002 row, and a stock even with an LTV LAS keeps, are not in the master.
    refused([{ ...line, securityClass: "200302", ltvPercent: undefined }], /select a security from the collateral master/);
    refused([{ productType: "23C", entitySet: "Stock", securityClass: "100010", quantity: 1, collateralValue: 100 }], /select a security from the collateral master/);
    refused([{ ...line, securityClass: "999999" }], /select a security from the collateral master/);
    refused([{ ...line, productType: "23C" }], /not of product type 23C/);
    // Only Equity (23C) and Mutual Fund (23B) may be lent against (2026-10-28).
    refused([{ ...line, productType: "26B" }], /must be Equity \(23C\) or Mutual Fund \(23B\)/);
    refused([line, line], /already listed/);
    // The requested amount can never exceed the max loan (2,22,00,000 here).
    assert.throws(() => command(structuredClone(s), maker, "proposalCreate", { ...b, requested: 22200001 }, pre), /Requested amount cannot exceed the max loan amount of 2,22,00,000/);
    command(structuredClone(s), maker, "proposalCreate", { ...b, requested: 22200000 }, pre);
    refused([{ ...line, collateralValue: 0 }], /collateral value above zero/);
    refused([{ ...line, quantity: 0 }], /quantity above zero/);
    refused([{ ...line, quantity: 1.2345 }], /up to 3 decimals/);
    // Without SAP's confirmation of the master, nothing is saved.
    assert.throws(() => command(structuredClone(s), maker, "proposalCreate", b, { businessPartner: pre.businessPartner }), /could not be confirmed in SAP/);
  });
});

test("Fee/Charges of an application: saved in T005 with it, posted on the facility once SAP numbers it, then T005 names the deal", async () => {
  await live(async (fake, cfg) => {
    const s = seed();
    withMaster(s);
    const fees = [{ flowType: "1901", amount: 15000, date: "2026-10-01" }];
    const b = { ...application(), fees };
    // T005's only key is the request's number: one fee per application, refused before anything reaches SAP.
    await assert.rejects(prepareCommand(s, maker, "proposalCreate", { ...b, fees: [...fees, { flowType: "1907", amount: 5000, date: "2026-10-02" }] }, cfg), /holds one Fee\/Charge per sanction or drawdown/);
    assert.equal(fake.state.requests?.length ?? 0, 0);
    const pre0 = await prepareCommand(s, maker, "proposalCreate", b, cfg);
    // The maker's save: the application's row and its collateral lines, then its fee in T005 under the Request Id
    assert.deepEqual(writeOrder(fake), ["LasSanction", "_Collateral", "_Collateral", "ZC_FS_LAS_WEB_T005"]);
    const feeRow = fake.state.requests.find((r) => r.path.endsWith("/ZC_FS_LAS_WEB_T005")).payload;
    assert.deepEqual(
      { ...feeRow, CreatedDate: undefined, CreatedTime: undefined },
      { SrNo: "10000004", SanctionNo: "", TransactionNo: "", FlowType: "1901", Amount: 15000, FeesDate: "2026-10-01", Direction: "-", Currency: "INR", BelongsTo: "SANCTION", Remark: "", CreatedBy: "maker", CreatedDate: undefined, CreatedTime: undefined },
    );
    assert.deepEqual(pre0.feeRegistered, { srNo: "10000004" });
    const { id } = command(s, maker, "proposalCreate", b, pre0);
    const p = s.proposals.find((x) => x.id === id);
    // As the workspace reads it back from T005: the fee, not yet posted.
    p.fees = [{ ...fees[0], srNo: "10000004", belongsTo: "SANCTION", posted: false }];
    command(s, maker, "collateralAdd", { proposalId: id, securityId: "SEC02", quantity: 60000, depository: "NSDL", reference: "PLEDGE-1", expiry: "2030-01-01" });
    for (const stage of [10, 20]) command(s, maker, "proposalAdvance", { id });
    const sent = fake.state.requests.length;
    const pre = await approve(s, id, cfg);
    assert.deepEqual(writeOrder(fake).slice(sent), [
      "SecurityDeal", "PATCH LasSanctionCollateral", "SecurityDeal", "PATCH LasSanctionCollateral",
      "Facility", "AdditionalFlow", "PATCH ZC_FS_LAS_WEB_T005", "Settle", "PATCH LasSanction",
    ]);
    // On the facility SAP just numbered (the Sanction No): direction "-", currency INR, the code only.
    const posts = fake.state.requests.filter((r) => r.path.endsWith("/AdditionalFlow")).map((r) => r.payload);
    assert.deepEqual(posts, [{ CompanyCode: "1000", FinancialTransaction: "100352", FlowType: "1901", PaymentDate: "2026-10-01", PaymentAmount: 15000, FlowSign: "-", PaymentCur: "INR" }]);
    const named = fake.state.requests.find((r) => r.method === "PATCH" && /ZC_FS_LAS_WEB_T005/.test(r.path));
    assert.deepEqual([named.payload.SanctionNo, named.payload.TransactionNo, named.ifMatch], ["100352", "100352", 'W/"fee"']);
    assert.equal(pre.feesPosted, 1);
    // Read back from T005 with its deal, it is posted: a later Approve never posts it again.
    p.fees = [{ ...p.fees[0], posted: true, transactionNo: "100352" }];
    assert.equal(p.fees.filter((f) => !f.posted).length, 0);
  });
});

test("a Fee/Charge row the maker leaves incomplete is refused before anything reaches SAP", async () => {
  await live(async (fake, cfg) => {
    const s = seed();
    withMaster(s);
    for (const [fee, pattern] of [
      [{ flowType: "", amount: 100, date: "2026-10-01" }, /Fee\/Charges row 1: select a flow type/],
      [{ flowType: "1901", amount: 0, date: "2026-10-01" }, /Fee\/Charges row 1: enter an amount above zero/],
      [{ flowType: "1901", amount: 100, date: "01-10-2026" }, /Fee\/Charges row 1: enter a valid date/],
    ])
      await assert.rejects(prepareCommand(s, maker, "proposalCreate", { ...application(), fees: [fee] }, cfg), pattern);
    assert.equal(fake.state.requests?.length ?? 0, 0);
  });
});
