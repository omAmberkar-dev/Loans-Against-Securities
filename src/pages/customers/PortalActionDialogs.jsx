/*
 * The pop-ups on a portal application (PortalApplicationDialog.jsx), in the customer queue's
 * frame and styles (CustomerRequestActions.jsx): Reject (final, with the remark the portal
 * keeps) and Return. The maker returns to the customer; the checker returns to the customer
 * or to the maker. A return to the customer flags what to correct: reasons from the portal's
 * list (/las/return-reasons), each with an optional remark, and the demat fields, which have
 * no reason code and so need a remark each. Nothing changes until the confirm button.
 */
import React, { useEffect, useState } from "react";
import { AlertTriangle, Building2, RotateCcw, XCircle } from "lucide-react";
import { getPortalReturnReasons } from "../../api/endpoints.js";
import { Loader } from "../../components/Loader.jsx";
import { Skeleton } from "../../components/Skeleton.jsx";
import { MIN_REASON_LENGTH } from "../../../server/services/vendor-request-rules.mjs";
import { Frame, tooShort } from "./CustomerRequestActions.jsx";
import { ReturnField } from "../../components/FieldMarker.jsx";

/* The fields the portal accepts by field_key alone (its DEMAT_LABELS). */
export const DEMAT_FIELDS = [
  ["demat_id", "Demat ID"],
  ["dp_id", "DP ID"],
  ["bo_id", "BO ID"],
  ["depository", "Depository"],
];

const Problem = ({ error }) =>
  error ? (
    <div className="cq-dialog-error nomargin" role="alert">
      <AlertTriangle size={16} />
      <div>{error}</div>
    </div>
  ) : null;

const Who = ({ app }) => (
  <div className="cq-modal-customer">
    <span className="cq-avatar large"><Building2 aria-hidden="true" /></span>
    <div>
      <p>Portal application</p>
      <h4>{app.legal_name}</h4>
      <small>
        #{app.id} · {app.email}
      </small>
    </div>
  </div>
);

export function PortalRejectDialog({ app, pending, error, onConfirm, onClose }) {
  const [remark, setRemark] = useState("");
  const [touched, setTouched] = useState(false);
  const invalid = tooShort(remark);
  return (
    <Frame title="Reject Application" onClose={onClose}>
      <form
        onSubmit={(e) => {
          e.preventDefault();
          setTouched(true);
          if (!invalid && !pending) onConfirm(remark.trim());
        }}
      >
        <div className="cq-modal-body">
          <p className="cq-modal-lead">
            Reject the application of <b>{app.legal_name}</b>?
          </p>
          <div className="cq-modal-warning" role="note">
            <AlertTriangle size={16} />
            <span>Rejection is final. The customer sees the application as Rejected on the portal.</span>
          </div>
          <Problem error={error} />
          <label className="cq-modal-field">
            <span>
              Remark <em>*</em>
            </span>
            <textarea
              rows="4"
              autoFocus
              placeholder="Reason for rejection"
              aria-invalid={touched && invalid}
              value={remark}
              onChange={(e) => setRemark(e.target.value)}
              onBlur={() => setTouched(true)}
            />
            {touched && invalid && (
              <small role="alert" className="bad">
                {remark.trim() ? `Enter a remark of at least ${MIN_REASON_LENGTH} characters.` : "A remark is required to reject."}
              </small>
            )}
          </label>
        </div>
        <footer className="cq-modal-foot">
          <button type="button" className="cq-button" onClick={onClose}>
            Cancel
          </button>
          <button type="submit" className="cq-button danger" disabled={invalid || pending}>
            {pending ? (
              <>
                <Loader /> Rejecting…
              </>
            ) : (
              <>
                <XCircle size={14} /> Reject
              </>
            )}
          </button>
        </footer>
      </form>
    </Frame>
  );
}

/* `role`: "maker" (returns to the customer) or "checker" (to the customer or the maker).
   onConfirm({ to, items, remark }). */
export function PortalReturnDialog({ app, role, form, locked = [], pending, error, onConfirm, onClose }) {
  const [to, setTo] = useState("customer");
  const [reasons, setReasons] = useState(null);
  const [reasonsError, setReasonsError] = useState("");
  const [picked, setPicked] = useState({}); // field_key -> remark, for each field flagged on the form
  const [open, setOpen] = useState(""); // the flagged field whose remark bubble is showing
  const [remark, setRemark] = useState("");
  const [touched, setTouched] = useState(false);

  useEffect(() => {
    let live = true;
    getPortalReturnReasons()
      .then((rows) => live && setReasons(rows))
      .catch((e) => live && setReasonsError(e.message));
    return () => {
      live = false;
    };
  }, []);

  const norm = (v) => String(v || "").toLowerCase().replace(/[^a-z0-9]/g, "");
  /* The portal takes a flag as one of its reasons (by code) or, for the demat fields, by field_key alone. */
  const reasonFor = (key, label) =>
    (reasons || []).find((r) => r.field_key === key) || (reasons || []).find((r) => r.field_label && norm(r.field_label) === norm(label));
  const flaggable = (f) => !!f.key && !locked.includes(f.key) && (DEMAT_FIELDS.some(([k]) => k === f.key) || !!reasonFor(f.key, f.label));

  const toCustomer = to === "customer";
  const keys = Object.keys(picked);
  const labelOf = (key) => (form || []).flatMap((s) => s.fields).find((f) => f.key === key)?.label || key;
  const needsRemark = (key) => !reasonFor(key, labelOf(key));
  const missingRemark = keys.filter((k) => needsRemark(k) && !picked[k].trim());
  const invalid = toCustomer ? (keys.length === 0 && !remark.trim()) || missingRemark.length > 0 : false;
  /* A click flags a field and opens its remark bubble; a click on a flagged field unflags it and drops its remark. */
  const flag = (key) => {
    if (key in picked) return unflag(key);
    setPicked((cur) => ({ ...cur, [key]: "" }));
    setOpen(key);
  };
  const unflag = (key) => {
    setPicked((cur) => Object.fromEntries(Object.entries(cur).filter(([k]) => k !== key)));
    setOpen("");
  };
  const items = () =>
    keys.map((k) => {
      const r = reasonFor(k, labelOf(k));
      const text = picked[k].trim();
      return r ? { reason_code: r.reason_code, ...(text ? { remark: text } : {}) } : { field_key: k, remark: text };
    });

  return (
    <Frame
      title={role === "maker" ? "Return for Correction" : "Return Application"}
      label={`Return application: ${app.legal_name}`}
      onClose={onClose}
      wide
    >
      <form
        onSubmit={(e) => {
          e.preventDefault();
          setTouched(true);
          if (invalid || pending) return;
          onConfirm(toCustomer ? { to, items: items(), remark: remark.trim() } : { to, remark: remark.trim() });
        }}
      >
        <div className="cq-modal-body">
          <Who app={app} />
          {role === "checker" && (
            <fieldset className="cq-modal-field">
              <legend>Return to</legend>
              <div className="cq-modal-areas">
                {[
                  ["customer", "The customer, to correct on the portal"],
                  ["maker", "The LAS maker, to review again"],
                ].map(([key, label]) => (
                  <label key={key} className={to === key ? "on" : ""}>
                    <input type="radio" name="pa-to" checked={to === key} onChange={() => setTo(key)} />
                    {label}
                  </label>
                ))}
              </div>
            </fieldset>
          )}
          <p className="cq-modal-note">
            {toCustomer
              ? "The customer sees what you flag on the portal, corrects it and submits again; it then comes back to the maker."
              : "The application goes back to the maker's queue."}
          </p>
          <Problem error={error} />

          {toCustomer && (
            <div className="pa-rf" aria-label="What needs correcting">
              <p className="pa-rf-hint">
                Only what the customer can correct on the portal is shown. Click a field to flag it, click it again to unflag. <small>Or give a remark below.</small>
              </p>
              {reasonsError && <Problem error={`The return reasons could not be loaded: ${reasonsError}`} />}
              {!reasons && !reasonsError && <Skeleton variant="lines" rows={3} label="Loading the portal's return reasons" />}
              {reasons && (
                <div className="pa-rf-cols">
                  {(form || []).map((sec) => ({ ...sec, fields: sec.fields.filter(flaggable) })).filter((sec) => sec.fields.length).map((sec) => (
                    <section key={sec.title} className="pa-rf-sec">
                      <h4>{sec.title}</h4>
                      <div className="pa-rf-grid">
                        {sec.fields.map((f) => (
                          <ReturnField
                            key={f.label}
                            f={f}
                            on={f.key in picked}
                            open={open === f.key}
                            can
                            remark={picked[f.key] ?? ""}
                            required={needsRemark(f.key)}
                            invalid={touched && f.key in picked && needsRemark(f.key) && !(picked[f.key] || "").trim()}
                            onFlag={() => flag(f.key)}
                            onRemark={(v) => setPicked((cur) => ({ ...cur, [f.key]: v }))}
                            onClear={() => unflag(f.key)}
                            onDone={() => setOpen("")}
                          />
                        ))}
                      </div>
                    </section>
                  ))}
                </div>
              )}
              {touched && missingRemark.length > 0 && (
                <small role="alert" className="bad">
                  Say what to correct for each flagged field that has no ready-made reason.
                </small>
              )}
            </div>
          )}

          <label className="cq-modal-field">
            <span>
              Remark {toCustomer && keys.length === 0 ? <em>*</em> : <small>(optional)</small>}
            </span>
            <textarea
              rows="3"
              placeholder={toCustomer ? "A note for the customer" : "A note for the maker"}
              aria-invalid={touched && toCustomer && keys.length === 0 && !remark.trim()}
              value={remark}
              onChange={(e) => setRemark(e.target.value)}
            />
            {touched && toCustomer && keys.length === 0 && !remark.trim() && (
              <small role="alert" className="bad">
                Flag at least one field, or give a remark.
              </small>
            )}
          </label>
        </div>
        <footer className="cq-modal-foot">
          <button type="button" className="cq-button" onClick={onClose}>
            Cancel
          </button>
          <button type="submit" className="cq-button warning" disabled={pending}>
            {pending ? (
              <>
                <Loader /> Returning…
              </>
            ) : (
              <>
                <RotateCcw size={14} /> {toCustomer ? "Return to Customer" : "Return to Maker"}
              </>
            )}
          </button>
        </footer>
      </form>
    </Frame>
  );
}
