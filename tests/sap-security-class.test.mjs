import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { startFakeSap } from "./helpers/fake-sap.mjs";
import {
  buildSecurityClassPayload,
  readCollateralMaster,
  readProductTypes,
  shortNameOf,
} from "../server/integrations/sap/security-class.mjs";
import { isinProblem } from "../server/services/commands/collateral-master.mjs";
import { isinCheckDigitWarning, isinProblem as formIsinProblem } from "../src/utils/isin.js";
import { prepareCommand } from "../server/integrations/sap/customer.mjs";
import { seed } from "./helpers/sample-workspace.mjs";
import { command } from "../server/services/index.mjs";

const maker = { username: "maker", role: "maker" };
const PARTNERS = [
  { BusinessPartner: "0700000046", PartnerCategory: "2", PartnerType: "", Name1: "Motherson Group", Name2: "LTD" },
];
/* ZFS_SD_TRMMASTER ProductType rows, as SAP returns them; category 550 is not a class. */
const PRODUCT_TYPES = {
  status: 200,
  body: {
    value: [
      { ProductType: "22B", ProductTypeName: "Loan: Debentures", ProductCategory: "40", ContractType: "2" },
      { ProductType: "01A", ProductTypeName: "Stocks", ProductCategory: "10", ContractType: "2" },
      { ProductType: "26B", ProductTypeName: "Inv: Mutual Funds", ProductCategory: "20", ContractType: "2" },
      { ProductType: "23B", ProductTypeName: "Collateral: Mutual Funds", ProductCategory: "20", ContractType: "2" },
      { ProductType: "23C", ProductTypeName: "Collateral: Equity", ProductCategory: "10", ContractType: "2" },
      { ProductType: "51A", ProductTypeName: "Fixed-term deposit", ProductCategory: "550", ContractType: "5" },
    ],
  },
};
/* The form's collateral model, as the browser sends it (amount and percent normalised). A new
   class is 23B (Mutual Fund, an investment certificate) or 23C (Equity) only (2026-10-28). */
const collateral = (extra = {}) => ({
  productType: "23B",
  nominalValue: 25000000,
  longName: "Prime Industries 8.5% NCD 2029",
  issuer: "0700000046",
  issueStart: "2026-10-01",
  isin: "ine002a01018",
  ltvPercent: 50,
  ...extra,
});
/* A Bond row exactly as ZFS_SD_TRMSECCLASS returns it. */
const bond = (SecurityClass, extra = {}) => ({
  SecurityClass,
  ProductCategory: "40",
  ProductType: "22B",
  ShortName: "Prime Industrie",
  LongName: "Prime Industries 8.5% NCD 2029",
  Issuer: "700000046",
  IssueCurrency: "INR",
  Status: "1",
  NominalValue: 25000000,
  IssueStart: "2026-10-01",
  SAP__Messages: [],
  ...extra,
});

function config(fake) {
  const file = path.join(mkdtempSync(path.join(tmpdir(), "las-sec-test-")), "sap-services.json");
  const svc = { kind: "odata", auth: "a", client: "100", tlsVerify: false, timeoutMs: 300, base: fake.base };
  writeFileSync(
    file,
    JSON.stringify({
      auth: { a: { kind: "basic", user: "test", passwordEnv: "SAP_DS4_100_NIIF_PASSWORD" } },
      services: { lasSanc: svc, trmSecClass: svc, trmMaster: svc },
    }),
  );
  return file;
}
/* The classes SAP holds, which a create adds to: a create reads them first (a retry
   finds its class there) and again when SAP does not answer. */
let held = [];
const heldSet = (set) => () => ({ status: 200, body: { value: held.filter((r) => r.set === set).map(({ set, ...r }) => r) } });
/* SAP's answers: a create returns the class it numbered, a change 200, a delete 204. */
const sapAnswers = (payload, url, method) => {
  if (method === "POST") {
    const row = { ...payload, SecurityClass: "200300", ProductCategory: "40", SAP__Messages: [] };
    held.push({ set: url.pathname.split("/").pop(), ...row });
    return { status: 201, body: row };
  }
  return method === "DELETE" ? { status: 204 } : { status: 200, body: bond("200300", payload) };
};
async function live(fn, options) {
  process.env.SAP_DS4_100_NIIF_PASSWORD = "FourthSignal@0508";
  held = [];
  const fake = await startFakeSap({
    sets: { businessPartnerSet: PARTNERS, ProductType: PRODUCT_TYPES, Bond: heldSet("Bond"), InvestmentCertificate: heldSet("InvestmentCertificate") },
    respond: sapAnswers,
    ...options,
  });
  try {
    await fn(fake, config(fake));
  } finally {
    await fake.close();
  }
}
/* prepareCommand then command(), as the command controller runs them. */
async function run(s, action, b, cfg) {
  const pre = await prepareCommand(s, maker, action, b, cfg);
  return { pre, ...command(s, maker, action, b, pre) };
}

test("the collateral model maps onto the security class entity's own properties", () => {
  assert.equal(shortNameOf("Prime Industries 8.5% NCD 2029"), "Prime Industrie");
  // The payload mapping only: which types may be created is checked before it (prepareCommand).
  const v = { ...collateral({ productType: "22B" }), isin: "INE002A01018" };
  assert.deepEqual(buildSecurityClassPayload(v, { create: true }), {
    ProductType: "22B",
    IssueCurrency: "INR",
    Quotation: "2",
    // Created active: left blank, SAP made the class inactive and refused deals on it.
    Status: "01",
    ShortName: "Prime Industrie",
    LongName: "Prime Industries 8.5% NCD 2029",
    Issuer: "0700000046",
    NominalValue: 25000000,
    IssueStart: "2026-10-01",
  });
  // ProductType and IssueCurrency are Immutable; a stock (Equity 23C) carries ISIN and LTV
  // as a bond does (Stock's $metadata, 2026-10-27).
  const update = buildSecurityClassPayload(v, { create: false, entitySet: "Stock" });
  for (const k of ["ProductType", "IssueCurrency", "Quotation", "Status", "SecurityClass", "isin", "ISIN", "ltvPercent"]) assert.ok(!(k in update), k);
  assert.deepEqual([update.Isin, update.Ltv], ["INE002A01018", 50]);
  // A bond carries both: SAP keeps them in ZFS_LAS_WEB_T002.
  const bondCreate = buildSecurityClassPayload(v, { create: true, entitySet: "Bond" });
  assert.equal(bondCreate.Isin, "INE002A01018");
  assert.equal(bondCreate.Ltv, 50);
  const bondUpdate = buildSecurityClassPayload(v, { create: false, entitySet: "Bond" });
  assert.deepEqual([bondUpdate.Isin, bondUpdate.Ltv, "ProductType" in bondUpdate], ["INE002A01018", 50, false]);
  // So does an investment certificate (L-699).
  const icCreate = buildSecurityClassPayload({ ...v, productType: "26B" }, { create: true, entitySet: "InvestmentCertificate" });
  assert.deepEqual([icCreate.ProductType, icCreate.Isin, icCreate.Ltv], ["26B", "INE002A01018", 50]);
});

test("an ISIN's structure is enforced; its check digit only warns", () => {
  // Accepted: the structure is right, whether or not the check digit matches.
  for (const ok of ["INE002A01018", "US0378331005", "INF200K01VT2", "INE002A01045", "INE002A01019"]) {
    assert.equal(isinProblem(ok), "", ok);
    assert.equal(formIsinProblem(ok), "", ok);
  }
  // Refused: wrong length, no country letters, a symbol, a letter as the check digit.
  for (const bad of ["IN12345", "1NE002A01018", "INE002A-1018", "INE002A0101T", "INE002A0104T"]) {
    assert.notEqual(isinProblem(bad), "", bad);
    assert.notEqual(formIsinProblem(bad), "", bad);
  }
  assert.equal(formIsinProblem("ine002a01018"), "", "lower case is accepted; the server upper-cases it");
  // The caution names the digit the ISIN standard computes, and is silent when it matches.
  assert.ok(isinCheckDigitWarning("INE002A01045").includes("gives 2 for INE002A0104 (INE002A01042)"));
  assert.equal(isinCheckDigitWarning("INE002A01018"), "");
  assert.equal(isinCheckDigitWarning("IN12345"), "", "a refused ISIN gets its refusal, not a caution");
});

test("product types are SAP's, categories 20 and 40 and 23C Equity; only 23B and 23C can be created", async () => {
  const fake = await startFakeSap({ sets: { ProductType: PRODUCT_TYPES } });
  try {
    assert.deepEqual(
      (await readProductTypes(fake.service)).map((t) => [t.code, t.name, t.entitySet, t.label || "", !!t.creatable]),
      [
        ["22B", "Loan: Debentures", "Bond", "", false],
        ["23B", "Collateral: Mutual Funds", "InvestmentCertificate", "Mutual Fund", true],
        ["23C", "Collateral: Equity", "Stock", "Equity", true],
        ["26B", "Inv: Mutual Funds", "InvestmentCertificate", "", false],
      ],
    );
  } finally {
    await fake.close();
  }
});

test("create posts to the product type's entity set and keeps SAP's number", async () => {
  await live(async (fake, cfg) => {
    const s = seed();
    const { pre, id } = await run(s, "collateralMasterCreate", collateral(), cfg);
    assert.deepEqual(
      fake.state.requests.map((r) => [r.method, r.path.split("/").pop()]),
      [["POST", "InvestmentCertificate"]],
    );
    assert.equal(fake.state.requests[0].payload.NominalValue, 25000000);
    // The class's ISIN and LTV go to SAP (ZFS_LAS_WEB_T002).
    assert.deepEqual([fake.state.requests[0].payload.Isin, fake.state.requests[0].payload.Ltv], ["INE002A01018", 50]);
    assert.equal(pre.record.securityClass, "200300");
    assert.ok(pre.message.includes("security class 200300 (23B Collateral: Mutual Funds)"), pre.message);
    assert.equal(id, "InvestmentCertificate/200300");
    const row = s.collateralMaster.find((x) => x.id === id);
    assert.equal(row.isin, "INE002A01018");
    assert.equal(row.ltvPercent, 50);
    assert.ok(s.audit.some((a) => a.action === "SAP_SECURITY_CLASS_CREATED" && a.entity === id));
  });
});

test("anything LAS or SAP's metadata would refuse never reaches SAP", async () => {
  await live(async (fake, cfg) => {
    const s = seed();
    const refused = async (b, pattern) =>
      assert.rejects(prepareCommand(s, maker, "collateralMasterCreate", collateral(b), cfg), pattern);
    await refused({ productType: "ZZZ" }, /Select a product type/);
    await refused({ nominalValue: 0 }, /more than zero/);
    // Stocks (category 10) are not offered, other than 23C.
    await refused({ productType: "01A" }, /Select a product type/);
    // Listed, but not one a new class may be created with.
    await refused({ productType: "22B" }, /only as 23B \(Mutual Fund\) or 23C \(Equity\)/);
    // An investment certificate holds NominalValue as Edm.Decimal(15,6).
    await refused({ nominalValue: 1e20 }, /below/);
    await refused({ longName: "x".repeat(61) }, /at most 60 characters in SAP \(61 entered\)/);
    await refused({ issuer: "0799999999" }, /not in SAP's business partner list/);
    await refused({ issueStart: "2026-02-30" }, /valid date/);
    await refused({ isin: "" }, /ISIN is required/);
    await refused({ isin: "INE002A0101T" }, /check digit and must be a number/);
    await refused({ isin: "IN12345" }, /12 characters/);
    await refused({ ltvPercent: 120 }, /between 0 and 100/);
    await assert.rejects(
      prepareCommand(s, { username: "auditor", role: "auditor" }, "collateralMasterCreate", collateral(), cfg),
      /Your role cannot perform this action/,
    );
    assert.equal(fake.state.requests?.length ?? 0, 0);
  });
});

test("a second class with the same ISIN is refused before SAP is asked", async () => {
  await live(async (fake, cfg) => {
    const s = seed();
    await run(s, "collateralMasterCreate", collateral(), cfg);
    await assert.rejects(
      prepareCommand(s, maker, "collateralMasterCreate", collateral({ longName: "Another bond" }), cfg),
      /ISIN INE002A01018 is already recorded on security class 200300/,
    );
    assert.equal(fake.state.requests.length, 1);
  });
});

test("a create SAP saves but answers too late for is reported as created, not failed", async () => {
  await live(
    async (fake, cfg) => {
      const s = seed();
      const { pre, id } = await run(s, "collateralMasterCreate", collateral(), cfg);
      assert.equal(fake.state.requests.length, 1, "posted once");
      assert.equal(id, "InvestmentCertificate/200300");
      assert.match(pre.message, /security class 200300 .*SAP was slow to answer, but it saved the class/);
      assert.ok(s.audit.some((a) => a.action === "SAP_SECURITY_CLASS_CREATED"));
    },
    {
      // SAP saves the class, then answers after LAS (timeoutMs 300) has stopped waiting.
      respond: async (payload, url, method) => {
        const answer = sapAnswers(payload, url, method);
        await new Promise((r) => setTimeout(r, 600));
        return answer;
      },
    },
  );
});

test("a retry finds the class SAP already saved and does not post it again", async () => {
  await live(async (fake, cfg) => {
    const s = seed();
    held.push({ set: "InvestmentCertificate", ...bond("200310", { Isin: "INE002A01018", LongName: collateral().longName, ProductCategory: "20", ProductType: "23B" }) });
    const { pre, id } = await run(s, "collateralMasterCreate", collateral(), cfg);
    assert.equal(fake.state.requests?.length ?? 0, 0, "nothing posted");
    assert.equal(id, "InvestmentCertificate/200310");
    assert.match(pre.message, /security class 200310 .*SAP had already saved it; it was not created twice/);
    // The same ISIN on a different security is refused, again without posting.
    const t = seed();
    await assert.rejects(
      prepareCommand(t, maker, "collateralMasterCreate", collateral({ longName: "Another bond" }), cfg),
      /ISIN INE002A01018 is already on security class 200310 in SAP/,
    );
    assert.equal(fake.state.requests?.length ?? 0, 0);
  });
});

test("update patches the class by its key; the product type cannot change", async () => {
  await live(async (fake, cfg) => {
    const s = seed();
    const key = { entitySet: "Bond", securityClass: "200300" };
    // An existing class of a type no longer created (22B) is still changed as it is.
    await run(s, "collateralMasterUpdate", { ...collateral({ productType: "22B", nominalValue: 30000000, ltvPercent: 45 }), ...key }, cfg);
    const [req] = fake.state.requests;
    assert.equal(req.method, "PATCH");
    assert.equal(decodeURIComponent(req.path.split("/").pop()), "Bond('200300')");
    assert.equal(req.payload.NominalValue, 30000000);
    assert.equal(req.payload.Ltv, 45);
    assert.ok(!("ProductType" in req.payload));
    // A class SAP holds without a LAS row gains one on its first edit.
    assert.equal(s.collateralMaster.find((x) => x.id === "Bond/200300").ltvPercent, 45);
    await assert.rejects(
      prepareCommand(s, maker, "collateralMasterUpdate", { ...collateral({ productType: "26B" }), ...key }, cfg),
      /does not allow the product type/,
    );
    assert.equal(fake.state.requests.length, 1);
  });
});

test("delete removes the class in SAP and LAS's ISIN and LTV with it", async () => {
  await live(async (fake, cfg) => {
    const s = seed();
    await run(s, "collateralMasterCreate", collateral(), cfg);
    await run(s, "collateralMasterDelete", { entitySet: "InvestmentCertificate", securityClass: "200300" }, cfg);
    assert.deepEqual(fake.state.requests.map((r) => r.method), ["POST", "DELETE"]);
    assert.equal(s.collateralMaster.length, 0);
    assert.ok(s.audit.some((a) => a.action === "SAP_SECURITY_CLASS_DELETED"));
  });
});

test("SAP's own error text reaches the caller and nothing is saved", async () => {
  await live(
    async (fake, cfg) => {
      const s = seed();
      await assert.rejects(
        prepareCommand(s, maker, "collateralMasterCreate", collateral(), cfg),
        (e) => e.status === 502 && /Issuer 0700000046 has no issuer role/.test(e.message) && /Check the business partner/.test(e.message),
      );
      assert.equal(fake.state.requests.length, 1, "no retry");
      assert.equal(s.collateralMaster, undefined);
    },
    {
      respond: () => ({
        status: 400,
        body: { error: { code: "FWZZ/001", message: "Issuer 0700000046 has no issuer role", details: [{ message: "Check the business partner" }] } },
      }),
    },
  );
});

test("the list holds only classes with a ZFS_LAS_WEB_T002 row, follows SAP's pages and joins the issuer's name", async () => {
  // Each set's first page as LAS asked for it: SAP is told to list only the T002 classes.
  const asked = [];
  const empty = (url) => (asked.push(["Stock", url.searchParams.get("$filter")]), { status: 200, body: { value: [] } });
  const fake = await startFakeSap({
    sets: {
      businessPartnerSet: PARTNERS,
      Stock: empty,
      // SAP lists every investment certificate; only 300045 has a T002 row.
      InvestmentCertificate: () => ({
        status: 200,
        body: {
          value: [
            bond("300045", { ProductCategory: "20", ProductType: "26B", LongName: "SBI Liquid Fund", Isin: "INE002A01018", Ltv: 50 }),
            bond("300000", { ProductCategory: "20", ProductType: "26B", Isin: "", Ltv: 0 }),
          ],
        },
      }),
      // Page one points on with SAP's server-absolute nextLink; page two ends the set.
      Bond: (url) =>
        url.searchParams.get("$skiptoken")
          ? {
              status: 200,
              body: {
                value: [
                  bond("200301", { Issuer: "799999999", LongName: "", Isin: "INE009A07021", Ltv: 0 }),
                  bond("200302", { Isin: "", Ltv: 0 }),
                ],
              },
            }
          : {
              status: 200,
              body: {
                value: [bond("200300", { Isin: "INE002A01018", Ltv: 50 })],
                "@odata.nextLink": `${new URL(fakeBase).pathname}/Bond?$filter=x&sap-client=100&$skiptoken=100`,
              },
            },
    },
  });
  const fakeBase = fake.base + "/sap/opu/odata4/svc/0001";
  const service = { ...fake.service, key: "sec-test", base: fakeBase };
  try {
    // LAS's own values for a bond are ignored: ZFS_LAS_WEB_T002 (through SAP) wins.
    const s = { collateralMaster: [{ id: "Bond/200300", isin: "INE999A01011", ltvPercent: 99 }, { id: "Bond/200301", isin: "INE999A01029", ltvPercent: 60 }] };
    const rows = await readCollateralMaster(s, service, fake.service);
    assert.deepEqual(asked, [["Stock", "Status ne '2' and (Isin ne '' or Ltv gt 0)"]]);
    assert.deepEqual(
      rows.map((r) => [r.id, r.issuer, r.issuerName, r.isin, r.ltvPercent, r.lendable]),
      [
        // SAP answers the issuer unpadded; the row carries businessPartnerSet's number.
        ["Bond/200300", "0700000046", "Motherson Group LTD", "INE002A01018", 50, true],
        // A T002 row with an ISIN but no LTV is listed, not lendable. 200302 (no T002 row)
        // is left out, and so are the stock sets, which are not even read.
        ["Bond/200301", "799999999", "", "INE009A07021", null, false],
        // An investment certificate with a T002 row is listed and lendable (L-699).
        ["InvestmentCertificate/300045", "0700000046", "Motherson Group LTD", "INE002A01018", 50, true],
      ],
    );
  } finally {
    await fake.close();
  }
});

test("a create SAP has not finished is never posted again: the retry is held until SAP shows it", async () => {
  const { SETTLE } = await import("../server/integrations/sap/security-class.mjs");
  const saved = { ...SETTLE };
  Object.assign(SETTLE, { tries: 2, everyMs: 50 }); // look twice, quickly
  let finish;
  try {
    await live(
      async (fake, cfg) => {
        const s = seed();
        const b = collateral({ isin: "ine002a01026", longName: "Slow bond" });
        // SAP takes longer than LAS waits (timeoutMs 300) and has not saved it when LAS looks.
        await assert.rejects(
          prepareCommand(s, maker, "collateralMasterCreate", b, cfg),
          (e) => e.status === 503 && /SAP has not confirmed the new security class yet/.test(e.message) && /Creating ISIN INE002A01026 again is held for 10 minutes/.test(e.message),
        );
        assert.equal(fake.state.requests.length, 1);
        // The user retries at once: refused, nothing posted.
        await assert.rejects(prepareCommand(s, maker, "collateralMasterCreate", b, cfg), (e) => e.status === 409 && /SAP is still saving the security class for ISIN INE002A01026/.test(e.message));
        assert.equal(fake.state.requests.length, 1, "never posted twice");
        // SAP finishes; the next attempt finds its class and records it, still without posting.
        finish();
        await new Promise((r) => setTimeout(r, 50));
        const { pre } = await run(s, "collateralMasterCreate", b, cfg);
        assert.equal(fake.state.requests.length, 1);
        assert.match(pre.message, /security class 200300 .*SAP had already saved it; it was not created twice/);
      },
      {
        respond: async (payload, url, method) => {
          await new Promise((r) => (finish = r));
          return sapAnswers(payload, url, method);
        },
      },
    );
  } finally {
    Object.assign(SETTLE, saved);
    finish?.();
  }
});

test("a create asks SAP only for the T002 classes, reuses the workspace's partners and the product types the form read", async () => {
  const asked = [];
  await live(
    async (fake, cfg) => {
      const { readProductTypes } = await import("../server/integrations/sap/security-class.mjs");
      const { sapService } = await import("../server/integrations/sap/customer.mjs");
      // The form's list (GET /api/sap/product-types), read a moment before the create.
      await readProductTypes(sapService("trmMaster", cfg));
      asked.length = 0;
      const s = seed();
      // The workspace's business partners, read at the start of the same request.
      Object.defineProperty(s, "sapRows", { value: { partners: [{ partner: "0700000046", name: "Motherson Group LTD" }] } });
      const { pre } = await run(s, "collateralMasterCreate", collateral(), cfg);
      assert.equal(pre.record.securityClass, "200300");
      // One read in front of the POST: the set's T002 classes, by SAP's own filter.
      assert.deepEqual(asked, [["InvestmentCertificate", "Status ne '2' and (Isin ne '' or Ltv gt 0)"]]);
      assert.equal(fake.state.requests.length, 1);
    },
    {
      sets: {
        businessPartnerSet: () => (asked.push(["businessPartnerSet"]), { status: 200, body: { d: { results: PARTNERS } } }),
        ProductType: () => (asked.push(["ProductType"]), PRODUCT_TYPES),
        InvestmentCertificate: (url) => (asked.push(["InvestmentCertificate", url.searchParams.get("$filter")]), heldSet("InvestmentCertificate")()),
      },
    },
  );
});
