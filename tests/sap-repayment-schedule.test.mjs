import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { startFakeSap } from "./helpers/fake-sap.mjs";
import { buildLasDrawdownPayload } from "../server/integrations/sap/drawdown.mjs";
import { repaymentFields } from "../server/integrations/sap/irate.mjs";
import { prepareCommand } from "../server/integrations/sap/customer.mjs";
import { seed } from "./helpers/sample-workspace.mjs";
import { command } from "../server/services/index.mjs";
import { addMonths } from "../src/utils/repaymentSchedule.js";

/*
 * The drawdown's principal repayment in live mode (human, 2026-11-06): the frequency on
 * LasDrawdown (PrincipleRepaymentFreq), a User Defined schedule in ZFS_LAS_WEB_T018 through
 * ZFS_SD_LASREPAYSCH (LasRepaySchedule), saved with the drawdown or not at all, replaced on a
 * resubmit before the row goes back to Pending; and what the deal's create carries
 * (trmIrate.defaults.Repayment).
 */
const maker = { username: "maker", role: "maker" };
const DEFAULTS = { StatusProperty: "Status", RemarksProperty: "Remark", RepaymentTypeProperty: "PrincipleRepaymentType", RepaymentFreqProperty: "PrincipleRepaymentFreq" };

function config(fake) {
  const file = path.join(mkdtempSync(path.join(tmpdir(), "las-rs-test-")), "sap-services.json");
  const svc = (defaults) => ({ kind: "odata", auth: "a", client: "100", tlsVerify: false, timeoutMs: 300, base: fake.base, ...(defaults && { defaults }) });
  writeFileSync(
    file,
    JSON.stringify({ auth: { a: { kind: "basic", user: "test", passwordEnv: "SAP_DS4_100_NIIF_PASSWORD" } }, services: { lasDrawdown: svc(DEFAULTS), lasRepaySch: svc() } }),
  );
  return file;
}
function sapSanction(s) {
  const p = s.proposals.find((x) => x.id === "P2026-002");
  Object.assign(p, { companyCode: "9990", partner: "0700000461", sanctionNo: "100451", currency: "INR" });
  return p;
}
/* A User Defined request: two instalments of the 25,000, the second on the end date. */
const userDefined = (p) => ({
  proposalId: p.id,
  productType: "23A",
  startDate: p.startDate,
  endDate: p.endDate,
  amount: 25000,
  interestCategory: "1",
  rate: 9,
  frequency: "01",
  interestCalc: "3",
  monthEnd: "02",
  repaymentType: "04",
  schedule: [
    { dueDate: addMonths(p.startDate, 1), principal: 10000 },
    { dueDate: p.endDate, principal: "15,000" },
  ],
});
const rowSet = (prefix, body) => (name) => (String(name).startsWith(prefix) ? () => ({ status: 200, body }) : undefined);

test("a User Defined drawdown writes its schedule rows to T018 right after SAP numbers it", { skip: "No Product Type offers User Defined since 2026-11-12 (config/product-types.json): re-enable with Maturity's structure" }, async () => {
  process.env.SAP_DS4_100_NIIF_PASSWORD = "test-sap-password";
  const fake = await startFakeSap({
    respond: (payload, url) => (url.pathname.endsWith("/LasDrawdown") ? { status: 201, body: { CompanyCode: "9990", SrNo: "20000009" } } : { status: 201, body: payload }),
  });
  try {
    const s = seed();
    const p = sapSanction(s);
    const pre = await prepareCommand(s, maker, "drawdownRequest", userDefined(p), config(fake));
    assert.deepEqual(pre.lasDrawdown, { srNo: "20000009", companyCode: "9990", scheduleRows: 2 });
    const [drawdown, ...rows] = fake.state.requests;
    assert.ok(drawdown.path.endsWith("/LasDrawdown"));
    assert.equal(drawdown.payload.PrincipleRepaymentType, "04");
    assert.equal(drawdown.payload.PrincipleRepaymentFreq, "", "User Defined has no frequency");
    assert.deepEqual(
      rows.map((r) => [r.method, r.path.split("/").pop(), r.payload]),
      [
        ["POST", "LasRepaySchedule", { CompanyCode: "9990", SrNo: "20000009", Seq: "00000001", DueDate: addMonths(p.startDate, 1), PrincipalAmount: 10000, OutstandingBefore: 25000, OutstandingAfter: 15000, Currency: "INR" }],
        ["POST", "LasRepaySchedule", { CompanyCode: "9990", SrNo: "20000009", Seq: "00000002", DueDate: p.endDate, PrincipalAmount: 15000, OutstandingBefore: 15000, OutstandingAfter: 0, Currency: "INR" }],
      ],
    );
  } finally {
    await fake.close();
  }
});

test("a schedule row SAP refuses removes the rows written and the drawdown itself: nothing is saved", { skip: "No Product Type offers User Defined since 2026-11-12 (config/product-types.json): re-enable with Maturity's structure" }, async () => {
  process.env.SAP_DS4_100_NIIF_PASSWORD = "test-sap-password";
  let posts = 0;
  const fake = await startFakeSap({
    sets: new Proxy(
      {},
      {
        get: (_, name) =>
          name === "LasRepaySchedule"
            ? () => ({ status: 200, body: { value: [{ CompanyCode: "9990", SrNo: "20000009", Seq: "1", "@odata.etag": 'W/"s1"' }] } })
            : rowSet("LasDrawdown(", { "@odata.etag": 'W/"d1"', CompanyCode: "9990", SrNo: "20000009" })(name),
      },
    ),
    respond: (payload, url, method) => {
      if (method === "DELETE") return { status: 204 };
      if (url.pathname.endsWith("/LasDrawdown")) return { status: 201, body: { CompanyCode: "9990", SrNo: "20000009" } };
      return ++posts === 2 ? { status: 400, body: { error: { code: "X", message: "Due date is a holiday" } } } : { status: 201, body: payload };
    },
  });
  try {
    const s = seed();
    const p = sapSanction(s);
    await assert.rejects(
      prepareCommand(s, maker, "drawdownRequest", userDefined(p), config(fake)),
      /SAP did not save instalment 2 of the repayment schedule: Due date is a holiday The drawdown was not saved either\. Nothing was saved\./,
    );
    const deletes = fake.state.requests.filter((r) => r.method === "DELETE");
    assert.deepEqual(
      deletes.map((r) => [r.path.split("/").pop(), r.ifMatch]),
      [
        ["LasRepaySchedule(CompanyCode='9990',SrNo='20000009',Seq='1')", 'W/"s1"'],
        ["LasDrawdown(CompanyCode='9990',SrNo='20000009')", 'W/"d1"'],
      ],
    );
    assert.equal(s.requests.filter((r) => r.type === "Drawdown").length, 0);
  } finally {
    await fake.close();
  }
});

test("a resubmit replaces the schedule before the row goes back to Pending", { skip: "No Product Type offers User Defined since 2026-11-12 (config/product-types.json): re-enable with Maturity's structure" }, async () => {
  process.env.SAP_DS4_100_NIIF_PASSWORD = "test-sap-password";
  const fake = await startFakeSap({
    sets: new Proxy(
      {},
      {
        get: (_, name) =>
          name === "LasRepaySchedule"
            ? () => ({ status: 200, body: { value: [{ CompanyCode: "9990", SrNo: "20000007", Seq: "1", "@odata.etag": 'W/"old"' }] } })
            : rowSet("LasDrawdown(", { "@odata.etag": 'W/"r1"', CompanyCode: "9990", SrNo: "20000007", Status: "04" })(name),
      },
    ),
    respond: (payload, url, method) => (method === "POST" ? { status: 201, body: payload } : { status: 204 }),
  });
  try {
    const s = seed();
    const p = sapSanction(s);
    s.requests.push({ id: "9990/20000007", type: "Drawdown", proposalId: p.id, amount: 30000, terms: {}, status: "Reversed", sapSrNo: "20000007", createdAt: "2026-11-02" });
    const pre = await prepareCommand(s, maker, "drawdownResubmit", { id: "9990/20000007", ...userDefined(p) }, config(fake));
    assert.deepEqual(pre.drawdownResubmission, { srNo: "20000007", companyCode: "9990", status: "01" });
    assert.deepEqual(
      fake.state.requests.map((r) => [r.method, r.path.split("/").pop().replace(/\(.*/, "")]),
      [["DELETE", "LasRepaySchedule"], ["POST", "LasRepaySchedule"], ["POST", "LasRepaySchedule"], ["PATCH", "LasDrawdown"]],
    );
    assert.equal(fake.state.requests.at(-1).payload.PrincipleRepaymentType, "04");
  } finally {
    await fake.close();
  }
});

test("LasDrawdown carries the frequency's key, blank for a type without one", () => {
  const p = { companyCode: "9990", partner: "1", sanctionNo: "1", currency: "INR" };
  const terms = { startDate: "2026-11-06", endDate: "2027-12-31", interestCategory: "Fixed", rate: 12, frequency: "Monthly", interestCalc: "ACT/365", monthEnd: "No" };
  const emi = buildLasDrawdownPayload(p, { amount: 1, terms: { ...terms, repaymentType: "EMI", repaymentFreq: "Quarterly" } }, "", "PrincipleRepaymentType", "PrincipleRepaymentFreq");
  assert.deepEqual([emi.PrincipleRepaymentType, emi.PrincipleRepaymentFreq], ["03", "02"]);
  const bullet = buildLasDrawdownPayload(p, { amount: 1, terms: { ...terms, repaymentType: "Bullet" } }, "", "PrincipleRepaymentType", "PrincipleRepaymentFreq");
  assert.deepEqual([bullet.PrincipleRepaymentType, bullet.PrincipleRepaymentFreq], ["02", ""]);
  // Not configured: not sent at all.
  assert.ok(!("PrincipleRepaymentFreq" in buildLasDrawdownPayload(p, { amount: 1, terms }, "", "", "")));
});

test("the deal's create: nothing while Repayment is off; SAP's repayment fields once it is on", () => {
  const REPAYMENT = { Enabled: true, Installment: { Structure: "2", ConditionType: "1130" }, EMI: { Structure: "3", ConditionType: "1140" }, FrequencyCategory: "3", FrequencyUnit: "2" };
  const terms = { startDate: "2026-11-06", endDate: "2027-12-31", rate: 12 };
  const r = (t) => ({ amount: 300000, sapSrNo: "10000176", terms: { ...terms, ...t } });
  assert.deepEqual(repaymentFields(r({ repaymentType: "EMI", repaymentFreq: "Monthly" }), { Repayment: { ...REPAYMENT, Enabled: false } }), {});
  assert.deepEqual(repaymentFields(r({ repaymentType: "EMI", repaymentFreq: "Monthly" }), {}), {});
  assert.deepEqual(repaymentFields(r({ repaymentType: "Installment", repaymentFreq: "Monthly" }), { Repayment: REPAYMENT }), {
    RepayStructure: "2",
    RepayConditionType: "1130",
    RepayAmount: 21428.57,
    RepayFrequencyCat: "3",
    RepayFrequency: "1",
    RepayFrequencyUnit: "2",
    RepayEffectiveFrom: "2026-11-06",
    RepayFirstDueDate: "2026-12-06",
  });
  const emi = repaymentFields(r({ repaymentType: "EMI", repaymentFreq: "Quarterly" }), { Repayment: REPAYMENT });
  assert.deepEqual([emi.RepayStructure, emi.RepayConditionType, emi.RepayFrequency, emi.RepayFirstDueDate], ["3", "1140", "3", "2027-02-06"]);
  assert.deepEqual(repaymentFields(r({ repaymentType: "User Defined" }), { Repayment: REPAYMENT }), { ScheduleSrNo: "10000176" });
  assert.deepEqual(repaymentFields(r({ repaymentType: "Bullet" }), { Repayment: REPAYMENT }), {});
  assert.throws(() => repaymentFields({ ...r({ repaymentType: "User Defined" }), sapSrNo: "" }, { Repayment: REPAYMENT }), /no Drawdown Request ID/);
});

test("a periodic type needs its frequency; a Product Type takes only its own repayment types", () => {
  const s = seed();
  const p = sapSanction(s);
  p.loanType = "LAS"; // a sanction raised before Product Types
  // The Product Type is picked on the drawdown (human, 2026-11-12). A credit line takes Bullet only.
  assert.throws(() => command(structuredClone(s), maker, "drawdownRequest", { ...userDefined(p), schedule: undefined, drawdownProduct: "CREDIT_LINE_TRANCHE", repaymentType: "03", repaymentFreq: "01" }), /A Credit Line – Tranche Based drawdown takes Bullet repayment only/);
  const base = { ...userDefined(p), schedule: undefined, drawdownProduct: "TERM_LOAN" };
  // A legacy LAS sanction is a Term Loan (human, 2026-11-12): Bullet or EMI only, so neither
  // Installment ("Repayment") nor User Defined ("Maturity").
  for (const repaymentType of ["01", "04"])
    assert.throws(() => command(structuredClone(s), maker, "drawdownRequest", { ...base, repaymentType, repaymentFreq: "01" }), /A Term Loan drawdown takes Bullet or EMI repayment only/);
  assert.throws(() => command(structuredClone(s), maker, "drawdownRequest", { ...base, repaymentType: "03", repaymentFreq: "Weekly" }), /Select the principal repayment frequency/);
  // EMI keeps its frequency on the request; Bullet has none.
  const emi = structuredClone(s);
  const r2 = command(emi, maker, "drawdownRequest", { ...base, repaymentType: "03", repaymentFreq: "01" });
  assert.equal(emi.requests.find((x) => x.id === r2.id).terms.repaymentFreq, "Monthly");
  const bullet = structuredClone(s);
  const r3 = command(bullet, maker, "drawdownRequest", { ...base, repaymentType: "02" });
  assert.equal(bullet.requests.find((x) => x.id === r3.id).terms.repaymentFreq, undefined);
});
