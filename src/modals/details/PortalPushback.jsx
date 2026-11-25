/*
 * Pushback to Customer (2026-11-25): on an application the customer made on the Customer Onboarding portal, the maker
 * or the checker returns it to the customer for correction, with remarks and the fields to correct. The server sends it to
 * the portal and answers only once the portal has confirmed it (integrations/portal-loan-pushback.mjs); until then the
 * application is unchanged and the dialog stays open with the reason. While it is with the customer, the application's
 * own decisions are held (the server refuses them too) and this shows where it is.
 */
import React, { useState } from "react";
import { RotateCcw, AlertTriangle } from "lucide-react";
import { pushbackToCustomer } from "../../api/endpoints.js";
import { Button } from "../../components/Button.jsx";
import { Loader } from "../../components/Loader.jsx";
import { useWorkspace } from "../../context/WorkspaceContext.jsx";
import { PUSHBACK_FIELDS, PUSHBACK_MIN, PUSHBACK_STATUS } from "../../../server/services/portal-loan-pushback-rules.mjs";
import { Frame } from "../../pages/customers/CustomerRequestActions.jsx";
import { originOf, usePortalOrigins } from "./portalOrigin.jsx";

/* Whether the application is with the customer for correction, from its origin record. */
export const withCustomer = (origin) => origin?.pushback?.status === PUSHBACK_STATUS.returned;

export function PortalPushbackDialog({ p, pending, error, onConfirm, onClose }) {
  const [picked, setPicked] = useState({});
  const [remarks, setRemarks] = useState("");
  const [touched, setTouched] = useState(false);
  const invalid = remarks.trim().length < PUSHBACK_MIN;
  const toggle = (key) => setPicked((cur) => (key in cur ? Object.fromEntries(Object.entries(cur).filter(([k]) => k !== key)) : { ...cur, [key]: "" }));
  return (
    <Frame title="Pushback to Customer" label={`Pushback to Customer: ${p.partnerDesc || p.id}`} onClose={onClose} wide>
      <form
        onSubmit={(e) => {
          e.preventDefault();
          setTouched(true);
          if (invalid || pending) return;
          onConfirm({ remarks: remarks.trim(), items: Object.entries(picked).map(([field_key, remark]) => ({ field_key, remark: remark.trim() })) });
        }}
      >
        <div className="cq-modal-body">
          <p className="cq-modal-note">
            The customer sees your remarks and the fields you flag on the portal, corrects them and submits again. Until then the
            application is with the customer and cannot be approved, rejected or returned here.
          </p>
          {error && (
            <div className="cq-dialog-error nomargin" role="alert">
              <AlertTriangle size={16} />
              <div>{error}</div>
            </div>
          )}
          <fieldset className="cq-modal-field">
            <legend>
              What needs correcting <small>(optional)</small>
            </legend>
            {PUSHBACK_FIELDS.map((f) => (
              <div key={f.key} className="pa-reason">
                <label className={f.key in picked ? "on" : ""}>
                  <input type="checkbox" checked={f.key in picked} onChange={() => toggle(f.key)} />
                  {f.label}
                </label>
                {f.key in picked && (
                  <input
                    aria-label={`Remark for ${f.label}`}
                    placeholder="What to correct (optional)"
                    value={picked[f.key]}
                    onChange={(e) => setPicked((cur) => ({ ...cur, [f.key]: e.target.value }))}
                  />
                )}
              </div>
            ))}
          </fieldset>
          <label className="cq-modal-field">
            <span>
              Remarks for the customer <em>*</em>
            </span>
            <textarea
              rows="4"
              autoFocus
              placeholder="Describe what the customer needs to correct"
              aria-invalid={touched && invalid}
              value={remarks}
              onChange={(e) => setRemarks(e.target.value)}
              onBlur={() => setTouched(true)}
            />
            {touched && invalid && (
              <small role="alert" className="bad">
                {remarks.trim() ? `Enter remarks of at least ${PUSHBACK_MIN} characters.` : "Remarks are required to return an application to the customer."}
              </small>
            )}
          </label>
        </div>
        <footer className="cq-modal-foot">
          <button type="button" className="cq-button" onClick={onClose}>
            Cancel
          </button>
          <button type="submit" className="cq-button warning" disabled={invalid || pending}>
            {pending ? (
              <>
                <Loader /> Sending to the portal…
              </>
            ) : (
              <>
                <RotateCcw size={14} /> Pushback to Customer
              </>
            )}
          </button>
        </footer>
      </form>
    </Frame>
  );
}

/* The button, for a portal application that is not already with the customer; `onDone` closes the review it sits in. */
export function PortalPushbackButton({ p, onDone }) {
  const { reload, setNotice } = useWorkspace();
  const origin = originOf(usePortalOrigins(), p);
  const [open, setOpen] = useState(false);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState("");
  if (!origin || withCustomer(origin) || p.stage === 99 || p.stage >= 31) return null;
  async function send(details) {
    setPending(true);
    setError("");
    try {
      const r = await pushbackToCustomer(p.id, details);
      setOpen(false);
      onDone?.();
      await reload();
      setNotice(`Application ${p.sapSrNo || p.id} returned to the customer (round ${r.round}). It comes back when they resubmit it.`);
    } catch (e) {
      // Not recorded: the portal did not confirm it, so the application is exactly as it was.
      setError(e.message);
    } finally {
      setPending(false);
    }
  }
  return (
    <>
      <Button warning onClick={() => setOpen(true)}>
        <RotateCcw size={14} /> Pushback to Customer
      </Button>
      {open && <PortalPushbackDialog p={p} pending={pending} error={error} onConfirm={send} onClose={() => !pending && setOpen(false)} />}
    </>
  );
}

/* A returned application is the maker's to Edit & Resubmit, except while it is with the customer: then there is nothing to do until they
   resubmit it, and this says so in place of `children`. */
export function HeldWhileWithCustomer({ p, children }) {
  const origin = originOf(usePortalOrigins(), p);
  if (!withCustomer(origin)) return children;
  return (
    <span className="form-waiting" role="status">
      With the customer for correction since {origin.pushback.returnedAt?.slice(0, 10)}: it comes back to Pending when they resubmit it.
    </span>
  );
}
