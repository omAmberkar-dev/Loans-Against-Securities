import test from "node:test";
import assert from "node:assert/strict";

process.env.PORT ||= "3016";
const { appUrlFor } = await import("../server/http/request.mjs");

function withEnv(env, fn) {
  const saved = { APP_URL: process.env.APP_URL, ALLOWED_ORIGINS: process.env.ALLOWED_ORIGINS };
  Object.assign(process.env, env);
  for (const k of Object.keys(env)) if (env[k] === undefined) delete process.env[k];
  try { fn(); } finally {
    for (const [k, v] of Object.entries(saved)) v === undefined ? delete process.env[k] : (process.env[k] = v);
  }
}

const SITE = "https://fslasweb.z29.web.core.windows.net";
const API = "fs-las-api.azurewebsites.net";

test("e-mail links lead to the hosted frontend the user is on", () =>
  withEnv({ APP_URL: undefined, ALLOWED_ORIGINS: SITE }, () =>
    assert.equal(appUrlFor({ headers: { host: API, origin: SITE, "x-forwarded-proto": "https" } }), SITE)));

test("locally, e-mail links lead to this machine", () =>
  withEnv({ APP_URL: undefined, ALLOWED_ORIGINS: undefined }, () =>
    assert.equal(appUrlFor({ headers: { host: "127.0.0.1:3016", origin: "http://127.0.0.1:3016" } }), "http://127.0.0.1:3016")));

test("an origin that is not allowed is never put in an e-mail", () =>
  withEnv({ APP_URL: undefined, ALLOWED_ORIGINS: SITE }, () =>
    assert.equal(appUrlFor({ headers: { host: API, origin: "https://evil.example", "x-forwarded-proto": "https" } }), `https://${API}`)));

test("APP_URL, when set, wins", () =>
  withEnv({ APP_URL: "https://las.example.com/", ALLOWED_ORIGINS: SITE }, () =>
    assert.equal(appUrlFor({ headers: { host: API, origin: SITE } }), "https://las.example.com")));
