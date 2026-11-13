import test from "node:test";
import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { clearTunnelRefusal, closeAllTunnels, openTunnel, pollTunnel, runInTab, tabClient, tunnelLoginRefused, tunnelReply } from "../server/integrations/sap/tunnel.mjs";
import { odataErrorMessage } from "../server/integrations/sap/sap-core.mjs";

/*
 * The SAP tunnel's server side (tunnel.mjs) in one process: a tab's line is a recording response,
 * the tab's answers are tunnelReply calls. The SAP login is the technical user's from .env (human,
 * 2026-11-12), travelling with each call. Saves: the CSRF token travels both ways; a relay that
 * hides it refuses the save in words; a tab that leaves fails the call in words; SAP refusing the
 * login stops every call from every tab.
 */
const TECH = "Basic " + Buffer.from("FS_DEV:from-env").toString("base64");
const SERVICE = { key: "lasReceipt", base: "https://sap.invalid:44300/sap/opu/odata4/x/0001", client: "100", timeoutMs: 2000, user: "FS_DEV", passwordEnv: "SAP_DS4_100_NIIF_PASSWORD", authHeader: TECH };
function tab(tabId, username = "maker") {
  const req = new EventEmitter();
  const events = [];
  const res = {
    writeHead() {
      return this;
    },
    write(chunk) {
      const data = /^data: (.+)$/m.exec(chunk)?.[1];
      if (data) events.push(JSON.parse(data));
    },
    end() {},
  };
  openTunnel({ req, res, url: new URL(`http://x/api/sap-tunnel?tab=${tabId}`), user: { username } });
  return { req, events, user: { username }, close: () => req.emit("close") };
}
const nextCall = async (t, n) => {
  for (let i = 0; i < 100 && t.events.length < n; i++) await new Promise((r) => setTimeout(r, 5));
  return t.events[n - 1];
};
const inTab = (tabId, fn, username = "maker") => runInTab({ headers: { "x-las-tab": tabId } }, { username }, fn);

test("tunnel: a save fetches the token through the tab, sends it back with the POST, with the .env login, and takes SAP's answer", async () => {
  const t = tab("tab-unit-0001");
  const done = inTab("tab-unit-0001", () => tabClient("http://localhost:3001").sapRequest(SERVICE, "POST", "LasWebReceipt", "", { Amount: 5 }));
  const fetchCall = await nextCall(t, 1);
  assert.equal(fetchCall.headers["x-csrf-token"], "Fetch");
  assert.equal(fetchCall.path, "/sap/opu/odata4/x/0001/?sap-client=100", "the SAP path only, never the host");
  assert.equal(fetchCall.headers.authorization, TECH, "the technical user's login, from .env");
  assert.ok(!("cookie" in fetchCall.headers));
  tunnelReply(t.user, { tab: "tab-unit-0001", id: fetchCall.id, status: 200, headers: { "x-csrf-token": "T-9" }, raw: "{}" });
  const post = await nextCall(t, 2);
  assert.equal(post.method, "POST");
  assert.equal(post.headers["x-csrf-token"], "T-9");
  assert.deepEqual(JSON.parse(post.body), { Amount: 5 });
  tunnelReply(t.user, { tab: "tab-unit-0001", id: post.id, status: 201, headers: {}, raw: JSON.stringify({ SrNo: "1" }) });
  const r = await done;
  assert.equal(r.status, 201);
  assert.equal(r.body.SrNo, "1");
  t.close();
});

test("tunnel: a relay that hides x-csrf-token refuses the save with the reason; nothing but the token fetch is sent", async () => {
  const t = tab("tab-unit-0002");
  const done = inTab("tab-unit-0002", () => tabClient("http://localhost:3001").sapRequest(SERVICE, "PATCH", "X('1')", "", {}));
  const fetchCall = await nextCall(t, 1);
  tunnelReply(t.user, { tab: "tab-unit-0002", id: fetchCall.id, status: 200, headers: {}, raw: "{}", missingToken: "relay hides the token" });
  const r = await done;
  assert.equal(r.status, 503);
  assert.equal(odataErrorMessage(r.body), "relay hides the token");
  assert.equal(t.events.length, 1);
  t.close();
});

test("tunnel: a tab that leaves mid-call fails it in words", async () => {
  const t = tab("tab-unit-0003");
  const pending = inTab("tab-unit-0003", () => tabClient("http://localhost:3001").sapRequest(SERVICE, "GET", "LasWebReceipt", ""));
  await nextCall(t, 1);
  t.close();
  const r = await pending;
  assert.equal(r.status, 502);
  assert.match(odataErrorMessage(r.body), /browser tab that was talking to SAP closed/);
});

test("tunnel: SAP refusing the .env login stops every SAP call from every tab, without reaching SAP, until restart", async () => {
  clearTunnelRefusal();
  const a = tab("tab-unit-0004");
  const read = inTab("tab-unit-0004", () => tabClient("http://localhost:3001").sapRequest(SERVICE, "GET", "LasWebReceipt", ""));
  const call = await nextCall(a, 1);
  tunnelReply(a.user, { tab: "tab-unit-0004", id: call.id, status: 401, raw: "<html>Anmeldung fehlgeschlagen</html>" });
  const r = await read;
  assert.equal(r.status, 401);
  assert.match(odataErrorMessage(r.body), /SAP rejected the password for SAP user FS_DEV.*SAP_DS4_100_NIIF_PASSWORD/);
  assert.match(tunnelLoginRefused(), /Every SAP call is stopped/);
  // Another user's tab: refused at once, nothing sent down its line.
  const b = tab("tab-unit-0005", "checker");
  const stopped = await inTab("tab-unit-0005", () => tabClient("http://localhost:3001").sapRequest(SERVICE, "GET", "LasWebReceipt", ""), "checker");
  assert.equal(stopped.status, 401);
  assert.equal(b.events.length, 0, "no call went to SAP");
  a.close();
  b.close();
  clearTunnelRefusal();
});

/* The long-poll alternative (buffered hosts): the same calls, taken by a poll instead of a line. */
test("poll: a call made while a poll waits is delivered in that poll, and the tab's answer resolves it", async () => {
  const user = { username: "maker" };
  const polling = pollTunnel({ tabId: "tab-poll-0001", user, waitMs: 2000 });
  const done = inTab("tab-poll-0001", () => tabClient("http://localhost:3001").sapRequest(SERVICE, "GET", "LasWebReceipt", ""));
  const r = await polling;
  assert.equal(r.status, 200);
  assert.equal(r.calls.length, 1);
  assert.equal(r.calls[0].method, "GET");
  assert.match(r.calls[0].path, /LasWebReceipt/);
  assert.equal(r.calls[0].headers.authorization, TECH, "the technical user's login, from .env");
  tunnelReply(user, { tab: "tab-poll-0001", id: r.calls[0].id, status: 200, headers: {}, raw: '{"value":[]}' });
  const answered = await done;
  assert.equal(answered.status, 200);
  closeAllTunnels();
});

test("poll: a call queued before the poll is returned at once, without waiting", async () => {
  const user = { username: "maker" };
  // A poll that finds nothing creates the tab (no call waiting on it yet).
  assert.deepEqual(await pollTunnel({ tabId: "tab-poll-0002", user, waitMs: 10 }), { status: 200, calls: [] });
  const done = inTab("tab-poll-0002", () => tabClient("http://localhost:3001").sapRequest(SERVICE, "GET", "LasWebReceipt", ""));
  await new Promise((r) => setTimeout(r, 30)); // let the call reach the tab's queue
  const started = Date.now();
  const r = await pollTunnel({ tabId: "tab-poll-0002", user, waitMs: 2000 });
  assert.equal(r.status, 200);
  assert.equal(r.calls.length, 1, "the queued call came back in this poll");
  assert.ok(Date.now() - started < 1000, "not held for the wait");
  tunnelReply(user, { tab: "tab-poll-0002", id: r.calls[0].id, status: 200, headers: {}, raw: '{"value":[]}' });
  await done;
  closeAllTunnels();
});

test("poll: another user's poll on an owned tab is refused 409; a malformed tab id 400", async () => {
  await pollTunnel({ tabId: "tab-poll-0003", user: { username: "maker" }, waitMs: 10 });
  assert.equal((await pollTunnel({ tabId: "tab-poll-0003", user: { username: "checker" }, waitMs: 10 })).status, 409);
  assert.equal((await pollTunnel({ tabId: "bad id", user: { username: "maker" }, waitMs: 10 })).status, 400);
  closeAllTunnels();
});

test("poll: with nothing to send, a poll ends after its wait with no calls", async () => {
  const r = await pollTunnel({ tabId: "tab-poll-0004", user: { username: "maker" }, waitMs: 20 });
  assert.deepEqual(r, { status: 200, calls: [] });
  closeAllTunnels();
});

/* A 401 after the same login has worked is one service refusing the user, not a wrong password
   (2026-11-13: ZFS_SD_LASDRAWDOWN answered 401 while the others answered): it fails that call
   only, and the other services keep working. */
test("tunnel: a 401 from one service, after the login has worked, fails that call only", async () => {
  clearTunnelRefusal();
  const t = tab("tab-unit-0009");
  const client = () => tabClient("http://localhost:3001");
  // The login works: SAP answers a read.
  const ok = inTab("tab-unit-0009", () => client().sapRequest(SERVICE, "GET", "LasWebReceipt", ""));
  tunnelReply(t.user, { tab: "tab-unit-0009", id: (await nextCall(t, 1)).id, status: 200, headers: {}, raw: "{}" });
  assert.equal((await ok).status, 200);
  // Then one service refuses the user: that call fails in words, nothing else stops.
  const refused = inTab("tab-unit-0009", () => client().sapRequest(SERVICE, "GET", "LasDrawdown", ""));
  tunnelReply(t.user, { tab: "tab-unit-0009", id: (await nextCall(t, 2)).id, status: 401, raw: "" });
  const r = await refused;
  assert.equal(r.status, 401);
  assert.match(odataErrorMessage(r.body), /although the same login works for LAS's other SAP services/);
  assert.equal(tunnelLoginRefused(), "", "not stopped");
  const again = inTab("tab-unit-0009", () => client().sapRequest(SERVICE, "GET", "LasWebReceipt", ""));
  tunnelReply(t.user, { tab: "tab-unit-0009", id: (await nextCall(t, 3)).id, status: 200, headers: {}, raw: "{}" });
  assert.equal((await again).status, 200);
  t.close();
  clearTunnelRefusal();
});
