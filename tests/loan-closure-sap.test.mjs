import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { startFakeSap } from "./helpers/fake-sap.mjs";
import { prepareCommand } from "../server/integrations/sap/customer.mjs";
import { seed } from "./helpers/sample-workspace.mjs";
import { command } from "../server/services/index.mjs";
import { updateClosure, updateClosureLine } from "../server/integrations/sap/loan-closure.mjs";
import { sapService } from "../server/integrations/sap/customer.mjs";
import { CLOSURE_CODE, checkApprovable, checkDecision, checkInitiate, closureFromSap, stageWithClosure } from "../server/services/closure.mjs";
import { CLOSURE_STATUS, STEP_STATE } from "../src/utils/closure.js";

/*
 * Loan Closure against SAP (human, 2026-11-17): the maker's Initiate re-checks the dues in SAP and
 * saves the closure row (with its lines) as pending; the checker's decision PATCHes it with its
 * ETag; a facility's stage follows its closure. On a fake SAP: the closure service is the proposed
 * contract (docs/LOAN-CLOSURE.md), not yet published.
 */
const maker = { username: "maker", role: "maker" };
const checker = { username: "checker", role: "checker" };

function config(fake, { closure = true } = {}) {
  const file = path.join(mkdtempSync(path.join(tmpdir(), "las-closure-test-")), "sap-services.json");
  const svc = { kind: "odata", auth: "a", client: "100", tlsVerify: false, timeoutMs: 300, base: fake.base };
  writeFileSync(
    file,
    JSON.stringify({
      auth: { a: { kind: "basic", user: "test", passwordEnv: "SAP_DS4_100_NIIF_PASSWORD" } },
      services: { ...(closure && { lasClosure: svc }), lasAllocation: svc, trmMaster: svc },
    }),
  );
  return file;
}
/* The fake serves T008 and the flow types as V4 lists, and any single LasClosure row. */
function sets({ flows = [], row }) {
  const list = (value) => () => ({ status: 200, body: { value } });
  return new Proxy(
    { AllocationItem: list(flows), FlowType: list([]) },
    { get: (t, k) => (t[k] ?? (typeof k === "string" && k.startsWith("LasClosure(") && row ? () => ({ status: 200, body: row }) : undefined)) },
  );
}
async function live(fn, { respond, flows, row, closure } = {}) {
  process.env.SAP_DS4_100_NIIF_PASSWORD = "FourthSignal@0508";
  const fake = await startFakeSap({ respond, sets: sets({ flows, row }) });
  try {
    await fn(fake, config(fake, { closure }));
  } finally {
    await fake.close();
  }
}
const facility = (s, over = {}) => {
  const p = {
    id: "9990/00000042",
    stage: 80,
    companyCode: "9990",
    sapSrNo: "00000042",
    sanctionNo: "0000100451",
    partner: "0700000461",
    collateralLines: [
      { securityClass: "400118", isin: "INE002A01018", quantity: 40, transaction: "71000055" },
      { securityClass: "400119", isin: "INE090A01021", quantity: 10, transaction: "71000056" },
    ],
    ...over,
  };
  s.proposals.push(p);
  s.closures = [];
  return p;
};
const ROW = { Zbukrs: "9990", ZclosureNo: "0000000007", Zsrno: "00000042", ZsanctionNo: "0000100451", Zstatus: "01", ZinitBy: "maker", "@odata.etag": 'W/"1"' };

test("Initiate: the dues are read again, then one deep POST makes the pending row with its lines", async () => {
  await live(
    async (fake, cfg) => {
      const s = seed();
      const p = facility(s);
      const pre = await prepareCommand(s, maker, "closureInitiate", { id: p.id, reference: "Matured" }, cfg);
      const [post] = fake.state.requests;
      assert.equal(post.method, "POST");
      assert.ok(post.path.endsWith("/LasClosure"));
      assert.equal(post.payload.Zstatus, CLOSURE_CODE.pending);
      assert.deepEqual([post.payload.Zbukrs, post.payload.Zsrno, post.payload.ZsanctionNo, post.payload.Zcustomer], ["9990", "00000042", "0000100451", "0700000461"]);
      assert.equal(post.payload.ZinitRemarks, "Matured");
      assert.equal(post.payload.ZinitBy, "maker");
      assert.match(post.payload.ZinitOn, /^\d{4}-\d{2}-\d{2}$/);
      assert.deepEqual(post.payload._Lines.map((l) => [l.ZlineNo, l.Zsecurity, l.Zquantity]), [
        ["00000001", "400118", 40],
        ["00000002", "400119", 10],
      ]);
      assert.deepEqual([pre.closureInitiated.closureNo, pre.closureInitiated.companyCode], ["7", "9990"]);
      assert.equal(pre.facilityCheck.dues, 0);
      // The command's own rules run with the same check.
      assert.equal(command(s, maker, "closureInitiate", { id: p.id }, pre).id, p.id);
    },
    { respond: (payload) => ({ status: 201, body: { ...payload, ZclosureNo: "0000000007" } }) },
  );
});

test("Initiate: a facility with dues, or with principal owed, saves nothing", async () => {
  await live(
    async (fake, cfg) => {
      const s = seed();
      const p = facility(s);
      await assert.rejects(prepareCommand(s, maker, "closureInitiate", { id: p.id }, cfg), /dues are still payable/);
      assert.equal(fake.state.requests?.length || 0, 0, "nothing written");
    },
    {
      flows: [{ Zbukrs: "9990", ZsanctionNo: "0000100451", ZdisburseRfha: "80000000", Zflow: "1200", Zamt: 500, ZaAmt: 0, ZdueDate: "2020-01-01", ZpayDate: "2020-01-01" }],
    },
  );
  const rule = (check) => () => checkInitiate({ id: "x", stage: 80, sanctionNo: "1" }, [], { dues: 0, principal: 0, excess: 0, futureFlows: false, ...check });
  assert.throws(rule({ principal: 145000 }), /principal is still owed/);
  assert.throws(rule({ futureFlows: true }), /flows ahead/);
  assert.throws(rule({ excess: 5 }), /excess balance/);
  assert.throws(() => checkInitiate({ id: "x", stage: 85 }, [], {}), /active facility/);
  assert.throws(() => checkInitiate({ id: "x", stage: 80 }, [], undefined), /could not be checked/);
  assert.doesNotThrow(rule({}));
});

test("Initiate: without SAP's closure service it says so and writes nothing", async () => {
  await live(
    async (fake, cfg) => {
      const s = seed();
      const p = facility(s);
      await assert.rejects(prepareCommand(s, maker, "closureInitiate", { id: p.id }, cfg), /Loan closure is not available yet: SAP's closure service \(lasClosure\)/);
      assert.equal(fake.state.requests?.length || 0, 0);
    },
    { closure: false },
  );
});

test("Initiate: one closure at a time, and SAP's refusal reaches the maker", async () => {
  const s = seed();
  const p = facility(s);
  s.closures = [{ id: "9990/7", closureNo: "7", proposalId: p.id, status: CLOSURE_STATUS.pending }];
  assert.throws(() => checkInitiate(p, s.closures, { dues: 0, excess: 0 }), /already has a closure pending approval/);
  await live(
    async (fake, cfg) => {
      const s2 = seed();
      const p2 = facility(s2);
      await assert.rejects(prepareCommand(s2, maker, "closureInitiate", { id: p2.id }, cfg), /Closure was not started - SAP refused it: Customer is blocked/);
      assert.equal(fake.state.requests.length, 1, "no retry");
    },
    { respond: () => ({ status: 400, body: { error: { code: "X", message: "Customer is blocked" } } }) },
  );
});

test("Decide: Approve PATCHes Status 02 with who and when and the row's ETag; Reject and Pushback need a reason", async () => {
  await live(
    async (fake, cfg) => {
      const s = seed();
      const p = facility(s);
      s.closures = [closureFromSap(ROW)];
      const pre = await prepareCommand(s, checker, "closureDecide", { id: "9990/0000000007", decision: "Approve", reference: "Checked the letters" }, cfg);
      const patch = fake.state.requests.find((r) => r.method === "PATCH");
      assert.match(patch.path, /LasClosure\(Zbukrs='9990',ZclosureNo='0000000007'\)/);
      assert.equal(patch.ifMatch, 'W/"1"');
      assert.equal(patch.payload.Zstatus, "02");
      assert.equal(patch.payload.ZapprRemarks, "Checked the letters");
      assert.equal(patch.payload.ZapprBy, "checker");
      assert.match(patch.payload.ZapprOn, /^\d{4}-\d{2}-\d{2}$/);
      assert.deepEqual(pre.closureDecision, { closureNo: "7", decision: "Approve" });
      assert.equal(p.stage, 80, "the workspace change is not kept");
      for (const decision of ["Reject", "Pushback"])
        await assert.rejects(prepareCommand(s, checker, "closureDecide", { id: "9990/0000000007", decision }, cfg), /Say (why|what)/);
    },
    { respond: () => ({ status: 204 }), row: ROW },
  );
});

test("Decide: not the maker, not twice, and a 412 says someone decided first", async () => {
  const pending = closureFromSap(ROW);
  assert.throws(() => checkDecision(pending, "Approve", "maker"), /different users/);
  assert.throws(() => checkDecision({ ...pending, status: CLOSURE_STATUS.running }, "Approve", "checker"), /no longer pending approval/);
  assert.throws(() => checkDecision(pending, "Maybe", "checker"), /Choose an approval decision/);
  assert.doesNotThrow(() => checkDecision(pending, "Approve", "checker"));
  await live(
    async (fake, cfg) => {
      const s = seed();
      facility(s);
      s.closures = [pending];
      await assert.rejects(prepareCommand(s, checker, "closureDecide", { id: "9990/0000000007", decision: "Approve" }, cfg), /changed in SAP while you decided/);
    },
    { respond: () => ({ status: 412, body: { error: { message: "precondition" } } }), row: ROW },
  );
  await live(
    async (fake, cfg) => {
      const s = seed();
      facility(s);
      s.closures = [pending];
      await assert.rejects(prepareCommand(s, checker, "closureDecide", { id: "9990/0000000007", decision: "Approve" }, cfg), /no longer pending approval/);
      assert.equal(fake.state.requests?.length || 0, 0, "decided already: no PATCH");
    },
    { row: { ...ROW, Zstatus: "02" } },
  );
});

test("a closure row reads as the screens' closure; a facility's stage follows it", () => {
  const c = closureFromSap({
    ...ROW,
    Zstatus: "02",
    ZapprBy: "Checker",
    ZapprOn: "2026-11-17",
    ZpledgeStatus: "03",
    ZpledgeAt: "2026-11-18T10:00:00Z",
    ZsaleStatus: "04",
    ZsaleNote: "SAP refused the deal for 400118",
    _Lines: [{ ZlineNo: "00000001", Zsecurity: "400118", Zisin: "INE002A01018", Zquantity: 40, ZtpiStatus: "08", ZsaleStatus: "04" }],
  });
  assert.equal(c.status, CLOSURE_STATUS.running);
  assert.equal(c.id, "9990/0000000007");
  assert.equal(c.proposalId, "9990/00000042");
  assert.equal(c.approvedBy, "checker");
  assert.deepEqual(c.steps.pledge, { status: STEP_STATE.done, at: "2026-11-18", note: "" });
  assert.deepEqual([c.steps.collateral.status, c.steps.collateral.note], [STEP_STATE.failed, "SAP refused the deal for 400118"]);
  assert.equal(c.steps.cibil.status, STEP_STATE.pending);
  assert.deepEqual([c.lines[0].securityClass, c.lines[0].tpiStatus, c.lines[0].status], ["400118", "08", STEP_STATE.failed]);

  const p = { id: "9990/00000042", stage: 80 };
  assert.equal(stageWithClosure(p, [c]), 85, "approved and unfinished: Closing");
  assert.equal(stageWithClosure(p, [{ ...c, status: CLOSURE_STATUS.completed }]), 90);
  for (const status of [CLOSURE_STATUS.pending, CLOSURE_STATUS.rejected, CLOSURE_STATUS.returned])
    assert.equal(stageWithClosure(p, [{ ...c, status }]), 80, `${status}: still Active`);
  assert.equal(stageWithClosure(p, []), 80);
});

test("Approve: SAP is asked again whether the facility is clear, and a new due refuses it with nothing written", async () => {
  assert.doesNotThrow(() => checkApprovable({ dues: 0, principal: 0, excess: 0, futureFlows: false }));
  assert.throws(() => checkApprovable({ dues: 10, excess: 0 }), /The closure was not approved: dues are still payable on the facility\. Push it back to the maker\./);
  assert.throws(() => checkApprovable(undefined), /could not be checked/);
  await live(
    async (fake, cfg) => {
      const s = seed();
      facility(s);
      s.closures = [closureFromSap(ROW)];
      await assert.rejects(
        prepareCommand(s, checker, "closureDecide", { id: "9990/0000000007", decision: "Approve" }, cfg),
        /The closure was not approved: dues are still payable.*Push it back/,
      );
      assert.equal(fake.state.requests?.length || 0, 0, "no PATCH");
      // A Reject or Pushback needs no dues check: it stops the closure whatever is owed.
      const pre = await prepareCommand(s, checker, "closureDecide", { id: "9990/0000000007", decision: "Pushback", reference: "Recheck" }, cfg);
      assert.equal(pre.closureDecision.decision, "Pushback");
    },
    {
      respond: () => ({ status: 204 }),
      row: ROW,
      flows: [{ Zbukrs: "9990", ZsanctionNo: "0000100451", ZdisburseRfha: "80000000", Zflow: "1200", Zamt: 500, ZaAmt: 0, ZdueDate: "2020-01-01", ZpayDate: "2020-01-01" }],
    },
  );
});

test("the processor's writes: the row with the ETag it was just read with, a line by its keys", async () => {
  let patches = 0;
  await live(
    async (fake, cfg) => {
      const service = sapService("lasClosure", cfg);
      const c = closureFromSap(ROW);
      await updateClosure(service, c, { ZpledgeStatus: "02", ZpledgeNote: "Waiting" });
      await updateClosureLine(service, c, "00000002", { ZsaleTransaction: "SIM00007002" });
      const [row, line] = fake.state.requests.filter((r) => r.method === "PATCH");
      assert.match(row.path, /LasClosure\(Zbukrs='9990',ZclosureNo='0000000007'\)/);
      assert.equal(row.ifMatch, 'W/"1"');
      assert.deepEqual([row.payload.ZpledgeStatus, row.payload.ChangedBy], ["02", "LAS"]);
      assert.match(line.path, /LasClosureLine\(Zbukrs='9990',ZclosureNo='0000000007',ZlineNo='00000002'\)/);
      assert.equal(line.payload.ZsaleTransaction, "SIM00007002");
      await assert.rejects(updateClosure(service, c, { ZpledgeStatus: "03" }), /changed in SAP by someone else/);
    },
    { respond: () => (patches++ < 2 ? { status: 204 } : { status: 412, body: {} }), row: ROW },
  );
});
