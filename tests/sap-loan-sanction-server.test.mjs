import test from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { startFakeSap } from "./helpers/fake-sap.mjs";

/*
 * The loan application's SAP row (LasSanction), end to end through the running server in
 * live mode: the save creates the row, a stage change patches it after the commit (and a
 * refused patch is a warning, never an undone stage), the Sanctions tab reads it, and a
 * delete removes it.
 */
const ROW = "LasSanction(CompanyCode='1000',SrNo='10000004')";
const ETAG = 'W/"SADL-1"';
const empty = () => ({ status: 200, body: { value: [] } });

test("a live application is created, patched, listed and deleted through LasSanction", async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), "las-sanc-srv-"));
  const port = String(35000 + Math.floor(Math.random() * 2000));
  let row = null,
    refusePatch = false;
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
      [ROW]: () => (row ? { status: 200, body: { ...row, "@odata.etag": ETAG } } : { status: 404, body: { error: { message: "Not found" } } }),
    },
    respond: (payload, url, method) => {
      // A collateral line (T003) under the header.
      if (method === "POST" && url.pathname.endsWith("/_Collateral")) {
        row._Collateral = [...(row._Collateral || []), payload];
        return { status: 201, body: payload };
      }
      if (method === "POST") {
        row = { ...payload, SrNo: "10000004", CreatedBy: "FS_DEV3", CreatedDate: "2026-10-01", CreatedTime: "12:00:00" };
        return { status: 201, body: row };
      }
      if (method === "PATCH") {
        if (refusePatch) return { status: 400, body: { error: { message: "Property 'SanctionNo' is read-only" } } };
        Object.assign(row, payload);
        return { status: 200, body: row };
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
      services: { bp: svc, lasSanc: svc, trmSecClass: svc, trmMaster: svc, trmFac: svc, lasSanction: svc },
    }),
  );
  const proc = spawn(process.execPath, ["server/index.mjs"], {
    env: { ...process.env, LAS_DATA_DIR: dir, PORT: port, SAP_MODE: "live", SAP_SERVICES_CONFIG: services, SAP_DS4_100_NIIF_PASSWORD: "secret" },
    stdio: ["ignore", "pipe", "pipe"],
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
  const writes = () => (fake.state.requests || []).map((r) => [r.method, r.path.split("/").pop(), r.ifMatch]);
  try {
    await new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error("Server did not start")), 8000);
      proc.stdout.once("data", () => (clearTimeout(timer), resolve()));
      proc.once("error", reject);
    });
    const maker = (await req("login", { username: "maker", password: "LasDemo!2026" })).cookie;
    const cmd = (action, payload) => req("command", { action, payload }, maker);
    const application = {
      companyCode: "1000",
      partner: "0700000121",
      requested: 100000,
      startDate: "2026-10-01",
      endDate: "2027-09-30",
      penalCharges: 2,
      loanType: "LAS",
      collateralLines: [{ productType: "22B", entitySet: "Bond", securityClass: "200300", quantity: 10, collateralValue: 200000, ltvPercent: 50 }],
    };

    const saved = await cmd("proposalCreate", application);
    assert.equal(saved.status, 200, JSON.stringify(saved.data));
    assert.equal(saved.data.srNo, "10000004");
    assert.match(saved.data.message, /SAP serial number 10000004/);
    const id = saved.data.id;
    assert.deepEqual(writes(), [["POST", "LasSanction", undefined], ["POST", "_Collateral", undefined]]);

    // Stage 10 → 20: committed, then copied to SAP with If-Match.
    const advanced = await cmd("proposalAdvance", { id });
    assert.equal(advanced.status, 200, JSON.stringify(advanced.data));
    assert.equal(advanced.data.warning, undefined);
    assert.deepEqual(writes()[2], ["PATCH", ROW, ETAG]);

    const sanctions = await req("sanctions", undefined, maker);
    assert.equal(sanctions.data.source, "sap");
    assert.deepEqual(
      sanctions.data.records.map((r) => [r.SrNo, r.ApplicationId, r.Status, r.CollateralLines.map((l) => l.Security).join()]),
      [["10000004", id, "01", "200300"]],
    );

    const state = (await req("state", undefined, maker)).data;
    const p = state.proposals.find((x) => x.id === id);
    assert.equal(p.sapSrNo, "10000004");
    assert.equal(p.stage, 20);

    // Deleted at stage 20: SAP's row goes first, then the application.
    const deleted = await cmd("proposalDelete", { id });
    assert.equal(deleted.status, 200, JSON.stringify(deleted.data));
    assert.match(deleted.data.message, /deleted, with its SAP row 10000004/);
    assert.deepEqual(writes()[3], ["DELETE", ROW, ETAG]);
    assert.equal(row, null);
    assert.ok(!(await req("state", undefined, maker)).data.proposals.some((x) => x.id === id));

    // A refused copy keeps the committed stage and says so.
    const again = await cmd("proposalCreate", application);
    refusePatch = true;
    const warned = await cmd("proposalAdvance", { id: again.data.id });
    assert.equal(warned.status, 200);
    assert.match(warned.data.warning, /Saved in LAS, but SAP's copy .* was not updated: SAP did not accept the change: Property 'SanctionNo' is read-only/);
    assert.equal((await req("state", undefined, maker)).data.proposals.find((x) => x.id === again.data.id).stage, 20);
  } finally {
    proc.kill();
    await fake.close();
    await rm(dir, { recursive: true, force: true }).catch(() => {});
  }
});
