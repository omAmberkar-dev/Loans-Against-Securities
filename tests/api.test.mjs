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
    await req("logout", {}, m);
    assert.equal((await req("state", null, m)).status, 401);
  } finally {
    if (proc?.exitCode === null) await stop();
    assert.equal(path.dirname(path.resolve(dir)), path.resolve(os.tmpdir()));
    assert.ok(path.basename(dir).startsWith("las-test-"));
    await rm(dir, { recursive: true, force: true });
  }
});
