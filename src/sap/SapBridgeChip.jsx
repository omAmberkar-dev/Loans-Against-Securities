/*
 * The SAP Bridge chip in the top bar (the Bridge guide's B5, in LAS's own styles): the email of this browser's
 * SAP Bridge desktop app, and whether it is connected now. Hidden when the backend has no bridge (another
 * SAP_CONNECTION_MODE) and no email is set, so the same build serves every mode.
 *
 *   dot  green: connected · amber: email set, app not connected yet · grey: no email
 */
import React, { useEffect, useRef, useState } from "react";
import { Plug } from "lucide-react";
import { BRIDGE_PROMPT_EVENT, fetchBridgeStatus, useBridgeEmail, writeBridgeEmail } from "./bridge.js";

const POLL_MS = 10_000;

export function SapBridgeChip() {
  const email = useBridgeEmail();
  const [status, setStatus] = useState("unavailable");
  const [open, setOpen] = useState(false);
  const [draft, setDraft] = useState("");
  const [error, setError] = useState("");
  const box = useRef(null);

  useEffect(() => {
    let cancelled = false;
    const refresh = async () => {
      const next = await fetchBridgeStatus(email);
      if (!cancelled) setStatus(next);
    };
    refresh();
    const timer = window.setInterval(refresh, POLL_MS);
    return () => {
      cancelled = true;
      window.clearInterval(timer);
    };
  }, [email]);

  // The sign-in page asks for the email when none is set: open the popover and mark the chip.
  const [prompted, setPrompted] = useState(false);
  useEffect(() => {
    const prompt = () => {
      setDraft("");
      setError("");
      setPrompted(true);
      setOpen(true);
    };
    window.addEventListener(BRIDGE_PROMPT_EVENT, prompt);
    return () => window.removeEventListener(BRIDGE_PROMPT_EVENT, prompt);
  }, []);

  // A click outside, or Escape, closes the popover.
  useEffect(() => {
    if (!open) return undefined;
    const away = (e) => box.current && !box.current.contains(e.target) && setOpen(false);
    const escape = (e) => e.key === "Escape" && setOpen(false);
    document.addEventListener("mousedown", away);
    document.addEventListener("keydown", escape);
    return () => {
      document.removeEventListener("mousedown", away);
      document.removeEventListener("keydown", escape);
    };
  }, [open]);

  if (status === "unavailable" && !email) return null;

  const tone = status === "connected" ? "connected" : email && status === "disconnected" ? "waiting" : "idle";
  const explanation = !email
    ? "Enter the email your SAP Bridge desktop app uses. LAS's SAP calls from this browser then go through your machine."
    : status === "connected"
      ? "Connected: SAP calls from this browser go through your machine."
      : status === "disconnected"
        ? "Not connected. Open SAP Bridge on your machine, pick LAS and press Connect."
        : "Can't reach the server's SAP Bridge status right now.";

  const save = () => {
    if (!writeBridgeEmail(draft)) return setError("Enter a valid email address, like name@company.com.");
    setOpen(false);
  };
  const remove = () => {
    writeBridgeEmail(null);
    setOpen(false);
  };

  return (
    <div className="sap-bridge" ref={box}>
      <button
        type="button"
        className={`sap-bridge-chip${prompted && !email ? " needs-email" : ""}`}
        aria-haspopup="dialog"
        aria-expanded={open}
        data-tip={email ? `SAP calls go through ${email}'s machine while SAP Bridge is connected` : "Set up SAP Bridge"}
        onClick={() => {
          setDraft(email ?? "");
          setError("");
          setOpen(!open);
        }}
      >
        <span className={`sap-bridge-dot ${tone}`} aria-hidden="true" />
        <Plug size={14} aria-hidden="true" />
        {email ? "SAP via my machine" : "SAP Bridge"}
      </button>
      {open && (
        <div className="sap-bridge-popover" role="dialog" aria-label="SAP Bridge">
          <strong>SAP Bridge</strong>
          <p>{explanation}</p>
          <label>
            Your SAP Bridge email
            <input
              type="email"
              placeholder="name@company.com"
              value={draft}
              autoFocus
              aria-invalid={!!error}
              onChange={(e) => {
                setDraft(e.target.value);
                setError("");
              }}
              onKeyDown={(e) => e.key === "Enter" && save()}
            />
          </label>
          {error && <small className="sap-bridge-error">{error}</small>}
          <div className="sap-bridge-actions">
            {email && (
              <button type="button" className="button secondary" onClick={remove}>
                Remove
              </button>
            )}
            <button type="button" className="button" onClick={save}>
              Save
            </button>
          </div>
        </div>
      )}
    </div>
  );
}
