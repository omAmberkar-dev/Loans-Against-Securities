import test from "node:test";
import assert from "node:assert/strict";
import { forwardToChecker, returnToCustomer, returnToMaker, stageOf } from "../server/integrations/sap/onboarding-pushback.mjs";

// The real service registry, read with a stand-in password: these tests never call SAP (the password is never in code).
process.env.SAP_DS4_100_NIIF_PASSWORD ||= "test-sap-password";

/* A T009 row and LasReturn rounds in memory; createReturn and resubmit move PortalStatus as SAP's configuration does. */
function fake(portal, rounds = []) {
  const row = { RequestID: "CR00000081", PortalStatus: portal, BusinessPartner: "", "@odata.etag": "e1" };
  const calls = [];
  return {
    row,
    rounds,
    calls,
    getRequest: async () => ({ ...row }),
    request: async (_s, method, path, _q, body) => {
      calls.push([method, path, body]);
      if (method === "PATCH") Object.assign(row, body);
      return { status: 204, body: {} };
    },
    readAll: async () => rounds,
    createReturn: async (_s, input) => {
      calls.push(["create", input.fromRole, input.toRole, input.items.length, input.overallRemark]);
      row.PortalStatus = input.toRole === "CUSTOMER" ? "04" : "01";
      rounds.push({ round_no: String(rounds.length + 1).padStart(3, "0"), status: input.toRole === "CUSTOMER" ? "02" : "05" });
      return { roundNo: rounds.length, status: rounds.at(-1).status };
    },
    resubmitReturn: async (_s, _t, _k, round) => {
      calls.push(["resubmit", round]);
      rounds.find((r) => r.round_no === round).status = "03";
    },
  };
}

test("stages follow PortalStatus", () => {
  assert.equal(stageOf("01"), "maker");
  assert.equal(stageOf("05"), "checker");
  assert.equal(stageOf("04"), "customer");
  assert.equal(stageOf("00"), "draft");
  assert.equal(stageOf("02"), null);
});

test("checker pushes back to the maker with a remark, as a logged round", async () => {
  const d = fake("05");
  const r = await returnToMaker("CR00000081", { by: "checker1", remark: "Bank proof is unreadable", min: 10 }, d);
  assert.equal(r.roundNo, 1);
  assert.deepEqual(d.calls[0], ["create", "CHECKER", "MAKER", 0, "Bank proof is unreadable"]);
  assert.equal(d.row.PortalStatus, "01");
});

test("a pushback needs a remark", async () => {
  await assert.rejects(returnToMaker("CR00000081", { by: "c", remark: " ", min: 10 }, fake("05")), /Remarks are required/);
});

test("only one step back: the checker cannot push back a request with the maker", async () => {
  await assert.rejects(returnToMaker("CR00000081", { by: "c", remark: "Something is wrong here", min: 5 }, fake("01")), /with the maker/);
});

test("maker returns the whole application to the customer, closing the checker's round first", async () => {
  const d = fake("01", [{ round_no: "001", status: "05" }]);
  const r = await returnToCustomer("CR00000081", { by: "maker1", remark: "Please upload a clear PAN card", min: 10 }, d);
  assert.deepEqual(d.calls[0], ["resubmit", "001"]);
  assert.deepEqual(d.calls[1], ["create", "MAKER", "CUSTOMER", 0, "Please upload a clear PAN card"]);
  assert.equal(r.closedRound, 1);
  assert.equal(d.row.PortalStatus, "04");
});

test("maker forwards to the checker: PortalStatus 05 is written when SAP has not set it", async () => {
  const d = fake("01");
  await forwardToChecker("CR00000081", { by: "maker1" }, d);
  assert.equal(d.row.PortalStatus, "05");
  assert.equal(d.calls.filter((c) => c[0] === "PATCH").length, 1);
});

test("nothing moves a request that is with the customer", async () => {
  await assert.rejects(forwardToChecker("CR00000081", { by: "m" }, fake("04")), /with the customer/);
});
