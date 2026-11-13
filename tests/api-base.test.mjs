import test from "node:test";
import assert from "node:assert/strict";
import { HOSTED_API, apiBaseFor } from "../src/api/base.js";

/* The hosted backend from every page (human, 2026-11-13: hardcoded in the frontend). */
const API = "https://fs-las-api-dwadfachgqbpgnfm.centralindia-01.azurewebsites.net";
const at = (url) => new URL(url);

test("the hosted backend is the one hardcoded", () => assert.equal(HOSTED_API, API));

test("every page calls the hosted backend, local ones too", () => {
  assert.equal(apiBaseFor(API, at("http://127.0.0.1:3016/")), API);
  assert.equal(apiBaseFor(API, at("http://localhost:5176/#loans")), API);
  assert.equal(apiBaseFor(API, at("https://fslasweb.z29.web.core.windows.net/")), API);
});

test("a page on the API's own address calls itself", () => {
  assert.equal(apiBaseFor(API, at(API + "/")), "");
});
