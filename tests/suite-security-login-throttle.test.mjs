import test from "node:test";
import assert from "node:assert/strict";
import { throttleLogin } from "../server/middleware/login-throttle.mjs";

/* Login throttle: ten sign-in attempts per client address per minute, then 429; another address is not affected. */

test("the eleventh sign-in from one address within a minute is refused", () => {
  const address = `203.0.113.${Math.floor(Math.random() * 200) + 1}-a`;
  for (let i = 0; i < 10; i++) throttleLogin(address);
  assert.throws(() => throttleLogin(address), /Too many sign-in attempts/);
});

test("another address still gets its own ten attempts", () => {
  const busy = `198.51.100.${Math.floor(Math.random() * 200) + 1}-busy`;
  const quiet = `198.51.100.${Math.floor(Math.random() * 200) + 1}-quiet`;
  for (let i = 0; i < 10; i++) throttleLogin(busy);
  assert.doesNotThrow(() => throttleLogin(quiet));
});
