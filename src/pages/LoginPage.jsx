import React, { useState, useEffect } from "react";
import {
  ArrowRight,
  ShieldCheck,
  Eye,
  EyeOff,
  RefreshCw,
  AlertTriangle,
} from "lucide-react";
import fsLogo from "../assets/fs-logo.png";
import { getHealth, signIn } from "../api/endpoints.js";
import { Button } from "../components/Button.jsx";
import { Field } from "../components/Field.jsx";
// Matches the DSA visual demo captcha; this is not a server-side security control.
const ErrorBox = ({ error }) =>
  error ? (
    <div className="error" role="alert">
      {error}
    </div>
  ) : null;
const CAPTCHA_CHARS = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
const newCaptcha = () =>
  Array.from(
    { length: 5 },
    () => CAPTCHA_CHARS[Math.floor(Math.random() * CAPTCHA_CHARS.length)],
  ).join("");
const INK = ["#1d3f66", "#0a6ed1", "#2a5d8f", "#164a7d", "#3a6ea5"];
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
            stroke="#a9c0d6"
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
            fill={INK[i % INK.length]}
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
    [error, setError] = useState("");
  const [captcha, setCaptcha] = useState(newCaptcha),
    [captchaInput, setCaptchaInput] = useState("");
  // The mode is not known until /api/health answers, and claiming "no live postings" on a live
  // system is the one wrong answer here — so say nothing about postings until it replies.
  const [sapMode, setSapMode] = useState("");
  useEffect(() => {
    let current = true;
    getHealth()
      .then((h) => {
        if (current) setSapMode(h.mode);
      })
      .catch(() => {});
    return () => {
      current = false;
    };
  }, []);
  const refreshCaptcha = () => {
    setCaptcha(newCaptcha());
    setCaptchaInput("");
  };
  async function submit(e) {
    e.preventDefault();
    if (captchaInput.trim().toUpperCase() !== captcha) {
      setError("That captcha code does not match. Please try the new code.");
      refreshCaptcha();
      return;
    }
    setBusy(true);
    setError("");
    try {
      onLogin((await signIn(username, password)).user);
    } catch (e) {
      setError(e.message);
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
        <form onSubmit={submit} className="login-card">
          <h2>Welcome back</h2>
          <p>Sign In To Continue To LAS Central.</p>
          <span className="login-rule" aria-hidden="true" />
          <Field
            label="Username"
            value={username}
            onChange={(e) => setUsername(e.target.value)}
            autoComplete="username"
            required
          />
          <Field label="Password">
            <div className="password-control">
              <input
                type={show ? "text" : "password"}
                value={password}
                onChange={(e) => setPassword(e.target.value)}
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
          <div className="field">
            <span>
              Captcha<b> *</b>
            </span>
            <div className="captcha-row">
              <Captcha code={captcha} onRefresh={refreshCaptcha} />
              <input
                value={captchaInput}
                onChange={(e) => setCaptchaInput(e.target.value)}
                placeholder="Enter the code"
                aria-label="Captcha code"
                autoComplete="off"
                spellCheck="false"
                maxLength={5}
                required
              />
            </div>
          </div>
          <ErrorBox error={error} />
          <Button disabled={busy}>
            {busy ? "Signing in…" : "Sign in"}
            <ArrowRight size={18} />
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
          <div className={"login-note" + (sapMode === "live" ? " live" : "")}>
            {sapMode === "live" ? (
              <AlertTriangle size={15} />
            ) : (
              <ShieldCheck size={15} />
            )}{" "}
            {sapMode === "live"
              ? "SAP live · Connected accounting"
              : sapMode === "simulation"
                ? "SAP simulation · No live postings"
                : "Checking SAP connection…"}
          </div>
        </form>
      </section>
    </main>
  );
}
