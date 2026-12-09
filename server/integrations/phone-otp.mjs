/*
 * WhatsApp phone verification done by LAS itself (human, 2026-11-12: "can we make it like directly
 * hitting that", the Customer Onboarding portal's way): the same rules as the portal's
 * supplier-portal-backend/phone_verification.py, and the same shared service the e-mail check uses,
 * so Send code no longer depends on the portal's backend running.
 *
 *   send     a 6-digit code, made here, sent with the approved template (WHATSAPP_OTP_TEMPLATE,
 *            default fsverifyphone) through the SHARED/SHARED_SERVICES row's address of SAP's URL master, /api/whatsapp/messages, signed with
 *            SHARED_SERVICE_API_KEY. Only a keyed hash of the code is kept; a newer code for the same
 *            number supersedes the older one
 *   limits   valid 10 minutes, 5 attempts, a new code after 60 s, 5 codes an hour per number
 *   verify   the attempt is counted first, then the code compared in constant time
 *   status   pending | verified | expired | locked | superseded | not_found
 *
 * The answers have the portal's shape ({ status, body, headers }), so the controller and the screen
 * are unchanged. Kept in this process's memory (one LAS instance): a restart only drops codes that
 * are at most 10 minutes old. Never logged: the number and the code.
 */
import { createHmac, randomBytes, randomInt, randomUUID, timingSafeEqual } from "node:crypto";
import { sharedServicesUrl } from "../config.mjs";

export const CODE_LENGTH = 6;
export const MAX_ATTEMPTS = 5;
export const VALID_MS = 10 * 60 * 1000;
export const RESEND_MS = 60 * 1000;
export const MAX_SENDS_PER_HOUR = 5;
// A short timeout (the shared service's integration guide, §7.8: DSA uses 8 s).
const SEND_TIMEOUT_MS = 8000;
const KEEP_MS = 24 * 60 * 60 * 1000;
const HOUR_MS = 60 * 60 * 1000;

export const UNAVAILABLE = "Phone verification is unavailable right now. Please try again shortly.";
const DEAD = {
  expired: ["This code has expired. Send a new one.", 410],
  locked: ["Too many incorrect attempts. Send a new code.", 429],
  superseded: ["A newer code was sent. Use the latest one, or send a new code.", 409],
};
const PHONE_RE = /^\+[1-9][0-9]{7,14}$/;
const CODE_RE = new RegExp(`^[0-9]{${CODE_LENGTH}}$`);

/* The key the codes' hashes are made with: AUTH_SECRET_KEY, else one per process. */
const HASH_KEY = process.env.AUTH_SECRET_KEY || randomUUID() + randomUUID();
const hashCode = (id, code) => createHmac("sha256", HASH_KEY).update(`${id}:${code}`).digest("hex");

const records = new Map(); // verification id → { phone, hash, attempts, at, verifiedAt, supersededAt }

/* An answer as the portal's relay gives it; `retryAfter` (s) also as the Retry-After header. */
const answer = (status, body, retryAfter) => ({
  status,
  body,
  headers: new Headers(retryAfter ? { "Retry-After": String(retryAfter) } : {}),
});
const reply = (ok, message, status = 200, extra = {}) => answer(status, { success: ok, ...(message && { message }), ...extra });
const waitText = (s) => (s <= 90 ? `${s} seconds` : `${Math.ceil(s / 60)} minutes`);

function statusOf(r, now) {
  if (r.verifiedAt) return "verified";
  if (r.supersededAt) return "superseded";
  if (r.attempts >= MAX_ATTEMPTS) return "locked";
  if (now - r.at >= VALID_MS) return "expired";
  return "pending";
}

export const whatsappConfigured = (env = process.env) => !!String(env.SHARED_SERVICE_API_KEY || "").trim();

/* Hands the code to the shared WhatsApp service: null when Meta accepted it, else the reply to give. */
async function deliver(phone, code, id, { env, fetch }) {
  const key = String(env.SHARED_SERVICE_API_KEY || "").trim();
  if (!key) {
    console.error("PHONE_VERIFICATION SHARED_SERVICE_API_KEY is not set: codes cannot be sent.");
    return reply(false, UNAVAILABLE, 503);
  }
  const payload = {
    to: phone,
    type: "template",
    template: {
      name: env.WHATSAPP_OTP_TEMPLATE || "fsverifyphone",
      language: env.WHATSAPP_OTP_TEMPLATE_LANGUAGE || "en_US",
      components: [
        { type: "body", parameters: [{ type: "text", text: code }] },
        { type: "button", sub_type: "url", index: "0", parameters: [{ type: "text", text: code }] },
      ],
    },
    // A random correlation id of its own: never the code or the verification id, which is the
    // handle the code is checked against (the shared service's integration guide, §4.1).
    client_reference: `las-otp-${randomBytes(16).toString("hex")}`,
  };
  let r, body;
  try {
    r = await fetch(`${sharedServicesUrl()}/api/whatsapp/messages`, {
      method: "POST",
      headers: { "Content-Type": "application/json", "X-API-Key": key },
      body: JSON.stringify(payload),
      signal: AbortSignal.timeout(SEND_TIMEOUT_MS),
    });
    body = await r.json().catch(() => ({}));
  } catch (e) {
    console.warn(`PHONE_VERIFICATION send failed: ${e?.name || "error"}`);
    return reply(false, UNAVAILABLE, 503);
  }
  if (r.ok && body?.status === "accepted") return null;
  if (r.status === 400 || r.status === 422) return reply(false, "Enter a valid phone number.", 400);
  if (r.status === 401) {
    console.error("PHONE_VERIFICATION the shared service rejected SHARED_SERVICE_API_KEY (is this app registered for WhatsApp?).");
    return reply(false, UNAVAILABLE, 503);
  }
  // Meta's code and reason only (e.g. 132000 / 132012: the template's parameters do not match it).
  const pe = body?.provider_error;
  console.warn(`PHONE_VERIFICATION not accepted: HTTP ${r.status}${pe ? `, provider ${pe.code ?? pe.kind ?? ""} ${pe.reason ?? pe.category ?? ""}`.trimEnd() : ""}`);
  return reply(false, "We couldn't send the code to WhatsApp. Please check the number and try again.", 502);
}

export async function sendCode(phone, { env = process.env, fetch = globalThis.fetch, now = Date.now } = {}) {
  const number = String(phone ?? "").replace(/[\s-]/g, "");
  if (!PHONE_RE.test(number)) return reply(false, "Enter a valid phone number with its country code.", 400);
  const t = now();
  for (const [id, r] of records) if (t - r.at > KEEP_MS) records.delete(id);
  const recent = [...records.values()].filter((r) => r.phone === number && t - r.at < HOUR_MS);
  if (recent.length) {
    const last = Math.max(...recent.map((r) => r.at));
    if (t - last < RESEND_MS) {
      const wait = Math.max(1, Math.ceil((RESEND_MS - (t - last)) / 1000));
      return answer(429, { success: false, message: `Please wait ${waitText(wait)} before asking for another code.`, retry_after: wait }, wait);
    }
    if (recent.length >= MAX_SENDS_PER_HOUR) {
      const first = Math.min(...recent.map((r) => r.at));
      const wait = Math.max(1, Math.ceil((HOUR_MS - (t - first)) / 1000));
      return answer(429, { success: false, message: `Too many codes were requested for this number. Try again in ${waitText(wait)}.`, retry_after: wait }, wait);
    }
  }
  const id = randomUUID();
  const code = String(randomInt(0, 10 ** CODE_LENGTH)).padStart(CODE_LENGTH, "0");
  const refused = await deliver(number, code, id, { env, fetch });
  if (refused) return refused;
  // The message is out: an older pending code for this number stops working.
  for (const r of records.values()) if (r.phone === number && !r.verifiedAt && !r.supersededAt) r.supersededAt = t;
  records.set(id, { phone: number, hash: hashCode(id, code), attempts: 0, at: t, verifiedAt: 0, supersededAt: 0 });
  return reply(true, "We sent a code to your WhatsApp.", 200, {
    verification_id: id,
    resend_available_at: new Date(t + RESEND_MS).toISOString(),
    expires_in_seconds: VALID_MS / 1000,
  });
}

export function verifyCode(verificationId, otp, { now = Date.now } = {}) {
  const id = String(verificationId ?? "").trim();
  const code = String(otp ?? "").trim();
  if (!id) return reply(false, "verification_id and otp are required", 400);
  if (!CODE_RE.test(code)) return reply(false, `Enter the ${CODE_LENGTH}-digit code.`, 400, { status: "pending" });
  const r = records.get(id);
  if (!r) return reply(false, "This verification was not found. Send a new code.", 404, { status: "not_found" });
  const status = statusOf(r, now());
  if (status === "verified") return reply(true, "Phone number verified.", 200, { status: "verified" });
  if (status !== "pending") return reply(false, DEAD[status][0], DEAD[status][1], { status });
  // The attempt is counted first, so guesses cannot get past the limit.
  r.attempts += 1;
  const given = Buffer.from(hashCode(id, code)),
    kept = Buffer.from(r.hash);
  if (given.length === kept.length && timingSafeEqual(given, kept)) {
    r.verifiedAt = now();
    return reply(true, "Phone number verified.", 200, { status: "verified" });
  }
  const remaining = MAX_ATTEMPTS - r.attempts;
  if (remaining <= 0) return reply(false, DEAD.locked[0], DEAD.locked[1], { status: "locked" });
  return reply(false, "That code is not correct.", 400, { status: "pending", attempts_remaining: remaining });
}

export function codeStatus(verificationId, { now = Date.now } = {}) {
  const r = records.get(String(verificationId ?? "").trim());
  if (!r) return reply(false, "This verification was not found.", 404, { status: "not_found" });
  return reply(true, undefined, 200, { status: statusOf(r, now()) });
}

/* The number a verification's code was sent to, or "". */
export const codePhone = (verificationId) => records.get(String(verificationId ?? "").trim())?.phone || "";
export const clearCodes = () => records.clear();
