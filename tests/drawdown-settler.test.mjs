import test from "node:test";
import * as require_fs from "node:fs";
import * as require_os from "node:os";
import require_path from "node:path";
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { settleDrawdowns, startDrawdownSettler } from "../server/integrations/sap/drawdown-settler.mjs";
import { SETTLE_ACTION } from "../server/integrations/sap/irate.mjs";

/*
 * Auto-settle (server/integrations/sap/drawdown-settler.mjs) against a stand-in SAP: the LAS
 * drawdowns' deals still contracts (ActivityCategory "10") are settled, one Settle each; a
 * settled deal and a drawdown without a deal are left alone; a refusal is logged and the
 * deal is settled on the next sweep; and it is off without SAP or when switched off. A
 * settled deal from AutoDisburseFrom on whose disbursement is due and open is disbursed
 * (TBB1 PostFlows, once); an older deal, or one not due yet, is not.
 */
async function fakeSap({ deals, refuse = new Set(), flows = {} }) {
  const settles = [];
  const postings = [];
  const server = createServer((req, res) => {
    const url = new URL(req.url, "http://sap");
    const json = (status, body, headers = {}) => {
      res.writeHead(status, { "Content-Type": "application/json", ...headers });
      res.end(JSON.stringify(body));
    };
    if (req.headers["x-csrf-token"] === "Fetch") return json(200, {}, { "x-csrf-token": "t" });
    const path = decodeURIComponent(url.pathname);
    // TBB1: each deal's disbursement flow ({ due, status }), and PostFlows posting it.
    if (path.endsWith("/TreasuryFlow")) {
      const deal = url.searchParams.get("$filter").match(/FinancialTransaction eq '(\d+)'/)[1];
      const f = flows[deal];
      return json(200, { value: f ? [{ CompanyCode: "9990", FinancialTransaction: deal, FinTransFlowCategory: "10", FinTransFlowPaymentDueDate: f.due, FinTransFlowPostingStatus: f.status }] : [] });
    }
    if (path.endsWith(".PostFlows")) {
      let raw = "";
      req.on("data", (c) => (raw += c));
      req.on("end", () => {
        const body = JSON.parse(raw);
        postings.push(body);
        flows[body.FinancialTransaction].status = "2";
        json(200, { value: [{ CompanyCode: "9990", FinancialTransaction: body.FinancialTransaction, AccountingDocument: "1000009" + postings.length, FiscalYear: "2026" }] });
      });
      return;
    }
    if (path.endsWith("/LasDrawdown"))
      return json(200, { value: [...Object.keys(deals).map((d, i) => ({ CompanyCode: "9990", SrNo: String(100 + i), TransactionNo: d })), { CompanyCode: "9990", SrNo: "199", TransactionNo: "" }] });
    const m = path.match(/InterestRateInstrument\(CompanyCode='9990',FinancialTransaction='(\d+)'\)(\/.*)?$/);
    if (!m || !(m[1] in deals)) return json(404, { error: { message: "not found" } });
    if (req.method === "GET") return json(200, { ActivityCategory: deals[m[1]], ActiveStatus: "0" });
    if (req.method === "POST" && m[2] === `/${SETTLE_ACTION}`) {
      settles.push(m[1]);
      if (refuse.has(m[1])) return json(400, { error: { message: "Deal is locked by another user" } });
      deals[m[1]] = "20";
      return json(200, { ActivityCategory: "20", ActiveStatus: "0" });
    }
    json(405, {});
  });
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  const service = (key) => ({ key, base: `http://127.0.0.1:${server.address().port}/svc/${key}`, client: "100", authHeader: "Basic dGVzdA==", rejectUnauthorized: false, timeoutMs: 2000 });
  return {
    deals,
    settles,
    postings,
    services: { drawdown: service("dd"), instrument: { ...service("irate"), defaults: { AutoDisburseFrom: { 9990: "70000022" } } }, flowPost: service("fp") },
    close: () => server.close(),
  };
}
const quiet = () => {
  const lines = [];
  return { lines, log: (l) => lines.push(l), error: (l) => lines.push(l) };
};

test("each LAS drawdown deal still a contract is settled once; settled ones are left alone", async (t) => {
  const sap = await fakeSap({ deals: { 70000010: "10", 70000016: "20", 70000017: "10" } });
  t.after(sap.close);
  const log = quiet();
  const r = await settleDrawdowns(sap.services, log);
  assert.deepEqual(sap.settles.sort(), ["70000010", "70000017"]);
  assert.equal(r.checked, 3);
  assert.deepEqual(r.settled.map((d) => d.drawdownNo).sort(), ["100", "102"]);
  assert.ok(log.lines.some((l) => /SAP_DRAWDOWN_AUTOSETTLED drawdown=100 deal=9990\/70000010 category=20/.test(l)));
  // The next sweep finds nothing left to settle.
  await settleDrawdowns(sap.services, log);
  assert.equal(sap.settles.length, 2);
});

test("a refused settlement is logged and settled on the next sweep", async (t) => {
  const refuse = new Set(["70000011"]);
  const sap = await fakeSap({ deals: { 70000011: "10" }, refuse });
  t.after(sap.close);
  const log = quiet();
  const first = await settleDrawdowns(sap.services, log);
  assert.equal(first.failed.length, 1);
  assert.ok(log.lines.some((l) => /SAP_DRAWDOWN_AUTOSETTLE_FAILED drawdown=100 deal=9990\/70000011: .*locked by another user/.test(l)));
  refuse.clear();
  const second = await settleDrawdowns(sap.services, log);
  assert.equal(second.settled.length, 1);
  assert.equal(sap.deals["70000011"], "20");
});

test("auto-settle is off when switched off or when SAP is not configured", () => {
  assert.equal(startDrawdownSettler({ env: { DRAWDOWN_AUTO_SETTLE: "off" }, log: quiet() }), null);
  /* SAP not configured: the registry's login reads a variable nothing sets (the real one's password
     is built into client.mjs since 2026-11-13). */
  const { mkdtempSync, readFileSync, writeFileSync } = require_fs;
  const reg = JSON.parse(readFileSync(new URL("../config/sap-services.json", import.meta.url), "utf8"));
  for (const x of Object.values(reg.auth)) x.passwordEnv = "LAS_TEST_NO_SAP_PASSWORD";
  const file = require_path.join(mkdtempSync(require_path.join(require_os.tmpdir(), "las-settle-")), "sap-services.json");
  writeFileSync(file, JSON.stringify(reg));
  const saved = process.env.SAP_SERVICES_CONFIG;
  process.env.SAP_SERVICES_CONFIG = file;
  try {
    assert.equal(startDrawdownSettler({ env: {}, log: quiet() }), null);
  } finally {
    if (saved === undefined) delete process.env.SAP_SERVICES_CONFIG;
    else process.env.SAP_SERVICES_CONFIG = saved;
  }
});

test("a settled deal from AutoDisburseFrom on is disbursed once due; older and not-yet-due deals are not", async (t) => {
  const flows = {
    70000021: { due: "2026-10-27", status: "1" }, // approved before disbursement: left as it is
    70000022: { due: "2026-10-27", status: "1" }, // due and open: disbursed
    70000023: { due: "2026-10-30", status: "1" }, // due later: on its day
    70000024: { due: "2026-10-20", status: "2" }, // disbursed already
  };
  const sap = await fakeSap({ deals: { 70000021: "20", 70000022: "10", 70000023: "20", 70000024: "20" }, flows });
  t.after(sap.close);
  const log = quiet();
  const r = await settleDrawdowns(sap.services, log, "2026-10-27");
  assert.deepEqual(sap.settles, ["70000022"]);
  assert.deepEqual(sap.postings, [{ CompanyCode: "9990", FinancialTransaction: "70000022", DueDate: "2026-10-27", TestRun: false }]);
  assert.deepEqual(r.disbursed.map((d) => d.deal), ["70000022"]);
  assert.ok(log.lines.some((l) => /SAP_DRAWDOWN_DISBURSED drawdown=101 deal=9990\/70000022 documents=10000091\/2026/.test(l)));
  // Next sweep: nothing again today; on the 30th, 70000023 is disbursed.
  await settleDrawdowns(sap.services, log, "2026-10-27");
  assert.equal(sap.postings.length, 1);
  await settleDrawdowns(sap.services, log, "2026-10-30");
  assert.deepEqual(sap.postings.map((p) => p.FinancialTransaction), ["70000022", "70000023"]);
});

test("Payment of Loan: a disbursement the sweep posts is told to the customer's Notification Center once, with its Loan Payment Advice", async (t) => {
  const { tell } = await import("../server/integrations/portal-tell.mjs");
  const told = [];
  tell.announce = async (partner, notices) => (told.push({ partner, notices }), { notices: [{ pushed: true }] });
  t.after(() => {
    tell.announce = null;
  });
  const flows = { 70000022: { due: "2026-10-27", status: "1" }, 70000024: { due: "2026-10-20", status: "2" } };
  const sap = await fakeSap({ deals: { 70000022: "10", 70000024: "20" }, flows });
  t.after(sap.close);
  const workspace = {
    requests: [{ sapSrNo: "101", amount: 250000, proposalId: "9990/55", sapInstrument: { number: "0070000022" } }],
    proposals: [{ id: "9990/55", companyCode: "9990", partner: "0000000100", partnerDesc: "Acme Ltd", sanctionNo: "0000000009", currency: "INR" }],
  };
  sap.services.loadWorkspace = async () => workspace;
  await settleDrawdowns(sap.services, quiet(), "2026-10-27");
  assert.equal(told.length, 1, "only the deal posted now is told: not the one posted before");
  assert.equal(told[0].partner, "0000000100");
  const [n] = told[0].notices;
  assert.deepEqual([n.type, n.source_key, n.drawdown_no, n.sanction_no, n.application_ref], ["drawdown", "drawdown-paid:9990-101", "70000022", "9", "9990-101"]);
  assert.equal(n.attachment, "Loan_Payment_Advice_70000022.pdf");
  assert.match(n.summary, /Rs\.2,50,000\.00/);
  assert.equal(Buffer.from(n.attachments[0].content_base64, "base64").subarray(0, 5).toString(), "%PDF-");
  // The next sweep posts nothing again, so tells nothing again.
  await settleDrawdowns(sap.services, quiet(), "2026-10-27");
  assert.equal(told.length, 1);
});
