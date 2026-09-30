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
    { collateralType: "Equity Shares", securityId: "SEC02", quantity: 20000, ltvPercent: 50 },
    { collateralType: "Equity Shares", securityId: "SEC05", quantity: 10000, ltvPercent: 40 },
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
      services: { lasSanc: svc, trmFac: svc },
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

test("a live application creates one facility and takes SAP's number as its sanction", async () => {
  await live(async (fake, cfg) => {
    const s = seed();
    const pre = await prepareCommand(s, maker, "proposalCreate", application(), cfg);
    assert.equal(fake.state.posts.length, 1);
    assert.equal(fake.state.posts[0].CreditLineAmount, 25000000);
    assert.equal(fake.state.posts[0].Partner, "0700000121");
    assert.deepEqual(pre.facility, { number: "100352", companyCode: "1000", messages: [] });
    // The throwaway validation run left the workspace untouched.
    assert.equal(s.proposals.length, seed().proposals.length);

    const { id } = command(s, maker, "proposalCreate", application(), pre);
    const p = s.proposals.find((x) => x.id === id);
    assert.equal(p.sanctionNo, "100352");
    assert.equal(p.partner, "0700000121");
    // Not in the Facility contract, so kept on the LAS record.
    assert.equal(p.penalCharges, 2);
    assert.equal(p.maxLoanAmount, 22200000);
    assert.ok(s.audit.some((a) => a.action === "SAP_FACILITY_CREATED" && a.entity === id && /100352/.test(a.detail)));
  });
});

test("SAP's refusal reaches the caller and nothing is saved", async () => {
  await live(
    async (fake, cfg) => {
      await assert.rejects(
        prepareCommand(seed(), maker, "proposalCreate", application(), cfg),
        (e) => e.status === 502 && /Product type PSL is not defined/.test(e.message) && /Check the start date/.test(e.message),
      );
      assert.equal(fake.state.posts.length, 1, "no retry");
    },
    {
      respond: () => ({
        status: 400,
        body: { error: { code: "X", message: "Product type PSL is not defined", details: [{ message: "Check the start date" }] } },
      }),
    },
  );
});

test("an application LAS would refuse never reaches SAP", async () => {
  await live(async (fake, cfg) => {
    await assert.rejects(
      prepareCommand(seed(), maker, "proposalCreate", { ...application(), endDate: "2026-09-01" }, cfg),
      /End date cannot be before the start date/,
    );
    await assert.rejects(
      prepareCommand(seed(), { username: "auditor", role: "auditor" }, "proposalCreate", application(), cfg),
      /Your role cannot perform this action/,
    );
    assert.equal(fake.state.posts.length, 0);
  });
});

test("a 201 without a facility number is not a success", async () => {
  await live(
    async (fake, cfg) => {
      await assert.rejects(prepareCommand(seed(), maker, "proposalCreate", application(), cfg), /without a facility number/);
    },
    { respond: (payload) => ({ status: 201, body: { ...payload, FinancialTransaction: "" } }) },
  );
});

test("a second submit while the first is at SAP is refused, not posted", async () => {
  let release;
  const gate = new Promise((r) => (release = r));
  await live(
    async (fake, cfg) => {
      const s = seed();
      const first = prepareCommand(s, maker, "proposalCreate", application(), cfg);
      while (fake.state.posts.length === 0) await new Promise((r) => setTimeout(r, 5));
      await assert.rejects(prepareCommand(s, maker, "proposalCreate", application(), cfg), (e) => e.status === 409);
      release();
      assert.equal((await first).facility.number, "100352");
      assert.equal(fake.state.posts.length, 1);
    },
    { respond: async (payload) => (await gate, created(payload)) },
  );
});

test("simulation creates no facility and keeps a SIM-SAN reference", async () => {
  process.env.SAP_MODE = "simulation";
  const fake = await startFakeSap({ sets: lists, respond: created });
  try {
    const s = seed();
    const pre = await prepareCommand(s, maker, "proposalCreate", application(), config(fake));
    assert.equal(pre.facility, undefined);
    assert.equal(fake.state.posts.length, 0);
    const { id } = command(s, maker, "proposalCreate", application(), pre);
    assert.match(s.proposals.find((x) => x.id === id).sanctionNo, /^SIM-SAN-/);
  } finally {
    await fake.close();
  }
});
