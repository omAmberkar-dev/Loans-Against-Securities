/*
 * Outbound calls of the Request vendor account screen: the shared-services API (email
 * verification, GSTIN lookup) and India Post's public PIN-code directory. Nothing here
 * stores anything. Every call resolves to { status, body, headers }, or to null when the
 * service could not be reached or answered something that is not JSON, so a caller decides
 * what that means for its own endpoint.
 */
import { sharedServicesAppId, sharedServicesUrl } from "../config.mjs";

const PINCODE_URL = "https://api.postalpincode.in/pincode";

async function call(url, { method = "GET", json, headers = {}, timeout = 15000 } = {}) {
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
  call(`${sharedServicesUrl}/api/email-verification${path}`, {
    ...options,
    headers: { "X-App-Id": sharedServicesAppId },
  });

export const sendVerification = (email) => verification("/send", { method: "POST", json: { email } });
export const verifyOtp = (verificationId, otp) =>
  verification("/verify-otp", { method: "POST", json: { verification_id: verificationId, otp } });
export const verificationStatus = (verificationId) =>
  verification(`/${encodeURIComponent(verificationId)}/status`);

export const verifyGstin = (gstin) =>
  call(`${sharedServicesUrl}/api/verify?${new URLSearchParams({ gstin })}`);

/* India Post's directory: only the 6-digit PIN code is sent. */
export const lookupPincode = (pin) => call(`${PINCODE_URL}/${pin}`, { timeout: 8000 });
