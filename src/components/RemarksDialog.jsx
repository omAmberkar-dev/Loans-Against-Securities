import React, { useRef, useState } from "react";
import { Button } from "./Button.jsx";
import { Modal } from "./Modal.jsx";
import { MarkGrid } from "./FieldMarker.jsx";
import { composeRemarks } from "../utils/returnRemarks.js";

/*
 * The checker's remarks for Reject or Pushback, in their own small pop-up opened by those buttons
 * (human, 2026-11-05: "when we click pushback or reject then only we get the pop up to submit the
 * remark"), over the record under review, which stays open behind it. Required; `minLength` and
 * `maxLength` as the server checks them. `onSubmit(remarks)` returns a promise: while it runs the
 * buttons are disabled and a second click sends nothing; its refusal is shown here, the remarks
 * kept, so the checker can correct and send again. Success closes it (`onClose`) unless the
 * caller already moved on.
 *
 *   kind     "reject" (red) or "pushback" (amber): the confirm button's colour and words
 *   record   what is decided, for the title ("Reject drawdown 10000168")
 *   title    the title's verb instead of Reject / Pushback (the maker's "Return to customer")
 *   fields   a Pushback only: [{ key, label, text, group? }], the record's fields as read-only boxes the checker clicks to flag
 *            for correction, each with a remark. The flags travel inside the remarks text (utils/returnRemarks.js), so the
 *            maker sees them and the usual pushback carries them; `maxLength` counts them too.
 */
export function RemarksDialog({ kind, record = "", label, title, placeholder, minLength = 1, maxLength = 200, fields, onSubmit, onClose }) {
  const reject = kind === "reject";
  const [text, setText] = useState("");
  const [marks, setMarks] = useState({}); // field key -> remark, for each field flagged
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const sending = useRef(false);
  const name = label || (reject ? "Rejection remarks" : "Pushback remarks");
  const send = async (e) => {
    e.preventDefault();
    const flags = (fields || []).filter((f) => f.key in marks).map((f) => ({ label: f.label, remark: marks[f.key] }));
    const why = composeRemarks(text, flags);
    if (why.length > maxLength) return setError(`The remarks and the flagged fields come to ${why.length} characters; at most ${maxLength} are kept. Shorten them.`);
    if (why.length < minLength)
      return setError(
        minLength > 1
          ? `Enter at least ${minLength} characters: ${reject ? "it is the record of why it was rejected" : "it tells the maker what to change"}.`
          : `Enter the remarks to ${reject ? "reject" : "push back"}: they are required, and the maker sees them.`,
      );
    if (sending.current) return;
    sending.current = true;
    setBusy(true);
    setError("");
    try {
      await onSubmit(why);
      onClose();
    } catch (failure) {
      setError(`${reject ? "Not rejected" : "Not pushed back"}: ${failure?.message || failure}`);
      setBusy(false);
    } finally {
      sending.current = false;
    }
  };
  return (
    <Modal title={`${title || (reject ? "Reject" : "Pushback")}${record ? ` ${record}` : ""}`} wide={fields?.length && !reject ? "review" : "narrow"} onClose={() => !busy && onClose()}>
      <form className="remarks-dialog" onSubmit={send} noValidate>
        <div className="modal-body">
          {!reject && fields?.length > 0 && (
            <div className="remarks-marks">
              <p className="pa-rf-hint">Click a field to flag it for correction, then say what to change. Click it again to unflag.</p>
              <MarkGrid fields={fields} marks={marks} onChange={setMarks} />
            </div>
          )}
          <label className={"field" + (error ? " has-error" : "")} data-size="full">
            <span>
              {name} <em aria-hidden="true">*</em>
            </span>
            <textarea
              aria-label={name}
              rows={4}
              maxLength={maxLength}
              value={text}
              autoFocus
              aria-invalid={!!error || undefined}
              placeholder={placeholder || (reject ? "Why it is rejected. The maker sees these remarks." : "What the maker should change before resubmitting.")}
              onChange={(e) => (setText(e.target.value), setError(""))}
            />
            <small className="remarks-count">
              {composeRemarks(text, (fields || []).filter((f) => f.key in marks).map((f) => ({ label: f.label, remark: marks[f.key] }))).length} / {maxLength}
            </small>
            {error && (
              <small className="remarks-error" role="alert">
                {error}
              </small>
            )}
          </label>
        </div>
        <footer className="modal-foot">
          <Button type="button" secondary onClick={onClose} disabled={busy}>
            Cancel
          </Button>
          <Button type="submit" danger={reject} warning={!reject} loading={busy}>
            {busy ? (reject ? "Rejecting…" : "Pushing back…") : reject ? "Reject" : "Pushback"}
          </Button>
        </footer>
      </form>
    </Modal>
  );
}
