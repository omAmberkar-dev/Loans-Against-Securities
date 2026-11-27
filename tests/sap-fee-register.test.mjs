import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { startFakeSap } from "./helpers/fake-sap.mjs";
import { prepareCommand } from "../server/integrations/sap/customer.mjs";
import { buildFeeRow, feeFromSap } from "../server/integrations/sap/fee-register.mjs";
import { workspaceFromSap } from "../server/workspace/sap-workspace.mjs";
import { seed } from "./helpers/sample-workspace.mjs";

/*
 * The Fee/Charges register, ZFS_LAS_WEB_T005 (human, 2026-10-14): the maker's fee is saved
 * with the sanction or drawdown, under its request number (SrNo), BelongsTo SANCTION or
 * DRAWDOWN; the checker's Approve posts it and names the deal on the row.
 */
const maker = { username: "maker", role: "maker" };
const DD_ROW = "LasDrawdown(CompanyCode='9990',SrNo='10000070')";

async function live({ failFee } = {}, fn) {
  process.env.SAP_DS4_100_NIIF_PASSWORD = "test-sap-password";
  let drawdown = null;
  const fake = await startFakeSap({
    sets: { [DD_ROW]: () => (drawdown ? { status: 200, body: { ...drawdown, "@odata.etag": 'W/"dd"' } } : { status: 404, body: { error: { message: "Not found" } } }) },
    respond: (payload, url, method) => {
      const where = decodeURIComponent(url.pathname);
      if (where.endsWith("/LasDrawdown") && method === "POST") {
        drawdown = { ...payload, CompanyCode: "9990", SrNo: "10000070" };
        return { status: 201, body: drawdown };
      }
      if (where.endsWith(DD_ROW) && method === "DELETE") {
        drawdown = null;
        return { status: 204, body: {} };
      }
      if (where.endsWith("/ZC_FS_LAS_WEB_T005")) return failFee || { status: 201, body: payload };
      return { status: 400, body: { error: { message: `unexpected ${method} ${where}` } } };
    },
  });
  const file = path.join(mkdtempSync(path.join(tmpdir(), "las-fee-test-")), "sap-services.json");
  const svc = { kind: "odata", auth: "a", client: "100", tlsVerify: false, timeoutMs: 1000, base: fake.base };
  writeFileSync(file, JSON.stringify({ auth: { a: { kind: "basic", user: "test", passwordEnv: "SAP_DS4_100_NIIF_PASSWORD" } }, services: { lasDrawdown: svc, lasFee: svc } }));
  try {
    await fn({ fake, cfg: file, writes: () => (fake.state.requests || []).map((r) => `${r.method} ${r.path.split("/").pop()}`), drawdownRow: () => drawdown });
  } finally {
    await fake.close();
  }
}
function sanction(s) {
  const p = s.proposals.find((x) => x.id === "P2026-002");
  Object.assign(p, { companyCode: "9990", partner: "0700000461", sanctionNo: "100451", currency: "INR" });
  return p;
}
const request = (p, fees) => ({ proposalId: p.id, productType: "23A", startDate: p.startDate, endDate: p.endDate, amount: 25000, interestCategory: "2", rate: 8.5, frequency: "01", interestCalc: "4", monthEnd: "01", repaymentType: "02", fees });
const FEE = { flowType: "1901", amount: 2500, date: "2026-10-14" };

test("a drawdown's Fee/Charge is saved in T005 under its Drawdown Request ID, with its sanction", async () => {
  await live({}, async ({ fake, cfg, writes }) => {
    const s = seed();
    const p = sanction(s);
    const pre = await prepareCommand(s, maker, "drawdownRequest", request(p, [FEE]), cfg);
    assert.deepEqual(writes(), ["POST LasDrawdown", "POST ZC_FS_LAS_WEB_T005"]);
    const row = fake.state.requests[1].payload;
    assert.deepEqual(
      [row.SrNo, row.BelongsTo, row.SanctionNo, row.TransactionNo, row.FlowType, row.Amount, row.FeesDate, row.Direction, row.Currency, row.CreatedBy],
      ["10000070", "DRAWDOWN", "100451", "", "1901", 2500, "2026-10-14", "-", "INR", "maker"],
    );
    assert.deepEqual(pre.feeRegistered, { srNo: "10000070" });
    // Without a fee, no T005 row.
    await prepareCommand(s, maker, "drawdownRequest", request(p, []), cfg);
    assert.equal(writes().filter((w) => /T005/.test(w)).length, 1);
  });
});

test("T005 refusing the fee removes the drawdown SAP had just saved: nothing is half-saved", async () => {
  const failFee = { status: 400, body: { error: { message: "Flow type 1901 is not allowed" } } };
  await live({ failFee }, async ({ cfg, writes, drawdownRow }) => {
    const s = seed();
    await assert.rejects(
      prepareCommand(s, maker, "drawdownRequest", request(sanction(s), [FEE]), cfg),
      /SAP did not save the Fee\/Charge \(ZFS_LAS_WEB_T005\): Flow type 1901 is not allowed The Fee\/Charge was not saved, so the request was not saved either\. Nothing was saved\./,
    );
    assert.deepEqual(writes(), ["POST LasDrawdown", "POST ZC_FS_LAS_WEB_T005", "DELETE " + DD_ROW]);
    assert.equal(drawdownRow(), null);
  });
});

test("one fee per request: T005's only key is the request number, so a second is refused before SAP", async () => {
  await live({}, async ({ cfg, writes }) => {
    const s = seed();
    await assert.rejects(prepareCommand(s, maker, "drawdownRequest", request(sanction(s), [FEE, { ...FEE, flowType: "1907" }]), cfg), /holds one Fee\/Charge per sanction or drawdown/);
    assert.deepEqual(writes(), []);
  });
});

test("T005's rows are the requests' fees: by request number and BelongsTo, posted once a deal is named", () => {
  const rows = [
    { ...buildFeeRow({ srNo: "10000064", belongsTo: "SANCTION", fee: FEE, user: maker }), TransactionNo: "" },
    { ...buildFeeRow({ srNo: "10000063", belongsTo: "DRAWDOWN", sanctionNo: "100049", fee: { ...FEE, amount: 10 }, user: maker }), TransactionNo: "70000012" },
    // A DRAWDOWN row never attaches to an application with the same number, nor the reverse.
    { ...buildFeeRow({ srNo: "10000063", belongsTo: "SANCTION", fee: FEE, user: maker }) },
  ];
  assert.deepEqual(feeFromSap(rows[1]), { srNo: "10000063", belongsTo: "DRAWDOWN", flowType: "1901", amount: 10, date: "2026-10-14", sanctionNo: "100049", transactionNo: "70000012", posted: true });
  const s = workspaceFromSap({
    applications: [{ CompanyCode: "9990", SrNo: "10000064", Status: "01", CustomerCode: "700000461", RequestedAmount: 4000, _Collateral: [] }],
    drawdowns: [{ CompanyCode: "9990", SrNo: "10000063", SanctionNo: "100049", TransactionNo: "70000012", DrawdownAmount: 1000 }],
    fees: rows,
  });
  assert.deepEqual(s.proposals[0].fees.map((f) => [f.srNo, f.belongsTo, f.amount, f.posted]), [["10000064", "SANCTION", 2500, false]]);
  assert.deepEqual(s.requests[0].fees.map((f) => [f.srNo, f.belongsTo, f.amount, f.posted]), [["10000063", "DRAWDOWN", 10, true]]);
});
