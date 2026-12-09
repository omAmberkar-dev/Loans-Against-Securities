import test from "node:test";
import assert from "node:assert/strict";
import { logPushback, closeOpenRound } from "../server/integrations/sap/pushback-log.mjs";
import { after, before } from "../server/integrations/pushback-commands.mjs";
import { checkResubmit } from "../server/services/closure.mjs";

// The real service registry, read with a stand-in password: these tests never call SAP (the password is never in code).
process.env.SAP_DS4_100_NIIF_PASSWORD ||= "test-sap-password";

const fakeSap = (open = null) => {
  const calls = [];
  return {
    calls,
    readAll: async () => (open ? [open] : []),
    createReturn: async (_s, input) => (calls.push(["create", input]), { roundNo: 1 }),
    resubmitReturn: async (_s, type, key, round) => calls.push(["resubmit", type, key, round]),
    withdrawReturn: async (_s, type, key, round) => calls.push(["withdraw", type, key, round]),
  };
};

test("a pushback goes one step back only", async () => {
  await assert.rejects(logPushback("RECEIPT", "9990/1", { from: "CHECKER", to: "CUSTOMER", remark: "Please correct the UTR." }, fakeSap()), /one step back/);
  await assert.rejects(logPushback("RECEIPT", "9990/1", { from: "MAKER", to: "MAKER", remark: "Please correct the UTR." }, fakeSap()), /one step back/);
});

test("a pushback needs a remark of 10 characters", async () => {
  await assert.rejects(logPushback("RECEIPT", "9990/1", { from: "CHECKER", to: "MAKER", remark: "short" }, fakeSap()), /at least 10/);
});

test("an open internal round is closed before the next round is logged", async () => {
  const sap = fakeSap({ round_no: "001", status: "05" });
  const r = await logPushback("LOAN_APP", "9990/5", { from: "MAKER", to: "CUSTOMER", by: "maker", remark: "Please re-upload the PAN." }, sap);
  assert.deepEqual(sap.calls.map((c) => c[0]), ["resubmit", "create"]);
  assert.equal(r.closedRound, 1);
  assert.equal(sap.calls[1][1].fromRole, "MAKER");
});

test("a round with the customer is not the maker's to close", async () => {
  await assert.rejects(closeOpenRound("LOAN_APP", "9990/5", fakeSap({ round_no: "002", status: "02" })), /with the customer/);
});

test("the command hook logs a checker's pushback and only a pushback", async () => {
  const logged = [];
  const deps = { logPushback: async (type, key, x) => (logged.push([type, key, x.from, x.to, x.remark]), { roundNo: 1 }) };
  assert.equal(await before("requestDecide", { id: "9990/7", decision: "Approve" }, { username: "c" }, deps), null);
  assert.equal(typeof (await before("requestDecide", { id: "9990/7", decision: "Pushback", reason: "Wrong amount entered." }, { username: "c" }, deps)), "function");
  await before("receiptReturn", { id: "9990/8", reason: "UTR does not match." }, { username: "c" }, deps);
  await before("closureDecide", { id: "9990/0000000003", decision: "Pushback", reference: "Dues still showing." }, { username: "c" }, deps);
  assert.deepEqual(logged.map((l) => l[0]), ["DRAWDOWN", "RECEIPT", "CLOSURE"]);
  assert.ok(logged.every((l) => l[2] === "CHECKER" && l[3] === "MAKER"));
});

test("a resubmission closes the round, and a failure to close does not undo it", async () => {
  assert.equal(await after("receiptResubmit", { id: "9990/8" }, { closeOpenRound: async () => 2 }), 2);
  assert.equal(await after("closureResubmit", { id: "9990/3" }, { closeOpenRound: async () => { throw new Error("SAP down"); } }), null);
  assert.equal(await after("receiptApprove", { id: "9990/8" }, { closeOpenRound: async () => 9 }), null);
});

test("only a pushed-back closure can be resubmitted, with a note", () => {
  assert.throws(() => checkResubmit({ status: "Pending approval", closureNo: "3" }, "fixed"), /not pushed back/);
  assert.throws(() => checkResubmit({ status: "Returned to Maker", closureNo: "3" }, ""), /what was corrected/);
  assert.doesNotThrow(() => checkResubmit({ status: "Returned to Maker", closureNo: "3" }, "Dues cleared"));
});
