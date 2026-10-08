import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { startFakeSap } from "./helpers/fake-sap.mjs";
import { buildLasDrawdownPayload } from "../server/integrations/sap/drawdown.mjs";
import { prepareCommand } from "../server/integrations/sap/customer.mjs";
import { seed } from "../server/db/seed.mjs";
import { command } from "../server/services/index.mjs";

/*
 * A drawdown request in live mode: one POST to LasDrawdown (ZFS_SD_LASDRAWDOWN) with
 * SAP's codes and plain numbers, SAP's SrNo kept on the request; a refusal saves nothing.
 */
const maker = { username: "maker", role: "maker" };

function config(fake) {
  const file = path.join(mkdtempSync(path.join(tmpdir(), "las-dd-test-")), "sap-services.json");
  const svc = { kind: "odata", auth: "a", client: "100", tlsVerify: false, timeoutMs: 300, base: fake.base };
  writeFileSync(
    file,
    JSON.stringify({ auth: { a: { kind: "basic", user: "test", passwordEnv: "SAP_DS4_100_NIIF_PASSWORD" } }, services: { lasDrawdown: svc } }),
  );
  return file;
}
async function live(fn, respond) {
  process.env.SAP_MODE = "live";
  process.env.SAP_DS4_100_NIIF_PASSWORD = "secret";
  const fake = await startFakeSap({ respond });
  try {
    await fn(fake, config(fake));
  } finally {
    process.env.SAP_MODE = "simulation";
    await fake.close();
  }
}
/* A sanction the checker approved in live mode: SAP's company code, BP and Sanction No. */
function sapSanction(s) {
  const p = s.proposals.find((x) => x.id === "P2026-002");
  Object.assign(p, { companyCode: "9990", partner: "0700000461", sanctionNo: "100451", currency: "INR" });
  return p;
}
const request = (p, extra = {}) => ({
  proposalId: p.id,
  productType: "23A",
  startDate: p.startDate,
  endDate: p.endDate,
  amount: 25000,
  interestCategory: "2",
  rate: 8.5,
  frequency: "05",
  interestCalc: "4",
  monthEnd: "01",
  ...extra,
});

test("a drawdown request creates its LasDrawdown row with SAP's codes and keeps SAP's SrNo", async () => {
  await live(
    async (fake, cfg) => {
      const s = seed();
      const p = sapSanction(s);
      const b = request(p);
      const pre = await prepareCommand(s, maker, "drawdownRequest", b, cfg);
      assert.equal(fake.state.requests.length, 1);
      const [post] = fake.state.requests;
      assert.equal(post.method, "POST");
      assert.ok(post.path.endsWith("/LasDrawdown"));
      // Exactly the metadata's names; codes and plain numbers, never labels or "25,000".
      assert.deepEqual(post.payload, {
        CompanyCode: "9990",
        ProductType: "23A",
        BusinessPartner: "0700000461",
        SanctionNo: "100451",
        StartDate: p.startDate,
        EndDate: p.endDate,
        DrawdownAmount: 25000,
        Currency: "INR",
        InterestCategory: "2",
        InterestRate: 8.5,
        InterestCalculationMethod: "4",
        InterestFrequency: "05",
        MonthEnd: "01",
        status: "01",
      });
      assert.deepEqual(pre.lasDrawdown, { srNo: "20000007", companyCode: "9990" });
      // Nothing saved by the dry run; the command keeps SAP's number on the request.
      assert.equal(s.requests.filter((r) => r.type === "Drawdown").length, 0);
      const { id } = command(s, maker, "drawdownRequest", b, pre);
      const r = s.requests.find((x) => x.id === id);
      // LAS stores the values; only the call to SAP above passed the keys.
      assert.deepEqual(
        [r.sapSrNo, r.status, r.terms.interestCategory, r.terms.frequency, r.terms.interestCalc, r.terms.monthEnd],
        ["20000007", "Pending", "Variable", "End of Term", "ACT/366", "Yes"],
      );
    },
    (payload, url, method) => ({ status: 201, body: { ...payload, SrNo: "20000007", CreatedBy: "FS_DEV" } }),
  );
});

test("SAP's refusal of the drawdown reaches the maker; LAS saves no request", async () => {
  await live(
    async (fake, cfg) => {
      const s = seed();
      const p = sapSanction(s);
      await assert.rejects(prepareCommand(s, maker, "drawdownRequest", request(p), cfg), /^Error: SAP did not save the drawdown: Business partner 0700000461 is blocked/);
      assert.equal(fake.state.requests.length, 1, "no retry");
      assert.equal(s.requests.filter((r) => r.type === "Drawdown").length, 0);
    },
    () => ({ status: 400, body: { error: { code: "X", message: "Business partner 0700000461 is blocked" } } }),
  );
});

test("labels, unknown codes and a facility without SAP keys never reach SAP", async () => {
  await live(
    async (fake, cfg) => {
      const s = seed();
      const p = sapSanction(s);
      const refused = (extra, pattern) => assert.rejects(prepareCommand(s, maker, "drawdownRequest", request(p, extra), cfg), pattern);
      await refused({ frequency: "Monthly" }, /Select an interest frequency/);
      await refused({ interestCalc: "Actual / 365" }, /Select the interest calculation method/);
      await refused({ interestCalc: "5" }, /Select the interest calculation method/);
      await refused({ interestCategory: "Fixed" }, /Select an interest category/);
      await refused({ monthEnd: "X" }, /month end/);
      delete p.sanctionNo;
      await refused({}, /has no Sanction No \(SAP facility\), so SAP cannot record a drawdown/);
      assert.equal(fake.state.requests?.length ?? 0, 0);
    },
    () => ({ status: 201, body: { SrNo: "1" } }),
  );
});

test("the payload builder passes SAP the keys of the values LAS stores", () => {
  const p = { companyCode: "1000", partner: "700000494", sanctionNo: "100399", currency: "USD" };
  const r = { amount: 2500000, terms: { productType: "23E", startDate: "2026-10-08", endDate: "2027-06-23", interestCategory: "Fixed", rate: 9, frequency: "Quarterly", interestCalc: "ACT/365", monthEnd: "No" } };
  assert.deepEqual(buildLasDrawdownPayload(p, r), {
    CompanyCode: "1000",
    ProductType: "23E",
    BusinessPartner: "700000494",
    SanctionNo: "100399",
    StartDate: "2026-10-08",
    EndDate: "2027-06-23",
    DrawdownAmount: 2500000,
    Currency: "USD",
    InterestCategory: "1",
    InterestRate: 9,
    InterestCalculationMethod: "3",
    InterestFrequency: "02",
    MonthEnd: "02",
    status: "01",
  });
});

test("the checker's drawdowns are SAP's rows: values for the keys, SAP's facility and partner, the LAS request joined", async () => {
  const { readDrawdowns } = await import("../server/integrations/sap/drawdown.mjs");
  const s = seed();
  const p = sapSanction(s);
  // One request SAP holds (SrNo 20000007) and one LAS-only drawdown, which must not show.
  s.requests.push(
    { id: "REQ-SAP", type: "Drawdown", proposalId: p.id, amount: 600, status: "Pending", createdBy: "maker", createdAt: "2026-10-08", sapSrNo: "20000007" },
    { id: "REQ-LASONLY", type: "Drawdown", proposalId: p.id, amount: 500, status: "Pending", createdBy: "maker", createdAt: "2026-10-07" },
  );
  const row = (SrNo, extra = {}) => ({
    CompanyCode: "9990", SrNo, TransactionNo: "", ProductType: "23A", BusinessPartner: "700000461", StartDate: "2026-10-08", EndDate: "2027-10-12",
    DrawdownAmount: 600, Currency: "INR", InterestCategory: "1", InterestRate: 3, InterestCalculationMethod: "6", InterestFrequency: "03",
    SanctionNo: "100451", MonthEnd: "01", CreatedBy: "FS_DEV", CreatedDate: "2026-10-08", CreatedTime: "07:23:19", ...extra,
  });
  const fake = await startFakeSap({
    sets: {
      LasDrawdown: () => ({ status: 200, body: { value: [row("20000007"), row("20000008", { DrawdownAmount: 900, MonthEnd: "02" })] } }),
      Facility: () => ({ status: 200, body: { value: [{ CompanyCode: "9990", FinancialTransaction: "100451", CreditLineAmount: 700, StartTerm: "2026-10-07", EndTerm: "2028-10-07" }] } }),
      businessPartnerSet: [{ BusinessPartner: "0700000461", PartnerCategory: "2", Name1: "UTI Mutual Fund House", Name2: "" }],
    },
  });
  try {
    const svc = { key: "dd-read", base: fake.base, client: "100", authHeader: "Basic test", rejectUnauthorized: false, timeoutMs: 1000 };
    const records = await readDrawdowns(s, { drawdown: svc, facility: svc, partners: svc }, { utilisation: () => 0, available: () => 700 });
    assert.deepEqual(records.map((r) => [r.srNo, r.requestId, r.status]), [["20000008", "", "Not in LAS"], ["20000007", "REQ-SAP", "Pending"]]);
    const d = records.find((r) => r.srNo === "20000007");
    assert.deepEqual(
      [d.interestCategory, d.interestCalc, d.frequency, d.monthEnd, d.bpName, d.createdOn, d.createdAt],
      ["Fixed", "ACT/ACTY", "Semi-Annually", "Yes", "UTI Mutual Fund House", "2026-10-08", "12:53:19"],
    );
    assert.deepEqual(d.facility, { limit: 700, startDate: "2026-10-07", endDate: "2028-10-07", utilised: 0, available: 700 });
    assert.ok(!records.some((r) => r.requestId === "REQ-LASONLY"), "a drawdown SAP does not hold is not listed");
  } finally {
    await fake.close();
  }
});

test("the checker's decision sets the LasDrawdown row's status first: 02 approved, 03 rejected", async () => {
  const checker = { username: "checker", role: "checker" };
  let refuse = false,
    stale = 0;
  const fake = await startFakeSap({
    sets: {
      "LasDrawdown(CompanyCode='9990',SrNo='20000007')": () => ({ status: 200, body: { SrNo: "20000007", status: "01", "@odata.etag": 'W/"dd-1"' } }),
    },
    respond: (payload, url, method) =>
      refuse
        ? { status: 400, body: { error: { code: "X", message: "Row is locked" } } }
        : stale-- > 0
          ? { status: 412, body: { error: { code: "X", message: "Precondition failed" } } }
          : { status: 200, body: {} },
  });
  process.env.SAP_MODE = "live";
  process.env.SAP_DS4_100_NIIF_PASSWORD = "secret";
  try {
    const cfg = config(fake);
    const s = seed();
    const p = sapSanction(s);
    const raise = (id) => s.requests.push({ id, type: "Drawdown", proposalId: p.id, amount: 1000, status: "Pending", createdBy: "maker", createdAt: "2026-10-08", sapSrNo: "20000007", terms: { startDate: p.startDate, endDate: p.endDate, interestCategory: "Fixed", rate: 9, frequency: "Monthly", interestCalc: "ACT/365", monthEnd: "No" } });
    raise("REQ-A");
    // Approve: one PATCH of status 02 with the row's ETag, then LAS saves the decision.
    stale = 1; // the row changed once since its ETag was read: read again, write again
    const pre = await prepareCommand(s, checker, "requestDecide", { id: "REQ-A", decision: "Approve" }, cfg);
    const patches = fake.state.requests.filter((r) => r.method === "PATCH");
    assert.equal(patches.length, 2, "a 412 is retried once");
    assert.deepEqual([decodeURIComponent(patches[1].path.split("/").pop()), patches[1].payload, patches[1].ifMatch], ["LasDrawdown(CompanyCode='9990',SrNo='20000007')", { status: "02" }, 'W/"dd-1"']);
    assert.deepEqual(pre.lasDrawdownStatus, { srNo: "20000007", companyCode: "9990", status: "02" });
    command(s, checker, "requestDecide", { id: "REQ-A", decision: "Approve" }, pre);
    assert.equal(s.requests.find((r) => r.id === "REQ-A").status, "Approved");
    // Reject: status 03.
    raise("REQ-R");
    const pre2 = await prepareCommand(s, checker, "requestDecide", { id: "REQ-R", decision: "Reject", reason: "Not now" }, cfg);
    assert.deepEqual(fake.state.requests.at(-1).payload, { status: "03" });
    assert.equal(pre2.lasDrawdownStatus.status, "03");
    // SAP refuses: the decision is refused too, and LAS records nothing.
    raise("REQ-X");
    refuse = true;
    await assert.rejects(
      prepareCommand(s, checker, "requestDecide", { id: "REQ-X", decision: "Approve" }, cfg),
      (e) => /SAP did not record the decision on drawdown 20000007: Row is locked/.test(e.message) && e.audit === "SAP_LAS_DRAWDOWN_FAILED",
    );
    assert.equal(s.requests.find((r) => r.id === "REQ-X").status, "Pending");
    // A rejection without a reason never reaches SAP (the existing rule runs first).
    const before = fake.state.requests.length;
    refuse = false;
    await assert.rejects(prepareCommand(s, checker, "requestDecide", { id: "REQ-X", decision: "Reject" }, cfg), /Rejection reason/);
    assert.equal(fake.state.requests.length, before);
  } finally {
    process.env.SAP_MODE = "simulation";
    await fake.close();
  }
});
