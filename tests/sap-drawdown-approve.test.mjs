import test from "node:test";
import assert from "node:assert/strict";
import fs, { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { startFakeSap } from "./helpers/fake-sap.mjs";
import { FREQUENCY_STRATEGY, buildConditionPatch, firstPeriodEnd } from "../server/integrations/sap/irate.mjs";
import { prepareCommand } from "../server/integrations/sap/customer.mjs";
import { seed } from "./helpers/sample-workspace.mjs";
import { command, localStamp } from "../server/services/index.mjs";
import { CALC_METHODS, DRAWDOWN_FREQUENCIES, INTEREST_CATEGORIES, MONTH_END } from "../server/services/commands/loans.mjs";

/*
 * The checker's Approve on a drawdown in live mode: API 1 creates the Interest Rate
 * Instrument, API 2 sets its interest frequency on the deal's interest condition, then the
 * LasDrawdown row gets status 02 and the deal number — and only then does LAS approve.
 */
const checker = { username: "checker", role: "checker" };

function config(fake, irate = {}) {
  const file = path.join(mkdtempSync(path.join(tmpdir(), "las-irate-test-")), "sap-services.json");
  const svc = { kind: "odata", auth: "a", client: "100", tlsVerify: false, timeoutMs: 1000, base: fake.base };
  writeFileSync(
    file,
    JSON.stringify({
      auth: { a: { kind: "basic", user: "test", passwordEnv: "SAP_DS4_100_NIIF_PASSWORD" } },
      services: {
        lasDrawdown: svc,
        trmDealItem: svc,
        lasFee: svc,
        trmFlowPost: svc,
        trmFac: svc,
        trmIrate: { ...svc, defaults: { TransactionType: "100", ValuationClass: "006", LinkFacility: true, ...irate } },
      },
    }),
  );
  return file;
}
/* SAP as the test deal showed it: the 23A deal's interest condition is type 1230. The deal
   reads ActivityCategory "10" until settled; "20" after is the fake's own value (SAP's is
   whatever it answers). refuse.settle refuses the settlement; refuse.settleLost settles it
   but loses the answer (504); refuse.settleLostUnapplied loses it without settling;
   `settled` starts the deal settled. Its disbursement flow (category 10) is due on a past
   date and open, so the Approve disburses it (PostFlows) once settled; refuse.disburse
   refuses that. */
function sap({ refuse = {}, settled = false, facility = "20" } = {}) {
  const deal = settled ? { ActivityCategory: "20", ActiveStatus: "1" } : { ActivityCategory: "10", ActiveStatus: "0" };
  const flow = { status: "1" };
  return startFakeSap({
    sets: {
      "InterestRateInstrument(CompanyCode='9990',FinancialTransaction='70000001')": () => ({ status: 200, body: { CompanyCode: "9990", FinancialTransaction: "70000001", ...deal } }),
      Condition: () => ({
        status: 200,
        body: {
          value: [
            { CompanyCode: "9990", FinancialTransaction: "70000001", Side: "0", ConditionKey: "0100020261008", ConditionTypeCode: "1230", Frequency: "0", FrequencyUnit: "0" },
            { CompanyCode: "9990", FinancialTransaction: "70000001", Side: "0", ConditionKey: "0200020261008", ConditionTypeCode: "1160", Frequency: "0", FrequencyUnit: "0" },
          ],
        },
      }),
      "LasDrawdown(CompanyCode='9990',SrNo='20000007')": () => ({ status: 200, body: { SrNo: "20000007", status: "01", "@odata.etag": 'W/"dd-1"' } }),
      // The facility the deal draws (Sanction No 100451): settled ("20") unless `facility` says.
      "Facility(CompanyCode='9990',FinancialTransaction='100451')": () => ({ status: 200, body: { CompanyCode: "9990", FinancialTransaction: "100451", ActivityCategory: facility } }),
      // The deal's flows (TBB1): the disbursement, open until PostFlows posts it.
      TreasuryFlow: () => ({ status: 200, body: { value: [{ CompanyCode: "9990", FinancialTransaction: "70000001", FinTransFlowCategory: "10", FinTransFlowType: "1106", FinTransFlowPaymentDueDate: "2026-01-02", FinTransFlowPostingStatus: flow.status }] } }),
      // The drawdown's Fee/Charge in ZFS_LAS_WEB_T005, read for its ETag before its deal is named.
      "ZC_FS_LAS_WEB_T005(SrNo='20000007')": () => ({ status: 200, body: { SrNo: "20000007", BelongsTo: "DRAWDOWN", TransactionNo: "", "@odata.etag": 'W/"fee"' } }),
    },
    respond: (payload, url, method) => {
      const at = decodeURIComponent(url.pathname);
      if (at.endsWith("/InterestRateInstrument"))
        return refuse.instrument ? { status: 400, body: { error: { code: "X", message: refuse.instrument } } } : { status: 201, body: { ...payload, FinancialTransaction: "70000001" } };
      if (at.endsWith(".Settle")) {
        if (refuse.settle) return { status: 400, body: { error: { code: "X", message: refuse.settle } } };
        if (refuse.settleLostUnapplied) return { status: 504, body: { error: { message: "Gateway timeout" } } };
        Object.assign(deal, { ActivityCategory: "20", ActiveStatus: "1" });
        if (refuse.settleLost) return { status: 504, body: { error: { message: "Gateway timeout" } } };
        return { status: 200, body: { CompanyCode: "9990", FinancialTransaction: "70000001", ...deal } };
      }
      if (at.endsWith(".PostFlows")) {
        if (refuse.disburse) return { status: 400, body: { error: { code: "X", message: refuse.disburse } } };
        flow.status = "2";
        return { status: 200, body: { value: [{ CompanyCode: "9990", FinancialTransaction: "70000001", AccountingDocument: "100000777", FiscalYear: "2026", IsTestRun: false }] } };
      }
      if (at.endsWith("/AdditionalFlow"))
        return globalThis.refuseFee === payload.FlowType
          ? { status: 400, body: { error: { code: "X", message: `Flow type ${payload.FlowType} not allowed for this product type` } } }
          : { status: 201, body: { ...payload, FlowKey: "F" + payload.FlowType } };
      if (at.includes("/Condition("))
        return refuse.condition ? { status: 400, body: { error: { code: "X", message: refuse.condition } } } : { status: 200, body: payload };
      return { status: 200, body: {} };
    },
  });
}
async function live(fn, options) {
  process.env.SAP_DS4_100_NIIF_PASSWORD = "test-sap-password";
  const fake = await sap(options);
  try {
    await fn(fake, config(fake, options?.irate));
  } finally {
    await fake.close();
  }
}
/* A drawdown the maker raised in live mode on an SAP sanction (terms stored as values). */
function pending(s, terms = {}) {
  const p = s.proposals.find((x) => x.id === "P2026-002");
  Object.assign(p, { companyCode: "9990", partner: "0700000461", sanctionNo: "100451", currency: "INR" });
  s.requests.push({
    id: "REQ-1",
    type: "Drawdown",
    proposalId: p.id,
    amount: 1000,
    status: "Pending",
    createdBy: "maker",
    createdAt: "2026-10-08",
    sapSrNo: "20000007",
    terms: { startDate: p.startDate, endDate: p.endDate, productType: "23A", interestCategory: "Fixed", rate: 5, frequency: "Quarterly", interestCalc: "ACT/366", monthEnd: "No", ...terms },
  });
  return p;
}
const writes = (fake) =>
  (fake.state.requests || []).map((r) => `${r.method} ${decodeURIComponent(r.path).split("/").pop().replace(/\(.*$/, "").replace(/^com\.sap\.gateway\.[\w.]+\./, "")}`);

test("Approve (Quarterly): the instrument, then its interest condition, then the LasDrawdown row, then LAS", async () => {
  await live(async (fake, cfg) => {
    const s = seed();
    const p = pending(s);
    const pre = await prepareCommand(s, checker, "requestDecide", { id: "REQ-1", decision: "Approve" }, cfg);
    // The deal settled once complete, before the LasDrawdown row.
    assert.deepEqual(writes(fake), ["POST InterestRateInstrument", "PATCH Condition", "POST Settle", "POST PostFlows", "PATCH LasDrawdown"]);
    const [post, cond, settle, disburse, row] = fake.state.requests;
    assert.match(decodeURIComponent(settle.path), /InterestRateInstrument\(CompanyCode='9990',FinancialTransaction='70000001'\)\/com\.sap\.gateway\.srvd_a2x\.zfs_sd_trmirate\.v0001\.Settle$/);
    assert.deepEqual(settle.payload, {});
    // Then disbursed: TBB1 posts the disbursement flow, for real, up to its due date.
    assert.deepEqual(disburse.payload, { CompanyCode: "9990", FinancialTransaction: "70000001", DueDate: "2026-01-02", TestRun: false });
    assert.equal(pre.instrument.disbursement.documents[0].accountingDocument, "100000777");
    // API 1: the maker's data, keys where SAP wants them; no frequency (SAP ignores it on 23A).
    assert.deepEqual(post.payload, {
      CompanyCode: "9990",
      ProductType: "23A",
      TransactionType: "100",
      Partner: "0700000461",
      ContractDate: localStamp().date,
      Currency: "INR",
      StartTerm: p.startDate,
      EndTerm: p.endDate,
      NominalAmount: 1000,
      InterestRate: 5,
      InterestCalcMethod: "4",
      ValuationClass: "006",
      FacilityCompanyCode: "9990",
      Facility: "100451",
    });
    // API 2: the deal's interest condition (type 1230), by API 1's deal number.
    assert.match(decodeURIComponent(cond.path), /Condition\(CompanyCode='9990',FinancialTransaction='70000001',Side='0',ConditionKey='0100020261008'\)$/);
    const first = firstPeriodEnd(p.startDate, p.endDate, 3, false);
    assert.deepEqual(cond.payload, { Frequency: "3", FrequencyUnit: "0", CalcDate: first, DueDate: first, CalcDateMonthEnd: false });
    // The LasDrawdown row: the deal number (no status: the service has none today).
    assert.deepEqual([row.payload, row.ifMatch], [{ TransactionNo: "70000001" }, 'W/"dd-1"']);
    const { disbursement, ...instrument } = pre.instrument;
    assert.deepEqual(instrument, { number: "70000001", companyCode: "9990", frequency: "Quarterly", via: "condition", feesPosted: 0, settled: true, activityCategory: "20" });
    assert.equal(disbursement.disbursed, true);
    // Nothing in LAS until the command runs; then the request and its loan keep the deal.
    assert.equal(s.requests[0].status, "Pending");
    command(s, checker, "requestDecide", { id: "REQ-1", decision: "Approve" }, pre);
    assert.equal(s.requests[0].status, "Approved");
    assert.equal(s.requests[0].sapInstrument.number, "70000001");
    assert.equal(s.loans.find((l) => l.requestId === "REQ-1").sapTransaction, "70000001");
  });
});

test("End of Term is the instrument's own schedule: no condition update", async () => {
  await live(async (fake, cfg) => {
    const s = seed();
    pending(s, { frequency: "End of Term" });
    const pre = await prepareCommand(s, checker, "requestDecide", { id: "REQ-1", decision: "Approve" }, cfg);
    assert.deepEqual(writes(fake), ["POST InterestRateInstrument", "POST Settle", "POST PostFlows", "PATCH LasDrawdown"]);
    assert.equal(pre.instrument.via, "native");
  });
});

test("API 2 refusing: no approval; the deal is kept and the next Approve only finishes it", async () => {
  let refuse = { condition: "Frequency unit 0 not allowed" };
  await live(
    async (fake, cfg) => {
      const s = seed();
      pending(s);
      let failure;
      await assert.rejects(
        prepareCommand(s, checker, "requestDecide", { id: "REQ-1", decision: "Approve" }, cfg),
        (e) =>
          (failure = e) &&
          /^Conditional frequency configuration failed\. Instrument 70000001 was created in SAP \(company code 9990\); Approve again to finish it\. Frequency unit 0 not allowed/.test(e.message) &&
          e.audit === "SAP_DRAWDOWN_INSTRUMENT_FAILED",
      );
      assert.deepEqual(failure.sapProgress, { number: "70000001", companyCode: "9990", frequencySet: false, feesPosted: 0, settled: false, settleCheck: "", activityCategory: "" });
      // Not approved anywhere: no LasDrawdown write, LAS still pending.
      assert.deepEqual(writes(fake), ["POST InterestRateInstrument", "PATCH Condition"]);
      assert.equal(s.requests[0].status, "Pending");
      // The controller keeps the progress on the request; the retry makes no second deal.
      s.requests[0].sapInstrument = failure.sapProgress;
      refuse.condition = "";
      const sent = fake.state.requests.length;
      const pre = await prepareCommand(s, checker, "requestDecide", { id: "REQ-1", decision: "Approve" }, cfg);
      assert.deepEqual(writes(fake).slice(sent), ["PATCH Condition", "POST Settle", "POST PostFlows", "PATCH LasDrawdown"]);
      assert.equal(pre.instrument.number, "70000001");
    },
    { get refuse() { return refuse; } },
  );
});

test("API 1 refusing: no API 2, no LasDrawdown change, no approval", async () => {
  await live(
    async (fake, cfg) => {
      const s = seed();
      pending(s);
      await assert.rejects(
        prepareCommand(s, checker, "requestDecide", { id: "REQ-1", decision: "Approve" }, cfg),
        (e) => /^Drawdown \/ Interest Rate Instrument creation failed\. Partner 700000461 not authorized/.test(e.message) && !e.sapProgress,
      );
      assert.deepEqual(writes(fake), ["POST InterestRateInstrument"]);
      assert.equal(s.requests[0].status, "Pending");
    },
    { refuse: { instrument: "Partner 700000461 not authorized for selected transaction type" } },
  );
});

test("the facility link is sent by default; disabling it omits both fields and requires no Sanction No", async () => {
  // The create payload includes the facility's company code and Sanction No.
  await live(
    async (fake, cfg) => {
      const s = seed();
      pending(s);
      await prepareCommand(s, checker, "requestDecide", { id: "REQ-1", decision: "Approve" }, cfg);
      const post = fake.state.requests.find((r) => r.path.endsWith("/InterestRateInstrument"));
      assert.deepEqual([post.payload.FacilityCompanyCode, post.payload.Facility], ["9990", "100451"]);
    },
  );
  // An explicit config override keeps the optional unlinked behavior available.
  await live(
    async (fake, cfg) => {
      const s = seed();
      const p = pending(s);
      p.sanctionNo = "";
      await prepareCommand(s, checker, "requestDecide", { id: "REQ-1", decision: "Approve" }, cfg);
      const post = fake.state.requests.find((r) => r.path.endsWith("/InterestRateInstrument"));
      assert.equal("Facility" in post.payload || "FacilityCompanyCode" in post.payload, false);
    },
    { irate: { LinkFacility: false } },
  );
  await live(
    async (fake, cfg) => {
      const s = seed();
      const p = pending(s);
      p.sanctionNo = "";
      await assert.rejects(
        prepareCommand(s, checker, "requestDecide", { id: "REQ-1", decision: "Approve" }, cfg),
        (e) => e.status === 400 && /Application P2026-002 has no Sanction No \(facility\) in SAP yet/.test(e.message),
      );
      assert.deepEqual(writes(fake), []);
    },
    { irate: { LinkFacility: true } },
  );
});

test("Settle refusing: the drawdown is still approved; the result says the deal is not settled and why", async () => {
  const errors = console.error;
  console.error = () => {};
  try {
    await live(
      async (fake, cfg) => {
        const s = seed();
        pending(s);
        const pre = await prepareCommand(s, checker, "requestDecide", { id: "REQ-1", decision: "Approve" }, cfg);
        // Not settled, so not disbursed either.
        assert.deepEqual(writes(fake), ["POST InterestRateInstrument", "PATCH Condition", "POST Settle", "PATCH LasDrawdown"]);
        assert.equal(pre.instrument.settled, false);
        assert.equal(pre.instrument.disbursement, undefined);
        assert.equal(pre.instrument.settleError, "No payment details entered for transaction");
        command(s, checker, "requestDecide", { id: "REQ-1", decision: "Approve" }, pre);
        assert.equal(s.requests[0].status, "Approved");
      },
      { refuse: { settle: "No payment details entered for transaction" } },
    );
    // SAP not answering the settlement: approved as well, said to be unconfirmed.
    await live(
      async (fake, cfg) => {
        const s = seed();
        pending(s);
        const pre = await prepareCommand(s, checker, "requestDecide", { id: "REQ-1", decision: "Approve" }, cfg);
        assert.equal(pre.instrument.settled, false);
        assert.match(pre.instrument.settleError, /may or may not have happened/);
      },
      { refuse: { settleLostUnapplied: true } },
    );
  } finally {
    console.error = errors;
  }
});

test("Settle is never run twice: a deal SAP already settled (a lost answer) is only recorded", async () => {
  await live(
    async (fake, cfg) => {
      const s = seed();
      pending(s);
      // An earlier Approve made the deal; its Settle answer was lost, but SAP settled it.
      s.requests[0].sapInstrument = { number: "70000001", companyCode: "9990", frequencySet: true, feesPosted: 0, settled: false, settleCheck: "10" };
      const pre = await prepareCommand(s, checker, "requestDecide", { id: "REQ-1", decision: "Approve" }, cfg);
      // Settled already, so it is disbursed.
      assert.deepEqual(writes(fake), ["POST PostFlows", "PATCH LasDrawdown"]);
      assert.deepEqual([pre.instrument.settled, pre.instrument.activityCategory], [true, "20"]);
    },
    { settled: true },
  );
});

test("Reject creates no deal; with no status field SAP's row is left as it is", async () => {
  await live(async (fake, cfg) => {
    const s = seed();
    pending(s);
    const pre = await prepareCommand(s, checker, "requestDecide", { id: "REQ-1", decision: "Reject", reason: "Not now" }, cfg);
    assert.deepEqual(writes(fake), [], "nothing sent: the row has nothing a rejection changes");
    assert.equal(pre.lasDrawdownStatus.status, "");
  });
});

test("once the service has a status again (StatusProperty), decisions set it", async () => {
  await live(async (fake, cfg) => {
    const file = JSON.parse(fs.readFileSync(cfg, "utf8"));
    file.services.lasDrawdown.defaults = { StatusProperty: "status" };
    fs.writeFileSync(cfg, JSON.stringify(file));
    const s = seed();
    pending(s);
    await prepareCommand(s, checker, "requestDecide", { id: "REQ-1", decision: "Reject", reason: "Not now" }, cfg);
    assert.deepEqual(fake.state.requests.at(-1).payload, { status: "03" });
    s.requests[0].status = "Pending";
    await prepareCommand(s, checker, "requestDecide", { id: "REQ-1", decision: "Approve" }, cfg);
    assert.deepEqual(fake.state.requests.at(-1).payload, { status: "02", TransactionNo: "70000001" });
  });
});

test("with Status and Remark (2026-10-19): Reject keeps its reason in SAP's Remark; Approve writes no remark", async () => {
  await live(async (fake, cfg) => {
    const file = JSON.parse(fs.readFileSync(cfg, "utf8"));
    file.services.lasDrawdown.defaults = { StatusProperty: "Status", RemarksProperty: "Remark" };
    fs.writeFileSync(cfg, JSON.stringify(file));
    const s = seed();
    pending(s);
    await prepareCommand(s, checker, "requestDecide", { id: "REQ-1", decision: "Reject", reason: "Drawing power too low this week" }, cfg);
    assert.deepEqual(fake.state.requests.at(-1).payload, { Status: "03", Remark: "Drawing power too low this week" });
    s.requests[0].status = "Pending";
    await prepareCommand(s, checker, "requestDecide", { id: "REQ-1", decision: "Approve" }, cfg);
    assert.deepEqual(fake.state.requests.at(-1).payload, { Status: "02", TransactionNo: "70000001" });
  });
});

test("the frequency strategy and the first period: same day, or month end", () => {
  assert.deepEqual(
    Object.fromEntries(Object.entries(FREQUENCY_STRATEGY).map(([k, v]) => [k, `${v.months}/${v.via}`])),
    { Monthly: "1/condition", Quarterly: "3/condition", "Semi-Annually": "6/condition", Annually: "12/condition", "End of Term": "0/native" },
  );
  // Month End "No": the same day each period; "Yes": the end of the month it runs into.
  assert.equal(firstPeriodEnd("2026-10-08", "2027-10-07", 3, false), "2027-01-08");
  assert.equal(firstPeriodEnd("2026-10-08", "2027-10-07", 3, true), "2026-12-31");
  assert.equal(firstPeriodEnd("2026-10-08", "2027-10-07", 1, true), "2026-10-31");
  assert.equal(firstPeriodEnd("2026-10-08", "2027-10-07", 6, false), "2027-04-08");
  // Never past the end date.
  assert.equal(firstPeriodEnd("2026-10-08", "2027-10-07", 12, false), "2027-10-07");
  assert.deepEqual(buildConditionPatch({ startDate: "2026-10-08", endDate: "2027-10-07", monthEnd: "Yes" }, { months: 3 }), {
    Frequency: "3",
    FrequencyUnit: "0",
    CalcDate: "2026-12-31",
    DueDate: "2026-12-31",
    CalcDateMonthEnd: true,
    DueDateMonthEnd: "X",
  });
});

test("Fee/Charges: posted on the new deal after its frequency, before the LasDrawdown row; a refusal posts the rest next time", async () => {
  globalThis.refuseFee = "1909";
  await live(
    async (fake, cfg) => {
      const s = seed();
      pending(s);
      s.requests[0].fees = [
        { flowType: "1901", amount: 10000, date: "2026-10-09" },
        { flowType: "1909", amount: 2500, date: "2026-10-10" },
      ];
      let failure;
      await assert.rejects(prepareCommand(s, checker, "requestDecide", { id: "REQ-1", decision: "Approve" }, cfg), (e) => {
        failure = e;
        return (
          /^Fee\/Charge posting failed \(fee 2 of 2, flow type 1909, 2500 INR on 2026-10-10\) on deal 70000001\. Flow type 1909 not allowed/.test(e.message) &&
          /Instrument 70000001 was created in SAP \(company code 9990\); Approve again to post the remaining fees\./.test(e.message)
        );
      });
      assert.deepEqual(writes(fake), ["POST InterestRateInstrument", "PATCH Condition", "POST AdditionalFlow", "POST AdditionalFlow"]);
      // Each fee: the real deal number, its flow type, amount and date; direction "-" and INR.
      const posts = fake.state.requests.filter((r) => r.path.endsWith("/AdditionalFlow")).map((r) => r.payload);
      assert.deepEqual(posts[0], { CompanyCode: "9990", FinancialTransaction: "70000001", FlowType: "1901", PaymentDate: "2026-10-09", PaymentAmount: 10000, FlowSign: "-", PaymentCur: "INR" });
      assert.deepEqual(failure.sapProgress, { number: "70000001", companyCode: "9990", frequencySet: true, feesPosted: 1, settled: false, settleCheck: "", activityCategory: "" });
      assert.equal(s.requests[0].status, "Pending", "not approved");
      // Approve again: only fee 2, then the row; no second deal, frequency or fee 1.
      s.requests[0].sapInstrument = failure.sapProgress;
      globalThis.refuseFee = "";
      const sent = fake.state.requests.length;
      const pre = await prepareCommand(s, checker, "requestDecide", { id: "REQ-1", decision: "Approve" }, cfg);
      assert.deepEqual(writes(fake).slice(sent), ["POST AdditionalFlow", "POST Settle", "POST PostFlows", "PATCH LasDrawdown"]);
      assert.equal(fake.state.requests[sent].payload.FlowType, "1909");
      assert.equal(pre.instrument.feesPosted, 2);
    },
  );
});

test("a drawdown's T005 Fee/Charge: posted on the new deal, then its T005 row names the deal; a posted one is never posted again", async () => {
  await live(async (fake, cfg) => {
    const s = seed();
    pending(s);
    // As the workspace reads it from T005: the Drawdown Request ID, not yet posted.
    s.requests[0].fees = [{ srNo: "20000007", belongsTo: "DRAWDOWN", flowType: "1901", amount: 10000, date: "2026-10-09", posted: false }];
    await prepareCommand(s, checker, "requestDecide", { id: "REQ-1", decision: "Approve" }, cfg);
    assert.deepEqual(writes(fake), ["POST InterestRateInstrument", "PATCH Condition", "POST AdditionalFlow", "PATCH ZC_FS_LAS_WEB_T005", "POST Settle", "POST PostFlows", "PATCH LasDrawdown"]);
    const named = fake.state.requests.find((r) => /ZC_FS_LAS_WEB_T005/.test(r.path));
    assert.deepEqual([named.payload.SanctionNo, named.payload.TransactionNo, named.payload.ChangedBy, named.ifMatch], ["100451", "70000001", "checker", 'W/"fee"']);
  });
  await live(async (fake, cfg) => {
    const s = seed();
    pending(s);
    s.requests[0].fees = [{ srNo: "20000007", belongsTo: "DRAWDOWN", flowType: "1901", amount: 10000, date: "2026-10-09", transactionNo: "70000001", posted: true }];
    await prepareCommand(s, checker, "requestDecide", { id: "REQ-1", decision: "Approve" }, cfg);
    assert.deepEqual(writes(fake), ["POST InterestRateInstrument", "PATCH Condition", "POST Settle", "POST PostFlows", "PATCH LasDrawdown"]);
  });
});

test("Disbursement refusing: the drawdown is still approved; the result says it is not disbursed and why", async () => {
  await live(
    async (fake, cfg) => {
      const s = seed();
      pending(s);
      const pre = await prepareCommand(s, checker, "requestDecide", { id: "REQ-1", decision: "Approve" }, cfg);
      assert.deepEqual(writes(fake), ["POST InterestRateInstrument", "PATCH Condition", "POST Settle", "POST PostFlows", "PATCH LasDrawdown"]);
      assert.equal(pre.instrument.settled, true);
      assert.match(pre.instrument.disburseError, /Posting period 010 2026 is not open/);
    },
    { refuse: { disburse: "Posting period 010 2026 is not open" } },
  );
});

test("a facility still a contract in SAP: refused in words before anything is created", async () => {
  await live(
    async (fake, cfg) => {
      const s = seed();
      pending(s);
      await assert.rejects(prepareCommand(s, checker, "requestDecide", { id: "REQ-1", decision: "Approve" }, cfg), {
        status: 409,
        message: /Facility 100451 .* is still a contract in SAP, not settled.*Settle facility 100451 in company code 9990.*Nothing was created/,
      });
      assert.deepEqual(writes(fake), []);
    },
    { facility: "10" },
  );
});

/* Return for correction and resubmission (human, 2026-11-04): the checker's Pushback writes 04
   and the remark on the row; the maker's Resubmit PATCHes the SAME row with the corrected terms
   and 01 (never a POST), so it is back in the checker's Pending queue and can be approved. The
   Resubmit used to answer OK without writing to SAP (its branch sat after a return), so SAP kept
   04 and the drawdown never left the maker's queue. */
test("Pushback → maker Resubmit: one SAP row, 04 then 01 with the corrected terms, remark kept; then back in the checker's Pending queue", async () => {
  process.env.SAP_DS4_100_NIIF_PASSWORD = "test-sap-password";
  const row = { CompanyCode: "9990", SrNo: "20000007", Status: "01", Remark: "" };
  let etag = 1;
  const at = "LasDrawdown(CompanyCode='9990',SrNo='20000007')";
  const fake = await startFakeSap({
    sets: { [at]: () => ({ status: 200, body: { ...row, "@odata.etag": `W/"dd-${etag}"` } }) },
    respond: (payload, url, method) => {
      if (method === "PATCH" && decodeURIComponent(url.pathname).endsWith(at)) {
        Object.assign(row, payload);
        etag++;
        return { status: 204, body: {} };
      }
      return { status: 404, body: { error: { message: "not expected" } } };
    },
  });
  try {
    const cfg = config(fake);
    const file = JSON.parse(fs.readFileSync(cfg, "utf8"));
    file.services.lasDrawdown.defaults = { StatusProperty: "Status", RemarksProperty: "Remark" };
    fs.writeFileSync(cfg, JSON.stringify(file));
    const s = seed();
    pending(s);
    const maker = { username: "maker2", role: "maker" };

    // 1 The checker returns it: SAP's row 04 with the remark; LAS shows it Reversed to the maker.
    const back = { id: "REQ-1", decision: "Pushback", reason: "Correct the end date" };
    const pushed = await prepareCommand(s, checker, "requestDecide", back, cfg);
    assert.deepEqual(pushed.lasDrawdownStatus, { srNo: "20000007", companyCode: "9990", status: "04" });
    command(s, checker, "requestDecide", back);
    assert.deepEqual([row.Status, row.Remark, s.requests[0].status], ["04", "Correct the end date", "Reversed"]);

    // 2 Any maker corrects and resubmits: the same row, read for its ETag then PATCHed to 01 with the new terms.
    const before = fake.state.requests.length;
    // The maker's form as the screen sends it (loanService.js resubmitDrawdown): SAP's codes.
    const code = (map, label) => Object.keys(map).find((k) => map[k] === label);
    const t = s.requests[0].terms;
    const fix = {
      id: "REQ-1",
      amount: 900,
      productType: t.productType,
      startDate: t.startDate,
      endDate: t.endDate,
      interestCategory: code(INTEREST_CATEGORIES, t.interestCategory),
      rate: t.rate,
      frequency: "01", // Monthly: the only interest frequency a correction takes (human, 2026-11-12)
      interestCalc: code(CALC_METHODS, t.interestCalc),
      monthEnd: code(MONTH_END, t.monthEnd),
      // Required since 2026-11-06: Bullet ("02"), which needs no frequency.
      repaymentType: "02",
      repaymentType: "02", // Bullet: required since 2026-11-06
    };
    const resubmitted = await prepareCommand(s, maker, "drawdownResubmit", fix, cfg);
    assert.deepEqual(resubmitted.drawdownResubmission, { srNo: "20000007", companyCode: "9990", status: "01" });
    const calls = fake.state.requests.slice(before);
    // (The fake records writes only.) One PATCH of that row, with the ETag it was read with; no POST.
    assert.deepEqual(calls.map((r) => `${r.method} ${decodeURIComponent(r.path).split("/").pop()}`), [`PATCH ${at}`]);
    assert.equal(calls[0].ifMatch, 'W/"dd-2"', "with the row's own ETag");
    assert.equal(calls[0].payload.Status, "01");
    assert.equal(row.Status, "01");
    // Pending again: the pushback remark is answered and cleared on the row (drawdown.mjs, since 2026-11-03).
    assert.equal(row.Remark, "", "the answered pushback remark no longer stands on the row");
    command(s, maker, "drawdownResubmit", fix);
    assert.deepEqual([s.requests.length, s.requests[0].id, s.requests[0].status, s.requests[0].amount], [1, "REQ-1", "Pending", 900]);

    // 3 A second Resubmit is refused: the row is no longer 04 (no stuck or doubled resubmission).
    await assert.rejects(prepareCommand(s, maker, "drawdownResubmit", fix, cfg), /Only a drawdown returned by the checker can be resubmitted/);
  } finally {
    await fake.close();
  }
});
