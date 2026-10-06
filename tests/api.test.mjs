import test from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdtemp, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
test("HTTP authentication, authorization, persistence and transaction rollback", async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), "las-test-"));
  const port = String(31000 + Math.floor(Math.random() * 2000));
  let proc;
  async function start() {
    proc = spawn(process.execPath, ["server/index.mjs"], {
      env: { ...process.env, LAS_DATA_DIR: dir, PORT: port },
      stdio: ["ignore", "pipe", "pipe"],
    });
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
  }
  async function stop() {
    await new Promise((resolve) => {
      proc.once("exit", resolve);
      proc.kill();
    });
  }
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
    await start();
    assert.equal((await req("state")).status, 401);
    assert.equal(
      (await req("login", { username: "maker", password: "wrong" })).status,
      401,
    );
    const m = (
      await req("login", { username: "maker", password: "LasDemo!2026" })
    ).cookie;
    const c = (
      await req("login", { username: "checker", password: "LasDemo!2026" })
    ).cookie;
    assert.ok(m);
    let result = await req(
      "command",
      {
        action: "drawdownRequest",
        payload: {
          proposalId: "P2026-001",
          amount: 100000,
          reference: "API-TEST",
          // The drawdown's terms, as the form fills them in from the seeded sanction.
          startDate: new Date().toISOString().slice(0, 10),
          endDate: new Date().toISOString().slice(0, 10),
          interestCategory: "Fixed",
          rate: 12,
          frequency: "Monthly",
          interestCalc: "Actual / 365",
          repayment: "Bullet",
        },
      },
      m,
    );
    assert.equal(result.status, 200);
    const rid = result.data.id;
    assert.equal(
      (
        await req(
          "command",
          {
            action: "requestDecide",
            payload: { id: rid, decision: "Approve" },
          },
          m,
        )
      ).status,
      400,
    );
    assert.equal(
      (
        await req(
          "command",
          {
            action: "requestDecide",
            payload: { id: rid, decision: "Approve" },
          },
          c,
        )
      ).status,
      200,
    );
    assert.equal(
      (await req("state", null, m)).data.loans[0].principal,
      1900000,
    );
    await stop();
    await start();
    const saved = (await req("state", null, m)).data;
    assert.equal(saved.loans[0].principal, 1900000);
    assert.equal(saved.requests[0].status, "Approved");
    const release = (
      await req(
        "command",
        {
          action: "releaseRequest",
          payload: {
            proposalId: "P2026-001",
            collateralId: "COL001",
            reference: "test",
          },
        },
        m,
      )
    ).data;
    assert.equal(
      (
        await req(
          "command",
          {
            action: "requestDecide",
            payload: { id: release.id, decision: "Approve" },
          },
          c,
        )
      ).status,
      400,
    );
    assert.equal(
      (await req("state", null, m)).data.collateral[0].status,
      "Pledged",
    );
    /*
     * The administrator reset. What it keeps matters as much as what it removes: the
     * products and their SAP product types, the securities master, the lending policy
     * and the audit trail are the workspace's configuration and its record, not its work.
     */
    const a = (
      await req("login", { username: "admin", password: "LasDemo!2026" })
    ).cookie;
    const before = (await req("state", null, a)).data;
    assert.ok(before.customers.length && before.loans.length);
    assert.equal(
      (await req("admin/reset", { confirm: "RESET" }, m)).status,
      403,
      "a maker must not be able to reset the workspace",
    );
    assert.equal(
      (await req("admin/reset", { confirm: "reset" }, a)).status,
      400,
      "the confirmation is exact",
    );
    const reset = await req("admin/reset", { confirm: "RESET" }, a);
    assert.equal(reset.status, 200);
    assert.equal(reset.data.removed.customers, before.customers.length);
    const after = (await req("state", null, a)).data;
    for (const kind of [
      "customers",
      "proposals",
      "collateral",
      "loans",
      "requests",
      "receipts",
      "invoices",
      "margins",
      "mandates",
      "journals",
      "notifications",
      "runs",
    ])
      assert.equal(after[kind].length, 0, `${kind} survived the reset`);
    assert.equal(after.products.length, before.products.length);
    assert.equal(after.products[0].sap, before.products[0].sap);
    assert.equal(after.securities.length, before.securities.length);
    assert.deepEqual(after.settings, before.settings);
    assert.equal(after.counters.customerCode, 0);
    assert.equal(after.audit[0].action, "WORKSPACE_RESET");
    assert.ok(
      after.audit.length > 1,
      "the audit trail is append-only and must survive a reset",
    );
    // A reset workspace still works: the first customer after it starts the codes again.
    const fresh = await req(
      "command",
      {
        action: "customerCreate",
        payload: {
          name: "Post Reset Holdings Pvt Ltd",
          type: "Corporate",
          pan: "AAACP1234Q",
          email: "post.reset@example.com",
          phone: "9000000001",
          address: "1 Test Road",
          city: "Mumbai",
          state: "Maharashtra",
          pincode: "400001",
          dematBank: "HDFC Bank",
          dpId: "IN300476",
          dematId: "TESTDEMAT01",
        },
      },
      m,
    );
    assert.equal(fresh.status, 200);
    await req("logout", {}, a);
    await req("logout", {}, m);
    assert.equal((await req("state", null, m)).status, 401);
  } finally {
    if (proc?.exitCode === null) await stop();
    assert.equal(path.dirname(path.resolve(dir)), path.resolve(os.tmpdir()));
    assert.ok(path.basename(dir).startsWith("las-test-"));
    await rm(dir, { recursive: true, force: true });
  }
});
