import test from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { createServer } from "node:http";
import http from "node:http";
import net from "node:net";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

/*
 * SAP through the browser and the SAP local relay, end to end (human, 2026-11-12: "this application
 * totally dependent on the relay"; server/integrations/sap/tunnel.mjs). The real LAS server runs with
 * SAP_TRANSPORT=relay and every SAP service at sap.invalid, an address that cannot be reached: an API
 * call that reads SAP succeeds only if its SAP calls went through the browser tab. The "browser" here
 * is this test: it holds the tab's line, carries each call to a fake relay as given (with the SAP
 * login from the server's .env, human 2026-11-12), and answers. No SAP system is called.
 */
const freePort = () => new Promise((r) => { const s = net.createServer().listen(0, "127.0.0.1", () => { const p = s.address().port; s.close(() => r(p)); }); });
/* The technical user of config/sap-services.json with the password the test server gets in .env. */
const SAP_USER = "Basic " + Buffer.from("FS_DEV:FourthSignal@0508").toString("base64");

async function setup(t) {
  // The relay: answers SAP's master data read; records what reached it.
  const seen = [];
  const relay = createServer((req, res) => {
    let body = "";
    req.on("data", (c) => (body += c));
    req.on("end", () => {
      seen.push({ method: req.method, url: req.url, authorization: req.headers.authorization, csrf: req.headers["x-csrf-token"] });
      res.writeHead(200, { "content-type": "application/json", "x-csrf-token": "T-1" });
      if (/\/FlowType\?/.test(req.url)) return res.end(JSON.stringify({ value: [{ FlowType: "1901", FlowTypeName: "Loan: Processing Fees", ContractType: "5" }] }));
      res.end(JSON.stringify({ value: [] }));
    });
  });
  await new Promise((r) => relay.listen(0, "127.0.0.1", r));
  const relayUrl = `http://127.0.0.1:${relay.address().port}`;

  // The registry as deployed, every service moved to an address no one can reach.
  const dir = mkdtempSync(path.join(tmpdir(), "las-tunnel-"));
  const cfg = JSON.parse(readFileSync(new URL("../config/sap-services.json", import.meta.url), "utf8"));
  for (const s of Object.values(cfg.services)) s.base = "https://sap.invalid:44300" + new URL(s.base).pathname;
  const services = path.join(dir, "sap-services.json");
  writeFileSync(services, JSON.stringify(cfg));

  const port = await freePort();
  const log = [];
  const server = spawn(process.execPath, ["server/index.mjs"], {
    cwd: new URL("..", import.meta.url),
    env: {
      ...process.env,
      PORT: String(port),
      LAS_DATA_DIR: path.join(dir, "data"),
      SAP_TRANSPORT: "relay",
      SAP_RELAY_URL: relayUrl,
      SAP_JOB_RELAY_URL: "",
      SAP_DS4_100_NIIF_PASSWORD: "FourthSignal@0508",
      SAP_SERVICES_CONFIG: services,
      SAP_TRACE: "",
      DRAWDOWN_AUTO_SETTLE: "off",
      COLLATERAL_MONITOR: "off",
      LIMIT_MONITOR: "off",
    },
    stdio: ["ignore", "pipe", "pipe"],
  });
  server.stdout.on("data", (d) => log.push(String(d)));
  server.stderr.on("data", (d) => log.push(String(d)));
  t.after(async () => {
    server.kill();
    await new Promise((r) => relay.close(r));
  });
  for (let i = 0; i < 100 && !log.join("").includes("running at"); i++) await new Promise((r) => setTimeout(r, 100));
  if (!log.join("").includes("running at")) throw new Error("server did not start: " + log.join(""));
  const base = `http://127.0.0.1:${port}`;
  const login = async (role) => {
    const r = await fetch(base + "/api/login", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ username: role, password: "LasDemo!2026" }) });
    assert.equal(r.status, 200, role + " signs in");
    return r.headers.get("set-cookie").split(";")[0];
  };
  return { base, relayUrl, seen, log, login };
}

/* The browser tab: opens its line, and carries every SAP call to the relay as the server gives it. */
function openTab(base, cookie, tabId, relayUrl, { replyCookie = cookie } = {}) {
  const carried = [];
  let req;
  const ready = new Promise((resolve, reject) => {
    req = http.get(`${base}/api/sap-tunnel?tab=${tabId}`, { headers: { Cookie: cookie } }, (res) => {
      if (res.statusCode !== 200) return reject(new Error("tunnel refused " + res.statusCode));
      resolve();
      let buf = "";
      res.setEncoding("utf8");
      res.on("data", async (chunk) => {
        buf += chunk;
        let at;
        while ((at = buf.indexOf("\n\n")) >= 0) {
          const block = buf.slice(0, at);
          buf = buf.slice(at + 2);
          const event = /^event: (.+)$/m.exec(block)?.[1];
          const data = /^data: (.+)$/m.exec(block)?.[1];
          if (event !== "sap" || !data) continue;
          const call = JSON.parse(data);
          carried.push(call);
          // A call still in flight when its test ends (the server already stopped) is dropped quietly.
          const r = await fetch(relayUrl + call.path, { method: call.method, headers: call.headers, body: call.body }).catch(() => null);
          if (!r) continue;
          const raw = await r.text();
          await fetch(`${base}/api/sap-tunnel/reply`, {
            method: "POST",
            headers: { "Content-Type": "application/json", Cookie: replyCookie, "x-las-tab": tabId },
            body: JSON.stringify({ tab: tabId, id: call.id, status: r.status, headers: { "content-type": r.headers.get("content-type"), "x-csrf-token": r.headers.get("x-csrf-token") }, raw }),
          }).catch(() => {});
        }
      });
    });
    req.on("error", reject);
  });
  return { ready, carried, close: () => req.destroy() };
}

test("relay mode: an API call's SAP reads go through the user's browser tab and relay, with the .env login; the server never reaches SAP", async (t) => {
  const { base, relayUrl, seen, log, login } = await setup(t);
  const maker = await login("maker");
  const tab = openTab(base, maker, "tab-maker-0001", relayUrl);
  t.after(tab.close);
  await tab.ready;
  const r = await fetch(`${base}/api/sap/fee-flow-types`, { headers: { Cookie: maker, "x-las-tab": "tab-maker-0001" } });
  const body = await r.json();
  assert.equal(r.status, 200, JSON.stringify(body));
  assert.deepEqual(body.records.map((x) => x.code), ["1901"], "SAP's answer, carried by the tab");
  // What the tab was handed: the SAP path only (never the host), the .env login, no cookie.
  assert.ok(tab.carried.length >= 1);
  for (const c of tab.carried) {
    assert.match(c.path, /^\/sap\/opu\/odata4\//);
    assert.doesNotMatch(JSON.stringify(c), /sap\.invalid|cookie/i);
    assert.equal(c.headers.authorization, SAP_USER);
  }
  // At the relay: the technical user's login from .env.
  assert.ok(seen.length >= 1);
  assert.ok(seen.every((s) => s.authorization === SAP_USER), "the .env login");
  // The server never calls SAP itself: the jobs too go through a signed-in tab (2026-11-13).
  assert.match(log.join(""), /the scheduled jobs too \(POST \/api\/jobs\/catch-up\); the server never calls SAP itself/);
});

test("relay mode: a call from no tab is refused in words (never sent to SAP), and only the tab's own LAS user may answer for it", async (t) => {
  const { base, relayUrl, seen, login } = await setup(t);
  const maker = await login("maker");
  // No x-las-tab: no browser to carry it, and the server never calls SAP itself.
  const r = await fetch(`${base}/api/sap/fee-flow-types`, { headers: { Cookie: maker } });
  const body = await r.json();
  assert.ok(r.status >= 400);
  assert.match(body.error, /SAP is reached only through a signed-in browser tab and its SAP local relay \(localhost:3001\), and this call had none/);
  assert.equal(seen.length, 0, "nothing reached the relay");

  // A tab named but never connected: said so after the wait (the page should be refreshed).
  const lost = await fetch(`${base}/api/sap/fee-flow-types`, { headers: { Cookie: maker, "x-las-tab": "tab-not-open-01" } });
  assert.match((await lost.json()).error, /not connected to SAP. Refresh the page/);

  // The checker cannot answer the maker's tab's calls: its reply is not taken, the call waits.
  const checker = await login("checker");
  const tab = openTab(base, maker, "tab-maker-0002", relayUrl, { replyCookie: checker });
  t.after(tab.close);
  await tab.ready;
  const stolen = await fetch(`${base}/api/sap-tunnel/reply`, {
    method: "POST",
    headers: { "Content-Type": "application/json", Cookie: checker },
    body: JSON.stringify({ tab: "tab-maker-0002", id: "x", status: 200, raw: "{}" }),
  });
  assert.equal(stolen.status, 404, "not the checker's tab");
  // Another LAS user cannot open (take over) a tab id that is someone else's.
  const taken = await new Promise((resolve) => http.get(`${base}/api/sap-tunnel?tab=tab-maker-0002`, { headers: { Cookie: checker } }, (res) => (resolve(res.statusCode), res.destroy())));
  assert.equal(taken, 409);
});

test("relay mode: the app's own browser modules (the tab's line, the API client) carry an API call through the relay", async (t) => {
  const { base, relayUrl, seen, login } = await setup(t);
  const cookie = await login("maker");
  // The browser's globals, pointed at this server: same-origin fetch with the session cookie, and
  // an EventSource that reads the tab's line (Node has none of its own).
  const realFetch = globalThis.fetch;
  globalThis.fetch = (url, init = {}) =>
    String(url).startsWith("/") ? realFetch(base + url, { ...init, headers: { ...(init.headers || {}), Cookie: cookie } }) : realFetch(url, init);
  class NodeEventSource {
    constructor(url) {
      this.listeners = {};
      this.req = http.get(base + url, { headers: { Cookie: cookie } }, (res) => {
        this.emit("open", {});
        let buf = "";
        res.setEncoding("utf8");
        res.on("data", (chunk) => {
          buf += chunk;
          let at;
          while ((at = buf.indexOf("\n\n")) >= 0) {
            const block = buf.slice(0, at);
            buf = buf.slice(at + 2);
            const event = /^event: (.+)$/m.exec(block)?.[1];
            const data = /^data: (.+)$/m.exec(block)?.[1];
            if (event && data) this.emit(event, { data });
          }
        });
      });
      this.req.on("error", () => this.emit("error", {}));
    }
    addEventListener(name, fn) {
      (this.listeners[name] ||= []).push(fn);
    }
    emit(name, e) {
      (this.listeners[name] || []).forEach((fn) => fn(e));
    }
    close() {
      this.req.destroy();
    }
  }
  globalThis.EventSource = NodeEventSource;
  const { loadSapConfig } = await import("../src/sap/client.js");
  const { startSapTunnel, stopSapTunnel } = await import("../src/sap/tunnel.js");
  const { request } = await import("../src/api/client.js");
  t.after(() => {
    stopSapTunnel();
    globalThis.fetch = realFetch;
    delete globalThis.EventSource;
  });
  const cfg = await loadSapConfig({ fresh: true });
  assert.equal(cfg.mode, "relay");
  assert.equal(cfg.relayUrl, relayUrl);
  // No SAP sign-in: the tab opens its line and carries what the server sends.
  startSapTunnel(cfg);
  const answer = await request("/sap/fee-flow-types", undefined, { fresh: true });
  assert.deepEqual(answer.records.map((x) => x.code), ["1901"]);
  assert.ok(seen.length >= 1);
  assert.ok(seen.every((s) => s.authorization === SAP_USER), "every call with the .env login, carried by the app's own tab module");
});

/* The workspace is read through the tab too: the server never probes SAP itself first (2026-11-13:
   on Azure that probe could not resolve SAP's host, so /api/state answered an empty "VPN not
   connected" workspace while the relay worked). This server's SAP host (sap.invalid) does not
   resolve either. */
test("relay mode: /api/state never probes SAP from the server; its reads go through the tab", async (t) => {
  const { base, relayUrl, login } = await setup(t);
  const maker = await login("maker");
  const tab = openTab(base, maker, "tab-maker-0003", relayUrl);
  t.after(tab.close);
  await tab.ready;
  const r = await fetch(`${base}/api/state`, { headers: { Cookie: maker, "x-las-tab": "tab-maker-0003" } });
  const body = await r.json();
  assert.equal(body.offline, undefined, `not answered "offline": ${JSON.stringify(body.offline)}`);
  assert.ok(tab.carried.length >= 1, "the workspace's SAP reads were carried by the tab");
});
