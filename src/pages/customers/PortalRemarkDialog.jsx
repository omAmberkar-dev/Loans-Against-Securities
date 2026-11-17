/*
 * The pop-ups of the portal review screens (portal loan applications, portal change requests), in
 * the customer queue's frame and styles (CustomerRequestActions.jsx Frame, as PortalActionDialogs.jsx):
 *  - PortalRemarkDialog: a Reject or Return with the remark it needs (required, at least
 *    MIN_REASON_LENGTH characters, as every other screen); onConfirm(remark).
 *  - PortalConfirmDialog: a yes / no before an action that needs no remark (the checker's Approve).
 * Nothing is sent until the confirm button; the caller's refusal message shows inside the pop-up.
 */
import React, { useState } from "react";
import { AlertTriangle, CheckCircle2, RotateCcw, XCircle } from "lucide-react";
import { Loader } from "../../components/Loader.jsx";
import { MIN_REASON_LENGTH } from "../../../server/services/vendor-request-rules.mjs";
import { Frame, tooShort } from "./CustomerRequestActions.jsx";
import { initials } from "./cqShared.jsx";

const Problem = ({ error }) =>
  error ? (
    <div className="cq-dialog-error nomargin" role="alert">
      <AlertTriangle size={16} />
      <div>{error}</div>
    </div>
  ) : null;

/* Whose record it is: { eyebrow, name, sub }. */
const Who = ({ who }) =>
  who ? (
    <div className="cq-modal-customer">
      <span className="cq-avatar large">{initials(who.name || "?")}</span>
      <div>
        <p>{who.eyebrow}</p>
        <h4>{who.name}</h4>
        {who.sub && <small>{who.sub}</small>}
      </div>
    </div>
  ) : null;

/* `kind`: "reject" (red, final) or "return" (amber). `lead`: what is decided; `note`: what follows. */
export function PortalRemarkDialog({ kind, title, who, lead, note, confirmLabel, pending, error, onConfirm, onClose }) {
  const [remark, setRemark] = useState("");
  const [touched, setTouched] = useState(false);
  const invalid = tooShort(remark);
  const reject = kind === "reject";
  const Icon = reject ? XCircle : RotateCcw;
  return (
    <Frame title={title} onClose={onClose}>
      <form
        onSubmit={(e) => {
          e.preventDefault();
          setTouched(true);
          if (!invalid && !pending) onConfirm(remark.trim());
        }}
      >
        <div className="cq-modal-body">
          <Who who={who} />
          {lead && <p className="cq-modal-lead">{lead}</p>}
          {note &&
            (reject ? (
              <div className="cq-modal-warning" role="note">
                <AlertTriangle size={16} />
                <span>{note}</span>
              </div>
            ) : (
              <p className="cq-modal-note">{note}</p>
            ))}
          <Problem error={error} />
          <label className="cq-modal-field">
            <span>
              Remark <em>*</em>
            </span>
            <textarea
              rows="4"
              autoFocus
              aria-label="Remark"
              placeholder={reject ? "Reason for rejection" : "What needs correcting"}
              aria-invalid={touched && invalid}
              value={remark}
              onChange={(e) => setRemark(e.target.value)}
              onBlur={() => setTouched(true)}
            />
            {touched && invalid && (
              <small role="alert" className="bad">
                {remark.trim() ? `Enter a remark of at least ${MIN_REASON_LENGTH} characters.` : `A remark is required to ${reject ? "reject" : "return"}.`}
              </small>
            )}
          </label>
        </div>
        <footer className="cq-modal-foot">
          <button type="button" className="cq-button" onClick={onClose}>
            Cancel
          </button>
          <button type="submit" className={"cq-button " + (reject ? "danger" : "warning")} disabled={invalid || pending}>
            {pending ? (
              <>
                <Loader /> {reject ? "Rejecting…" : "Returning…"}
              </>
            ) : (
              <>
                <Icon size={14} /> {confirmLabel}
              </>
            )}
          </button>
        </footer>
      </form>
    </Frame>
  );
}

export function PortalConfirmDialog({ title, who, lead, note, confirmLabel, pendingLabel, pending, error, onConfirm, onClose }) {
  return (
    <Frame title={title} onClose={onClose}>
      <form
        onSubmit={(e) => {
          e.preventDefault();
          if (!pending) onConfirm();
        }}
      >
        <div className="cq-modal-body">
          <Who who={who} />
          {lead && <p className="cq-modal-lead">{lead}</p>}
          {note && <p className="cq-modal-note">{note}</p>}
          <Problem error={error} />
        </div>
        <footer className="cq-modal-foot">
          <button type="button" className="cq-button" onClick={onClose}>
            Cancel
          </button>
          <button type="submit" className="cq-button primary" disabled={pending}>
            {pending ? (
              <>
                <Loader /> {pendingLabel}
              </>
            ) : (
              <>
                <CheckCircle2 size={14} /> {confirmLabel}
              </>
            )}
          </button>
        </footer>
      </form>
    </Frame>
  );
}
