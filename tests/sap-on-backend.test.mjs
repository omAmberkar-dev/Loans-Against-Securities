import test from "node:test";
import assert from "node:assert/strict";
import { existsSync, readFileSync, readdirSync, statSync } from "node:fs";
import path from "node:path";

/* Every SAP call is the backend's (docs/SAP-CONNECTION-MODES.md): the SAP routes are mounted on the
   backend in every connection mode, the browser holds no SAP code, login or address, and the routes
   that only served the old in-browser SAP handlers are gone. */
process.env.MAIL_TRANSPORT = "json";
const { sapRoutes } = await import("../server/routes/sap-routes.mjs");
const { findRoute } = await import("../server/routes/index.mjs");
const { handleRequest } = await import("../server/app.mjs");
const { issueSession } = await import("../server/workspace/sessions.mjs");

const withMode = async (mode, fn) => {
  const saved = process.env.SAP_CONNECTION_MODE;
  process.env.SAP_CONNECTION_MODE = mode;
  try {
    return await fn();
  } finally {
    if (saved === undefined) delete process.env.SAP_CONNECTION_MODE;
    else process.env.SAP_CONNECTION_MODE = saved;
  }
};

async function call(method, url, { user = "checker", body } = {}) {
  const token = user ? issueSession(user, Date.now() + 60_000) : "";
  const raw = body === undefined ? "" : JSON.stringify(body);
  const req = {
    method,
    url,
    headers: { host: "127.0.0.1:3017", ...(token && { authorization: `Bearer ${token}` }), ...(raw && { "content-type": "application/json" }) },
    socket: { remoteAddress: "127.0.0.1" },
    async *[Symbol.asyncIterator]() {
      if (raw) yield Buffer.from(raw);
    },
    on() {},
  };
  let status = 0;
  let text = "";
  const res = {
    headersSent: false,
    setHeader() {},
    writeHead(s) {
      status = s;
      this.headersSent = true;
      return this;
    },
    end(b) {
      text += b ?? "";
    },
    get statusCode() {
      return status;
    },
  };
  await handleRequest(req, res);
  return { status, body: text ? JSON.parse(text) : null };
}

for (const mode of ["direct", "relay"]) {
  test(`${mode} mode: every SAP route is the backend's own handler`, () =>
    withMode(mode, () => {
      for (const route of sapRoutes) assert.equal(findRoute(route.method === "*" ? "GET" : route.method, route.path), route, `${route.method} ${route.path}`);
    }));
}

test("the routes that only served the in-browser SAP handlers are gone", async () => {
  for (const [method, p] of [
    ["POST", "/api/svc/mail"],
    ["POST", "/api/svc/notify"],
    ["GET", "/api/svc/tpi-pledging"],
    ["POST", "/api/svc/tpi-pledging"],
    ["POST", "/api/svc/portal-notify"],
    ["POST", "/api/svc/agreement-sent"],
    ["POST", "/api/svc/closure-sim"],
    ["POST", "/api/svc/closure-kick"],
    ["POST", "/api/svc/tpi-transfer"],
    ["GET", "/api/svc/tpi-sale"],
    ["POST", "/api/svc/tpi-sale"],
    ["POST", "/api/collateral-monitoring/live-value"],
    ["GET", "/api/sent-to-checker"],
  ]) {
    assert.equal(findRoute(method, p), undefined, `${method} ${p}`);
  }
  // The list of TPI transfers stays: the Sale screen reads it.
  assert.ok(findRoute("GET", "/api/svc/tpi-transfer"));
});

test("GET /api/sap-config names the mode only: no host, user, password variable, address or service path", () =>
  withMode("relay", async () => {
    const r = await call("GET", "/api/sap-config");
    assert.equal(r.status, 200, JSON.stringify(r.body));
    assert.deepEqual(Object.keys(r.body).sort(), ["label", "mode"]);
    assert.equal(r.body.mode, "relay");
    const text = JSON.stringify(r.body);
    for (const secret of ["vhnlqds4ap01", "localhost:3001", "FS_DEV", "PASSWORD", "/sap/opu"]) assert.ok(!text.includes(secret), secret);
  }));

/* Every file under src/, for the checks below. */
const sources = (dir) =>
  readdirSync(dir).flatMap((name) => {
    const p = path.join(dir, name);
    return statSync(p).isDirectory() ? sources(p) : /\.(js|jsx|mjs)$/.test(name) ? [p] : [];
  });

test("the frontend holds no SAP code: no SAP client, service registry, relay or in-browser router", () => {
  assert.equal(existsSync("src/local-api"), false, "src/local-api is removed");
  assert.doesNotMatch(readFileSync("index.html", "utf8"), /local-api/, "the page installs no SAP runner");
  assert.doesNotMatch(readFileSync("vite.config.mjs", "utf8"), /server\/integrations\/sap|local-api/, "no server module is swapped into the bundle");
  for (const file of sources("src")) {
    const code = readFileSync(file, "utf8");
    // Imports only (comments may name the server module behind a screen).
    assert.doesNotMatch(code, /(?:from|import\()\s*["'][^"']*(?:server\/integrations\/sap\/|config\/sap-services\.json|server\/routes\/)/, `${file} imports SAP code`);
    assert.doesNotMatch(code, /localhost:3001|x-las-tab/, `${file} talks to the relay or names a tab`);
  }
});

test("a loan book sent as JSON is whole again: the collateral master looked up by class, leading zeros or not", async () => {
  const { bookOfParts } = await import("../server/integrations/collateral-book.mjs");
  const book = bookOfParts(JSON.parse(JSON.stringify({ loans: [{ key: "9990/1" }], securities: [{ securityClass: "000123", isin: "INE1" }] })));
  assert.equal(book.masterOf("123").isin, "INE1");
  assert.equal(book.masterOf("0123").isin, "INE1");
  assert.equal(book.masterOf("999"), null);
  assert.equal(book.loans.length, 1);
});

test("Send request (customer request): the verification checks are the backend's, for a maker, and only the known ones", async () => {
  assert.equal((await call("POST", "/api/vendor-request/checks", { user: "checker", body: { check: "new", body: { values: {} } } })).status, 403);
  assert.equal((await call("POST", "/api/vendor-request/checks", { user: "maker", body: { check: "everything", body: { values: {} } } })).status, 400);
  // A new request without a verified email is refused before anything else is asked.
  const unverified = await call("POST", "/api/vendor-request/checks", { user: "maker", body: { check: "new", body: { values: { vendorEmail: "a@b.co" } } } });
  assert.equal(unverified.status, 403);
  assert.match(unverified.body.error, /Verify your email address/);
});
