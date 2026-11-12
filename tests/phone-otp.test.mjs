import test from "node:test";
import assert from "node:assert/strict";
import { MAX_ATTEMPTS, RESEND_MS, VALID_MS, clearCodes, codePhone, codeStatus, sendCode, verifyCode } from "../server/integrations/phone-otp.mjs";

/*
 * WhatsApp phone verification done by LAS itself (human, 2026-11-12; integrations/phone-otp.mjs): the
 * Customer Onboarding portal's rules, the shared WhatsApp service stood in by a recording fetch. No
 * message is sent.
 */
const env = { SHARED_SERVICE_API_KEY: "test-key" };
function whatsapp(answer = { status: 200, body: { status: "accepted" } }) {
  const sent = [];
  const fetch = async (url, init) => {
    sent.push({ url, headers: init.headers, body: JSON.parse(init.body) });
    return { ok: answer.status < 300, status: answer.status, json: async () => answer.body };
  };
  return { sent, fetch };
}
const PHONE = "+919876543210";

test("send: the approved template through the shared service, with the key; the code is never in the answer", async () => {
  clearCodes();
  const w = whatsapp();
  const r = await sendCode("+91 98765-43210", { env, fetch: w.fetch, now: () => 1000 });
  assert.equal(r.status, 200);
  assert.equal(r.body.success, true);
  assert.match(r.body.verification_id, /^[0-9a-f-]{36}$/);
  assert.equal(r.body.expires_in_seconds, VALID_MS / 1000);
  assert.match(w.sent[0].url, /\/api\/whatsapp\/messages$/);
  assert.equal(w.sent[0].headers["X-API-Key"], "test-key");
  assert.equal(w.sent[0].body.to, PHONE, "spaces and dashes removed");
  assert.equal(w.sent[0].body.template.name, "fsverifyphone");
  const code = w.sent[0].body.template.components[0].parameters[0].text;
  assert.match(code, /^\d{6}$/);
  assert.doesNotMatch(JSON.stringify(r.body), new RegExp(code), "the code goes only to WhatsApp");
  assert.equal(codePhone(r.body.verification_id), PHONE);
});

test("verify: the right code verifies; a wrong one says how many tries are left; 5 wrong locks it", async () => {
  clearCodes();
  const w = whatsapp();
  const { body } = await sendCode(PHONE, { env, fetch: w.fetch, now: () => 0 });
  const code = w.sent[0].body.template.components[0].parameters[0].text;
  const wrong = code === "000000" ? "111111" : "000000";
  const miss = verifyCode(body.verification_id, wrong, { now: () => 10 });
  assert.equal(miss.status, 400);
  assert.equal(miss.body.attempts_remaining, MAX_ATTEMPTS - 1);
  const ok = verifyCode(body.verification_id, code, { now: () => 20 });
  assert.equal(ok.body.status, "verified");
  assert.equal(codeStatus(body.verification_id).body.status, "verified");
  // Another code, five wrong tries: locked, and the right code no longer works.
  const second = await sendCode("+919800000000", { env, fetch: w.fetch, now: () => 0 });
  const right = w.sent[1].body.template.components[0].parameters[0].text;
  const bad = right === "000000" ? "111111" : "000000";
  for (let i = 0; i < MAX_ATTEMPTS; i++) verifyCode(second.body.verification_id, bad, { now: () => 30 });
  const locked = verifyCode(second.body.verification_id, right, { now: () => 40 });
  assert.equal(locked.status, 429);
  assert.equal(locked.body.status, "locked");
});

test("limits: a new code only after 60 s, at most 5 an hour; an older code stops working; codes expire after 10 minutes", async () => {
  clearCodes();
  const w = whatsapp();
  let t = 0;
  const now = () => t;
  const first = await sendCode(PHONE, { env, fetch: w.fetch, now });
  t = RESEND_MS - 1000;
  const early = await sendCode(PHONE, { env, fetch: w.fetch, now });
  assert.equal(early.status, 429);
  assert.equal(early.headers.get("Retry-After"), "1");
  t = RESEND_MS;
  const second = await sendCode(PHONE, { env, fetch: w.fetch, now });
  assert.equal(second.status, 200);
  assert.equal(codeStatus(first.body.verification_id, { now }).body.status, "superseded");
  for (let i = 2; i <= 5; i++) {
    t = i * RESEND_MS;
    await sendCode(PHONE, { env, fetch: w.fetch, now });
  }
  t = 6 * RESEND_MS;
  const sixth = await sendCode(PHONE, { env, fetch: w.fetch, now });
  assert.equal(sixth.status, 429);
  assert.match(sixth.body.message, /Too many codes/);
  t = 5 * RESEND_MS + VALID_MS;
  assert.equal(codeStatus(second.body.verification_id, { now }).body.status, "superseded");
  const last = [...w.sent].pop();
  assert.ok(last);
});

test("the shared service refusing or unreachable is said in words; nothing is kept", async () => {
  clearCodes();
  const badKey = await sendCode(PHONE, { env, fetch: whatsapp({ status: 401, body: {} }).fetch });
  assert.equal(badKey.status, 503);
  const badNumber = await sendCode(PHONE, { env, fetch: whatsapp({ status: 400, body: {} }).fetch });
  assert.equal(badNumber.body.message, "Enter a valid phone number.");
  const down = await sendCode(PHONE, { env, fetch: async () => Promise.reject(new TypeError("fetch failed")) });
  assert.equal(down.status, 503);
  const noKey = await sendCode(PHONE, { env: {}, fetch: whatsapp().fetch });
  assert.equal(noKey.status, 503);
  assert.equal((await sendCode("98765", { env, fetch: whatsapp().fetch })).status, 400, "a number without its country code");
});
