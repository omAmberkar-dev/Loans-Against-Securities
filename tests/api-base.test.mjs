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

/* The fallback (human, 2026-11-13: "proper fallback options ... so that the localhost seen also
   works"): only a page on this machine falls back, and only when the hosted backend cannot be used. */
test("only a page on this machine can fall back to its own server", async () => {
  const { isLocalPage } = await import("../src/api/base.js");
  assert.equal(isLocalPage(at("http://127.0.0.1:3016/")), true);
  assert.equal(isLocalPage(at("http://localhost:5176/")), true);
  assert.equal(isLocalPage(at("https://fslasweb.z29.web.core.windows.net/")), false);
});

test("the hosted backend is used when its health answers; not when it fails, refuses CORS or is slow", async () => {
  const { hostedUsable } = await import("../src/api/base.js");
  assert.equal(await hostedUsable(API, async () => ({ ok: true })), true);
  assert.equal(await hostedUsable(API, async () => ({ ok: false })), false);
  // A CORS refusal or a network failure reaches fetch's caller as a TypeError.
  assert.equal(await hostedUsable(API, async () => { throw new TypeError("Failed to fetch"); }), false);
  const slow = (url, init) => new Promise((_, reject) => init.signal.addEventListener("abort", () => reject(init.signal.reason)));
  assert.equal(await hostedUsable(API, slow, 20), false);
});
