import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { startFakeSap } from "./helpers/fake-sap.mjs";
import {
  buildCollateralLinePayload,
  buildLasSanctionPayload,
  lasSanctionPath,
  sanctionRecords,
  syncApplicationSanction,
} from "../server/integrations/sap/loan-sanction.mjs";
import { prepareCommand } from "../server/integrations/sap/customer.mjs";
import { seed } from "../server/db/seed.mjs";
import { command } from "../server/services/index.mjs";

const maker = { username: "maker", role: "maker" };
const ROW = "LasSanction(CompanyCode='1000',SrNo='10000004')";
const ETAG = 'W/"SADL-202610011158096059360C~20261001115809.6059360"';
/* ZFS_SD_TRMSECCLASS: one bond with its ZFS_LAS_WEB_T002 row (ISIN, LTV 50). */
const empty = () => ({ status: 200, body: { value: [] } });
const sets = {
  companyCodeSet: [{ Companycode: "1000", Companyname: "NIIF IFL" }],
  businessPartnerSet: [{ BusinessPartner: "0700000121", PartnerCategory: "2", PartnerType: "", Name1: "Acme Infra", Name2: "Limited" }],
  Stock: empty,
  InvestmentCertificate: empty,
  Bond: () => ({
    status: 200,
    body: {
      value: [
        { SecurityClass: "200300", ProductCategory: "40", ProductType: "22B", ShortName: "Prime 8.5% NCD", LongName: "Prime Industries 8.5% NCD 2029", Issuer: "700000121", NominalValue: 1000, IssueCurrency: "INR", IssueStart: "2024-01-01", Status: "1", Isin: "INE002A07018", Ltv: 50 },
        { SecurityClass: "200301", ProductCategory: "40", ProductType: "22B", ShortName: "Acme 9% NCD", LongName: "Acme Infra 9% NCD 2030", Issuer: "700000121", NominalValue: 1000, IssueCurrency: "INR", IssueStart: "2024-01-01", Status: "1", Isin: "INE009A07021", Ltv: 40 },
      ],
    },
  }),
  // The row by key, as LasSanction answers a GET: the ETag is in the body.
  [ROW]: { status: 200, body: { CompanyCode: "1000", SrNo: "10000004", "@odata.etag": ETAG } },
};
const line = { productType: "22B", entitySet: "Bond", securityClass: "200300", quantity: 20000, collateralValue: 1500, ltvPercent: 50 }; // per unit: 20,000 × 1,500 = 3Cr
const application = (extra = {}) => ({
  companyCode: "1000",
  partner: "0700000121",
  requested: 10000000,
  startDate: "2026-10-01",
  endDate: "2027-09-30",
  penalCharges: 2,
  loanType: "LAS",
  currency: "INR",
  collateralLines: [line],
  ...extra,
});

function config(fake) {
  const file = path.join(mkdtempSync(path.join(tmpdir(), "las-sanc-test-")), "sap-services.json");
  const svc = { kind: "odata", auth: "a", client: "100", tlsVerify: false, timeoutMs: 300, base: fake.base };
  writeFileSync(
    file,
    JSON.stringify({
      auth: { a: { kind: "basic", user: "test", passwordEnv: "SAP_DS4_100_NIIF_PASSWORD" } },
      services: { lasSanc: svc, trmSecClass: svc, lasSanction: svc, trmFac: svc },
    }),
  );
  return file;
}
/* LasSanction's answers: 201 with SrNo from ZFS_LAS01, 200 on PATCH, 204 on DELETE. */
const answers = (payload, url, method) =>
  method === "POST"
    ? { status: 201, body: { ...payload, SrNo: "10000004", CreatedBy: "FS_DEV3", "@odata.etag": ETAG } }
    : { status: method === "DELETE" ? 204 : 200, body: {} };
async function live(fn, options) {
  process.env.SAP_MODE = "live";
  process.env.SAP_DS4_100_NIIF_PASSWORD = "secret";
  const fake = await startFakeSap({ sets, respond: answers, ...options });
  try {
    await fn(fake, config(fake));
  } finally {
    process.env.SAP_MODE = "simulation";
    await fake.close();
  }
}
const writes = (fake) => (fake.state.requests || []).map((r) => [r.method, r.path.split("/").pop(), r.ifMatch]);

test("the application maps onto LasSanction; its collateral lines onto LasSanctionCollateral", () => {
  const p = {
    companyCode: "1000",
    partner: "0700000121",
    partnerDesc: "Acme Infra Limited",
    customerType: "Organization",
    proposalDate: "2026-10-01",
    penalCharges: 2,
    loanType: "LAS",
    requested: 10000000,
    startDate: "2026-10-01",
    endDate: "",
    currency: "INR",
    collateralLines: [{ productType: "22B", securityClass: "200300", quantity: 20000 }],
    collateralValue: 30000000,
    ltvPercent: 50,
    maxLoanAmount: 15000000,
    sanctionNo: "",
  };
  assert.deepEqual(buildLasSanctionPayload(p, { create: true }), {
    CompanyCode: "1000",
    Status: "01",
    ProposalDate: "2026-10-01",
    CustomerCode: "0700000121",
    CustomerName: "Acme Infra Limited",
    CustomerType: "Organization",
    PenalInterest: 2,
    LoanType: "LAS",
    RequestedAmount: 10000000,
    StartDate: "2026-10-01",
    // The header keeps only the totals; every line is a T003 row.
    CollateralType: "",
    Security: "",
    Quantity: 0,
    Currency: "INR",
    CollateralValue: 30000000,
    LtvPct: 50,
    MaxLoanAmount: 15000000,
    SanctionNo: "",
  });
  // An update never sends the key. Status is pending (01) until the checker approves,
  // then approved (02) with the Sanction No SAP generated for the facility.
  const update = buildLasSanctionPayload({ ...p, sanctionNo: "100352" }, { create: false });
  for (const k of ["CompanyCode", "SrNo", "EndDate"]) assert.ok(!(k in update), k);
  assert.deepEqual([update.SanctionNo, update.Currency, update.Status], ["100352", "INR", "01"]);
  const approved = buildLasSanctionPayload({ ...p, sanctionNo: "100352", approvedBy: "checker", stage: 31 }, { create: false });
  assert.equal(approved.Status, "02");
  // A stored line → its row; Currency travels with the amounts (L-697).
  assert.deepEqual(
    buildCollateralLinePayload({ securityClass: "200300", quantity: 20000, value: 30000000, ltvPercent: 50, maxLoanAmount: 15000000 }, "INR"),
    { Security: "200300", Quantity: 20000, CollateralValue: 30000000, LtvPct: 50, MaxLoanAmount: 15000000, Currency: "INR" },
  );
  assert.equal(lasSanctionPath("1000", "10000004"), ROW);
});

test("saving an application in live mode creates its SAP row, then one T003 row per collateral line", async () => {
  await live(async (fake, cfg) => {
    const s = seed();
    const b = application({
      collateralLines: [line, { productType: "22B", entitySet: "Bond", securityClass: "200301", quantity: 5, collateralValue: 200000, ltvPercent: 40 }],
    });
    const pre = await prepareCommand(s, maker, "proposalCreate", b, cfg);
    assert.deepEqual(pre.lasSanction, { srNo: "10000004", companyCode: "1000", lines: 2 });
    assert.deepEqual(writes(fake), [
      ["POST", "LasSanction", undefined],
      ["POST", "_Collateral", undefined],
      ["POST", "_Collateral", undefined],
    ]);
    assert.equal(fake.state.requests[1].path.split("/").slice(-2).join("/"), ROW + "/_Collateral");
    const sent = fake.state.requests[0].payload;
    assert.deepEqual(
      [sent.CompanyCode, sent.Status, sent.CustomerCode, sent.CustomerName, sent.RequestedAmount, sent.Security, sent.LtvPct, sent.MaxLoanAmount],
      ["1000", "01", "0700000121", "Acme Infra Limited", 10000000, "", 49.68, 15400000],
    );
    assert.deepEqual(
      fake.state.requests.slice(1).map((r) => r.payload),
      [
        // CollateralValue per unit, so MaxLoanAmount = Quantity × CollateralValue × LtvPct ÷ 100.
        { Security: "200300", Quantity: 20000, CollateralValue: 1500, LtvPct: 50, MaxLoanAmount: 15000000, Currency: "INR" },
        { Security: "200301", Quantity: 5, CollateralValue: 200000, LtvPct: 40, MaxLoanAmount: 400000, Currency: "INR" },
      ],
    );
    const { id } = command(s, maker, "proposalCreate", b, pre);
    const p = s.proposals.find((x) => x.id === id);
    assert.equal(p.sapSrNo, "10000004");
    assert.ok(s.audit.some((a) => a.action === "SAP_LAS_SANCTION_CREATED" && a.entity === id));
  });
});

test("SAP refusing the row refuses the save; LAS's own refusals never reach SAP", async () => {
  await live(
    async (fake, cfg) => {
      const s = seed();
      await assert.rejects(
        prepareCommand(s, maker, "proposalCreate", application(), cfg),
        (e) => e.status === 502 && e.audit === "SAP_LAS_SANCTION_FAILED" && /Together with property 'MaxLoanAmount'/.test(e.message),
      );
      assert.equal(fake.state.requests.length, 1, "no retry");
      // A bad date is LAS's to refuse: nothing is posted.
      await assert.rejects(prepareCommand(s, maker, "proposalCreate", application({ endDate: "2026-01-01" }), cfg), /End date cannot be before/);
      assert.equal(fake.state.requests.length, 1);
    },
    { respond: () => ({ status: 400, body: { error: { message: "Together with property 'MaxLoanAmount' also property 'Currency' needs to be provided" } } }) },
  );
});

test("a refused collateral line removes the header again and refuses the save", async () => {
  await live(
    async (fake, cfg) => {
      const s = seed();
      await assert.rejects(
        prepareCommand(s, maker, "proposalCreate", application(), cfg),
        (e) => e.audit === "SAP_LAS_SANCTION_FAILED" && /collateral line 1 \(security class 200300\): Security 200300 unknown/.test(e.message) && /removed from SAP again/.test(e.message),
      );
      assert.deepEqual(writes(fake), [
        ["POST", "LasSanction", undefined],
        ["POST", "_Collateral", undefined],
        ["DELETE", ROW, ETAG],
      ]);
    },
    {
      respond: (payload, url, method) =>
        url.pathname.endsWith("/_Collateral") ? { status: 400, body: { error: { message: "Security 200300 unknown" } } } : answers(payload, url, method),
    },
  );
});

test("a stage change patches the row with If-Match from SAP's ETag", async () => {
  await live(async (fake) => {
    const p = { companyCode: "1000", sapSrNo: "10000004", partner: "0700000121", requested: 10000000, sanctionNo: "100352", collateralLines: [] };
    const service = { ...fake.service, key: "las-sanc-sync" };
    assert.deepEqual(await syncApplicationSanction(p, service), { srNo: "10000004" });
    assert.deepEqual(writes(fake), [["PATCH", ROW, ETAG]]);
    assert.equal(fake.state.requests[0].payload.SanctionNo, "100352");
    // An application without a row (simulation, or raised before) is not synced.
    assert.equal(await syncApplicationSanction({ ...p, sapSrNo: "" }, service), undefined);
    assert.equal(fake.state.requests.length, 1);
  });
});

test("deleting an application before approval deletes its SAP row first", async () => {
  await live(async (fake, cfg) => {
    const s = seed();
    const b = application();
    const { id } = command(s, maker, "proposalCreate", b, await prepareCommand(s, maker, "proposalCreate", b, cfg));
    const pre = await prepareCommand(s, maker, "proposalDelete", { id }, cfg);
    assert.deepEqual(pre.lasSanction, { srNo: "10000004", companyCode: "1000", alreadyGone: false });
    // The header only: SAP deletes its T003 lines with it.
    assert.deepEqual(writes(fake).slice(2), [["DELETE", ROW, ETAG]]);
    command(s, maker, "proposalDelete", { id }, pre);
    assert.ok(!s.proposals.some((x) => x.id === id));
    assert.ok(s.audit.some((a) => a.action === "SAP_LAS_SANCTION_DELETED" && a.entity === id));
  });
});

test("an application past credit assessment, or with collateral, cannot be deleted, and SAP is not asked", async () => {
  await live(async (fake, cfg) => {
    const s = seed();
    const b = application();
    const { id } = command(s, maker, "proposalCreate", b, await prepareCommand(s, maker, "proposalCreate", b, cfg));
    const p = s.proposals.find((x) => x.id === id);
    p.stage = 30;
    await assert.rejects(prepareCommand(s, maker, "proposalDelete", { id }, cfg), /not reached sanction approval/);
    p.stage = 10;
    command(s, maker, "collateralAdd", { proposalId: id, securityId: "SEC02", quantity: 100, depository: "NSDL", reference: "PLEDGE-1", expiry: "2030-01-01" });
    await assert.rejects(prepareCommand(s, maker, "proposalDelete", { id }, cfg), /Collateral is recorded/);
    await assert.rejects(prepareCommand(s, { username: "checker", role: "checker" }, "proposalDelete", { id }, cfg), /Your role cannot/);
    assert.deepEqual(writes(fake).map((w) => w[0]), ["POST", "POST"]);
  });
});

test("simulation saves and deletes in LAS only", async () => {
  process.env.SAP_MODE = "simulation";
  const fake = await startFakeSap({ sets, respond: answers });
  try {
    const s = seed();
    const cfg = config(fake);
    const b = application();
    const pre = await prepareCommand(s, maker, "proposalCreate", b, cfg);
    assert.equal(pre.lasSanction, undefined);
    const { id } = command(s, maker, "proposalCreate", b, pre);
    assert.equal(s.proposals.find((x) => x.id === id).sapSrNo, "");
    assert.equal(await prepareCommand(s, maker, "proposalDelete", { id }, cfg), undefined);
    assert.equal(fake.state.requests?.length ?? 0, 0);
  } finally {
    await fake.close();
  }
});

test("the Sanctions tab shows SAP's rows, joined to the LAS application that owns them", () => {
  const s = { proposals: [{ id: "LAS-1", companyCode: "1000", sapSrNo: "10000004", lan: "LAN1", tenure: 12, rate: 11, approvedOn: "2026-10-02" }] };
  const rows = [
    { CompanyCode: "1000", SrNo: "10000005", CustomerName: "Made in SAP", RequestedAmount: 500, Currency: "INR", Status: "02", CreatedDate: "2026-10-01", CreatedTime: "09:00:00" },
    // Still pending: on the Applications tab, not here.
    { CompanyCode: "1000", SrNo: "10000006", CustomerName: "Pending", RequestedAmount: 900, Currency: "INR", Status: "01", CreatedDate: "2026-10-01", CreatedTime: "13:00:00" },
    { CompanyCode: "1000", SrNo: "10000004", SanctionNo: "100352", CustomerCode: "0700000121", CustomerName: "Acme Infra Limited", RequestedAmount: 10000000, Currency: "INR", Status: "02", Security: "200300", LtvPct: 50, CreatedDate: "2026-10-01", CreatedTime: "12:00:00", _Collateral: [{ Security: "200300", PurTransaction: "16200300", Quantity: 20000, CollateralValue: 30000000, LtvPct: 50, MaxLoanAmount: 15000000, Currency: "INR" }] },
  ];
  const records = sanctionRecords(rows, s, () => 2500000);
  assert.deepEqual(records.map((r) => r.SrNo), ["10000004", "10000005"]);
  const [first, second] = records;
  assert.deepEqual(
    [first.SrNo, first.SanctionNumber, first.ApplicationId, first.LAN, first.LimitAmount, first.UtilizedAmount, first.AvailableAmount, first.SecurityNumber, first.Term],
    ["10000004", "100352", "LAS-1", "LAN1", 10000000, 2500000, 7500000, "200300", 12],
  );
  assert.deepEqual(first.CollateralLines, [{ Security: "200300", Transaction: "16200300", Quantity: 20000, CollateralValue: 30000000, LtvPct: 50, MaxLoanAmount: 15000000 }]);
  // A row with no LAS application has no utilisation to show.
  assert.deepEqual([second.SrNo, second.ApplicationId, second.UtilizedAmount, second.AvailableAmount], ["10000005", "", null, null]);
});

test("the SAP row's status follows the checker's decision", async () => {
  const { lasSanctionStatus } = await import("../server/integrations/sap/loan-sanction.mjs");
  assert.equal(lasSanctionStatus({ stage: 10 }), "01");
  assert.equal(lasSanctionStatus({ stage: 31, approvedBy: "checker" }), "02");
  assert.equal(lasSanctionStatus({ stage: 99 }), "03");
  assert.equal(lasSanctionStatus({ stage: 10, returned: true }), "04");
});

test("a T003 row carries quantity, per-unit value, LTV and quantity × value × LTV ÷ 100", () => {
  // 12 × 400 = 4,800 at 50% → 2,400.
  const l = { securityClass: "300058", quantity: 12, unitValue: 400, value: 4800, ltvPercent: 50, maxLoanAmount: 2400 };
  assert.deepEqual(buildCollateralLinePayload(l, "INR"), { Security: "300058", Quantity: 12, CollateralValue: 400, LtvPct: 50, MaxLoanAmount: 2400, Currency: "INR" });
  // The old rule (value × LTV = 200) is refused before anything reaches SAP.
  assert.throws(() => buildCollateralLinePayload({ ...l, maxLoanAmount: 200 }, "INR"), /does not equal quantity × collateral value × LTV ÷ 100 \(2400\)/);
});

test("the Sanctions tab shows SAP's UTC log stamps in IST and the LAS users, not FS_DEV", () => {
  const s = { proposals: [{ id: "LAS-1", companyCode: "1000", sapSrNo: "10000020", createdBy: "maker", approvedBy: "checker", approvedOn: "2026-10-06", approvedTime: "12:10:21" }] };
  const rows = [
    // SAP's own stamps, as DS4 returns them: UTC, by the technical user.
    { CompanyCode: "1000", SrNo: "10000020", Status: "02", CreatedBy: "FS_DEV", CreatedDate: "2026-10-05", CreatedTime: "20:37:01", ChangedBy: "FS_DEV", ChangedDate: "2026-10-06", ChangedTime: "06:40:21" },
    // Never changed: ChangedDate null and ChangedTime "00:00:00" mean no change, not midnight.
    { CompanyCode: "1000", SrNo: "10000021", Status: "03", CreatedBy: "FS_DEV", CreatedDate: "2026-10-06", CreatedTime: "01:00:00", ChangedBy: "", ChangedDate: null, ChangedTime: "00:00:00" },
  ];
  const [unchanged, approved] = sanctionRecords(rows, s, () => 0);
  // 20:37 UTC on the 5th is 02:07 IST on the 6th.
  assert.deepEqual(
    [approved.CreatedBy, approved.CreatedOn, approved.CreatedAt, approved.ChangedBy, approved.ChangedOn, approved.ChangedAt, approved.ApprovedBy],
    ["maker", "2026-10-06", "02:07:01", "checker", "2026-10-06", "12:10:21", "checker"],
  );
  assert.deepEqual(
    [unchanged.CreatedBy, unchanged.CreatedOn, unchanged.CreatedAt, unchanged.ChangedBy, unchanged.ChangedOn, unchanged.ChangedAt],
    ["FS_DEV", "2026-10-06", "06:30:00", "", "", ""],
  );
});
