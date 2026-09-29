import test from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { startFakeSap } from "./helpers/fake-sap.mjs";

/*
 * The orphan path, end to end through the running server in live mode.
 *
 * SAP commits a business partner and the local transaction is then rejected. An SAP
 * business partner can be blocked or archived but never deleted, so that number must not
 * vanish: the server has to record SAP_CUSTOMER_ORPHANED. This is the one path where LAS
 * knows about permanent master data that no customer record points at.
 *
 * The race is made deterministic, not timed: the fake gateway's hangPost commits the
 * partner and then never answers, so the approval sits in prepareCommand for the whole of
 * timeoutMs with no transaction open. The test waits for the write to land at the fake
 * (fake.state.writes === 1), rejects the customer through a second request that commits
 * immediately, and only then does the approval's transaction open — where command() finds
 * the customer no longer "Verified" and throws.
 */
test("a SAP customer created while the local approval is rejected is recorded as orphaned", async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), "las-orphan-"));
  const port = String(33000 + Math.floor(Math.random() * 2000));
  const fake = await startFakeSap({ hangPost: true });
  const services = path.join(dir, "sap-services.json");
  await writeFile(
    services,
    JSON.stringify({
      auth: {
        "sap-ds4": {
          kind: "basic",
          user: "test",
          passwordEnv: "SAP_DS4_100_NIIF_PASSWORD",
        },
      },
      services: {
        bp: {
          kind: "odata",
          auth: "sap-ds4",
          client: "100",
          tlsVerify: false,
          // Long enough that the rejection below commits while the POST is still hanging,
          // short enough that the test does not wait out the 30s production default.
          timeoutMs: 4000,
          base: fake.base,
        },
      },
    }),
  );
  const proc = spawn(process.execPath, ["server/index.mjs"], {
    env: {
      ...process.env,
      LAS_DATA_DIR: dir,
      PORT: port,
      SAP_MODE: "live",
      SAP_SERVICES_CONFIG: services,
      SAP_DS4_100_NIIF_PASSWORD: "secret",
    },
    stdio: ["ignore", "pipe", "pipe"],
  });
  let banner = "";
  proc.stdout.on("data", (d) => (banner += d));
  const url = "http://127.0.0.1:" + port;
  async function req(route, body, cookie) {
    const r = await fetch(url + "/api/" + route, {
      method: body ? "POST" : "GET",
      headers: {
        ...(body ? { "Content-Type": "application/json" } : {}),
        ...(cookie ? { cookie } : {}),
      },
      ...(body ? { body: JSON.stringify(body) } : {}),
    });
    return {
      status: r.status,
      data: await r.json(),
      cookie: r.headers.get("set-cookie")?.split(";")[0],
    };
  }
  const login = async (username) =>
    (await req("login", { username, password: "LasDemo!2026" })).cookie;
  try {
    await new Promise((resolve, reject) => {
      const timer = setTimeout(
        () => reject(new Error("Server did not start")),
        8000,
      );
      proc.stdout.once("data", () => {
        clearTimeout(timer);
        resolve();
      });
      proc.once("error", reject);
    });
    assert.match(banner, /· live/, "the banner must name the live mode it is running in");
    assert.equal(
      (await fetch(url + "/api/health").then((r) => r.json())).mode,
      "live",
      "/api/health must report the effective mode",
    );

    const maker = await login("maker");
    const checker = await login("checker");
    const ops = await login("operations");
    const admin = await login("admin");
    const cmd = (cookie, action, payload) => req("command", { action, payload }, cookie);

    const created = await cmd(maker, "customerCreate", {
      name: "Orphan Path Test Ltd",
      pan: "AAACO1234Q",
      type: "Corporate",
      email: "orphan@example.com",
      phone: "9876500077",
      address: "9 Orphan Road",
      city: "Mumbai",
      state: "Maharashtra",
      pincode: "400003",
      dematBank: "Wire Bank",
      dpId: "IN300077",
      dematId: "10000077",
    });
    assert.equal(created.status, 200, JSON.stringify(created.data));
    const id = created.data.id;
    await cmd(maker, "customerDedupe", { id });
    for (const type of ["PAN", "Address proof", "COI", "MOA"])
      await cmd(maker, "documentAdd", {
        id,
        name: `${type}.pdf`,
        type,
        mime: "application/pdf",
        content: Buffer.from("%PDF-1.4 test").toString("base64"),
      });
    await cmd(maker, "customerSubmit", { id });
    assert.equal((await cmd(checker, "customerApprove", { id })).status, 200);

    const approval = cmd(ops, "customerOpsApprove", { id });
    for (let i = 0; i < 200 && fake.state.writes === 0; i++)
      await new Promise((r) => setTimeout(r, 20));
    assert.equal(fake.state.writes, 1, "the approval must have reached SAP");

    const rejected = await cmd(admin, "customerOpsReject", {
      id,
      reason: "withdrawn by the customer",
    });
    assert.equal(rejected.status, 200, JSON.stringify(rejected.data));

    const outcome = await approval;
    assert.equal(outcome.status, 400, "the approval must not commit");
    assert.match(outcome.data.error, /verified by a checker first/i);

    const state = (await req("state", null, admin)).data;
    const orphan = state.audit.find((a) => a.action === "SAP_CUSTOMER_ORPHANED");
    assert.ok(orphan, "no SAP_CUSTOMER_ORPHANED row was written");
    assert.equal(orphan.entity, id);
    assert.equal(orphan.actor, "operations");
    assert.match(orphan.id, /^AUD-[0-9A-F]{8}$/, "same id format as every other audit row");
    assert.match(
      orphan.detail,
      /300000777/,
      `the business partner number must be in the row: ${orphan.detail}`,
    );
    // The customer itself is back in the maker's hands and carries no SAP number: the
    // orphan row is the only trace, which is exactly why it must exist.
    const customer = state.customers.find((c) => c.id === id);
    assert.equal(customer.status, "Draft");
    assert.equal(customer.sapCustomer, "");
  } finally {
    await new Promise((resolve) => {
      proc.once("exit", resolve);
      proc.kill();
    });
    await fake.close();
    await rm(dir, { recursive: true, force: true });
  }
});

/*
 * The failure half of the same rule: every live attempt leaves an audit row, success or
 * failure. prepareCommand rejects before any transaction opens, so without an explicit
 * write in the command controller nothing at all would be recorded — command() never runs.
 */
test("a live SAP attempt that fails is recorded as SAP_CUSTOMER_FAILED", async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), "las-failed-"));
  const port = String(35000 + Math.floor(Math.random() * 2000));
  const fake = await startFakeSap({ failWith: "Region IN/99 does not exist" });
  const services = path.join(dir, "sap-services.json");
  await writeFile(
    services,
    JSON.stringify({
      auth: {
        "sap-ds4": { kind: "basic", user: "test", passwordEnv: "SAP_DS4_100_NIIF_PASSWORD" },
      },
      services: {
        bp: {
          kind: "odata",
          auth: "sap-ds4",
          client: "100",
          tlsVerify: false,
          timeoutMs: 2000,
          base: fake.base,
        },
      },
    }),
  );
  const proc = spawn(process.execPath, ["server/index.mjs"], {
    env: {
      ...process.env,
      LAS_DATA_DIR: dir,
      PORT: port,
      SAP_MODE: "live",
      SAP_SERVICES_CONFIG: services,
      SAP_DS4_100_NIIF_PASSWORD: "secret",
    },
    stdio: ["ignore", "pipe", "pipe"],
  });
  const url = "http://127.0.0.1:" + port;
  async function req(route, body, cookie) {
    const r = await fetch(url + "/api/" + route, {
      method: body ? "POST" : "GET",
      headers: {
        ...(body ? { "Content-Type": "application/json" } : {}),
        ...(cookie ? { cookie } : {}),
      },
      ...(body ? { body: JSON.stringify(body) } : {}),
    });
    return {
      status: r.status,
      data: await r.json(),
      cookie: r.headers.get("set-cookie")?.split(";")[0],
    };
  }
  try {
    await new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error("Server did not start")), 8000);
      proc.stdout.once("data", () => {
        clearTimeout(timer);
        resolve();
      });
      proc.once("error", reject);
    });
    const login = async (username) =>
      (await req("login", { username, password: "LasDemo!2026" })).cookie;
    const maker = await login("maker");
    const checker = await login("checker");
    const ops = await login("operations");
    const cmd = (cookie, action, payload) => req("command", { action, payload }, cookie);
    const created = await cmd(maker, "customerCreate", {
      name: "Failed Attempt Ltd",
      pan: "AAACF1234Q",
      type: "Corporate",
      email: "failed@example.com",
      phone: "9876500088",
      address: "11 Failure Lane",
      city: "Mumbai",
      state: "Maharashtra",
      pincode: "400004",
      dematBank: "Wire Bank",
      dpId: "IN300088",
      dematId: "10000088",
    });
    const id = created.data.id;
    await cmd(maker, "customerDedupe", { id });
    for (const type of ["PAN", "Address proof", "COI", "MOA"])
      await cmd(maker, "documentAdd", {
        id,
        name: `${type}.pdf`,
        type,
        mime: "application/pdf",
        content: Buffer.from("%PDF-1.4 test").toString("base64"),
      });
    await cmd(maker, "customerSubmit", { id });
    await cmd(checker, "customerApprove", { id });

    const attempt = await cmd(ops, "customerOpsApprove", { id });
    assert.equal(attempt.status, 400);
    assert.match(attempt.data.error, /Region IN\/99/);

    const state = (await req("state", null, ops)).data;
    const failed = state.audit.find((a) => a.action === "SAP_CUSTOMER_FAILED");
    assert.ok(failed, "no SAP_CUSTOMER_FAILED row was written");
    assert.equal(failed.entity, id);
    assert.equal(failed.actor, "operations");
    assert.match(failed.id, /^AUD-[0-9A-F]{8}$/);
    assert.match(failed.detail, /Region IN\/99/);
    // The rejected attempt must not have moved the customer.
    assert.equal(state.customers.find((c) => c.id === id).status, "Verified");
  } finally {
    await new Promise((resolve) => {
      proc.once("exit", resolve);
      proc.kill();
    });
    await fake.close();
    await rm(dir, { recursive: true, force: true });
  }
});
