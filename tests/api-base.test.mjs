import test from "node:test";
import assert from "node:assert/strict";

/* The frontend is a static site and never calls its own address as an API (human, 2026-11-13:
   "3016 is meant to be a static FE. It should never call itself via an API"; "split FE and BE
   locally like deployment"): deployed, it calls the hosted backend; locally, the backend on .env
   PORT, apart from the page. */
const API = "https://fs-las-api-dwadfachgqbpgnfm.centralindia-01.azurewebsites.net";

test("the hosted backend is the one built in", async () => {
  const { HOSTED_API } = await import("../src/api/base.js");
  assert.equal(HOSTED_API, API);
});

test("outside a browser (Node, as the relay tests run the client) the API client calls its own server", async () => {
  const { apiBase, apiUrl, apiCredentials } = await import("../src/api/base.js");
  assert.equal(apiBase(), "");
  assert.equal(apiUrl("/me"), "/api/me");
  assert.equal(apiCredentials(), "same-origin");
});

test("local pages call the local backend; only the deployed site calls the hosted one", async () => {
  const { isLocalPage } = await import("../src/api/base.js");
  for (const local of ["http://localhost:3016/", "http://127.0.0.1:3016/#loans"]) assert.equal(isLocalPage(new URL(local)), true, local);
  assert.equal(isLocalPage(new URL("https://fslasweb.z29.web.core.windows.net/")), false);
});

test("a local page calls the backend on its own port, never the page's own address", async () => {
  const { localApi } = await import("../src/api/base.js");
  assert.equal(localApi(new URL("http://127.0.0.1:3016/#loans"), "3017"), "http://127.0.0.1:3017");
  assert.equal(localApi(new URL("http://localhost:3016/"), "3017"), "http://localhost:3017", "the same host name: page and API stay one site");
});

test("the backend allows the local frontend (FE_PORT) and serves no pages", async () => {
  process.env.FE_PORT = "3016";
  const { isAllowedOrigin } = await import("../server/middleware/cors.mjs");
  assert.equal(isAllowedOrigin("http://127.0.0.1:3016"), true);
  assert.equal(isAllowedOrigin("http://localhost:3016"), true);
  assert.equal(isAllowedOrigin("http://127.0.0.1:9999"), false);
  const { handleRequest } = await import("../server/app.mjs");
  let status = 0, body = "";
  await handleRequest({ method: "GET", url: "/", headers: { host: "127.0.0.1:3017" } }, { headersSent: false, setHeader() {}, writeHead(s) { status = s; }, end(b) { body = String(b); }, get statusCode() { return status; } });
  assert.equal(status, 404);
  assert.match(body, /this is the LAS API/);
});
