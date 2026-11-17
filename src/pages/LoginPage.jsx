import React, { useState } from "react";
import {
  ArrowRight,
  Eye,
  EyeOff,
  RefreshCw,
  AlertTriangle,
} from "lucide-react";
import fsLogo from "../assets/fs-logo.png";
import { CreatorBrand } from "../components/CreatorBrand.jsx";
import { signIn } from "../api/endpoints.js";
import { Button } from "../components/Button.jsx";
import { Field } from "../components/Field.jsx";
import { flagFieldSoon } from "../utils/fieldFocus.js";
// Matches the DSA visual demo captcha; this is not a server-side security control.
const ErrorBox = ({ error }) =>
  error ? (
    <div className="error" role="alert">
      {error}
    </div>
  ) : null;
// Upper and lower case, so the code is case-sensitive (human, 2026-11-05); no look-alikes (I l 1, O o 0).
const CAPTCHA_CHARS = "ABCDEFGHJKLMNPQRSTUVWXYZabcdefghjkmnpqrstuvwxyz23456789";
const newCaptcha = () =>
  Array.from(
    { length: 5 },
    () => CAPTCHA_CHARS[Math.floor(Math.random() * CAPTCHA_CHARS.length)],
  ).join("");
// The captcha is drawn in the text colour at five strengths, so it follows the theme.
const INK = [1, 0.78, 0.9, 0.7, 0.84];
function Captcha({ code, onRefresh }) {
  const jitter = (i, seed) => ((code.charCodeAt(i) * seed) % 100) / 100;
  return (
    <div className="captcha">
      <svg
        className="captcha-art"
        viewBox="0 0 150 42"
        role="img"
        aria-label={"Captcha characters: " + code.split("").join(" ")}
      >
        {[0, 1, 2].map((i) => (
          <line
            key={i}
            x1="0"
            y1={7 + jitter(i, 37) * 27}
            x2="150"
            y2={6 + jitter(i, 71) * 28}
            stroke="currentColor"
            strokeOpacity="0.28"
            strokeWidth="1"
          />
        ))}
        {code.split("").map((ch, i) => (
          <text
            key={i}
            x={15 + i * 27}
            y={29 + jitter(i, 53) * 6}
            fontSize={20 + jitter(i, 29) * 5}
            fontWeight="700"
            fill="currentColor"
            fillOpacity={INK[i % INK.length]}
            transform={`rotate(${(jitter(i, 61) * 28 - 14).toFixed(1)} ${15 + i * 27} 24)`}
          >
            {ch}
          </text>
        ))}
      </svg>
      <button
        type="button"
        className="captcha-refresh"
        onClick={onRefresh}
        aria-label="Get a new captcha code"
        data-tip="Get a new captcha code"
      >
        <RefreshCw size={15} />
      </button>
    </div>
  );
}
export function LoginPage({ onLogin }) {
  const [username, setUsername] = useState("maker"),
    [password, setPassword] = useState(""),
    [show, setShow] = useState(false),
    [busy, setBusy] = useState(false),
    [error, setError] = useState(""),
    // The field the error is about: username, password or captcha.
    [bad, setBad] = useState("");
  const [captcha, setCaptcha] = useState(newCaptcha),
    [captchaInput, setCaptchaInput] = useState("");
  const refreshCaptcha = () => {
    setCaptcha(newCaptcha());
    setCaptchaInput("");
  };
  async function submit(e) {
    e.preventDefault();
    const form = e.currentTarget;
    const fail = (field, message) => {
      setBad(field);
      setError(message);
      flagFieldSoon(field, form);
    };
    if (!username.trim()) return fail("username", "Enter your username.");
    if (!password) return fail("password", "Enter your password.");
    if (!captchaInput.trim()) return fail("captcha", "Enter the captcha code shown in the picture.");
    // Exactly as shown: case-sensitive.
    if (captchaInput.trim() !== captcha) {
      refreshCaptcha();
      return fail("captcha", "The captcha code does not match. Type the new code shown.");
    }
    setBusy(true);
    setError("");
    setBad("");
    try {
      onLogin((await signIn(username.trim(), password)).user);
    } catch (err) {
      setError(
        err.status >= 500 || !err.status
          ? `Could not sign in: ${err.message}`
          : err.message,
      );
      setBad(err.field || "");
      if (err.field) flagFieldSoon(err.field, form);
      refreshCaptcha();
    } finally {
      setBusy(false);
    }
  }
  return (
    <main className="login">
      <section className="login-pitch">
        <div className="brand light">
          <img src={fsLogo} alt="" className="login-mark" />
          <div>
            <strong>LAS Central</strong>
            <small>Lending & collateral operations</small>
          </div>
        </div>
        <div className="pitch-body">
          <span className="login-kicker">Loan Against Securities</span>
          <h1>
            Unlock liquidity.
            <br />
            Keep the portfolio intact.
          </h1>
          <p>
            A borrower pledges shares or mutual fund units and draws against
            them instead of selling. LAS Central prices that collateral every
            day, sets drawing power from it, carries the pledge through the
            depository, and services the loan to closure.
          </p>
          <div className="login-benefits">
            {[
              /* The headline word is set at 22px, so it stays one short token and
                 the substance goes in the line beneath it. */
              ["Collateral", "Drawing power from daily LTV"],
              ["Depository", "NSDL & CDSL pledge lifecycle"],
              ["Independent", "Maker, checker and operations"],
            ].map(([title, detail]) => (
              <div key={title}>
                <b>{title}</b>
                <small>{detail}</small>
              </div>
            ))}
          </div>
          <div className="login-flow">
            <p>From onboarding to closure</p>
            <ol>
              {[
                ["01", "Onboard", "KYC, dedupe and SAP customer"],
                ["02", "Sanction", "Limit against eligible cover"],
                ["03", "Pledge", "Depository confirms the cover"],
                ["04", "Service", "Draw, bill, monitor margin, close"],
              ].map(([n, t, d]) => (
                <li key={n}>
                  <i aria-hidden="true" />
                  <span>{n}</span>
                  <b>{t}</b>
                  <small>{d}</small>
                </li>
              ))}
            </ol>
          </div>
          <div className="login-capabilities">
            {[
              ["Onboarding", ["Document review", "Operations sign-off"]],
              ["Collateral", ["Approved securities", "Daily LTV monitoring"]],
              ["Servicing", ["Receipt allocation", "Margin and closure"]],
            ].map(([group, items]) => (
              <div key={group}>
                <b>{group}</b>
                <span>
                  {items.map((item) => (
                    <small key={item}>{item}</small>
                  ))}
                </span>
              </div>
            ))}
          </div>
        </div>
        <footer>
          LAS Central <span>Customer Onboarding & Lending Operations</span>
        </footer>
      </section>
      <section className="login-panel">
        <form onSubmit={submit} className="login-card" noValidate>
          <h2>Welcome back</h2>
          <p>Sign In To Continue To LAS Central.</p>
          <span className="login-rule" aria-hidden="true" />
          <Field
            label="Username"
            field="username"
            className={bad === "username" ? "has-error" : ""}
            value={username}
            onChange={(e) => (setUsername(e.target.value), bad === "username" && setBad(""))}
            autoComplete="username"
            aria-invalid={bad === "username"}
            required
          />
          <Field label="Password" field="password" className={bad === "password" ? "has-error" : ""}>
            <div className="password-control">
              <input
                type={show ? "text" : "password"}
                value={password}
                onChange={(e) => (setPassword(e.target.value), bad === "password" && setBad(""))}
                aria-invalid={bad === "password"}
                placeholder="Enter your password"
                autoComplete="current-password"
                required
              />
              <button
                type="button"
                onClick={() => setShow(!show)}
                aria-label={show ? "Hide password" : "Show password"}
              >
                {show ? <EyeOff size={18} /> : <Eye size={18} />}
              </button>
            </div>
          </Field>
          <div className={"field" + (bad === "captcha" ? " has-error" : "")} data-field="captcha">
            <span>
              Captcha (case-sensitive)<b> *</b>
            </span>
            <div className="captcha-row">
              <Captcha code={captcha} onRefresh={refreshCaptcha} />
              <input
                value={captchaInput}
                onChange={(e) => (setCaptchaInput(e.target.value), bad === "captcha" && setBad(""))}
                aria-invalid={bad === "captcha"}
                placeholder="Enter the code"
                aria-label="Captcha code"
                autoComplete="off"
                spellCheck="false"
                autoCapitalize="off"
                autoCorrect="off"
                maxLength={5}
                required
              />
            </div>
          </div>
          <ErrorBox error={error} />
          <Button loading={busy}>
            {busy ? "Signing in…" : "Sign in"}
            {!busy && <ArrowRight size={18} />}
          </Button>
          <div className="demo-login">
            <span>Local demonstration</span>
            <p>Choose a role to explore the workflow.</p>
            <div>
              {["maker", "checker", "operations", "auditor", "admin"].map(
                (role) => (
                  <button
                    type="button"
                    className={username === role ? "active" : ""}
                    onClick={() => {
                      setUsername(role);
                      setPassword("LasDemo!2026");
                    }}
                    key={role}
                  >
                    {role}
                  </button>
                ),
              )}
            </div>
            <small>
              Demo password: <code>LasDemo!2026</code>
            </small>
          </div>
          <div className="login-note live">
            <AlertTriangle size={15} /> SAP live · Connected accounting
          </div>
        </form>
        <CreatorBrand />
      </section>
    </main>
  );
}
