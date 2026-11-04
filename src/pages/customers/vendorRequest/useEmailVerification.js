/*
 * Verifies an email address with a 6-digit code, or with the link in the same email. Whichever
 * happens first wins, so while a code is pending the status is polled (the link may be opened
 * on another device). `verified` is only true for the exact address that was verified: change
 * the email and the verification is dropped. The lifecycle is useCodeVerification's.
 */
import {
  getEmailVerificationStatus,
  sendEmailVerification,
  verifyEmailOtp,
} from "../../../api/endpoints.js";
import { useCodeVerification } from "./useCodeVerification.js";

/* Terminal statuses from the service, with what to tell the user. All need a fresh email. */
const DEAD_STATUS_MESSAGES = {
  expired: "This code has expired. Send a new one.",
  locked: "Too many incorrect attempts. Send a new code.",
  superseded: "A newer email was sent. Use the latest one, or send a new code.",
};
const API = { send: sendEmailVerification, verify: verifyEmailOtp, status: getEmailVerificationStatus };
const normalise = (email) => String(email ?? "").trim().toLowerCase();

export const useEmailVerification = (email, preVerified = "") =>
  useCodeVerification(email, preVerified, { api: API, normalise, dead: DEAD_STATUS_MESSAGES, poll: true });
