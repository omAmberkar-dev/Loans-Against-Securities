import test from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { startFakeSap } from "./helpers/fake-sap.mjs";

/*
 * The running server keeps no data of its own (human, 2026-10-14): every read is SAP's,
 * every write goes to SAP, and nothing survives a request but the sign-in sessions held in
 * memory. Against a fake SAP: an application is created in SAP, read back from SAP with
 * SAP's key, and deleted in SAP; what SAP cannot hold is refused, saying what it lacks.
 */
const ROW = "LasSanction(CompanyCode='1000',SrNo='10000004')";
const ETAG = 'W/"SADL-1"';
const empty = () => ({ status: 200, body: { value: [] } });

async function startServer(env) {
  const port = String(35000 + Math.floor(Math.random() * 2000));
  const proc = spawn(process.execPath, ["server/index.mjs"], { env: { ...process.env, PORT: port, ...env }, stdio: ["ignore", "pipe", "pipe"] });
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
  return { proc, req, stop: () => new Promise((r) => (proc.once("exit", r), proc.kill())) };
}

test("without SAP there is nothing to show: no database, sign-ins in memory only", async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), "las-nosap-"));
  const services = path.join(dir, "sap-services.json");
  const svc = { kind: "odata", auth: "a", client: "100", tlsVerify: false, timeoutMs: 2000, base: "http://127.0.0.1:9/unreachable" };
  await writeFile(
    services,
    JSON.stringify({ auth: { a: { kind: "basic", user: "test", passwordEnv: "LAS_TEST_NO_SUCH_PASSWORD" } }, services: { bp: svc, lasSanc: svc, lasSanction: svc, lasDrawdown: svc, trmSecClass: svc } }),
  );
  const env = { SAP_SERVICES_CONFIG: services, LAS_TEST_NO_SUCH_PASSWORD: "" };
  let server = await startServer(env);
  try {
    const { req } = server;
    assert.equal((await req("state")).status, 401);
    assert.equal((await req("login", { username: "maker", password: "wrong" })).status, 401);
    const maker = (await req("login", { username: "maker", password: "LasDemo!2026" })).cookie;
    assert.ok(maker);
    assert.equal((await req("me", undefined, maker)).status, 200);
    // SAP not configured (or the VPN down): nothing to show, and the screen says why.
    const state = await req("state", undefined, maker);
    assert.equal(state.status, 503);
    assert.match(state.data.error, /LAS keeps no data of its own and could not read SAP.*FortiVPN/);
    const cmd = await req("command", { action: "limitRequest", payload: { proposalId: "x", amount: 1 } }, maker);
    assert.equal(cmd.status, 503);
    // Sessions live in memory: a restarted server has signed everyone out.
    await server.stop();
    server = await startServer(env);
    assert.equal((await server.req("me", undefined, maker)).status, 401);
  } finally {
    await server.stop();
    await rm(dir, { recursive: true, force: true }).catch(() => {});
  }
});

test("an application lives in SAP only: created, read back by SAP's key, deleted; what SAP cannot hold is refused", async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), "las-sap-only-"));
  let row = null;
  const fake = await startFakeSap({
    sets: {
      companyCodeSet: [{ Companycode: "1000", Companyname: "NIIF IFL" }],
      businessPartnerSet: [{ BusinessPartner: "0700000121", PartnerCategory: "2", PartnerType: "", Name1: "Acme Infra", Name2: "Limited" }],
      Stock: empty,
      InvestmentCertificate: empty,
      Bond: () => ({
        status: 200,
        body: { value: [{ SecurityClass: "200300", ProductCategory: "40", ProductType: "22B", ShortName: "Prime", LongName: "Prime 8.5% NCD", Issuer: "700000121", NominalValue: 1000, IssueCurrency: "INR", IssueStart: "2024-01-01", Status: "1", Isin: "INE002A07018", Ltv: 50 }] },
      }),
      LasSanction: () => ({ status: 200, body: { value: row ? [row] : [] } }),
      LasDrawdown: empty,
      LasWebReceipt: empty,
      ZC_FS_LAS_WEB_T005: empty,
      [ROW]: () => (row ? { status: 200, body: { ...row, "@odata.etag": ETAG } } : { status: 404, body: { error: { message: "Not found" } } }),
    },
    respond: (payload, url, method) => {
      if (method === "POST" && url.pathname.endsWith("/_Collateral")) {
        row._Collateral = [...(row._Collateral || []), payload];
        return { status: 201, body: payload };
      }
      if (method === "POST") {
        row = { ...payload, SrNo: "10000004", Status: "01", CreatedBy: "FS_DEV3", CreatedDate: "2026-10-01", CreatedTime: "12:00:00" };
        return { status: 201, body: row };
      }
      row = null;
      return { status: 204, body: {} };
    },
  });
  const services = path.join(dir, "sap-services.json");
  const svc = { kind: "odata", auth: "a", client: "100", tlsVerify: false, timeoutMs: 4000, base: fake.base };
  await writeFile(
    services,
    JSON.stringify({
      auth: { a: { kind: "basic", user: "test", passwordEnv: "SAP_DS4_100_NIIF_PASSWORD" } },
      services: { bp: svc, lasSanc: svc, trmSecClass: svc, trmMaster: svc, trmFac: svc, lasSanction: svc, lasDrawdown: svc, lasReceipt: svc, lasFee: svc },
    }),
  );
  const server = await startServer({ SAP_SERVICES_CONFIG: services, SAP_DS4_100_NIIF_PASSWORD: "secret" });
  const writes = () => (fake.state.requests || []).map((r) => [r.method, r.path.split("/").pop(), r.ifMatch]);
  try {
    const { req } = server;
    const maker = (await req("login", { username: "maker", password: "LasDemo!2026" })).cookie;
    const checker = (await req("login", { username: "checker", password: "LasDemo!2026" })).cookie;
    const cmd = (action, payload, who = maker) => req("command", { action, payload }, who);

    // Nothing in SAP yet: nothing in LAS.
    const before = (await req("state", undefined, maker)).data;
    assert.deepEqual([before.proposals.length, before.requests.length, before.loans.length], [0, 0, 0]);
    // The customers are SAP's business partners.
    assert.deepEqual(before.customers.map((c) => [c.id, c.name]), [["0700000121", "Acme Infra Limited"]]);

    const saved = await cmd("proposalCreate", {
      companyCode: "1000",
      partner: "0700000121",
      requested: 100000,
      startDate: "2026-10-01",
      endDate: "2027-09-30",
      penalCharges: 2,
      loanType: "LAS",
      collateralLines: [{ productType: "22B", entitySet: "Bond", securityClass: "200300", quantity: 10, collateralValue: 200000, ltvPercent: 50 }],
    });
    assert.equal(saved.status, 200, JSON.stringify(saved.data));
    assert.match(saved.data.message, /Sanction Request No\. 10000004/);
    // Known by SAP's key from the start, the id the next read gives it.
    assert.equal(saved.data.id, "1000/10000004");
    assert.deepEqual(writes(), [["POST", "LasSanction", undefined], ["POST", "_Collateral", undefined]]);

    // Read back from SAP: pending (Status 01), a saved application awaiting the checker.
    const p = (await req("state", undefined, maker)).data.proposals.find((x) => x.id === "1000/10000004");
    assert.equal(p.sapSrNo, "10000004");
    assert.equal(p.stage, 10);
    assert.equal(p.customerId, "0700000121");
    assert.equal(p.collateralLines[0].name, "Prime 8.5% NCD");
    // 10 × 2,00,000 at 50%: SAP's MaxLoanAmount, what the facility may draw up to.
    assert.equal(p.maxLoanAmount, 1000000);

    // What SAP cannot hold is refused, saying what it lacks.
    const reject = await cmd("proposalReject", { id: p.id, reference: "No" }, checker);
    assert.equal(reject.status, 400);
    assert.match(reject.data.error, /remarks need a field in SAP's ZFS_LAS_WEB_T001/);
    assert.match((await cmd("proposalReverse", { id: p.id, reference: "No" }, checker)).data.error, /remarks need a field/);
    assert.match((await cmd("proposalAdvance", { id: p.id, reference: "x" })).data.error, /Only the checker's sanction approval/);
    assert.match((await cmd("receiptAllocate", { id: "x" }, checker)).data.error, /LAS keeps no data of its own, and SAP has no service/);
    assert.match((await cmd("limitRequest", { proposalId: p.id, amount: 1 })).data.error, /SAP has no service to keep this/);
    assert.equal(writes().length, 2, "nothing refused reached SAP");

    // Deleted in SAP: gone from LAS.
    const deleted = await cmd("proposalDelete", { id: p.id });
    assert.equal(deleted.status, 200, JSON.stringify(deleted.data));
    assert.deepEqual(writes()[2], ["DELETE", ROW, ETAG]);
    assert.equal(row, null);
    assert.equal((await req("state", undefined, maker)).data.proposals.length, 0);
  } finally {
    await server.stop();
    await fake.close();
    await rm(dir, { recursive: true, force: true }).catch(() => {});
  }
});
