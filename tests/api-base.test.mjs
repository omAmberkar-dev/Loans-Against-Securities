import test from "node:test";
import assert from "node:assert/strict";

/* The frontend always calls the hosted backend, never its own origin (human, 2026-11-13: "FE
   deployed as a static app so FE should never call itself as an API"). */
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
  for (const local of ["http://localhost:5176/", "http://127.0.0.1:4173/", "http://127.0.0.1:3016/#loans"]) assert.equal(isLocalPage(new URL(local)), true, local);
  assert.equal(isLocalPage(new URL("https://fslasweb.z29.web.core.windows.net/")), false);
});
