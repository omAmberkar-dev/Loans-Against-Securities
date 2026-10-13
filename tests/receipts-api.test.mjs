import test from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdtemp, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { withSampleData } from "./helpers/sample-workspace.mjs";

/*
 * Only the checker allocates (human, 2026-10-13), enforced by the server, not the
 * screens: a maker's signed-in session calling POST /api/command receiptAllocate
 * directly, and replaying it, is refused and changes nothing; the checker's call
 * allocates once, and a replay of it is refused.
 */
test("HTTP: a maker cannot allocate by calling the API; the checker allocates once", async () => {
  const dir = await withSampleData(await mkdtemp(path.join(os.tmpdir(), "las-receipt-api-")));
  process.env.LAS_DATA_DIR = dir;
  const { inTransaction, readWorkspace } = await import("../server/db/workspace.repository.mjs");
  const { command, today } = await import("../server/services/index.mjs");
  const maker = { username: "maker", role: "maker" },
    checker = { username: "checker", role: "checker" };
  // An approved receipt on a facility with its SAP links, in the database the server reads.
  const id = inTransaction((s) => {
    Object.assign(s.proposals.find((p) => p.id === "P2026-001"), { companyCode: "1000", partner: "0700000121", partnerDesc: "Acme", sanctionNo: "100352" });
    s.requests.push({ id: "DRW-1", type: "Drawdown", proposalId: "P2026-001", status: "Approved", amount: 1, createdBy: "maker" });
    const { id } = command(s, maker, "receiptSubmit", {
      receipts: [{ companyCode: "1000", customer: "0700000121", sanctionNo: "100352", disbursement: "DRW-1", purpose: "01", utrType: "R", utrNo: "API-1", date: today(), amount: 1000 }],
    });
    command(s, checker, "receiptApprove", { id });
    return id;
  });

  const port = String(33000 + Math.floor(Math.random() * 2000));
  const proc = spawn(process.execPath, ["server/index.mjs"], { env: { ...process.env, LAS_DATA_DIR: dir, PORT: port }, stdio: ["ignore", "pipe", "pipe"] });
  try {
    await new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error("Server did not start")), 8000);
      proc.stdout.once("data", () => (clearTimeout(timer), resolve()));
      proc.once("error", reject);
    });
    const url = "http://127.0.0.1:" + port;
    const req = async (route, body, cookie) => {
      const r = await fetch(url + "/api/" + route, {
        method: "POST",
        headers: { "Content-Type": "application/json", ...(cookie ? { cookie } : {}) },
        body: JSON.stringify(body),
      });
      return { status: r.status, data: await r.json(), cookie: r.headers.get("set-cookie")?.split(";")[0] };
    };
    const m = (await req("login", { username: "maker", password: "LasDemo!2026" })).cookie;
    const c = (await req("login", { username: "checker", password: "LasDemo!2026" })).cookie;
    const allocate = { action: "receiptAllocate", payload: { id, principal: true } };
    const status = () => readWorkspace().receipts.find((r) => r.id === id).status;

    // The maker, directly and again: refused by role; the receipt stays approved.
    for (let i = 0; i < 2; i++) {
      const r = await req("command", allocate, m);
      assert.equal(r.status, 400);
      assert.match(r.data.error, /role cannot/);
    }
    assert.equal(status(), "Approved");
    // A role named in the payload changes nothing: the server uses the session's.
    assert.equal((await req("command", { ...allocate, payload: { ...allocate.payload, role: "checker" }, role: "checker" }, m)).status, 400);
    assert.equal(status(), "Approved");

    // The checker allocates; a replay is refused and nothing is allocated twice.
    assert.equal((await req("command", allocate, c)).status, 200);
    const done = readWorkspace().receipts.find((r) => r.id === id);
    assert.deepEqual([done.status, done.allocatedBy], ["Allocated", "checker"]);
    const replay = await req("command", allocate, c);
    assert.equal(replay.status, 400);
    assert.match(replay.data.error, /already been allocated/);
    assert.deepEqual(readWorkspace().receipts.find((r) => r.id === id).allocations, done.allocations);
  } finally {
    await new Promise((resolve) => (proc.once("exit", resolve), proc.kill()));
    await rm(dir, { recursive: true, force: true }).catch(() => {});
  }
});
