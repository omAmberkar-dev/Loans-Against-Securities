import React from "react";
import { AlertTriangle, CheckCircle2 } from "lucide-react";
import { Button } from "../components/Button.jsx";
import { Illustration } from "../components/Illustration.jsx";
import { Modal } from "../components/Modal.jsx";
/*
 * The outcome of an action that went to SAP, as its own small dialog: "Successfully
 * Approved" with the Sanction No, or SAP's own error text. `lines` are shown as written; a
 * line may be { text, href, label }: the text with a link (the customer email's preview).
 */
/* An approval's customer email (server/integrations/approval-mail.mjs) as result lines. */
export const emailResultLines = (email) =>
  email?.note
    ? [
        {
          text: email.note,
          ...(email.previewUrl && {
            href: email.previewUrl,
            label: "Open the email",
          }),
        },
      ]
    : [];
export function ResultModal({ tone, title, lines = [], onClose }) {
  const Icon = tone === "error" ? AlertTriangle : CheckCircle2;
  return (
    <Modal title={title} onClose={onClose} band={false}>
      <div className="modal-body">
        <div
          className={
            "result " + (tone === "error" ? "result-error" : "result-success")
          }
        >
          <Illustration
            name={tone === "error" ? "error" : "success"}
            size={132}
          />
          <div className="result-lines">
            <Icon size={20} aria-hidden="true" />
            <div>
              {lines.map((l) =>
                typeof l === "string" ? (
                  <p key={l}>{l}</p>
                ) : (
                  <p key={l.text}>
                    {l.text}
                    {l.href && (
                      <>
                        {" "}
                        <a
                          href={l.href}
                          target="_blank"
                          rel="noopener noreferrer"
                        >
                          {l.label || l.href}
                        </a>
                      </>
                    )}
                  </p>
                ),
              )}
            </div>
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
