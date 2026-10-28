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
    assert.match(state.data.error, /Could not read SAP.*SAP password not set: environment variable LAS_TEST_NO_SUCH_PASSWORD is empty/);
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

/*
 * LAS against a fake SAP holding one ZFS_LAS_WEB_T001 row (ROW): created by a POST, changed
 * by a PATCH, removed by a DELETE. `lasSanction` is the service's defaults (RemarksProperty).
 */
async function sapOnlyApp(lasSanction = {}) {
  const dir = await mkdtemp(path.join(os.tmpdir(), "las-sap-only-"));
  const db = { row: null };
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
      LasSanction: () => ({ status: 200, body: { value: db.row ? [db.row] : [] } }),
      LasDrawdown: empty,
      LasWebReceipt: empty,
      ZC_FS_LAS_WEB_T005: empty,
      [ROW]: () => (db.row ? { status: 200, body: { ...db.row, "@odata.etag": ETAG } } : { status: 404, body: { error: { message: "Not found" } } }),
    },
    respond: (payload, url, method) => {
      if (method === "POST" && url.pathname.endsWith("/_Collateral")) {
        db.row._Collateral = [...(db.row._Collateral || []), payload];
        return { status: 201, body: payload };
      }
      if (method === "POST") {
        db.row = { ...payload, SrNo: "10000004", Status: "01", CreatedBy: "FS_DEV3", CreatedDate: "2026-10-01", CreatedTime: "12:00:00" };
        return { status: 201, body: db.row };
      }
      if (method === "PATCH") {
        Object.assign(db.row, payload, { ChangedBy: "FS_DEV3", ChangedDate: "2026-10-15", ChangedTime: "10:00:00" });
        return { status: 200, body: db.row };
      }
      db.row = null;
      return { status: 204, body: {} };
    },
  });
  const services = path.join(dir, "sap-services.json");
  const svc = { kind: "odata", auth: "a", client: "100", tlsVerify: false, timeoutMs: 4000, base: fake.base };
  await writeFile(
    services,
    JSON.stringify({
      auth: { a: { kind: "basic", user: "test", passwordEnv: "SAP_DS4_100_NIIF_PASSWORD" } },
      services: { bp: svc, lasSanc: svc, trmSecClass: svc, trmMaster: svc, trmFac: svc, lasSanction: { ...svc, defaults: lasSanction }, lasDrawdown: svc, lasReceipt: svc, lasFee: svc },
    }),
  );
  const server = await startServer({ SAP_SERVICES_CONFIG: services, SAP_DS4_100_NIIF_PASSWORD: "secret" });
  const { req } = server;
  const maker = (await req("login", { username: "maker", password: "LasDemo!2026" })).cookie;
  const checker = (await req("login", { username: "checker", password: "LasDemo!2026" })).cookie;
  return {
    db,
    fake,
    req,
    maker,
    checker,
    cmd: (action, payload, who = maker) => req("command", { action, payload }, who),
    writes: () => (fake.state.requests || []).map((r) => [r.method, r.path.split("/").pop(), r.ifMatch]),
    async stop() {
      await server.stop();
      await fake.close();
      await rm(dir, { recursive: true, force: true }).catch(() => {});
    },
  };
}
/* The application every test saves first: SAP numbers it 10000004. */
const APPLICATION = {
  companyCode: "1000",
  partner: "0700000121",
  requested: 100000,
  startDate: "2026-10-01",
  endDate: "2027-09-30",
  penalCharges: 2,
  loanType: "LAS",
  collateralLines: [{ productType: "22B", entitySet: "Bond", securityClass: "200300", quantity: 10, collateralValue: 200000, ltvPercent: 50 }],
};

test("an application lives in SAP only: created, read back by SAP's key, returned and resubmitted, deleted; what SAP cannot hold is refused", async () => {
  const app = await sapOnlyApp();
  const { db, fake, req, maker, checker, cmd, writes } = app;
  try {
    // Nothing in SAP yet: nothing in LAS.
    const before = (await req("state", undefined, maker)).data;
    assert.deepEqual([before.proposals.length, before.requests.length, before.loans.length], [0, 0, 0]);
    // The customers are SAP's business partners.
    assert.deepEqual(before.customers.map((c) => [c.id, c.name]), [["0700000121", "Acme Infra Limited"]]);

    const saved = await cmd("proposalCreate", APPLICATION);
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

    // The checker returns it to the maker: SAP keeps Status 04; with no remarks field in
    // T001 (RemarksProperty blank) the remarks are not sent, and the checker is told so.
    const returned = await cmd("proposalReverse", { id: p.id, reference: "Attach the CML copy" }, checker);
    assert.equal(returned.status, 200, JSON.stringify(returned.data));
    assert.match(returned.data.message, /returned to the maker\. SAP holds it as returned \(Status 04, Sanction Request No\. 10000004\)/);
    assert.match(returned.data.message, /remarks are not kept in SAP: ZFS_LAS_WEB_T001 has no field for them yet/);
    assert.deepEqual(writes()[2], ["PATCH", ROW, ETAG]);
    assert.equal(fake.state.requests[2].payload.Status, "04");
    assert.equal(Object.keys(fake.state.requests[2].payload).some((k) => /remark/i.test(k)), false);
    const returnedState = (await req("state", undefined, maker)).data;
    let back = returnedState.proposals.find((x) => x.id === p.id);
    // The same fresh response supplies the sanction/workbench screens, avoiding a
    // second whole-workspace SAP read when the user switches to those screens.
    assert.equal(returnedState.sanctions.source, "sap");
    assert.equal(returnedState.sanctions.records.find((r) => r.ApplicationId === p.id)?.Status, "04");
    assert.deepEqual([back.stage, back.returned, back.returnedOn], [10, true, "2026-10-15"]);
    // The maker resubmits: pending again (Status 01).
    const resubmitted = await cmd("proposalResubmit", { id: p.id }, maker);
    assert.equal(resubmitted.status, 200, JSON.stringify(resubmitted.data));
    assert.equal(fake.state.requests[3].payload.Status, "01");
    back = (await req("state", undefined, maker)).data.proposals.find((x) => x.id === p.id);
    assert.deepEqual([back.stage, back.returned], [10, false]);

    // What SAP cannot hold is refused, saying what it lacks.
    assert.match((await cmd("proposalAdvance", { id: p.id, reference: "x" })).data.error, /Only the checker's sanction approval/);
    assert.match((await cmd("receiptAllocate", { id: "x" }, checker)).data.error, /LAS keeps no data of its own, and SAP has no service/);
    assert.match((await cmd("limitRequest", { proposalId: p.id, amount: 1 })).data.error, /SAP has no service to keep this/);
    assert.equal(writes().length, 4, "nothing refused reached SAP");

    // Deleted in SAP: gone from LAS.
    const deleted = await cmd("proposalDelete", { id: p.id });
    assert.equal(deleted.status, 200, JSON.stringify(deleted.data));
    assert.deepEqual(writes()[4], ["DELETE", ROW, ETAG]);
    assert.equal(db.row, null);
    assert.equal((await req("state", undefined, maker)).data.proposals.length, 0);
  } finally {
    await app.stop();
  }
});

test("the checker's Reject: SAP keeps Status 03, and the remarks once T001 has a field for them (RemarksProperty)", async () => {
  const app = await sapOnlyApp({ RemarksProperty: "Remarks" });
  const { db, fake, req, maker, checker, cmd } = app;
  try {
    const saved = await cmd("proposalCreate", APPLICATION);
    assert.equal(saved.status, 200, JSON.stringify(saved.data));
    // Remarks are required, and only a checker other than the maker may reject.
    assert.equal((await cmd("proposalReject", { id: "1000/10000004", reference: "" }, checker)).status, 400);
    const byMaker = await cmd("proposalReject", { id: "1000/10000004", reference: "No" }, maker);
    assert.deepEqual([byMaker.status, /role cannot perform/i.test(byMaker.data.error)], [400, true], JSON.stringify(byMaker.data));
    assert.equal(fake.state.requests.filter((r) => r.method === "PATCH").length, 0, "nothing refused reached SAP");
    const rejected = await cmd("proposalReject", { id: "1000/10000004", reference: "Collateral LTV too high for this customer" }, checker);
    assert.equal(rejected.status, 200, JSON.stringify(rejected.data));
    assert.match(rejected.data.message, /Application rejected\. SAP holds it as rejected \(Status 03, Sanction Request No\. 10000004\)\. The remarks are kept with it\./);
    const patch = fake.state.requests.find((r) => r.method === "PATCH").payload;
    assert.deepEqual([patch.Status, patch.Remarks], ["03", "Collateral LTV too high for this customer"]);
    assert.equal(db.row.Remarks, "Collateral LTV too high for this customer");
    // Read back from SAP: rejected, with the checker's remarks; on the Sanctions tab too.
    const p = (await req("state", undefined, maker)).data.proposals.find((x) => x.id === "1000/10000004");
    assert.deepEqual([p.stage, p.rejectionReason, p.rejectedOn], [99, "Collateral LTV too high for this customer", "2026-10-15"]);
    const sanction = (await req("sanctions", undefined, maker)).data.records.find((r) => r.SrNo === "10000004");
    assert.deepEqual([sanction.Status, sanction.Remarks], ["03", "Collateral LTV too high for this customer"]);
    // A rejected application cannot be rejected or returned again.
    assert.equal((await cmd("proposalReverse", { id: "1000/10000004", reference: "x" }, checker)).status, 400);
  } finally {
    await app.stop();
  }
});
