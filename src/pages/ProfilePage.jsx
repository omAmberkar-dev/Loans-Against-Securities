/*
 * My profile (human, 2026-12-11): the signed-in user's details and roles from SAP's users table, and a form to change
 * their own password. Reached from the avatar menu. Details are changed by an administrator (Users & roles); the
 * password is the user's own. A new password needs at least 8 characters and the current one.
 */
import React, { useEffect, useState } from "react";
import { changePassword, checkCurrentPassword, getProfile } from "../api/endpoints.js";
import { Button } from "../components/Button.jsx";
import { Panel } from "../components/Panel.jsx";
import { PasswordField } from "../components/PasswordField.jsx";

const MIN_PASSWORD = 8;
const OPEN_ENDED = "9999-12-31";
const dash = (v) => (v && String(v).trim() ? v : "—");

function Detail({ label, value }) {
  return (
    <div className="profile-detail">
      <span className="muted">{label}</span>
      <strong>{dash(value)}</strong>
    </div>
  );
}

function PasswordForm() {
  const [current, setCurrent] = useState("");
  const [next, setNext] = useState("");
  const [again, setAgain] = useState("");
  const [busy, setBusy] = useState(false);
  const [verified, setVerified] = useState(false);
  const [checking, setChecking] = useState(false);
  const [checkError, setCheckError] = useState("");
  const [error, setError] = useState("");
  const [ok, setOk] = useState("");
  const problem =
    next && next.length < MIN_PASSWORD
      ? `The new password needs at least ${MIN_PASSWORD} characters.`
      : again && next !== again
        ? "The two new passwords do not match."
        : "";
  const ready = verified && next && again && !problem;
  // The new-password fields open only once SAP confirms the current password (the Check button).
  const check = async () => {
    setChecking(true);
    setCheckError("");
    try {
      await checkCurrentPassword(current);
      setVerified(true);
    } catch (err) {
      setVerified(false);
      setCheckError(err.message || String(err));
    } finally {
      setChecking(false);
    }
  };
  const submit = async (e) => {
    e.preventDefault();
    if (!ready) return;
    setBusy(true);
    setError("");
    setOk("");
    try {
      await changePassword(current, next);
      setOk("Your password is changed. Use it the next time you sign in.");
      setCurrent("");
      setVerified(false);
      setNext("");
      setAgain("");
    } catch (err) {
      setError(err.message || String(err));
    } finally {
      setBusy(false);
    }
  };
  // Live rules: each ticks as the user types. The user id rule is the server's (not known here).
  const rules = [
    { text: `At least ${MIN_PASSWORD} characters`, met: next.length >= MIN_PASSWORD },
    { text: "Different from your current password", met: !!next && next !== current },
    { text: "The two new passwords match", met: !!again && next === again },
  ];
  return (
    <>
      {next && (
        <ul className="pw-rules pw-rules-above" aria-label="Password rules">
          <li className="pw-rules-title">Password rules</li>
          {rules.map((r) => (
            <li key={r.text} className={r.met ? "met" : ""}>
              {r.text}
            </li>
          ))}
          <li className="muted">Also different from your user id.</li>
        </ul>
      )}
    <Panel title="Change password" subtitle="Your own password">
      <form className="profile-password" onSubmit={submit} noValidate>
        <div className="pw-current">
          <label className="field">
            <span>Current password</span>
            <PasswordField
              value={current}
              onChange={(e) => {
                setCurrent(e.target.value);
                setVerified(false);
                setCheckError("");
              }}
              autoComplete="current-password"
            />
          </label>
          <Button small secondary loading={checking} disabled={!current.trim() || verified} onClick={check}>
            {verified ? "Confirmed" : "Check"}
          </Button>
          {checkError && (
            <span className="pw-check-msg" role="alert">
              {checkError}
            </span>
          )}
        </div>
        {/* The new passwords open only once SAP confirms the current password. */}
        <fieldset className="pw-locked" disabled={!verified}>
        <label className="field">
          <span>New password</span>
          <PasswordField value={next} onChange={(e) => setNext(e.target.value)} autoComplete="new-password" />
        </label>
        <label className="field">
          <span>Repeat the new password</span>
          <PasswordField value={again} onChange={(e) => setAgain(e.target.value)} autoComplete="new-password" />
        </label>
        </fieldset>
        <div className="pw-actions">
          {problem && <p className="error" role="alert">{problem}</p>}
          {error && <p className="error" role="alert">{error}</p>}
          {ok && <p className="ok" role="status">{ok}</p>}
          <div>
            <Button type="submit" loading={busy} disabled={!ready}>
              Change password
            </Button>
          </div>
        </div>
      </form>
    </Panel>
    </>
  );
}

export function ProfilePage() {
  const [profile, setProfile] = useState(null);
  const [error, setError] = useState("");
  useEffect(() => {
    getProfile().then((r) => setProfile(r.profile), (e) => setError(e.message || String(e)));
  }, []);
  return (
    <div className="profile-page">
      <Panel title="My profile" subtitle="From SAP">
        {error && <p className="error" role="alert">{error}</p>}
        {!profile && !error && <p className="muted">Loading your profile from SAP…</p>}
        {profile && (
          <div className="profile-details">
            <Detail label="Full name" value={profile.name} />
            <Detail label="User id" value={profile.userId} />
            <Detail label="Email" value={profile.email} />
            <Detail label="Phone" value={profile.phone} />
            <Detail label="Department" value={profile.department} />
            <Detail label="Designation" value={profile.designation} />
            <Detail label="Status" value={profile.active ? "Active" : "Inactive"} />
          </div>
        )}
        <p className="muted profile-note">Your details are changed by an administrator, in Users &amp; roles.</p>
      </Panel>
      {profile && (
        <Panel title="My roles" subtitle="What you can do">
          {profile.roles.length === 0 ? (
            <p className="muted">You hold no roles.</p>
          ) : (
            <table className="plain-table">
              <thead>
                <tr>
                  <th>Role</th>
                  <th>What it is</th>
                  <th>Valid from</th>
                  <th>Valid to</th>
                </tr>
              </thead>
              <tbody>
                {profile.roles.map((r) => (
                  <tr key={r.roleId}>
                    <td><code>{r.roleId}</code></td>
                    <td>{dash(r.description)}</td>
                    <td>{r.validFrom}</td>
                    <td>{r.validTo === OPEN_ENDED ? "Open-ended" : r.validTo}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </Panel>
      )}
      <PasswordForm />
    </div>
  );
}
