/*
 * Email verification done by LAS itself (2026-11-17: "customer creation and verification code (OTP)
 * emails must follow LAS templates"): the 6-digit code is made here and sent in LAS's own email, in
 * the LAS Central layout (services/customer-emails.mjs verificationCodeEmail), through LAS's SMTP
 * mailbox (integrations/mailer.mjs). Used when SMTP is set up in .env; otherwise the shared service
 * still sends its own (shared-services.mjs). The same rules as the WhatsApp code (phone-otp.mjs):
 *
 *   send     a 6-digit code; only a keyed hash of it is kept; a newer code for the same address
 *            supersedes the older one
 *   limits   valid 10 minutes, 5 attempts, a new code after 60 s, 5 codes an hour per address
 *   verify   the attempt is counted first, then the code compared in constant time
 *   status   pending | verified | expired | locked | superseded | not_found, with the address
 *
 * The answers have the shared service's shape ({ status, body, headers }; the status body carries
 * `email`, which services/vendor-request.mjs emailVerificationProblem compares), so the controller,
 * the submit checks and the screen are unchanged. Kept in this process's memory (one LAS instance):
 * a restart only drops codes that are at most 10 minutes old. Never logged: the address and the code.
 */
import { createHmac, randomInt, randomUUID, timingSafeEqual } from "node:crypto";
import { sendMail } from "./mailer.mjs";
import { verificationCodeEmail } from "../services/customer-emails.mjs";

export const CODE_LENGTH = 6;
export const MAX_ATTEMPTS = 5;
export const VALID_MS = 10 * 60 * 1000;
export const RESEND_MS = 60 * 1000;
export const MAX_SENDS_PER_HOUR = 5;
const KEEP_MS = 24 * 60 * 60 * 1000;
const HOUR_MS = 60 * 60 * 1000;

export const UNAVAILABLE = "Email verification is unavailable right now. Please try again shortly.";
const DEAD = {
  expired: ["This code has expired. Send a new one.", 410],
  locked: ["Too many incorrect attempts. Send a new code.", 429],
  superseded: ["A newer email was sent. Use the latest one, or send a new code.", 409],
};
const CODE_RE = new RegExp(`^[0-9]{${CODE_LENGTH}}$`);

/* The key the codes' hashes are made with: AUTH_SECRET_KEY, else one per process. */
const HASH_KEY = process.env.AUTH_SECRET_KEY || randomUUID() + randomUUID();
const hashCode = (id, code) => createHmac("sha256", HASH_KEY).update(`email:${id}:${code}`).digest("hex");

const records = new Map(); // verification id → { email, hash, attempts, at, verifiedAt, supersededAt }

const answer = (status, body, retryAfter) => ({
  status,
  body,
  headers: new Headers(retryAfter ? { "Retry-After": String(retryAfter) } : {}),
});
const reply = (ok, message, status = 200, extra = {}) => answer(status, { success: ok, ...(message && { message }), ...extra });
const waitText = (s) => (s <= 90 ? `${s} seconds` : `${Math.ceil(s / 60)} minutes`);
const normalise = (email) => String(email ?? "").trim().toLowerCase();

function statusOf(r, now) {
  if (r.verifiedAt) return "verified";
  if (r.supersededAt) return "superseded";
  if (r.attempts >= MAX_ATTEMPTS) return "locked";
  if (now - r.at >= VALID_MS) return "expired";
  return "pending";
}

/* `send` (to, message) is the mailer's sendMail; replaced in tests. */
export async function sendEmailCode(address, { now = Date.now, send = sendMail } = {}) {
  const email = normalise(address);
  if (!email) return reply(false, "Enter a valid email address.", 400);
  const t = now();
  for (const [id, r] of records) if (t - r.at > KEEP_MS) records.delete(id);
  const recent = [...records.values()].filter((r) => r.email === email && t - r.at < HOUR_MS);
  if (recent.length) {
    const last = Math.max(...recent.map((r) => r.at));
    if (t - last < RESEND_MS) {
      const wait = Math.max(1, Math.ceil((RESEND_MS - (t - last)) / 1000));
      return answer(429, { success: false, message: `Please wait ${waitText(wait)} before asking for another code.`, retry_after: wait }, wait);
    }
    if (recent.length >= MAX_SENDS_PER_HOUR) {
      const first = Math.min(...recent.map((r) => r.at));
      const wait = Math.max(1, Math.ceil((HOUR_MS - (t - first)) / 1000));
      return answer(429, { success: false, message: `Too many codes were requested for this address. Try again in ${waitText(wait)}.`, retry_after: wait }, wait);
    }
  }
  const id = randomUUID();
  const code = String(randomInt(0, 10 ** CODE_LENGTH)).padStart(CODE_LENGTH, "0");
  try {
    await send([email], verificationCodeEmail({ code, minutes: VALID_MS / 60000, at: new Date(t).toISOString() }));
  } catch (e) {
    // The mailer's reason names neither the address nor the code (its subject carries the code, so not that either).
    console.warn(`EMAIL_VERIFICATION send failed: ${String(e?.message || "error").replace(/\d{6}/g, "******")}`);
    return reply(false, UNAVAILABLE, 503);
  }
  // The email is out: an older pending code for this address stops working.
  for (const r of records.values()) if (r.email === email && !r.verifiedAt && !r.supersededAt) r.supersededAt = t;
  records.set(id, { email, hash: hashCode(id, code), attempts: 0, at: t, verifiedAt: 0, supersededAt: 0 });
  return reply(true, "We sent a code to your email.", 200, {
    verification_id: id,
    status: "pending",
    resend_available_at: new Date(t + RESEND_MS).toISOString(),
    expires_in_seconds: VALID_MS / 1000,
  });
}

export function verifyEmailCode(verificationId, otp, { now = Date.now } = {}) {
  const id = String(verificationId ?? "").trim();
  const code = String(otp ?? "").trim();
  if (!id) return reply(false, "verification_id and otp are required", 400);
  if (!CODE_RE.test(code)) return reply(false, `Enter the ${CODE_LENGTH}-digit code.`, 400, { status: "pending" });
  const r = records.get(id);
  if (!r) return reply(false, "This verification was not found. Send a new code.", 404, { status: "not_found" });
  const status = statusOf(r, now());
  if (status === "verified") return reply(true, "Email address verified.", 200, { status: "verified", email: r.email });
  if (status !== "pending") return reply(false, DEAD[status][0], DEAD[status][1], { status });
  r.attempts += 1;
  const given = Buffer.from(hashCode(id, code)),
    kept = Buffer.from(r.hash);
  if (given.length === kept.length && timingSafeEqual(given, kept)) {
    r.verifiedAt = now();
    return reply(true, "Email address verified.", 200, { status: "verified", email: r.email });
  }
  const remaining = MAX_ATTEMPTS - r.attempts;
  if (remaining <= 0) return reply(false, DEAD.locked[0], DEAD.locked[1], { status: "locked" });
  return reply(false, "That code is not correct.", 400, { status: "pending", attempts_remaining: remaining });
}

export function emailCodeStatus(verificationId, { now = Date.now } = {}) {
  const r = records.get(String(verificationId ?? "").trim());
  if (!r) return reply(false, "This verification was not found.", 404, { status: "not_found" });
  return reply(true, undefined, 200, { status: statusOf(r, now()), email: r.email });
}

export const clearEmailCodes = () => records.clear();
