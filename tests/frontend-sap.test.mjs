import test from "node:test";
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";

/* Only the frontend calls SAP (human, 2026-11-13: "FE is the only thing that should ever call SAP but
   only via the 3001. BE should only be responsible for the non SAP calls"): the SAP routes run in
   the browser (src/local-api/), and the backend keeps the non-SAP services they need. */
process.env.MAIL_TRANSPORT = "json";
process.env.NOTIFY_CUSTOMER_EMAIL = "fallback@example.com";
const { sapRoutes } = await import("../server/routes/sap-routes.mjs");
const { SAP_ROUTE_KEYS, isSapRoute } = await import("../server/routes/sap-paths.mjs");
const { findRoute, FRONTEND_SAP_ROUTE } = await import("../server/routes/index.mjs");
const { handleRequest } = await import("../server/app.mjs");
const { issueSession } = await import("../server/workspace/sessions.mjs");

const withTransport = async (mode, fn) => {
  const saved = process.env.SAP_TRANSPORT;
  process.env.SAP_TRANSPORT = mode;
  try {
    return await fn();
  } finally {
    if (saved === undefined) delete process.env.SAP_TRANSPORT;
    else process.env.SAP_TRANSPORT = saved;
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

test("the frontend's list of SAP routes is exactly the routes that have SAP handlers", () => {
  assert.deepEqual(new Set(sapRoutes.map((r) => `${r.method} ${r.path}`)), SAP_ROUTE_KEYS);
  assert.equal(isSapRoute("GET", "/api/state"), true);
  assert.equal(isSapRoute("GET", "/api/sap/treasury-flows"), true);
  assert.equal(isSapRoute("POST", "/api/command"), true);
  assert.equal(isSapRoute("GET", "/api/me"), false);
  assert.equal(isSapRoute("POST", "/api/svc/mail"), false);
});

test("relay mode: the backend refuses every SAP route in words and runs none", () =>
  withTransport("relay", async () => {
    for (const { method, path } of sapRoutes) assert.equal(findRoute(method, path).handler.name, "handler", `${method} ${path} is not run by the backend`);
    const r = await call("GET", "/api/sap/treasury-flows?companyCode=9990&deal=70000068");
    assert.equal(r.status, 410);
    assert.equal(r.body.error, FRONTEND_SAP_ROUTE);
    // Its own routes stay: the session, the non-SAP services, the tunnel for the jobs.
    assert.equal((await call("GET", "/api/me")).status, 200);
  }));

test("server mode (the tests' fake SAP, a server on the VPN): the SAP routes are mounted as before", () =>
  withTransport("server", () => {
    const state = findRoute("GET", "/api/state");
    assert.equal(state, sapRoutes.find((r) => r.path === "/api/state"));
  }));

test("POST /api/svc/mail sends the e-mail composed in the browser; SAP without an e-mail goes to NOTIFY_CUSTOMER_EMAIL", async () => {
  const pdf = Buffer.from("%PDF-1.4 test").toString("base64");
  const r = await call("POST", "/api/svc/mail", {
    body: { message: { to: "", subject: "Sanction S1 approved", html: "<p>ok</p>", text: "ok", attachments: [{ filename: "memo.pdf", contentType: "application/pdf", contentBase64: pdf }] } },
  });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.equal(r.body.mode, "json");
  assert.equal(r.body.to, "fallback@example.com");
  assert.equal(r.body.message.attachments[0].filename, "memo.pdf");
});

test("POST /api/svc/mail: only a checker's approval or posting e-mails a customer", async () => {
  const r = await call("POST", "/api/svc/mail", { user: "maker", body: { message: { to: "x@example.com", subject: "s" } } });
  assert.equal(r.status, 403);
});

test("POST /api/svc/notify: only the shared service's own notices", async () => {
  const r = await call("POST", "/api/svc/notify", { body: { kind: "sendEverything", args: {} } });
  assert.equal(r.status, 400);
});

test("the browser versions of the server's Node-only modules exist, and the page installs the SAP runner", () => {
  const config = readFileSync("vite.config.mjs", "utf8");
  for (const [, to] of config.matchAll(/"server\/[^"]+": "(src\/local-api\/[^"]+)"/g)) assert.ok(existsSync(to), to);
  for (const to of ["src/local-api/node/fs.js", "src/local-api/node/crypto.js", "src/local-api/node/url.js"]) assert.ok(existsSync(to), to);
  assert.match(readFileSync("index.html", "utf8"), /src="\/src\/local-api\/install\.js"[\s\S]*src="\/src\/main\.jsx"/, "the runner is installed before the app starts");
});

test("Limit Monitoring's live valuation: the SAP read is the frontend's; TPI and FSDB the backend's (POST live-value)", () =>
  withTransport("relay", async () => {
    assert.equal(isSapRoute("GET", "/api/collateral-monitoring/live"), true, "the loan book is read from SAP in the browser");
    assert.equal((await call("GET", "/api/collateral-monitoring/live")).status, 410, "never by the backend");
    assert.equal(isSapRoute("POST", "/api/collateral-monitoring/live-value"), false);
    const missing = await call("POST", "/api/collateral-monitoring/live-value", { body: {} });
    assert.equal(missing.status, 400);
    assert.match(missing.body.error, /loan book read from SAP is missing/);
    // An empty book is valued without reading SAP: nothing to price, no loans.
    const empty = await call("POST", "/api/collateral-monitoring/live-value", { body: { loans: [], securities: [] } });
    assert.equal(empty.status, 200, JSON.stringify(empty.body));
    assert.deepEqual(empty.body.loans, []);
  }));

test("a loan book sent as JSON is whole again: the collateral master looked up by class, leading zeros or not", async () => {
  const { bookOfParts } = await import("../server/integrations/collateral-book.mjs");
  const book = bookOfParts(JSON.parse(JSON.stringify({ loans: [{ key: "9990/1" }], securities: [{ securityClass: "000123", isin: "INE1" }] })));
  assert.equal(book.masterOf("123").isin, "INE1");
  assert.equal(book.masterOf("0123").isin, "INE1");
  assert.equal(book.masterOf("999"), null);
  assert.equal(book.loans.length, 1);
});

test("Send request (customer request): saved in SAP by the frontend; its verification checks by the backend", () =>
  withTransport("relay", async () => {
    assert.equal(isSapRoute("POST", "/api/vendor-request/submit"), true, "the SAP save is the browser's");
    assert.equal((await call("POST", "/api/vendor-request/submit", { user: "maker", body: {} })).status, 410, "never the backend's");
    assert.equal(isSapRoute("POST", "/api/vendor-request/checks"), false);
    // Only a maker sends a request; only the known checks run.
    assert.equal((await call("POST", "/api/vendor-request/checks", { user: "checker", body: { check: "new", body: { values: {} } } })).status, 403);
    assert.equal((await call("POST", "/api/vendor-request/checks", { user: "maker", body: { check: "everything", body: { values: {} } } })).status, 400);
    // A new request without a verified email is refused before anything else is asked.
    const unverified = await call("POST", "/api/vendor-request/checks", { user: "maker", body: { check: "new", body: { values: { vendorEmail: "a@b.co" } } } });
    assert.equal(unverified.status, 403);
    assert.match(unverified.body.error, /Verify your email address/);
  }));
