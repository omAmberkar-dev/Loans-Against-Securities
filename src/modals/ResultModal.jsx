import React from "react";
import { AlertTriangle, CheckCircle2 } from "lucide-react";
import { Button } from "../components/Button.jsx";
import { Modal } from "../components/Modal.jsx";
/*
 * The outcome of an action that went to SAP, as its own small dialog: "Successfully
 * Approved" with the Sanction No, or SAP's own error text. `lines` are shown as written.
 */
export function ResultModal({ tone, title, lines = [], onClose }) {
  const Icon = tone === "error" ? AlertTriangle : CheckCircle2;
  return (
    <Modal title={title} onClose={onClose}>
      <div className="modal-body">
        <div className={"result " + (tone === "error" ? "result-error" : "result-success")}>
          <Icon size={22} aria-hidden="true" />
          <div>
            {lines.map((l) => (
              <p key={l}>{l}</p>
            ))}
          </div>
        </div>
      </div>
      <footer className="modal-foot">
        <span />
        <Button onClick={onClose}>OK</Button>
      </footer>
    </Modal>
  );
}
