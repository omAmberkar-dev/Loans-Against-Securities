import test from "node:test";
import assert from "node:assert/strict";
import { apiBaseFor } from "../src/api/base.js";

/* One build for local and deployed (human, 2026-11-12): the API is the page's own origin on this
   machine or on the API's own address; the built VITE_API_BASE only for a frontend hosted apart. */
const API = "https://fs-las-api-dwadfachgqbpgnfm.centralindia-01.azurewebsites.net";
const at = (url) => new URL(url);

test("local pages call their own server, whatever the build names", () => {
  assert.equal(apiBaseFor(API, at("http://127.0.0.1:3016/")), "");
  assert.equal(apiBaseFor(API, at("http://localhost:5176/#loans")), "");
});

test("the hosted static website calls the built API; the API's own address calls itself", () => {
  assert.equal(apiBaseFor(API, at("https://fslasweb.z29.web.core.windows.net/")), API);
  assert.equal(apiBaseFor(API, at(API + "/")), "");
});

test("no built API: the page's own origin, as before", () => {
  assert.equal(apiBaseFor("", at("https://fslasweb.z29.web.core.windows.net/")), "");
});
