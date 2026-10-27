/*
 * The checker's pop-ups on a customer request: Reject Registration (final, with the reason
 * the customer is emailed), Return for Correction (sent back to the maker, who can edit and
 * resubmit) and Reverse Approval (an approved request undone, with the reason). The reject pop-up follows the vendor app's "Reject & Delete Vendor" confirmation:
 * the warning line, the required reason box, Cancel and a confirm button that stays disabled
 * until there is a reason. The return pop-up follows its "Request Returned for Changes" screen:
 * what is being returned, what needs correcting, the remarks, and a read-back of both before
 * sending. Nothing changes until the confirm button is pressed.
 */
import React, { useEffect, useState } from "react";
import { createPortal } from "react-dom";
import { AlertTriangle, RotateCcw, Undo2, X, XCircle } from "lucide-react";
import { Loader } from "../../components/Loader.jsx";
import { CORRECTION_AREAS, MIN_REASON_LENGTH } from "../../../server/services/vendor-request-rules.mjs";
import { initials } from "./cqShared.jsx";

/* Esc closes only this pop-up, not the customer record under it. */
function useEscape(onClose) {
  useEffect(() => {
    const keys = (e) => {
      if (e.key !== "Escape") return;
      e.stopImmediatePropagation();
      onClose();
    };
    document.addEventListener("keydown", keys, true);
    return () => document.removeEventListener("keydown", keys, true);
  }, [onClose]);
}

/* Drawn at the end of <body> (a portal), like every dialog (components/Modal.jsx): inside
   the page it sat under the page's own layers, which painted over it and took its clicks.
   The portal applications' pop-ups (PortalActionDialogs.jsx) use it too. */
export function Frame({ title, label, onClose, children, wide }) {
  useEscape(onClose);
  return createPortal(
    <div className="overlay cq-overlay" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <div className={"cq cq-modal" + (wide ? " wide" : "")} role="dialog" aria-modal="true" aria-label={label || title}>
        <header className="cq-modal-head">
          <h3>{title}</h3>
          <button type="button" className="cq-modal-close" aria-label="Close" onClick={onClose}>
            <X size={18} />
          </button>
        </header>
        {children}
      </div>
    </div>,
    document.body,
  );
}

export const tooShort = (value) => value.trim().length < MIN_REASON_LENGTH;

export function RejectDialog({ requests, pending, error, onConfirm, onClose }) {
  const [reason, setReason] = useState("");
  const [touched, setTouched] = useState(false);
  const invalid = tooShort(reason);
  const many = requests.length > 1;
  return (
    <Frame title="Reject Registration" onClose={onClose}>
      <form
        onSubmit={(e) => {
          e.preventDefault();
          setTouched(true);
          if (!invalid && !pending) onConfirm(reason.trim());
        }}
      >
        <div className="cq-modal-body">
          <p className="cq-modal-lead">
            {many ? (
              <>
                Reject <b>{requests.length} customer requests</b>?
              </>
            ) : (
              <>
                Reject the registration of <b>{requests[0].name}</b>?
              </>
            )}
          </p>
          {many && (
            <ul className="cq-modal-names">
              {requests.map((r) => (
                <li key={r.id}>
                  {r.name} <small>{r.id}</small>
                </li>
              ))}
            </ul>
          )}
          <div className="cq-modal-warning" role="note">
            <AlertTriangle size={16} />
            <span>
              Rejection is final and cannot be undone. {many ? "Each customer" : "The customer"} will receive the reason
              below by email.
            </span>
          </div>
          {error && (
            <div className="cq-dialog-error nomargin" role="alert">
              <AlertTriangle size={16} />
              <div>{error}</div>
            </div>
          )}
          <label className="cq-modal-field">
            <span>
              Reason <em>*</em>
            </span>
            <textarea
              rows="4"
              autoFocus
              placeholder="Reason for rejection"
              aria-invalid={touched && invalid}
              value={reason}
              onChange={(e) => setReason(e.target.value)}
              onBlur={() => setTouched(true)}
            />
            {touched && invalid && (
              <small role="alert" className="bad">
                {reason.trim() ? `Enter a reason of at least ${MIN_REASON_LENGTH} characters.` : "A reason for the rejection is required."}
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

/* Reverse Approval: an approved request is set to Reversed. Its SAP customer is not changed. */
export function ReverseDialog({ request, pending, error, onConfirm, onClose }) {
  const [reason, setReason] = useState("");
  const [touched, setTouched] = useState(false);
  const invalid = tooShort(reason);
  return (
    <Frame title="Reverse Approval" onClose={onClose}>
      <form
        onSubmit={(e) => {
          e.preventDefault();
          setTouched(true);
          if (!invalid && !pending) onConfirm(reason.trim());
        }}
      >
        <div className="cq-modal-body">
          <p className="cq-modal-lead">
            Reverse the approval of <b>{request.name}</b>?
          </p>
          <div className="cq-modal-warning" role="note">
            <AlertTriangle size={16} />
            <span>
              The request is marked Reversed and cannot be approved again.
              {request.sapCustomer ? ` SAP customer ${request.sapCustomer} is not changed in SAP.` : ""}
            </span>
          </div>
          {error && (
            <div className="cq-dialog-error nomargin" role="alert">
              <AlertTriangle size={16} />
              <div>{error}</div>
            </div>
          )}
          <label className="cq-modal-field">
            <span>
              Reason <em>*</em>
            </span>
            <textarea
              rows="4"
              autoFocus
              placeholder="Reason for the reversal"
              aria-invalid={touched && invalid}
              value={reason}
              onChange={(e) => setReason(e.target.value)}
              onBlur={() => setTouched(true)}
            />
            {touched && invalid && (
              <small role="alert" className="bad">
                {reason.trim() ? `Enter a reason of at least ${MIN_REASON_LENGTH} characters.` : "A reason for the reversal is required."}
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
                <Loader /> Reversing…
              </>
            ) : (
              <>
                <Undo2 size={14} /> Reverse
              </>
            )}
          </button>
        </footer>
      </form>
    </Frame>
  );
}

export function ReturnDialog({ request, pending, error, onConfirm, onClose }) {
  const [items, setItems] = useState([]);
  const [remarks, setRemarks] = useState("");
  const [touched, setTouched] = useState(false);
  const invalid = tooShort(remarks);
  const toggle = (area) => setItems((cur) => (cur.includes(area) ? cur.filter((x) => x !== area) : [...cur, area]));
  return (
    <Frame title="Return for Correction" label={`Return for Correction: ${request.name}`} onClose={onClose} wide>
      <form
        onSubmit={(e) => {
          e.preventDefault();
          setTouched(true);
          if (!invalid && !pending) onConfirm({ items, remarks: remarks.trim() });
        }}
      >
        <div className="cq-modal-body">
          <div className="cq-modal-customer">
            <span className="cq-avatar large">{initials(request.name)}</span>
            <div>
              <p>Customer request</p>
              <h4>{request.name}</h4>
              <small>
                {request.id} · sent by {request.createdBy}
              </small>
            </div>
          </div>
          <p className="cq-modal-note">
            The request goes back to <b>{request.createdBy}</b> to correct and resubmit. It leaves your queue until then, and
            keeps its request ID and data.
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
            <div className="cq-modal-areas">
              {CORRECTION_AREAS.map((area) => (
                <label key={area} className={items.includes(area) ? "on" : ""}>
                  <input type="checkbox" checked={items.includes(area)} onChange={() => toggle(area)} />
                  {area}
                </label>
              ))}
            </div>
          </fieldset>

          <label className="cq-modal-field">
            <span>
              Remarks for the maker <em>*</em>
            </span>
            <textarea
              rows="4"
              autoFocus
              placeholder="Describe what the maker needs to correct"
              aria-invalid={touched && invalid}
              value={remarks}
              onChange={(e) => setRemarks(e.target.value)}
              onBlur={() => setTouched(true)}
            />
            {touched && invalid && (
              <small role="alert" className="bad">
                {remarks.trim() ? `Enter remarks of at least ${MIN_REASON_LENGTH} characters.` : "Remarks are required to return a request."}
              </small>
            )}
          </label>

          <section className="cq-modal-review" aria-label="Review before sending">
            <h5>Review before sending</h5>
            <dl>
              <div>
                <dt>Areas</dt>
                <dd>
                  {items.length ? (
                    <span className="cq-chips">
                      {items.map((a) => (
                        <span key={a} className="cq-chip">
                          {a}
                        </span>
                      ))}
                    </span>
                  ) : (
                    <i>None selected</i>
                  )}
                </dd>
              </div>
              <div>
                <dt>Remarks</dt>
                <dd>{remarks.trim() ? `“${remarks.trim()}”` : <i>Not entered yet</i>}</dd>
              </div>
            </dl>
          </section>
        </div>
        <footer className="cq-modal-foot">
          <button type="button" className="cq-button" onClick={onClose}>
            Cancel
          </button>
          <button type="submit" className="cq-button warning" disabled={invalid || pending}>
            {pending ? (
              <>
                <Loader /> Returning…
              </>
            ) : (
              <>
                <RotateCcw size={14} /> Return for Correction
              </>
            )}
          </button>
        </footer>
      </form>
    </Frame>
  );
}
