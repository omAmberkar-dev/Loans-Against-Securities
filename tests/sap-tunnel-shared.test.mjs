import test from "node:test";
import assert from "node:assert/strict";
import { pollTunnel, runInTab, tabClient, tunnelReply, useSharedTunnelStore } from "../server/integrations/sap/tunnel.mjs";
import { createMemoryTunnelStore } from "../server/integrations/sap/tunnel-store.mjs";

/*
 * The SAP tunnel in shared mode (TUNNEL_STORAGE_CONNECTION): the process that asks for a SAP call,
 * the one that takes the tab's poll and the one that takes its reply need not be the same process.
 * Here they are the same Node process, but nothing passes between them except the shared store.
 */
const TECH = "Basic " + Buffer.from("FS_DEV:from-env").toString("base64");
const SERVICE = { key: "lasReceipt", base: "https://sap.invalid:44300/sap/opu/odata4/x/0001", client: "100", timeoutMs: 3000, user: "FS_DEV", passwordEnv: "X", authHeader: TECH };
const user = { username: "maker" };
const inTab = (tabId, fn, username = "maker") => runInTab({ headers: { "x-las-tab": tabId } }, { username }, fn);

test("shared tunnel: a call goes through the store to the polling tab and its reply comes back", async () => {
  useSharedTunnelStore(createMemoryTunnelStore());
  try {
    const tabId = "tab-shared-0001";
    const first = pollTunnel({ tabId, user, waitMs: 3000 }); // the tab's poll registers it
    const done = inTab(tabId, () => tabClient("http://localhost:3001").sapRequest(SERVICE, "GET", "LasWebReceipt", ""));
    const got = await first;
    assert.equal(got.status, 200);
    assert.equal(got.calls.length, 1);
    assert.equal(got.calls[0].path, "/sap/opu/odata4/x/0001/LasWebReceipt?sap-client=100");
    assert.equal(got.calls[0].headers.authorization, TECH);
    const r = await tunnelReply(user, { tab: tabId, id: got.calls[0].id, status: 200, headers: {}, raw: JSON.stringify({ value: [1] }) });
    assert.equal(r.status, 204);
    const out = await done;
    assert.equal(out.status, 200);
    assert.deepEqual(out.body.value, [1]);
  } finally {
    useSharedTunnelStore(null);
  }
});

test("shared tunnel: a reply for a tab nobody polls, or for another user's tab, is 404", async () => {
  useSharedTunnelStore(createMemoryTunnelStore());
  try {
    assert.equal((await tunnelReply(user, { tab: "tab-shared-none1", id: "call-id-0001", status: 200 })).status, 404);
    await pollTunnel({ tabId: "tab-shared-0002", user, waitMs: 10 });
    assert.equal((await tunnelReply({ username: "other" }, { tab: "tab-shared-0002", id: "call-id-0002", status: 200 })).status, 404);
    assert.equal((await pollTunnel({ tabId: "tab-shared-0002", user: { username: "other" }, waitMs: 10 })).status, 409);
  } finally {
    useSharedTunnelStore(null);
  }
});

test("shared tunnel: a call for a tab that never polled fails in words", async () => {
  useSharedTunnelStore(createMemoryTunnelStore());
  try {
    const r = await inTab("tab-shared-0003", () => tabClient("http://localhost:3001").sapRequest(SERVICE, "GET", "LasWebReceipt", ""));
    assert.equal(r.status, 502);
  } finally {
    useSharedTunnelStore(null);
  }
});

test("shared tunnel: a newer poll of the tab takes over; the older one answers with nothing and keeps no call", async () => {
  useSharedTunnelStore(createMemoryTunnelStore());
  try {
    const tabId = "tab-shared-0004";
    const older = pollTunnel({ tabId, user, waitMs: 5000 });
    await new Promise((r) => setTimeout(r, 50));
    const newer = pollTunnel({ tabId, user, waitMs: 5000 });
    assert.deepEqual((await older).calls, []);
    const done = inTab(tabId, () => tabClient("http://localhost:3001").sapRequest(SERVICE, "GET", "LasWebReceipt", ""));
    const got = await newer;
    assert.equal(got.calls.length, 1);
    await tunnelReply(user, { tab: tabId, id: got.calls[0].id, status: 200, headers: {}, raw: "{}" });
    assert.equal((await done).status, 200);
  } finally {
    useSharedTunnelStore(null);
  }
});
