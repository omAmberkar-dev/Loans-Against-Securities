/*
 * The pop-ups on a portal application (PortalApplicationDialog.jsx), in the customer queue's
 * frame and styles (CustomerRequestActions.jsx): Reject (final, with the remark the portal
 * keeps) and Return. The maker returns to the customer; the checker returns to the customer
 * or to the maker. A return to the customer flags what to correct: reasons from the portal's
 * list (/las/return-reasons), each with an optional remark, and the demat fields, which have
 * no reason code and so need a remark each. Nothing changes until the confirm button.
 */
import React, { useEffect, useMemo, useState } from "react";
import { AlertTriangle, RotateCcw, XCircle } from "lucide-react";
import { getPortalReturnReasons } from "../../api/endpoints.js";
import { Loader } from "../../components/Loader.jsx";
import { MIN_REASON_LENGTH } from "../../../server/services/vendor-request-rules.mjs";
import { Frame, tooShort } from "./CustomerRequestActions.jsx";
import { initials } from "./cqShared.jsx";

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
    <span className="cq-avatar large">{initials(app.legal_name || "?")}</span>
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
export function PortalReturnDialog({ app, role, pending, error, onConfirm, onClose }) {
  const [to, setTo] = useState("customer");
  const [reasons, setReasons] = useState(null);
  const [reasonsError, setReasonsError] = useState("");
  const [picked, setPicked] = useState({}); // key ("r:<code>" | "f:<field_key>") -> remark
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

  const sections = useMemo(() => {
    const by = new Map();
    for (const r of reasons || []) {
      const s = r.section || "Other";
      by.set(s, [...(by.get(s) || []), r]);
    }
    return [...by];
  }, [reasons]);

  const toCustomer = to === "customer";
  const keys = Object.keys(picked);
  const missingRemark = keys.filter((k) => k.startsWith("f:") && !picked[k].trim());
  const invalid = toCustomer ? (keys.length === 0 && !remark.trim()) || missingRemark.length > 0 : false;
  const toggle = (key) =>
    setPicked((cur) => {
      const next = { ...cur };
      key in next ? delete next[key] : (next[key] = "");
      return next;
    });
  const items = () =>
    keys.map((k) =>
      k.startsWith("r:")
        ? { reason_code: k.slice(2), ...(picked[k].trim() ? { remark: picked[k].trim() } : {}) }
        : { field_key: k.slice(2), remark: picked[k].trim() },
    );
  const option = (key, label, required) => (
    <div key={key} className="pa-reason">
      <label className={key in picked ? "on" : ""}>
        <input type="checkbox" checked={key in picked} onChange={() => toggle(key)} />
        {label}
      </label>
      {key in picked && (
        <input
          aria-label={`Remark for ${label}`}
          placeholder={required ? "What to correct (required)" : "Remark (optional)"}
          aria-invalid={touched && required && !picked[key].trim()}
          value={picked[key]}
          onChange={(e) => setPicked((cur) => ({ ...cur, [key]: e.target.value }))}
        />
      )}
    </div>
  );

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
            <fieldset className="cq-modal-field">
              <legend>
                What needs correcting <small>(pick reasons, or give a remark below)</small>
              </legend>
              {reasonsError ? (
                <Problem error={`The return reasons could not be loaded: ${reasonsError}`} />
              ) : !reasons ? (
                <p className="cq-modal-note">
                  <Loader /> Loading the portal's return reasons…
                </p>
              ) : (
                sections.map(([section, rows]) => (
                  <div key={section} className="pa-reason-group">
                    <h5>{section}</h5>
                    <div className="pa-reasons">
                      {rows.map((r) => option(`r:${r.reason_code}`, r.field_label ? `${r.field_label}: ${r.reason_label}` : r.reason_label, false))}
                    </div>
                  </div>
                ))
              )}
              <div className="pa-reason-group">
                <h5>Demat account</h5>
                <div className="pa-reasons">{DEMAT_FIELDS.map(([key, label]) => option(`f:${key}`, label, true))}</div>
              </div>
              {touched && missingRemark.length > 0 && (
                <small role="alert" className="bad">
                  Say what to correct for each demat field you flag.
                </small>
              )}
            </fieldset>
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
                Pick at least one reason, or give a remark.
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
