import React, { useState } from "react";
import {
  AlertTriangle,
  ArrowRight,
  Eye,
  EyeOff,
  Lock,
  Moon,
  RefreshCw,
  ShieldCheck,
  Sun,
} from "lucide-react";
import { switchTheme } from "../utils/themeTransition.js";
import FourthSignalMark from "../components/FourthSignalMark.jsx";
import { Illustration } from "../components/Illustration.jsx";
import { LoginPreview } from "../components/LoginPreview.jsx";
import { signIn } from "../api/endpoints.js";
import { SapBridgeChip } from "../sap/SapBridgeChip.jsx";
import { BRIDGE_PROMPT_EVENT, fetchBridgeStatus, readBridgeEmail } from "../sap/bridge.js";
import { Button } from "../components/Button.jsx";
import { Field } from "../components/Field.jsx";
import { ForgotPassword } from "./ForgotPassword.jsx";
import { flagFieldSoon } from "../utils/fieldFocus.js";
import "../styles/loginPage.css";

const ErrorBox = ({ error }) =>
  error ? (
    <div className="lp-error" role="alert">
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
    <div className="lp-captcha">
      <svg
        className="lp-captcha-art"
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
        className="lp-captcha-refresh"
        onClick={onRefresh}
        aria-label="Get a new captcha code"
        data-tip="Get a new captcha code"
      >
        <RefreshCw size={15} />
      </button>
    </div>
  );
}

const highlights = [
  ["Collateral", "Drawing power from daily LTV"],
  ["Depository", "NSDL & CDSL pledge lifecycle"],
  ["Independent", "Maker and checker, never the same person"],
];

const lifecycle = [
  ["01", "Onboard", "KYC, dedupe and SAP customer"],
  ["02", "Sanction", "Limit against eligible cover"],
  ["03", "Pledge", "Depository confirms the cover"],
  ["04", "Service", "Draw, bill, monitor margin, close"],
];

const previewRows = [
  ["Pledge P-2041", "Collateral", "Confirmed"],
  ["Drawdown D-7718", "Disbursement", "Approved"],
  ["Receipt R-0932", "Allocation", "Pending"],
];

/* Day / night switch, floating top right as in Customer Central's sign-in (it has no top bar here).
   Same circular reveal from the button as the navbar's toggle (utils/themeTransition.js). */
function ThemeSwitch({ theme, setTheme }) {
  const dark = theme === "dark";
  return (
    <button
      type="button"
      className="icon-button theme-toggle"
      aria-pressed={dark}
      aria-label={dark ? "Day" : "Night"}
      data-tip={dark ? "Switch to day mode" : "Switch to night mode"}
      onClick={(e) => {
        const r = e.currentTarget.getBoundingClientRect();
        switchTheme(dark ? "light" : "dark", setTheme, {
          x: r.left + r.width / 2,
          y: r.top + r.height / 2,
        });
      }}
    >
      {dark ? <Sun size={17} /> : <Moon size={17} />}
    </button>
  );
}

export function LoginPage({ onLogin, theme = "light", setTheme, notice = "" }) {
  const [username, setUsername] = useState("maker"),
    [password, setPassword] = useState(""),
    [show, setShow] = useState(false),
    [forgot, setForgot] = useState(false),
    [busy, setBusy] = useState(false),
    // Why the user is here again, when the session ended (idle for 30 minutes, or the 8-hour limit).
    [error, setError] = useState(notice),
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
    // Sign-in itself calls SAP, which goes through the person's SAP Bridge only when the chip has an email.
    // The chip shows only when this backend has a bridge, so ask the same status endpoint before blocking.
    if (!readBridgeEmail() && (await fetchBridgeStatus(null)) !== "unavailable") {
      window.dispatchEvent(new Event(BRIDGE_PROMPT_EVENT));
      return fail("", "Enter your SAP Bridge email (top right) before signing in.");
    }
    if (!captchaInput.trim())
      return fail("captcha", "Enter the captcha code shown in the picture.");
    // Exactly as shown: case-sensitive.
    if (captchaInput.trim() !== captcha) {
      refreshCaptcha();
      return fail(
        "captcha",
        "The captcha code does not match. Type the new code shown.",
      );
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
    <main className="lp">
      {/* The SAP Bridge chip must be reachable before sign-in: the sign-in check itself calls SAP,
          and it only carries X-Bridge-User once an email is set here. */}
      <div className="lp-theme">
        <SapBridgeChip />
        {setTheme && <ThemeSwitch theme={theme} setTheme={setTheme} />}
      </div>
      <section className="lp-intro">
        <div className="lp-brand">
          <FourthSignalMark className="lp-brand-mark" />
          <div>
            <strong>LAS Central</strong>
            <small>Lending &amp; collateral operations</small>
          </div>
        </div>

        {/* <span className="lp-pill">
          <i aria-hidden="true" />
          Loan Against Securities · Daily LTV · NSDL &amp; CDSL
        </span>*/}

        <h1>
          Unlock liquidity.
          <span>Keep the portfolio intact.</span>
        </h1>

        <p className="lp-lede">
          A borrower pledges shares or mutual fund units and draws against them
          instead of selling. LAS Central prices that collateral every day, sets
          drawing power from it, carries the pledge through the depository, and
          services the loan to closure.
        </p>

        <ul className="lp-checks">
          {highlights.map(([title, detail]) => (
            <li key={title}>
              <strong>{title}</strong>
              <span>{detail}</span>
            </li>
          ))}
        </ul>

        {/* The portal's own components with made-up data, the screens taking turns (components/LoginPreview.jsx). */}
        <LoginPreview />

        <div className="lp-hero">
          <div className="lp-cycle" aria-hidden="true">
            <span>From Onboarding to Closure</span>
            {lifecycle.map(([number, title]) => (
              <b key={number}>
                <i>{number}</i> {title}
              </b>
            ))}
          </div>
          <Illustration name="collateral" size={130} />
        </div>

        {/* <div className="lp-intro-foot">
          <span>LAS Central</span>
          <span>Customer Onboarding &amp; Lending Operations</span>
        </div>*/}
      </section>

      <section className="lp-panel">
        {forgot ? (
          <ForgotPassword initialUsername={username} onBack={() => setForgot(false)} />
        ) : (
        <form onSubmit={submit} className="lp-card" noValidate>
          <span className="lp-lock">
            <Lock size={22} />
          </span>
          <h2>Welcome</h2>
          <p className="lp-sub">Sign in to continue to LAS Central.</p>
          <span className="lp-rule" aria-hidden="true" />

          <Field
            label="Username"
            field="username"
            className={bad === "username" ? "has-error" : ""}
            value={username}
            onChange={(e) => (
              setUsername(e.target.value),
              bad === "username" && setBad("")
            )}
            autoComplete="username"
            aria-invalid={bad === "username"}
            required
          />

          <Field
            label="Password"
            field="password"
            className={ bad === "password" ? "has-error" : "" }
          >
            <div className="lp-password">
              <input
                type={show ? "text" : "password"}
                value={password}
                onChange={(e) => (
                  setPassword(e.target.value),
                  bad === "password" && setBad("")
                )}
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

          <div
            className={"field" + (bad === "captcha" ? " has-error" : "")}
            data-field="captcha"
          >
            <span>
              Captcha<b> *</b>
            </span>
            <div className="lp-captcha-row">
              <Captcha code={captcha} onRefresh={refreshCaptcha} />
              <input
                value={captchaInput}
                onChange={(e) => (
                  setCaptchaInput(e.target.value),
                  bad === "captcha" && setBad("")
                )}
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

          <Button loading={busy} className={"primary_button"}>
            {busy ? "Signing in…" : "Sign in"}
            {!busy && <ArrowRight size={18} />}
          </Button>
          <button type="button" className="lp-link" onClick={() => setForgot(true)}>
            Forgot password?
          </button>

          {/* <div className="lp-demo">
            <span>Local demonstration</span>
            <p>Choose a role to explore the workflow.</p>
            <div>
              {["maker", "checker", "checkerL2", "admin", "audit"].map(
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
          </div>*/}

          {/* <div className="lp-note">
            <AlertTriangle size={15} /> SAP live · Connected accounting
          </div>*/}
        </form>
        )}
        <p className="lp-foot">Fourth Signal · LAS Central</p>
      </section>
    </main>
  );
}
