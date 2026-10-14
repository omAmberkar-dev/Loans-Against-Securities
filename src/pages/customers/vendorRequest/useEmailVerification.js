/*
 * Verifies an email address with a 6-digit code, or with the link in the same email. Whichever
 * happens first wins, so while a code is pending the status is polled (the link may be opened
 * on another device). `verified` is only true for the exact address that was verified: change
 * the email and the verification is dropped.
 */
import { useCallback, useEffect, useRef, useState } from "react";
import {
  getEmailVerificationStatus,
  sendEmailVerification,
  verifyEmailOtp,
} from "../../../api/endpoints.js";

const POLL_INTERVAL_MS = 4000;
const IDLE = { phase: "idle", email: "", verificationId: "", resendAt: 0, attemptsRemaining: null, error: "" };

/* Terminal statuses from the service, with what to tell the user. All need a fresh email. */
const DEAD_STATUS_MESSAGES = {
  expired: "This code has expired. Send a new one.",
  locked: "Too many incorrect attempts. Send a new code.",
  superseded: "A newer email was sent. Use the latest one, or send a new code.",
};

const normalise = (email) => String(email ?? "").trim().toLowerCase();

/* `preVerified`: an address already verified when the request was first sent (the maker correcting a
   returned request). It counts as verified for as long as the field still holds that address; the
   "Change" button drops it. */
export function useEmailVerification(email, preVerified = "") {
  const current = normalise(email);
  const [preDropped, setPreDropped] = useState(false);
  const [state, setState] = useState(IDLE);
  const [busy, setBusy] = useState(false);
  const requestToken = useRef(0);

  const reset = useCallback(() => {
    requestToken.current += 1;
    setBusy(false);
    setState(IDLE);
  }, []);
  const change = useCallback(() => {
    setPreDropped(true);
    reset();
  }, [reset]);

  // The verification belongs to one address; editing it makes the old one meaningless.
  useEffect(() => {
    if (state.email && state.email !== current) reset();
  }, [current, state.email, reset]);

  // Asks the service (the source of truth) whether this verification is done.
  const confirm = useCallback(async (verificationId, forEmail) => {
    const token = requestToken.current;
    const result = await getEmailVerificationStatus(verificationId);
    if (token !== requestToken.current) return false;
    if (result.status === "verified") {
      setState((s) => ({ ...s, phase: "verified", email: forEmail, verificationId, error: "", attemptsRemaining: null }));
      return true;
    }
    if (DEAD_STATUS_MESSAGES[result.status])
      setState({ ...IDLE, email: forEmail, error: DEAD_STATUS_MESSAGES[result.status] });
    return false;
  }, []);

  useEffect(() => {
    if (state.phase !== "pending") return undefined;
    const timer = setInterval(() => {
      confirm(state.verificationId, state.email).catch(() => {}); // a missed poll is retried
    }, POLL_INTERVAL_MS);
    return () => clearInterval(timer);
  }, [state.phase, state.verificationId, state.email, confirm]);

  const send = async () => {
    const token = ++requestToken.current;
    setBusy(true);
    try {
      const result = await sendEmailVerification(current);
      if (token !== requestToken.current) return;
      setState({
        ...IDLE,
        phase: "pending",
        email: current,
        verificationId: result.verification_id,
        resendAt: Date.parse(result.resend_available_at) || 0,
      });
    } catch (err) {
      if (token !== requestToken.current) return;
      setState((s) => ({
        ...s,
        email: current,
        error: err.message,
        resendAt: err.retryAfter ? Date.now() + err.retryAfter * 1000 : s.resendAt,
      }));
    } finally {
      if (token === requestToken.current) setBusy(false);
    }
  };

  const submitCode = async (otp) => {
    const token = ++requestToken.current;
    const { verificationId, email: forEmail } = state;
    setBusy(true);
    setState((s) => ({ ...s, error: "" }));
    try {
      await verifyEmailOtp(verificationId, otp);
      // A 200 is not taken on trust: the status endpoint decides.
      const done = await confirm(verificationId, forEmail);
      if (!done && token === requestToken.current)
        setState((s) => (s.phase === "pending" ? { ...s, error: "Could not confirm the verification. Please try again." } : s));
    } catch (err) {
      if (token !== requestToken.current) return;
      const body = err.body;
      if (body?.status === "verified") await confirm(verificationId, forEmail).catch(() => {});
      else if (DEAD_STATUS_MESSAGES[body?.status])
        setState({ ...IDLE, email: forEmail, error: DEAD_STATUS_MESSAGES[body.status] });
      else
        setState((s) => ({ ...s, error: err.message, attemptsRemaining: body?.attempts_remaining ?? s.attemptsRemaining }));
    } finally {
      if (token === requestToken.current) setBusy(false);
    }
  };

  const pre = Boolean(preVerified) && !preDropped && current === normalise(preVerified);
  const verified = pre || (state.phase === "verified" && state.email === current);
  return {
    verified,
    verificationId: verified && !pre ? state.verificationId : "",
    pending: state.phase === "pending" && state.email === current,
    busy,
    error: state.email === current ? state.error : "",
    attemptsRemaining: state.attemptsRemaining,
    resendAt: state.email === current ? state.resendAt : 0,
    send,
    submitCode,
    reset: change,
    restart: reset,
  };
}
