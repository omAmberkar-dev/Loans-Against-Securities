/*
 * The SAP tunnel (human, 2026-11-12: "this application totally dependent on the relay";
 * docs/SAP-RELAY-ARCHITECTURE.md). With SAP_TRANSPORT=relay this server never reaches SAP itself:
 * every SAP call an API request makes is handed to the browser tab that made the request, which
 * sends it through the SAP local relay on that laptop and hands SAP's answer back. LAS's rules,
 * checks and multi-step postings stay here, unchanged; only the road to SAP moves. The SAP login is
 * the technical user's from .env (human, 2026-11-12: "we will have SAP signing details as we are
 * having in the .env"): it travels with each call, as the relay adds none, and is never stored.
 *
 *   channel   GET /api/sap-tunnel?tab=<id>  (Server-Sent Events): the tab's open line; one per tab,
 *             owned by the LAS user who opened it. Each SAP call goes down it as an "sap" event:
 *             { id, method, path (the SAP path and query, never the host), headers (with the
 *             technical user's authorization, no cookie), body, timeoutMs }
 *   poll      GET /api/sap-tunnel/poll?tab=<id>  (long-poll, returns { calls: [...] }): the same
 *             calls, in batches, for where responses are buffered (Azure Functions custom handler
 *             never delivers Server-Sent Events). The browser polls it; the channel stays for others.
 *   reply     POST /api/sap-tunnel/reply { tab, id, status, headers, raw | error, refusal, sapUser,
 *             missingToken }: only the tab's own LAS user may answer for it
 *   request   an API request names its tab in the x-las-tab header; runInTab() makes every SAP call
 *             it causes (awaited or not) go to that tab's channel
 *   clients   one shared-core client per tab (sap-core.mjs): its own CSRF token, as the relay keeps a
 *             SAP session per login and tab
 *   401       SAP refusing the technical user stops EVERY SAP call, from every tab, until the server
 *             restarts: many tabs retrying a wrong .env password would lock the user
 *
 * One process holds the channels (in memory): a restart drops them and the tabs reconnect. A tab
 * that is not connected, or leaves mid-call, fails the call in words; nothing is retried.
 */
import { AsyncLocalStorage } from "node:async_hooks";
import { randomUUID } from "node:crypto";
import { createSapClient, sapLoginMessage } from "./sap-core.mjs";
import { relayUnreachable } from "../../../src/sap/relayTransport.js";
import { createBlobTunnelStore } from "./tunnel-store.mjs";

export const TAB_HEADER = "x-las-tab";
export const tabIdOk = (id) => typeof id === "string" && /^[A-Za-z0-9-]{8,64}$/.test(id);
export const TAB_GONE = "TAB_GONE";
export const NO_TAB = "NO_TAB";
const CONNECT_WAIT_MS = 8000;
const HEARTBEAT_MS = 20000;

const store = new AsyncLocalStorage();
const tabs = new Map();
const waiting = new Map(); // tabId → [resolve] for calls made before the tab's line is open

/* The tab an API request came from (its x-las-tab header), for the SAP calls it causes. */
export function runInTab(req, user, fn) {
  const tabId = req.headers?.[TAB_HEADER];
  if (!tabIdOk(tabId) || !user?.username) return fn();
  return store.run({ tabId, username: user.username }, fn);
}
export const currentTab = () => store.getStore() || null;

/* Why a call through a tab failed, in words (never the SAP host). */
export function tunnelReason(error, relayUrl) {
  if (error?.code === NO_TAB)
    return "This browser tab is not connected to SAP. Refresh the page, with the SAP local relay running on this laptop and you signed in to SAP.";
  if (error?.code === TAB_GONE) return "The browser tab that was talking to SAP closed or lost its connection before SAP answered. Check the result in SAP, then try again.";
  // What the browser itself said, when it gave a reason (it never names the SAP host).
  const said = error?.code === "RELAY_UNREACHABLE" && error?.message && !/^relay error$/.test(error.message) ? ` (The browser said: ${String(error.message).slice(0, 160)}. If the relay window is open, a browser extension or policy may be blocking localhost.)` : "";
  return relayUnreachable(error, relayUrl) + said;
}

function tabFor(tabId, username) {
  const tab = tabs.get(tabId);
  if (tab && tab.username === username) return Promise.resolve(tab);
  return new Promise((resolve, reject) => {
    const list = waiting.get(tabId) || [];
    const timer = setTimeout(() => {
      waiting.set(tabId, (waiting.get(tabId) || []).filter((w) => w !== entry));
      reject(Object.assign(new Error("no tab"), { code: NO_TAB }));
    }, CONNECT_WAIT_MS);
    const entry = (t) => {
      clearTimeout(timer);
      if (t.username === username) resolve(t);
      else reject(Object.assign(new Error("tab of another user"), { code: NO_TAB }));
    };
    list.push(entry);
    waiting.set(tabId, list);
  });
}

/* The transport of one tab's client: the call goes down the tab's line, the answer comes back. */
function tunnelTransport(ctx) {
  return {
    cookies: false,
    missingTokenMessage: () => tabs.get(ctx.tabId)?.missingToken || tabInfo.get(ctx.tabId)?.missingToken || "",
    async send(url, { method, headers, body, timeoutMs = 30000 }) {
      const shared = sharedStore();
      if (shared) return sharedSend(shared, ctx, url, { method, headers, body, timeoutMs });
      const tab = await tabFor(ctx.tabId, ctx.username);
      const u = new URL(url);
      const { cookie, ...rest } = headers || {};
      const id = randomUUID();
      return new Promise((resolve, reject) => {
        const timer = setTimeout(() => {
          tab.pending.delete(id);
          // Never hand a polled tab a call its caller has already given up on (a late SAP posting).
          if (tab.queue) tab.queue = tab.queue.filter((c) => c.id !== id);
          reject(Object.assign(new Error(`no answer after ${timeoutMs}ms`), { code: "RELAY_TIMEOUT" }));
        }, timeoutMs + 5000);
        tab.pending.set(id, {
          resolve: (r) => (clearTimeout(timer), resolve(r)),
          reject: (e) => (clearTimeout(timer), reject(e)),
        });
        tab.write("sap", { id, method, path: u.pathname + u.search, headers: rest, body, timeoutMs });
      });
    },
  };
}

/* SAP refused the technical user: every call stops here until the server restarts. */
let refusedLogin = "";
/* Once SAP has answered a call made with the technical user (any status but 401), the login is
   known to be good: a later 401 is that one service refusing the user (its authorization or
   publication: 2026-11-13, ZFS_SD_LASDRAWDOWN 401 while every other service answered), not a
   wrong password. It fails that call only, said so, instead of stopping every SAP call. */
let loginWorked = false;
const serviceRefusedMessage = (service) =>
  `SAP refused the ${service?.key || "SAP"} service for user ${service?.user || "the technical user"} (HTTP 401), although the same login works for LAS's other SAP services. The password is not the problem: the user lacks authorization for this service, or the service is not published for it. Check SU53 for that user and /IWFND/ERROR_LOG in SAP.`;
export const tunnelLoginRefused = () => refusedLogin;
export const clearTunnelRefusal = () => ((refusedLogin = ""), (loginWorked = false));

/* The shared-core client for the tab of the current API request, or null outside one. */
export function tabClient(relayUrl) {
  const ctx = currentTab();
  if (!ctx) return null;
  const key = `${ctx.username}\u0000${ctx.tabId}`;
  let entry = clients.get(key);
  if (!entry) {
    entry = createSapClient(tunnelTransport(ctx), {
      loginMessage: (service) => (loginWorked ? serviceRefusedMessage(service) : sapLoginMessage(service)),
      blocked: () => refusedLogin,
      onStatus: (service, status) => {
        if (status && status !== 401) loginWorked = true;
        if (status === 401 && !refusedLogin && !loginWorked) {
          refusedLogin = `${sapLoginMessage(service)} Every SAP call is stopped until then.`;
          console.error(`SAP_LOGIN_REFUSED ${refusedLogin}`);
        }
      },
      unreachable: (error) => tunnelReason(error, relayUrl),
      log: (...a) => console.error(...a),
    });
    clients.set(key, entry);
  }
  return entry;
}
const clients = new Map();

/* GET /api/sap-tunnel?tab=<id>: the tab's line (Server-Sent Events). */
export function openTunnel({ req, res, url, user }) {
  const tabId = url.searchParams.get("tab");
  if (!tabIdOk(tabId)) return res.writeHead(400).end();
  const old = tabs.get(tabId);
  if (old && old.username !== user.username) return res.writeHead(409).end();
  if (old) old.close("replaced by a new connection");
  res.writeHead(200, { "content-type": "text/event-stream", "cache-control": "no-store", connection: "keep-alive", "x-accel-buffering": "no" });
  res.write(": open\n\n");
  const tab = {
    tabId,
    username: user.username,
    sapUser: "",
    refusal: "",
    missingToken: "",
    pending: new Map(),
    write: (event, data) => res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`),
    close(reason) {
      clearInterval(beat);
      if (tabs.get(tabId) === tab) tabs.delete(tabId);
      for (const p of tab.pending.values()) p.reject(Object.assign(new Error(reason), { code: TAB_GONE }));
      tab.pending.clear();
      try {
        res.end();
      } catch {}
    },
  };
  const beat = setInterval(() => res.write(": beat\n\n"), HEARTBEAT_MS);
  beat.unref?.();
  tabs.set(tabId, tab);
  req.on("close", () => tab.close("the tab disconnected"));
  for (const w of waiting.get(tabId) || []) w(tab);
  waiting.delete(tabId);
}

/* GET /api/sap-tunnel/poll?tab=<id>: the tab's calls, long-polled. A polled tab has no open line:
   it is stale after POLL_STALE_MS without a poll (the sweep below closes it). */
export const POLL_STALE_MS = 60000;
const POLL_SWEEP_MS = 15000;

function openPolledTab(tabId, username) {
  const tab = {
    tabId,
    username,
    sapUser: "",
    refusal: "",
    missingToken: "",
    pending: new Map(),
    queue: [],
    waiter: null,
    lastSeen: Date.now(),
    polled: true,
    write(event, data) {
      if (event !== "sap") return;
      tab.queue.push(data);
      if (tab.waiter) tab.waiter(tab.queue.splice(0));
    },
    close(reason) {
      if (tabs.get(tabId) === tab) tabs.delete(tabId);
      for (const p of tab.pending.values()) p.reject(Object.assign(new Error(reason), { code: TAB_GONE }));
      tab.pending.clear();
      tab.queue.length = 0;
      if (tab.waiter) tab.waiter([]);
    },
  };
  tabs.set(tabId, tab);
  for (const w of waiting.get(tabId) || []) w(tab);
  waiting.delete(tabId);
  return tab;
}

export function pollTunnel({ tabId, user, waitMs = 20000 }) {
  if (!tabIdOk(tabId)) return Promise.resolve({ status: 400 });
  const shared = sharedStore();
  if (shared) return sharedPoll(shared, { tabId, user, waitMs });
  let tab = tabs.get(tabId);
  if (tab && tab.username !== user.username) return Promise.resolve({ status: 409 });
  if (!tab || !tab.polled) {
    tab?.close("replaced by a new connection");
    tab = openPolledTab(tabId, user.username);
  }
  tab.lastSeen = Date.now();
  tab.waiter?.([]); // a previous poll of this tab still waiting: it answers now, with nothing
  if (tab.queue.length) return Promise.resolve({ status: 200, calls: tab.queue.splice(0) });
  return new Promise((resolve) => {
    const done = (calls) => {
      clearTimeout(timer);
      if (tab.waiter === done) tab.waiter = null;
      resolve({ status: 200, calls });
    };
    const timer = setTimeout(() => done([]), waitMs);
    tab.waiter = done;
  });
}

const sweep = setInterval(() => {
  for (const t of [...tabs.values()]) if (t.polled && !t.waiter && Date.now() - t.lastSeen > POLL_STALE_MS) t.close("the tab disconnected");
}, POLL_SWEEP_MS);
sweep.unref?.();

/* POST /api/sap-tunnel/reply: a tab's answer to one call. */
export const REPLY_LIMIT = 30 * 1024 * 1024;
const PASSED_HEADERS = ["content-type", "x-csrf-token", "etag", "location", "sap-messages", "sap-message"];
export function tunnelReply(user, b) {
  const shared = sharedStore();
  if (shared) return sharedReply(shared, user, b);
  const tab = tabs.get(b?.tab);
  if (!tab || tab.username !== user.username) return { status: 404 };
  if (typeof b.sapUser === "string") tab.sapUser = b.sapUser.slice(0, 40);
  tab.refusal = typeof b.refusal === "string" ? b.refusal.slice(0, 500) : "";
  if (typeof b.missingToken === "string") tab.missingToken = b.missingToken.slice(0, 500);
  const pending = tab.pending.get(b.id);
  if (!pending) return { status: 410 };
  tab.pending.delete(b.id);
  if (b.error) {
    pending.reject(Object.assign(new Error(String(b.error.message || "relay error").slice(0, 300)), { code: String(b.error.code || "RELAY_UNREACHABLE") }));
    return { status: 204 };
  }
  const headers = {};
  for (const h of PASSED_HEADERS) if (typeof b.headers?.[h] === "string") headers[h] = b.headers[h];
  pending.resolve({ status: Number(b.status) || 0, headers, raw: typeof b.raw === "string" ? b.raw : "" });
  return { status: 204 };
}

/* ---- Shared mode (TUNNEL_STORAGE_CONNECTION) -------------------------------------------------------
   For a host that runs this server as several processes (Azure Functions Flex Consumption): a tab's
   poll and its reply can reach different processes, so the tab record, the calls waiting for the tab
   and the tab's answers live in shared storage (tunnel-store.mjs) instead of one process's memory.
     tabs/<tab>            { username, lastSeen, pollId, sapUser, refusal, missingToken }
     calls/<tab>/<id>      a call for the tab to carry (claimed by whichever poll deletes it first)
     replies/<id>          the tab's answer, read and deleted by the process that asked
   Without it, nothing above changes (one process, in memory). */
const SHARED_POLL_MS = 400;
const TAB_CHECK_MS = 3000;
const SHARED_SWEEP_MS = 5 * 60 * 1000;
const tabInfo = new Map(); // tabId → last tab record this process read (missingToken for sync reads)
let sharedOverride = null;
let blobStore = null;
let blobStoreFor = "";
let sweepTimer = null;
/* Tests: use this store as the shared one (null: back to the environment's). */
export function useSharedTunnelStore(store) {
  sharedOverride = store;
  if (store) startSharedSweep(store);
}
function sharedStore() {
  if (sharedOverride) return sharedOverride;
  const connection = process.env.TUNNEL_STORAGE_CONNECTION;
  if (!connection) return null;
  if (!blobStore || blobStoreFor !== connection) {
    blobStore = createBlobTunnelStore(connection, process.env.TUNNEL_STORAGE_CONTAINER || undefined);
    blobStoreFor = connection;
    startSharedSweep(blobStore);
  }
  return blobStore;
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const tabKey = (tabId) => `tabs/${tabId}`;
const fresh = (rec) => !!rec && Date.now() - (rec.lastSeen || 0) <= POLL_STALE_MS;

/* Leftovers (a call nobody answered, a tab that never came back) are removed after a while. */
function startSharedSweep(store) {
  if (sweepTimer) clearInterval(sweepTimer);
  sweepTimer = setInterval(async () => {
    try {
      const limits = { "calls/": 10 * 60 * 1000, "replies/": 10 * 60 * 1000, "tabs/": 24 * 60 * 60 * 1000 };
      for (const [prefix, age] of Object.entries(limits))
        for (const b of await store.list(prefix)) if (Date.now() - b.lastModified > age) await store.del(b.name);
    } catch (e) {
      console.error("SAP tunnel cleanup failed:", e?.message || e);
    }
  }, SHARED_SWEEP_MS);
  sweepTimer.unref?.();
}

/* The tab's record once its own user's poll is recent; waits for it as a call made before the tab's first poll does. */
async function sharedTab(store, tabId, username) {
  const until = Date.now() + CONNECT_WAIT_MS;
  for (;;) {
    const rec = await store.get(tabKey(tabId));
    if (rec && rec.username === username && fresh(rec)) {
      tabInfo.set(tabId, rec);
      return rec;
    }
    if (Date.now() >= until) throw Object.assign(new Error("no tab"), { code: NO_TAB });
    await sleep(SHARED_POLL_MS);
  }
}

async function sharedSend(store, ctx, url, { method, headers, body, timeoutMs }) {
  await sharedTab(store, ctx.tabId, ctx.username);
  const u = new URL(url);
  const { cookie, ...rest } = headers || {};
  const id = randomUUID();
  const callName = `calls/${ctx.tabId}/${id}`;
  await store.put(callName, { id, method, path: u.pathname + u.search, headers: rest, body, timeoutMs });
  const deadline = Date.now() + timeoutMs + 5000;
  let nextTabCheck = Date.now() + TAB_CHECK_MS;
  for (;;) {
    const reply = await store.get(`replies/${id}`);
    if (reply) {
      await store.del(`replies/${id}`).catch(() => {});
      if (reply.error) throw Object.assign(new Error(String(reply.error.message || "relay error").slice(0, 300)), { code: String(reply.error.code || "RELAY_UNREACHABLE") });
      return { status: Number(reply.status) || 0, headers: reply.headers || {}, raw: typeof reply.raw === "string" ? reply.raw : "" };
    }
    if (Date.now() >= deadline) {
      // Never hand a polled tab a call its caller has already given up on (a late SAP posting).
      await store.del(callName).catch(() => {});
      throw Object.assign(new Error(`no answer after ${timeoutMs}ms`), { code: "RELAY_TIMEOUT" });
    }
    if (Date.now() >= nextTabCheck) {
      nextTabCheck = Date.now() + TAB_CHECK_MS;
      const rec = await store.get(tabKey(ctx.tabId));
      if (!rec || rec.username !== ctx.username || !fresh(rec)) {
        await store.del(callName).catch(() => {});
        throw Object.assign(new Error("the tab disconnected"), { code: TAB_GONE });
      }
      tabInfo.set(ctx.tabId, rec);
    }
    await sleep(SHARED_POLL_MS);
  }
}

async function sharedPoll(store, { tabId, user, waitMs }) {
  const rec = await store.get(tabKey(tabId));
  if (rec && rec.username !== user.username && fresh(rec)) return { status: 409 };
  const mine = rec && rec.username === user.username ? rec : {};
  const pollId = randomUUID();
  await store.put(tabKey(tabId), { ...mine, username: user.username, lastSeen: Date.now(), pollId, sapUser: mine.sapUser || "", refusal: mine.refusal || "", missingToken: mine.missingToken || "" });
  const until = Date.now() + waitMs;
  for (;;) {
    const calls = [];
    const names = (await store.list(`calls/${tabId}/`)).sort((a, b) => a.lastModified - b.lastModified);
    for (const { name } of names) {
      const call = await store.get(name);
      if (call && (await store.del(name))) calls.push(call); // whichever poll deletes it owns it
    }
    if (calls.length) return { status: 200, calls };
    if (Date.now() >= until) return { status: 200, calls: [] };
    await sleep(SHARED_POLL_MS);
    // A newer poll of this tab (after a sign-out and sign-in) took over: this one answers with nothing.
    const now = await store.get(tabKey(tabId));
    if (!now || now.pollId !== pollId) return { status: 200, calls: [] };
  }
}

async function sharedReply(store, user, b) {
  if (!tabIdOk(b?.tab) || typeof b.id !== "string" || !/^[A-Za-z0-9-]{8,64}$/.test(b.id)) return { status: 404 };
  const rec = await store.get(tabKey(b.tab));
  if (!rec || rec.username !== user.username) return { status: 404 };
  const next = { ...rec };
  if (typeof b.sapUser === "string") next.sapUser = b.sapUser.slice(0, 40);
  next.refusal = typeof b.refusal === "string" ? b.refusal.slice(0, 500) : "";
  if (typeof b.missingToken === "string") next.missingToken = b.missingToken.slice(0, 500);
  // Merge into the newest record: a poll may have renewed it since it was read above.
  const latest = (await store.get(tabKey(b.tab))) || rec;
  await store.put(tabKey(b.tab), { ...latest, sapUser: next.sapUser, refusal: next.refusal, missingToken: next.missingToken });
  if (b.error) {
    await store.put(`replies/${b.id}`, { error: { message: String(b.error.message || "relay error").slice(0, 300), code: String(b.error.code || "RELAY_UNREACHABLE") } });
    return { status: 204 };
  }
  const headers = {};
  for (const h of PASSED_HEADERS) if (typeof b.headers?.[h] === "string") headers[h] = b.headers[h];
  await store.put(`replies/${b.id}`, { status: Number(b.status) || 0, headers, raw: typeof b.raw === "string" ? b.raw : "" });
  return { status: 204 };
}

/* For the status screen and the tests: the tabs connected, per LAS user. */
export const connectedTabs = () => [...tabs.values()].map((t) => ({ tabId: t.tabId, username: t.username, sapUser: t.sapUser, pending: t.pending.size }));
export function closeAllTunnels() {
  for (const t of [...tabs.values()]) t.close("server stopping");
  clients.clear();
}
