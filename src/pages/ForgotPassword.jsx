/*
 * Forgot password (human, 2026-12-11), on the sign-in page. Two steps: the user id, then the six-digit code that went to
 * the email address SAP holds for the user, with a new password. The new password is saved in SAP's users table
 * (server/controllers/profile.controller.mjs). A blocked or disabled user is not unblocked by it: an administrator does that.
 */
import React, { useState } from "react";
import { ArrowRight, Eye, EyeOff, KeyRound } from "lucide-react";
import { forgotPassword, resetPassword } from "../api/endpoints.js";
import { Button } from "../components/Button.jsx";
import { Field } from "../components/Field.jsx";

const MIN_PASSWORD = 8;

function Secret({ label, value, onChange, autoComplete }) {
  const [show, setShow] = useState(false);
  return (
    <Field label={label}>
      <div className="lp-password">
        <input type={show ? "text" : "password"} value={value} onChange={onChange} autoComplete={autoComplete} required />
        <button type="button" onClick={() => setShow(!show)} aria-label={show ? "Hide password" : "Show password"}>
          {show ? <EyeOff size={18} /> : <Eye size={18} />}
        </button>
      </div>
    </Field>
  );
}

export function ForgotPassword({ initialUsername = "", onBack }) {
  const [step, setStep] = useState("user"); // "user" | "code" | "done"
  const [username, setUsername] = useState(initialUsername);
  const [verificationId, setVerificationId] = useState("");
  const [code, setCode] = useState("");
  const [next, setNext] = useState("");
  const [again, setAgain] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [info, setInfo] = useState("");

  const sendCode = async (e) => {
    e?.preventDefault();
    if (!username.trim()) return setError("Enter your user id.");
    setBusy(true);
    setError("");
    try {
      const r = await forgotPassword(username.trim());
      setVerificationId(r.verificationId);
      setInfo(r.message);
      setStep("code");
    } catch (err) {
      setError(err.message || String(err));
    } finally {
      setBusy(false);
    }
  };

  const reset = async (e) => {
    e.preventDefault();
    if (!/^\d{6}$/.test(code.trim())) return setError("Enter the six-digit code from the email.");
    if (next.length < MIN_PASSWORD) return setError(`The new password needs at least ${MIN_PASSWORD} characters.`);
    if (next !== again) return setError("The two new passwords do not match.");
    setBusy(true);
    setError("");
    try {
      await resetPassword(verificationId, code.trim(), next);
      setStep("done");
    } catch (err) {
      setError(err.message || String(err));
    } finally {
      setBusy(false);
    }
  };

  return (
    <form onSubmit={step === "user" ? sendCode : reset} className="lp-card" noValidate>
      <span className="lp-lock">
        <KeyRound size={22} />
      </span>
      <h2>Forgot password</h2>
      {step === "user" && <p className="lp-sub">Enter your user id. We email a code to the address kept for it.</p>}
      {step === "code" && <p className="lp-sub">{info}</p>}
      {step === "done" && <p className="lp-sub">Your password is changed. Sign in with the new one.</p>}
      <span className="lp-rule" aria-hidden="true" />

      {step === "user" && (
        <Field label="Username" field="username" value={username} onChange={(e) => setUsername(e.target.value)} autoComplete="username" required />
      )}
      {step === "code" && (
        <>
          <Field label="Code" field="code" value={code} onChange={(e) => setCode(e.target.value)} inputMode="numeric" maxLength={6} autoComplete="one-time-code" required />
          <Secret label="New password" value={next} onChange={(e) => setNext(e.target.value)} autoComplete="new-password" />
          <Secret label="Repeat the new password" value={again} onChange={(e) => setAgain(e.target.value)} autoComplete="new-password" />
        </>
      )}

      {error && (
        <div className="lp-error" role="alert">
          {error}
        </div>
      )}

      {step === "user" && (
        <Button loading={busy} className="primary_button">
          {busy ? "Sending…" : "Send code"}
          {!busy && <ArrowRight size={18} />}
        </Button>
      )}
      {step === "code" && (
        <>
          <Button loading={busy} className="primary_button">
            {busy ? "Saving…" : "Set new password"}
            {!busy && <ArrowRight size={18} />}
          </Button>
          <button type="button" className="lp-link" onClick={sendCode} disabled={busy}>
            Send a new code
          </button>
        </>
      )}
      <button type="button" className="lp-link" onClick={onBack}>
        {step === "done" ? "Back to sign in" : "Cancel"}
      </button>
    </form>
  );
}
