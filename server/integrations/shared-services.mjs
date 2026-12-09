/*
 * Outbound calls of the Request vendor account screen: the shared-services API (email
 * verification, unless LAS sends the code itself: email-otp.mjs; PAN, GSTIN and Aadhaar are identity-verification.mjs) and India Post's public PIN-code directory. Nothing here
 * stores anything. Every call resolves to { status, body, headers }, or to null when the
 * service could not be reached or answered something that is not JSON, so a caller decides
 * what that means for its own endpoint.
 */
import { sharedServicesAppId, sharedServicesUrl } from "../config.mjs";
import { emailCodeStatus, sendEmailCode, verifyEmailCode } from "./email-otp.mjs";
import { smtpConfigured } from "./mailer.mjs";

const PINCODE_URL = "https://api.postalpincode.in/pincode";

export async function call(url, { method = "GET", json, headers = {}, timeout = 15000 } = {}) {
  try {
    const r = await fetch(url, {
      method,
      headers: { ...(json ? { "Content-Type": "application/json" } : {}), ...headers },
      body: json ? JSON.stringify(json) : undefined,
      signal: AbortSignal.timeout(timeout),
    });
    const body = await r.json().catch(() => undefined);
    return body === undefined ? null : { status: r.status, body, headers: r.headers };
  } catch {
    // Never log the request: a verification call carries the one-time code.
    return null;
  }
}

/* The email-verification service names this application in X-App-Id; kept in one place for when
   the service switches on authentication. */
const verification = (path, options) =>
  call(`${sharedServicesUrl()}/api/email-verification${path}`, {
    ...options,
    headers: { "X-App-Id": sharedServicesAppId },
  });

/* Who sends the email-verification code (2026-11-17): LAS itself, in its own LAS Central email
   (email-otp.mjs), whenever its SMTP mailbox is set up; the shared service (its own template) only
   without one, or when EMAIL_VERIFICATION_VIA=shared forces it. Same answers either way. */
const lasSendsCodes = () => smtpConfigured() && String(process.env.EMAIL_VERIFICATION_VIA || "").trim().toLowerCase() !== "shared";

export const sendVerification = (email) =>
  lasSendsCodes() ? sendEmailCode(email) : verification("/send", { method: "POST", json: { email } });
export const verifyOtp = (verificationId, otp) =>
  lasSendsCodes()
    ? Promise.resolve(verifyEmailCode(verificationId, otp))
    : verification("/verify-otp", { method: "POST", json: { verification_id: verificationId, otp } });
export const verificationStatus = (verificationId) =>
  lasSendsCodes() ? Promise.resolve(emailCodeStatus(verificationId)) : verification(`/${encodeURIComponent(verificationId)}/status`);

/* India Post's directory: only the 6-digit PIN code is sent. */
export const lookupPincode = (pin) => call(`${PINCODE_URL}/${pin}`, { timeout: 8000 });
