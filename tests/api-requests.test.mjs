import test from "node:test";
import assert from "node:assert/strict";
import { request } from "../src/api/client.js";
import { getSanctions } from "../src/api/endpoints.js";

const reply = (data, ok = true) => ({
  ok,
  status: ok ? 200 : 503,
  json: async () => data,
});
/* The client first settles which backend to use (src/api/base.js apiReady), so a request
   reaches fetch a moment after it is made: the counts are read once that moment has passed. */
const settled = () => new Promise((r) => setTimeout(r, 5));
const deferred = () => {
  let resolve;
  const promise = new Promise((done) => {
    resolve = done;
  });
  return { promise, resolve };
};

test("concurrent reads share one request; the next read still fetches fresh data", async (t) => {
  const gate = deferred();
  const fetch = t.mock.method(globalThis, "fetch", () => gate.promise);
  const first = request("/performance-state"),
    second = request("/performance-state");
  await settled();
  assert.equal(fetch.mock.callCount(), 1);
  gate.resolve(reply({ version: 1 }));
  assert.deepEqual(await first, await second);
  await request("/performance-state");
  assert.equal(fetch.mock.callCount(), 2);
});

test("different queries are independent and failed reads can be retried", async (t) => {
  let calls = 0;
  const fetch = t.mock.method(globalThis, "fetch", async (url) => {
    const failed = ++calls === 1;
    return reply(failed ? { error: "SAP unavailable" } : { url }, !failed);
  });
  await assert.rejects(request("/performance-retry"), /SAP unavailable/);
  await request("/performance-retry");
  await Promise.all([
    request("/performance-query?company=1000"),
    request("/performance-query?company=2000"),
  ]);
  assert.equal(fetch.mock.callCount(), 4);
});

test("post-save refresh cannot reuse a read started before or during the save", async (t) => {
  const before = deferred(),
    during = deferred(),
    save = deferred();
  let reads = 0;
  t.mock.method(globalThis, "fetch", (_url, options) =>
    options.method === "POST"
      ? save.promise
      : ++reads === 1
        ? before.promise
        : reads === 2
          ? during.promise
          : Promise.resolve(reply({ version: 3 })),
  );
  const old = request("/performance-write-state");
  const write = request("/performance-write", {});
  const mid = request("/performance-write-state");
  save.resolve(reply({ ok: true }));
  await write;
  const fresh = request("/performance-write-state");
  await settled();
  assert.equal(reads, 3);
  assert.deepEqual(await fresh, { version: 3 });
  before.resolve(reply({ version: 1 }));
  during.resolve(reply({ version: 2 }));
  await Promise.all([old, mid]);
});

test("sanction screens use the current workspace without an extra request", async (t) => {
  const fetch = t.mock.method(globalThis, "fetch", async () =>
    reply({ records: [] }),
  );
  const sanctions = { source: "sap", records: [{ SanctionNumber: "100352" }] };
  assert.equal(await getSanctions({ sanctions }), sanctions);
  assert.equal(fetch.mock.callCount(), 0);
  await getSanctions();
  assert.equal(fetch.mock.callCount(), 1);
});

test("an explicit refresh starts a new read even if the previous read is pending", async (t) => {
  const old = deferred();
  let calls = 0;
  t.mock.method(globalThis, "fetch", () => ++calls === 1 ? old.promise : Promise.resolve(reply({ version: 2 })));
  const first = request("/performance-explicit-refresh");
  assert.deepEqual(await request("/performance-explicit-refresh", undefined, { fresh: true }), { version: 2 });
  assert.equal(calls, 2);
  old.resolve(reply({ version: 1 }));
  await first;
});
