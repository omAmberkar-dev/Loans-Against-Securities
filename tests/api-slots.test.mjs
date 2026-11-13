import test from "node:test";
import assert from "node:assert/strict";
import { API_SLOTS, apiFetch, request, requestFile } from "../src/api/client.js";

/*
 * The screens' calls take at most API_SLOTS connections (human, 2026-11-13: View Cashflow failed
 * with "the browser tab … closed"): a browser opens six connections to a server, and in relay
 * mode the tunnel's poll and replies (apiFetch, never queued) must still find one while the
 * screens' calls wait on SAP. Seven deals' flows read at once used to take all six.
 */
const tick = () => new Promise((r) => setTimeout(r, 5));
const reply = (data) => ({ ok: true, status: 200, json: async () => data, blob: async () => data });

test("at most API_SLOTS calls are in flight; the rest wait their turn, in order, and all answer", async (t) => {
  assert.equal(API_SLOTS, 4);
  const gates = [];
  const fetch = t.mock.method(globalThis, "fetch", (url) => new Promise((done) => gates.push({ url: String(url), done })));
  // Seven different reads (one per deal), as the cashflow drawer makes them.
  const deals = ["70000065", "70000066", "70000067", "70000068", "80000000", "80000001", "80000004"];
  const reads = deals.map((deal) => request(`/sap/treasury-flows?companyCode=9990&deal=${deal}`));
  await tick();
  assert.equal(fetch.mock.callCount(), API_SLOTS, "only four go out at once");

  // The tunnel's poll is never queued: it reaches the server while all four slots are taken.
  const poll = apiFetch("/sap-tunnel/poll?tab=x");
  await tick();
  assert.equal(fetch.mock.callCount(), API_SLOTS + 1);
  assert.match(gates.at(-1).url, /sap-tunnel\/poll/);
  gates.pop().done(reply({ calls: [] }));
  await poll;

  // One answer frees a slot for the next read, in the order they were asked for.
  gates.shift().done(reply({ flows: [] }));
  await tick();
  assert.equal(fetch.mock.callCount(), API_SLOTS + 2);
  assert.match(gates.at(-1).url, /deal=80000000/);

  // Every read answers in the end.
  while (fetch.mock.callCount() < deals.length + 1 || gates.length) {
    gates.shift()?.done(reply({ flows: [] }));
    await tick();
  }
  assert.equal((await Promise.all(reads)).length, deals.length);
});

test("a failed call frees its slot too, and files share the same slots", async (t) => {
  const gates = [];
  const fetch = t.mock.method(globalThis, "fetch", () => new Promise((done) => gates.push(done)));
  const failing = request("/sap/fails");
  const files = [1, 2, 3, 4].map((n) => requestFile(`/portal/doc/${n}`));
  await tick();
  assert.equal(fetch.mock.callCount(), API_SLOTS, "the fifth waits");
  gates.shift()({ ok: false, status: 503, json: async () => ({ error: "SAP unavailable" }) });
  await assert.rejects(failing, /SAP unavailable/);
  await tick();
  assert.equal(fetch.mock.callCount(), API_SLOTS + 1, "the failure released its slot");
  while (gates.length) {
    gates.shift()(reply("file"));
    await tick();
  }
  assert.deepEqual(await Promise.all(files), ["file", "file", "file", "file"]);
});
