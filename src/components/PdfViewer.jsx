/*
 * A PDF LAS made, shown in the app as the Sanction Memo is (human, 2026-10-15): a wide
 * dialog with the PDF in a frame (a blob: URL, which the server's CSP lets it frame), Close
 * and Download. Download saves it under `fileName` through a temporary <a download>.
 * `children` go above the frame (the invoice viewer's choice of invoice). The caller made
 * the URL and revokes it in onClose.
 */
import React from "react";
import { Download } from "lucide-react";
import { Button } from "./Button.jsx";
import { Modal } from "./Modal.jsx";

export function savePdf(url, fileName) {
  const a = Object.assign(document.createElement("a"), { href: url, download: fileName });
  document.body.appendChild(a);
  a.click();
  a.remove();
}

/* `bodyClass` adds a class to the body: the loan closure documents' page-shaped dialog (.closure-review). */
export function PdfViewer({ title, subtitle, url, fileName, onClose, children, bodyClass = "" }) {
  return (
    <Modal title={title} subtitle={subtitle} onClose={onClose} wide="full">
      <div className={"modal-body" + (bodyClass ? " " + bodyClass : "")}>
        {children}
        <iframe className="memo-frame" title={title} src={url} />
      </div>
      <footer className="modal-foot">
        <Button secondary onClick={onClose}>
          Close
        </Button>
        <Button onClick={() => savePdf(url, fileName)}>
          <Download size={14} />
          Download
        </Button>
      </footer>
    </Modal>
  );
}
