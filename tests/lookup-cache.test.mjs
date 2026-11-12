import test from "node:test";
import assert from "node:assert/strict";
import { cachedLookup, invalidateLookups } from "../server/services/lookup-cache.mjs";

/* The pick lists' shared copy (human, 2026-11-12: "fetching faster"; services/lookup-cache.mjs). */
test("a list is read once and reused within its ttl; a save clears it; concurrent requests share one read", async () => {
  invalidateLookups();
  let reads = 0,
    t = 0;
  const now = () => t;
  const load = async () => (++reads, ["9990"]);
  assert.deepEqual(await cachedLookup("companyCodes", load, { now, ttlMs: 1000 }), ["9990"]);
  t = 999;
  await cachedLookup("companyCodes", load, { now, ttlMs: 1000 });
  assert.equal(reads, 1, "reused within the ttl");
  t = 1000;
  await cachedLookup("companyCodes", load, { now, ttlMs: 1000 });
  assert.equal(reads, 2, "read again after it");
  invalidateLookups();
  await cachedLookup("companyCodes", load, { now, ttlMs: 1000 });
  assert.equal(reads, 3, "a save clears it");
  // Ten screens opening at once: one SAP read.
  invalidateLookups();
  let release;
  const slow = () => new Promise((r) => ((release = r), reads++));
  const all = Promise.all(Array.from({ length: 10 }, () => cachedLookup("businessPartners", () => slow().then(() => ["BP"]), { now, ttlMs: 1000 })));
  await new Promise((r) => setTimeout(r, 0)); // the read starts on the next tick
  release();
  assert.equal((await all).length, 10);
  assert.equal(reads, 4, "one read for all ten");
});

test("a failed read is never kept: the next request reads SAP again", async () => {
  invalidateLookups();
  let calls = 0;
  await assert.rejects(cachedLookup("collateralMaster", async () => (calls++, Promise.reject(new Error("VPN down")))), /VPN down/);
  assert.deepEqual(await cachedLookup("collateralMaster", async () => (calls++, ["ok"])), ["ok"]);
  assert.equal(calls, 2);
});
