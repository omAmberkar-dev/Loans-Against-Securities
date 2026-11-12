/*
 * Since 2026-11-12 (human: "directly hitting" the portal's way) LAS sends and checks the code ITSELF
 * when SHARED_SERVICE_API_KEY is set (phone-otp.mjs: the portal's own rules, the shared WhatsApp
 * service), so Send code does not depend on the portal's backend running. Without the key it relays
 * to the portal as below.
 *
 * WhatsApp phone verification for Request customer account (human, 2026-11-04): the Customer
 * Onboarding portal's own API (supplier-portal-backend/phone_verification.py), relayed by this
 * server, so there is one implementation of it. The portal owns the code: it makes it, keeps
 * only a keyed hash, sends it with the approved WhatsApp template through the shared service,
 * and enforces expiry (10 minutes), attempts (5), resend (60 s) and sends per hour (5). LAS
 * never sees a code.
 *
 *   POST {PORTAL_API_URL}/vendors/phone-verification/send        { phone }  E.164, "+919876543210"
 *   POST {PORTAL_API_URL}/vendors/phone-verification/verify-otp  { verification_id, otp }
 *   GET  {PORTAL_API_URL}/vendors/phone-verification/{id}/status
 *
 * The status answer does not name the phone, so this server records which phone each code it
 * asked for was sent to; submit checks both (vendor-request.mjs phoneVerificationProblem). The
 * record is in memory: after a restart the maker verifies the number again. Each call resolves
 * to { status, body, headers }, or null when the portal is not configured or did not answer.
 */
import { portalApiUrl } from "../config.mjs";
import { call } from "./shared-services.mjs";
import { codePhone, codeStatus, sendCode, verifyCode, whatsappConfigured } from "./phone-otp.mjs";

const KEEP_MS = 24 * 60 * 60 * 1000;
// The portal waits up to 30 s for WhatsApp before it answers a send.
const SEND_TIMEOUT_MS = 35000;
const sentTo = new Map(); // verification id → { phone, at }

const url = (path) => `${portalApiUrl}/vendors/phone-verification${path}`;

export async function sendPhoneCode(phone) {
  if (whatsappConfigured()) return sendCode(phone);
  if (!portalApiUrl) return null;
  const answer = await call(url("/send"), { method: "POST", json: { phone }, timeout: SEND_TIMEOUT_MS });
  const id = answer?.status === 200 && answer.body?.verification_id;
  if (id) {
    const now = Date.now();
    for (const [key, sent] of sentTo) if (now - sent.at > KEEP_MS) sentTo.delete(key);
    sentTo.set(String(id), { phone, at: now });
  }
  return answer;
}

export const verifyPhoneCode = (verificationId, otp) =>
  whatsappConfigured()
    ? Promise.resolve(verifyCode(verificationId, otp))
    : portalApiUrl
      ? call(url("/verify-otp"), { method: "POST", json: { verification_id: verificationId, otp } })
      : Promise.resolve(null);

export const phoneVerificationStatus = (verificationId) =>
  whatsappConfigured()
    ? Promise.resolve(codeStatus(verificationId))
    : portalApiUrl
      ? call(url(`/${encodeURIComponent(verificationId)}/status`))
      : Promise.resolve(null);

/* The phone this server sent `verificationId`'s code to (itself, or through the portal), or "". */
export const phoneSentTo = (verificationId) => codePhone(verificationId) || sentTo.get(String(verificationId))?.phone || "";
