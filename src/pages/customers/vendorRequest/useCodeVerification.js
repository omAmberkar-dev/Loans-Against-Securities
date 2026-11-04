/*
 * Verifies a value (an email address, a phone number) with a 6-digit code sent to it. The
 * service is the source of truth: a code accepted is confirmed by its status endpoint. With
 * `poll`, the status is polled while a code is pending (an email's link may be opened on another
 * device). `verified` is only true for the exact value that was verified: change it and the
 * verification is dropped.
 *
 *   api        { send(value), verify(verificationId, otp), status(verificationId) }
 *   normalise  value → the form it is verified in
 *   dead       the service's terminal statuses → what to tell the user (all need a new code)
 */
import { useCallback, useEffect, useRef, useState } from "react";

const POLL_INTERVAL_MS = 4000;
const IDLE = { phase: "idle", target: "", verificationId: "", resendAt: 0, attemptsRemaining: null, error: "" };

/* `preVerified`: a value already verified when the request was first sent (the maker correcting a
   returned request). It counts as verified for as long as the field still holds that value; the
   "Change" button drops it. */
export function useCodeVerification(value, preVerified, { api, normalise, dead, poll = false }) {
  const current = normalise(value);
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

  // The verification belongs to one value; editing it makes the old one meaningless.
  useEffect(() => {
    if (state.target && state.target !== current) reset();
  }, [current, state.target, reset]);

  // Asks the service whether this verification is done.
  const confirm = useCallback(
    async (verificationId, forTarget) => {
      const token = requestToken.current;
      const result = await api.status(verificationId);
      if (token !== requestToken.current) return false;
      if (result.status === "verified") {
        setState((s) => ({ ...s, phase: "verified", target: forTarget, verificationId, error: "", attemptsRemaining: null }));
        return true;
      }
      if (dead[result.status]) setState({ ...IDLE, target: forTarget, error: dead[result.status] });
      return false;
    },
    [api, dead],
  );

  useEffect(() => {
    if (!poll || state.phase !== "pending") return undefined;
    const timer = setInterval(() => {
      confirm(state.verificationId, state.target).catch(() => {}); // a missed poll is retried
    }, POLL_INTERVAL_MS);
    return () => clearInterval(timer);
  }, [poll, state.phase, state.verificationId, state.target, confirm]);

  const send = async () => {
    const token = ++requestToken.current;
    setBusy(true);
    try {
      const result = await api.send(current);
      if (token !== requestToken.current) return;
      setState({
        ...IDLE,
        phase: "pending",
        target: current,
        verificationId: result.verification_id,
        resendAt: Date.parse(result.resend_available_at) || 0,
      });
    } catch (err) {
      if (token !== requestToken.current) return;
      setState((s) => ({
        ...s,
        target: current,
        error: err.message,
        resendAt: err.retryAfter ? Date.now() + err.retryAfter * 1000 : s.resendAt,
      }));
    } finally {
      if (token === requestToken.current) setBusy(false);
    }
  };

  const submitCode = async (otp) => {
    const token = ++requestToken.current;
    const { verificationId, target: forTarget } = state;
    setBusy(true);
    setState((s) => ({ ...s, error: "" }));
    try {
      await api.verify(verificationId, otp);
      // A 200 is not taken on trust: the status endpoint decides.
      const done = await confirm(verificationId, forTarget);
      if (!done && token === requestToken.current)
        setState((s) => (s.phase === "pending" ? { ...s, error: "Could not confirm the verification. Please try again." } : s));
    } catch (err) {
      if (token !== requestToken.current) return;
      const body = err.body;
      if (body?.status === "verified") await confirm(verificationId, forTarget).catch(() => {});
      else if (dead[body?.status]) setState({ ...IDLE, target: forTarget, error: dead[body.status] });
      else setState((s) => ({ ...s, error: err.message, attemptsRemaining: body?.attempts_remaining ?? s.attemptsRemaining }));
    } finally {
      if (token === requestToken.current) setBusy(false);
    }
  };

  const pre = Boolean(preVerified) && !preDropped && current === normalise(preVerified);
  const verified = pre || (state.phase === "verified" && state.target === current);
  return {
    verified,
    verificationId: verified && !pre ? state.verificationId : "",
    pending: state.phase === "pending" && state.target === current,
    busy,
    error: state.target === current ? state.error : "",
    attemptsRemaining: state.attemptsRemaining,
    resendAt: state.target === current ? state.resendAt : 0,
    send,
    submitCode,
    reset: change,
    restart: reset,
  };
}
