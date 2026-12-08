/*
 * The checker's pop-ups on a customer request: Reject Registration (final, with the reason
 * the customer is emailed), Return for Correction (sent back to the maker, who can edit and
 * resubmit) and Reverse Approval (an approved request undone, with the reason). The reject pop-up follows the vendor app's "Reject & Delete Vendor" confirmation:
 * the warning line, the required reason box, Cancel and a confirm button that stays disabled
 * until there is a reason. The return pop-up follows its "Request Returned for Changes" screen:
 * what is being returned, what needs correcting, the remarks, and a read-back of both before
 * sending. Nothing changes until the confirm button is pressed.
 */
import React, { useState } from "react";
import { Modal } from "../../components/Modal.jsx";
import { AlertTriangle, Building2, RotateCcw, Undo2, XCircle } from "lucide-react";
import { Loader } from "../../components/Loader.jsx";
import { CORRECTION_AREAS, MIN_REASON_LENGTH } from "../../../server/services/vendor-request-rules.mjs";

/* Drawn at the end of <body> (a portal), like every dialog (components/Modal.jsx): inside
   the page it sat under the page's own layers, which painted over it and took its clicks.
   The portal applications' pop-ups (PortalActionDialogs.jsx) use it too. */
export function Frame({ title, label, onClose, children, wide }) {
  return (
    <Modal title={label || title} className="cq cq-modal" wide={wide ? "review" : "compact"} onClose={onClose}>
      {children}
    </Modal>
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

/* `to`: "maker" (the checker's pushback) or "customer" (the maker's, on a customer's own request: the whole application goes
   back to Customer Central, Stage 1, so no areas are picked). A customer's own request has no LAS maker who sent it. */
export function ReturnDialog({ request, to = "maker", pending, error, onConfirm, onClose }) {
  const [items, setItems] = useState([]);
  const [remarks, setRemarks] = useState("");
  const [touched, setTouched] = useState(false);
  const invalid = tooShort(remarks);
  const toggle = (area) => setItems((cur) => (cur.includes(area) ? cur.filter((x) => x !== area) : [...cur, area]));
  const toCustomer = to === "customer";
  const portal = Boolean(request.stage);
  const who = toCustomer ? "the customer" : portal ? "the maker" : request.createdBy;
  return (
    <Frame title="Pushback" label={`Pushback to ${toCustomer ? "customer" : "maker"}: ${request.name}`} onClose={onClose} wide>
      <form
        onSubmit={(e) => {
          e.preventDefault();
          setTouched(true);
          if (!invalid && !pending) onConfirm({ items, remarks: remarks.trim() });
        }}
      >
        <div className="cq-modal-body">
          <div className="cq-modal-customer">
            <span className="cq-avatar large"><Building2 aria-hidden="true" /></span>
            <div>
              <p>Customer request</p>
              <h4>{request.name}</h4>
              <small>
                {request.id} · {portal ? "sent by the customer through Customer Central" : `sent by ${request.createdBy}`}
              </small>
            </div>
          </div>
          <p className="cq-modal-note">
            {toCustomer ? (
              <>
                The whole application goes back to <b>the customer</b> on Customer Central, with your remarks, to correct and resubmit. It
                comes back to the maker's queue once they resubmit, and keeps its request ID and data. The pushback is logged.
              </>
            ) : (
              <>
                The request goes back to <b>{who}</b> to correct and resubmit. It leaves your queue until then, and keeps its request ID
                and data.{portal && " The pushback is logged."}
              </>
            )}
          </p>
          {error && (
            <div className="cq-dialog-error nomargin" role="alert">
              <AlertTriangle size={16} />
              <div>{error}</div>
            </div>
          )}

          {!portal && <fieldset className="cq-modal-field">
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
          </fieldset>}

          <label className="cq-modal-field">
            <span>
              Remarks for {toCustomer ? "the customer" : "the maker"} <em>*</em>
            </span>
            <textarea
              rows="4"
              autoFocus
              placeholder={`Describe what ${toCustomer ? "the customer" : "the maker"} needs to correct`}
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
              <div hidden={portal}>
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
                <RotateCcw size={14} /> Pushback
              </>
            )}
          </button>
        </footer>
      </form>
    </Frame>
  );
}
