import test from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { startFakeSap } from "./helpers/fake-sap.mjs";

/*
 * The checker's Approve of a drawdown, through the running server, emails the customer
 * (human, 2026-10-16: "see if the mail is really triggered on approval"): against a fake SAP,
 * with MAIL_TRANSPORT=json so the email comes back in the answer instead of being sent, and
 * MAIL_BCC blind-copying the team.
 */
const json = (value) => () => ({ status: 200, body: { value } });
const DEAL = "InterestRateInstrument(CompanyCode='1000',FinancialTransaction='70000001')";
const ROW = "LasDrawdown(CompanyCode='1000',SrNo='20000007')";

async function startServer(env) {
  const port = String(37000 + Math.floor(Math.random() * 2000));
  const proc = spawn(process.execPath, ["server/index.mjs"], { env: { ...process.env, SAP_CONNECTION_MODE: "direct", LAS_USERS: "demo", PORT: port, ...env }, stdio: ["ignore", "pipe", "pipe"] });
  await new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error("Server did not start")), 8000);
    proc.stdout.once("data", () => (clearTimeout(timer), resolve()));
    proc.once("error", reject);
  });
  const url = "http://127.0.0.1:" + port;
  async function req(route, body, cookie) {
    const r = await fetch(url + "/api/" + route, {
      method: body ? "POST" : "GET",
      headers: { ...(body ? { "Content-Type": "application/json" } : {}), ...(cookie ? { cookie } : {}) },
      ...(body ? { body: JSON.stringify(body) } : {}),
    });
    return { status: r.status, data: await r.json(), cookie: r.headers.get("set-cookie")?.split(";")[0] };
  }
  return { req, stop: () => new Promise((r) => (proc.once("exit", r), proc.kill())) };
}

test("a drawdown approved through the server emails the customer its Drawdown Memo, blind-copied to MAIL_BCC", async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), "las-approval-mail-"));
  let drawdown = {
    CompanyCode: "1000",
    SrNo: "20000007",
    SanctionNo: "100451",
    BusinessPartner: "0700000121",
    TransactionNo: "",
    ProductType: "23A",
    // Today or later: SAP contracts the deal on the day it is approved (irate.mjs, 2026-11-13).
    StartDate: new Date(Date.now() + 86400000).toISOString().slice(0, 10),
    EndDate: "2027-04-16",
    DrawdownAmount: 1000,
    Currency: "INR",
    InterestCategory: "1",
    InterestRate: 5,
    InterestFrequency: "01",
    InterestCalculationMethod: "3",
    MonthEnd: "02",
    CreatedBy: "MAKER",
    CreatedDate: "2026-10-16",
    CreatedTime: "09:00:00",
  };
  const fake = await startFakeSap({
    sets: {
      companyCodeSet: [{ Companycode: "1000", Companyname: "NIIF IFL" }],
      businessPartnerSet: [{ BusinessPartner: "0700000121", PartnerCategory: "2", PartnerType: "", Name1: "Acme Infra", Name2: "Limited" }],
      Stock: json([]),
      InvestmentCertificate: json([]),
      Bond: json([]),
      // An approved sanction with room to draw: SAP's Max Loan Amount 10,00,000.
      LasSanction: json([
        {
          CompanyCode: "1000",
          SrNo: "10000004",
          Status: "02",
          CustomerCode: "0700000121",
          CustomerName: "Acme Infra Limited",
          LoanType: "LAS",
          RequestedAmount: 1000000,
          StartDate: "2026-10-01",
          EndDate: "2027-09-30",
          Currency: "INR",
          CollateralValue: 2000000,
          LtvPct: 50,
          MaxLoanAmount: 1000000,
          SanctionNo: "100451",
          CreatedBy: "FS_DEV3",
          CreatedDate: "2026-10-01",
          CreatedTime: "12:00:00",
          ChangedDate: "2026-10-02",
          ChangedTime: "10:00:00",
          _Collateral: [{ Security: "200300", Quantity: 10, CollateralValue: 200000, LtvPct: 50, MaxLoanAmount: 1000000 }],
        },
      ]),
      LasDrawdown: () => ({ status: 200, body: { value: [drawdown] } }),
      [ROW]: () => ({ status: 200, body: { ...drawdown, "@odata.etag": 'W/"dd-1"' } }),
      LasWebReceipt: json([]),
      ZC_FS_LAS_WEB_T005: json([]),
      Condition: json([{ CompanyCode: "1000", FinancialTransaction: "70000001", Side: "0", ConditionKey: "0100020261016", ConditionTypeCode: "1230", Frequency: "0", FrequencyUnit: "0" }]),
      [DEAL]: () => ({ status: 200, body: { CompanyCode: "1000", FinancialTransaction: "70000001", ActivityCategory: "10", ActiveStatus: "0" } }),
      ProductType: json([{ ProductType: "23A", ProductTypeName: "Loan Txn: LAS", ProductCategory: "550" }]),
      "A_BusinessPartner('0700000121')": {
        status: 200,
        body: {
          d: {
            BusinessPartner: "700000121",
            BusinessPartnerFullName: "Acme Infra Limited",
            to_BusinessPartnerAddress: { results: [{ CityName: "Mumbai", Region: "13", Country: "IN", to_EmailAddress: { results: [{ EmailAddress: "finance@acme.example", IsDefaultEmailAddress: true }] } }] },
            to_BusinessPartnerTax: { results: [] },
          },
        },
      },
    },
    respond: (payload, url, method) => {
      const at = decodeURIComponent(url.pathname);
      if (at.endsWith("/InterestRateInstrument")) return { status: 201, body: { ...payload, FinancialTransaction: "70000001" } };
      if (at.endsWith(".Settle")) return { status: 200, body: { CompanyCode: "1000", FinancialTransaction: "70000001", ActivityCategory: "20", ActiveStatus: "1" } };
      if (at.endsWith(ROW)) {
        drawdown = { ...drawdown, ...payload };
        return { status: 200, body: drawdown };
      }
      return { status: 200, body: payload || {} };
    },
  });
  const svc = { kind: "odata", auth: "a", client: "100", tlsVerify: false, timeoutMs: 4000, base: fake.base };
  const services = path.join(dir, "sap-services.json");
  await writeFile(
    services,
    JSON.stringify({
      auth: { a: { kind: "basic", user: "test", passwordEnv: "SAP_DS4_100_NIIF_PASSWORD" } },
      services: {
        bp: svc,
        lasSanc: svc,
        trmSecClass: svc,
        trmMaster: svc,
        lasSanction: svc,
        lasDrawdown: svc,
        lasReceipt: svc,
        lasFee: svc,
        trmDealItem: svc,
        trmFac: svc,
        trmFlowPost: svc,
        trmIrate: { ...svc, defaults: { TransactionType: "100", ValuationClass: "006" } },
      },
    }),
  );
  const server = await startServer({
    SAP_SERVICES_CONFIG: services,
    SAP_DS4_100_NIIF_PASSWORD: "test-sap-password",
    MAIL_TRANSPORT: "json",
    MAIL_BCC: "om.a@fourthsignal.com, omamberkar08@gmail.com",
    SMTP_HOST: "",
  });
  try {
    const checker = (await server.req("login", { username: "checker", password: "LasDemo!2026" })).cookie;
    const approved = await server.req("command", { action: "requestDecide", payload: { id: "1000/20000007", decision: "Approve" } }, checker);
    assert.equal(approved.status, 200, JSON.stringify(approved.data));
    // Only the outcome and SAP's number; the disbursement that could not run is the warning.
    assert.equal(approved.data.message, "Successfully approved — Drawdown No. 70000001");
    assert.match(approved.data.warning, /Drawdown 70000001 is approved and settled\. Not disbursed: SAP could not read the flows/);
    const { email } = approved.data;
    // The email was triggered by the approval: to the customer's email in SAP, the team blind-copied.
    assert.deepEqual([email.sent, email.mode, email.to, email.attachment], [true, "json", "finance@acme.example", "Drawdown_Memo_70000001.pdf"]);
    assert.deepEqual(email.bcc, ["om.a@fourthsignal.com", "omamberkar08@gmail.com"]);
    assert.deepEqual(email.message.to.map((t) => t.address), ["finance@acme.example"]);
    assert.deepEqual(email.message.bcc.map((t) => t.address), ["om.a@fourthsignal.com", "omamberkar08@gmail.com"]);
    assert.equal(email.message.subject, "Drawdown 70000001 approved – Drawdown Memo attached");
    assert.deepEqual(
      email.message.attachments.map((a) => [a.filename, a.contentType]),
      [
        ["las-logo.png", "image/png"],
        ["Drawdown_Memo_70000001.pdf", "application/pdf"],
      ],
    );
    assert.match(email.note, /The customer was emailed the Drawdown Memo at finance@acme\.example\./);
  } finally {
    await server.stop();
    await fake.close();
    await rm(dir, { recursive: true, force: true }).catch(() => {});
  }
});
