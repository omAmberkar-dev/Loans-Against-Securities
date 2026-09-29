import React, { useState } from "react";
import { AlertTriangle, Trash2 } from "lucide-react";
import { resetWorkspace } from "../api/endpoints.js";
import { Button } from "../components/Button.jsx";
import { Field } from "../components/Field.jsx";
import { Modal } from "../components/Modal.jsx";
/*
 * The administrator's reset, in its own dialog because it is the only action in the
 * product that destroys data an operator cannot recreate by working. The confirmation is
 * typed rather than clicked — a second button is just another button, and this one cannot
 * be undone — and the server insists on the same word, so the dialog is a courtesy to the
 * administrator rather than the control itself.
 */
export function ResetWorkspace({ onClose, onDone }) {
  const [confirm, setConfirm] = useState(""),
    [busy, setBusy] = useState(false),
    [error, setError] = useState("");
  async function submit(e) {
    e.preventDefault();
    setBusy(true);
    setError("");
    try {
      const r = await resetWorkspace(confirm);
      const removed = Object.values(r.removed).reduce((a, b) => a + b, 0);
      onDone(
        `Workspace reset · ${removed} record${removed === 1 ? "" : "s"} removed`,
      );
    } catch (e) {
      setError(e.message);
      setBusy(false);
    }
  }
  return (
    <Modal
      title="Reset workspace data"
      subtitle="Administrator only · this cannot be undone"
      onClose={onClose}
    >
      <form onSubmit={submit}>
        <div className="modal-body">
          <div className="notice amber">
            <AlertTriangle size={18} />
            <span>
              Every customer, application, pledge, loan, invoice, receipt,
              margin call, mandate, journal, notification and end-of-day run is
              removed, and customer codes start again at LASC-000001.
            </span>
          </div>
          <p className="reset-keeps">
            <b>Kept:</b> the loan products and their SAP product types, the
            securities master, the lending policy and every other master table,
            and the audit trail — which records this reset and what it removed.
            A customer already created in SAP stays in SAP: a business partner
            can be blocked or archived there, never deleted.
          </p>
          <Field
            label="Type RESET to confirm"
            value={confirm}
            onChange={(e) => setConfirm(e.target.value)}
            placeholder="RESET"
            autoComplete="off"
            spellCheck="false"
            required
          />
          {error && (
            <div className="error" role="alert">
              {error}
            </div>
          )}
        </div>
        <footer className="modal-foot">
          <Button secondary type="button" onClick={onClose}>
            Cancel
          </Button>
          <Button danger disabled={busy || confirm !== "RESET"}>
            <Trash2 size={15} />
            {busy ? "Resetting…" : "Reset workspace"}
          </Button>
        </footer>
      </form>
    </Modal>
  );
}
