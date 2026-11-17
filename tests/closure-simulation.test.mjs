import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

/*
 * The dev-only closure simulation (human, 2026-11-17: "skip the interfacing checks for now, I want to see
 * the process flow"): the simulated LasClosure service answers the real contract, and the whole process
 * runs on it with TPI, the mailbox and DMS stood in for: Initiate, the checker's Approve, then the steps
 * to Completed. Nothing leaves the process.
 */
process.env.CLOSURE_SIM_FILE = path.join(mkdtempSync(path.join(tmpdir(), "las-closure-sim-")), "sim.json");
process.env.CLOSURE_SIM_UNPLEDGE_SECONDS = "0";
const { simulatedRequest, simulatedPledgingList, resetClosureSimulation } = await import("../server/integrations/sap/closure-sim.mjs");
const { initiateClosure, decideClosure, readClosures, updateClosure } = await import("../server/integrations/sap/loan-closure.mjs");
const { processClosure, simulatedDeps } = await import("../server/integrations/closure-processor.mjs");
const { checkedServices, closureSimulationMode } = await import("../server/integrations/sap/registry.mjs");
const { seed } = await import("./helpers/sample-workspace.mjs");
const { CLOSURE_STATUS, STEP_STATE } = await import("../src/utils/closure.js");

const service = { key: "lasClosure", simulated: true, base: "simulated://lasClosure" };
const maker = { username: "maker", role: "maker" };
const checker = { username: "checker", role: "checker" };
const facility = () => {
  const s = seed();
  const p = {
    id: "9990/10000191",
    stage: 80,
    companyCode: "9990",
    sapSrNo: "10000191",
    sanctionNo: "0000100451",
    partner: "0700000709",
    partnerDesc: "Osprey Security Solutions",
    sanction: 2500000,
    currency: "INR",
    collateralLines: [
      { securityClass: "400117", isin: "INE040A01034", quantity: 1000, unitValue: 812.7, transaction: "71000055", lineNo: "1" },
      { securityClass: "400118", isin: "INE002A01018", quantity: 500, unitValue: 1335.9, transaction: "71000056", lineNo: "2" },
    ],
  };
  s.proposals.push(p);
  s.closures = [];
  return { s, p };
};

test('the simulation is on only when asked; "on" yields to a real lasClosure, "force" does not', () => {
  const raw = { auth: {}, services: { other: { kind: "odata", client: "100", base: "https://example.test/x" } } };
  assert.equal(checkedServices(raw, "x").has("lasClosure"), false, "off by default");
  const on = checkedServices(raw, "x", { simulateClosure: closureSimulationMode("on") }).get("lasClosure");
  assert.equal(on.simulated, true);
  const real = { ...raw, services: { ...raw.services, lasClosure: { kind: "odata", client: "100", base: "https://sap.test/closure" } } };
  assert.equal(checkedServices(real, "x", { simulateClosure: closureSimulationMode("on") }).get("lasClosure").simulated, undefined, "the real service is used");
  // force: simulated even though a real one is defined (SAP not answering it yet).
  assert.equal(checkedServices(real, "x", { simulateClosure: closureSimulationMode("FORCE") }).get("lasClosure").simulated, true);
  assert.equal(closureSimulationMode("nonsense"), "");
  assert.equal(closureSimulationMode(""), "");
});

test("the service contract: deep insert numbered highest + 1, a row by key, PATCH with If-Match, a line", () => {
  resetClosureSimulation();
  const post = (n) => simulatedRequest(service, "POST", "LasClosure", "", { Zbukrs: "9990", Zsrno: String(n), _Lines: [{ ZlineNo: "00000001", Zsecurity: "400117" }] });
  const first = post(1);
  assert.equal(first.status, 201);
  assert.equal(first.body.ZclosureNo, "0000000001");
  assert.equal(post(2).body.ZclosureNo, "0000000002");
  assert.equal(simulatedRequest(service, "POST", "LasClosure", "", { Zbukrs: "9991" }).body.ZclosureNo, "0000000001", "numbered per company code");

  const list = simulatedRequest(service, "GET", "LasClosure", "$expand=_Lines");
  assert.equal(list.body.value.length, 3);
  assert.equal(list.body.value[0]._Lines[0].Zsecurity, "400117");

  const key = "LasClosure(Zbukrs='9990',ZclosureNo='0000000001')";
  const row = simulatedRequest(service, "GET", key);
  assert.equal(row.body["@odata.etag"], 'W/"1"');
  assert.equal(simulatedRequest(service, "PATCH", key, "", { Zstatus: "02" }, { "if-match": 'W/"1"' }).status, 204);
  assert.equal(simulatedRequest(service, "PATCH", key, "", { Zstatus: "03" }, { "if-match": 'W/"1"' }).status, 412, "the row changed meanwhile");
  assert.equal(simulatedRequest(service, "GET", key).body.Zstatus, "02");
  const line = "LasClosureLine(Zbukrs='9990',ZclosureNo='0000000001',ZlineNo='00000001')";
  assert.equal(simulatedRequest(service, "PATCH", line, "", { ZsaleTransaction: "SIM1" }, { "if-match": "*" }).status, 204);
  assert.equal(simulatedRequest(service, "GET", "LasClosure", "$expand=_Lines").body.value[0]._Lines[0].ZsaleTransaction, "SIM1");
  assert.equal(simulatedRequest(service, "GET", "LasClosure(Zbukrs='9990',ZclosureNo='9999999999')").status, 404);
});

test("TPI's unpledge is simulated: Pledged until asked and its seconds have passed", () => {
  resetClosureSimulation();
  const lines = (list) => list.records[0].lines.map((l) => l.statusDesc);
  assert.deepEqual(lines(simulatedPledgingList("10000191", 2)), ["Pledged", "Pledged"]);
});

test("the whole flow on the simulation: Initiate, Approve, then the steps to Completed", async () => {
  resetClosureSimulation();
  const { s, p } = facility();
  const clear = { dues: 0, principal: 0, excess: 0, futureFlows: false };

  const started = await initiateClosure(s, maker, { id: p.id, reference: "" }, { service, check: clear });
  assert.equal(started.closureNo, "1");
  let [closure] = (await readClosures(service)).filter((c) => c.proposalId === p.id);
  assert.equal(closure.status, CLOSURE_STATUS.pending);
  assert.equal(closure.initiatedBy, "maker");
  assert.deepEqual(closure.lines.map((l) => l.securityClass), ["400117", "400118"]);

  s.closures = [closure];
  await decideClosure(s, checker, { id: closure.id, decision: "Approve", reference: "Fine" }, { service });
  [closure] = await readClosures(service);
  assert.equal(closure.status, CLOSURE_STATUS.running);
  assert.equal(closure.approvedBy, "checker");

  // The steps, a pass at a time: the first asks TPI (simulated) and waits...
  const deps = simulatedDeps(service);
  const first = await processClosure(closure, p, deps);
  assert.deepEqual([first.stoppedAt, first.status], ["pledge", STEP_STATE.running]);
  // ...the next sees it Unpledged and carries on to the end.
  [closure] = await readClosures(service);
  assert.equal(closure.steps.pledge.status, STEP_STATE.running);
  const second = await processClosure(closure, p, deps);
  assert.deepEqual(second, { completed: true });

  [closure] = await readClosures(service);
  assert.equal(closure.status, CLOSURE_STATUS.completed);
  for (const key of ["pledge", "collateral", "documents", "cibil"]) assert.equal(closure.steps[key].status, STEP_STATE.done, key);
  assert.deepEqual(closure.lines.map((l) => l.saleTransaction), ["SIM00001001", "SIM00001002"]);
  assert.match(closure.steps.documents.note, /Simulated: the customer was not emailed\. Simulated: the documents were not filed/);
  assert.match(closure.letterDocNo, /^SIMDMS0001L$/);
  assert.match(closure.certificateDocNo, /^SIMDMS0001C$/);
  assert.ok(closure.mailedAt, "the email is on record");
  // Nothing more to do on a finished closure's next run.
  await assert.rejects(updateClosure(service, { companyCode: "9990", closureNo: "99", sapClosureNo: "0000000099" }, {}), /was not found/);
});

test("the simulation is per step: TPI and email can be real while the sale and DMS stay simulated", async () => {
  const { simulatedSteps } = await import("../server/integrations/closure-processor.mjs");
  const { readPledging, requestUnpledge } = await import("../server/integrations/tpi-pledging.mjs");
  assert.deepEqual([...simulatedSteps("")], ["tpi", "sale", "mail", "dms"], "unset: everything simulated, as before");
  assert.deepEqual([...simulatedSteps("sale, dms")], ["sale", "dms"]);
  assert.deepEqual([...simulatedSteps("none")], []);
  assert.deepEqual([...simulatedSteps("nonsense")], ["tpi", "sale", "mail", "dms"]);

  const mixed = simulatedDeps(service, simulatedSteps("sale,dms"));
  assert.equal(mixed.readPledging, readPledging, "TPI's list is the real one");
  assert.equal(mixed.requestUnpledge, requestUnpledge, "the unpledge request is the real one");
  assert.deepEqual([...mixed.sim], ["sale", "dms"]);
  assert.equal((await mixed.sell({ closure: { closureNo: "7" }, line: { lineNo: "00000001" } })).startsWith("SIM"), true);
  const all = simulatedDeps(service);
  assert.notEqual(all.readPledging, readPledging, "by default TPI is simulated");
});
