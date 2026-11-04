/*
 * Verifies the customer's phone number with a 6-digit code sent on WhatsApp (human, 2026-11-04):
 * the Customer Onboarding portal's phone verification, relayed by LAS's server
 * (server/integrations/phone-verification.mjs). The number is verified whole, E.164
 * ("+919876543210"); change the number or its country code and the verification is dropped.
 */
import {
  getPhoneVerificationStatus,
  sendPhoneVerification,
  verifyPhoneOtp,
} from "../../../api/endpoints.js";
import { joinPhone } from "../../../../server/services/vendor-request-rules.mjs";
import { useCodeVerification } from "./useCodeVerification.js";

/* The portal's terminal statuses (phone_verification.py DEAD_MESSAGES). All need a new code. */
const DEAD_STATUS_MESSAGES = {
  expired: "This code has expired. Send a new one.",
  locked: "Too many incorrect attempts. Send a new code.",
  superseded: "A newer code was sent. Use the latest one, or send a new code.",
};
const API = { send: sendPhoneVerification, verify: verifyPhoneOtp, status: getPhoneVerificationStatus };
const normalise = (phone) => String(phone ?? "").replace(/[\s-]/g, "");

/* `code` + `number` as the form holds them; `preVerified`: a returned request's phone as sent. */
export function usePhoneVerification(code, number, preVerified = "") {
  const digits = String(number ?? "").replace(/\s/g, "");
  return useCodeVerification(digits ? joinPhone(code, digits) : "", preVerified, { api: API, normalise, dead: DEAD_STATUS_MESSAGES });
}
