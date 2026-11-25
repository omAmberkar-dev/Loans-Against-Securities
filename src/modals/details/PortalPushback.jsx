/*
 * Pushback to Customer (2026-11-25): on an application the customer made on the Customer Onboarding portal, the maker
 * or the checker returns it to the customer for correction, with remarks and the fields to correct. The server sends it to
 * the portal and answers only once the portal has confirmed it (integrations/portal-loan-pushback.mjs); until then the
 * application is unchanged and the dialog stays open with the reason. While it is with the customer, the application's
 * own decisions are held (the server refuses them too) and this shows where it is.
 */
import React, { useState } from "react";
import { RotateCcw } from "lucide-react";
import { pushbackToCustomer } from "../../api/endpoints.js";
import { Button } from "../../components/Button.jsx";
import { Modal } from "../../components/Modal.jsx";
import { useWorkspace } from "../../context/WorkspaceContext.jsx";
import { PUSHBACK_FIELDS, PUSHBACK_MIN, PUSHBACK_STATUS } from "../../../server/services/portal-loan-pushback-rules.mjs";
import { section, strip } from "./detailsGrid.jsx";
import { num } from "../../utils/format.js";
import { originOf, usePortalOrigins } from "./portalOrigin.jsx";

/* Whether the application is with the customer for correction, from its origin record. */
export const withCustomer = (origin) => origin?.pushback?.status === PUSHBACK_STATUS.returned;

/* The pop-up in the record layout (as the other record pop-ups): a summary strip, sections with their headings, and Close on
   the left beside the action on the right. Its remarks are required; the fields to correct are optional. */
export function PortalPushbackDialog({ p, pending, error, onConfirm, onClose }) {
  const [picked, setPicked] = useState({});
  const [remarks, setRemarks] = useState("");
  const [touched, setTouched] = useState(false);
  const invalid = remarks.trim().length < PUSHBACK_MIN;
  const toggle = (key) => setPicked((cur) => (key in cur ? Object.fromEntries(Object.entries(cur).filter(([k]) => k !== key)) : { ...cur, [key]: "" }));
  const submit = () => {
    setTouched(true);
    if (invalid || pending) return;
    onConfirm({ remarks: remarks.trim(), items: Object.entries(picked).map(([field_key, remark]) => ({ field_key, remark: remark.trim() })) });
  };
  return (
    <Modal title="Pushback to Customer" subtitle={p.partnerDesc || p.id} wide="preview" onClose={onClose}>
      <div className="modal-body record-body">
        {strip([
          ["Requested amount (₹)", num(p.requested)],
          ["Customer", p.partnerDesc],
          ["Stage", p.stage === 20 ? "Credit assessment" : "Application created"],
        ])}
        {error && (
          <div className="error" role="alert">
            {error}
          </div>
        )}
        {section(
          "What needs correcting",
          <div className="pb-fields">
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
            <p className="muted">Optional. The customer sees the fields you flag on the portal, and corrects them.</p>
          </div>,
        )}
        {section(
          "Remarks for the customer",
          <label className="pb-remarks">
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
          </label>,
        )}
      </div>
      <footer className="modal-foot">
        <Button secondary onClick={() => !pending && onClose()}>
          Close
        </Button>
        <div className="button-row">
          <Button warning loading={pending} disabled={invalid || pending} onClick={submit}>
            {pending ? "Sending to the portal…" : "Pushback to Customer"}
          </Button>
        </div>
      </footer>
    </Modal>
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
