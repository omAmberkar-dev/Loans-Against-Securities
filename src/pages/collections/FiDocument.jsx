/*
 * An FI document number as a link that opens the document as SAP holds it (GET /api/sap/journal-entry,
 * ZFS_SD_FIACCDOC JournalEntry with its lines), so the user sees it was posted properly (human,
 * 2026-11-17, for the refund's document on the Refund page's Refunded tab).
 */
import React, { useEffect, useState } from "react";
import { getJournalEntry } from "../../api/endpoints.js";
import { StatusBadge } from "../../components/Badge.jsx";
import { Button } from "../../components/Button.jsx";
import { Skeleton } from "../../components/Skeleton.jsx";
import { Modal } from "../../components/Modal.jsx";
import { date, num } from "../../utils/format.js";

const unpad = (v) => String(v ?? "").trim().replace(/^0+(?=\d)/, "");

/* A refund request's FI documents ("number/year"): stored with its approval, else read from its message
   (refunds approved before the documents were stored). */
export function refundDocuments(r) {
  const stored = r?.result?.documents;
  if (Array.isArray(stored) && stored.length) return stored;
  const m = /FI document ([\d/, ]+)/.exec(r?.result?.message || "");
  return m ? m[1].split(",").map((x) => x.trim()).filter((x) => /^\d+\/\d{4}$/.test(x)) : [];
}

/* `value`: "number/fiscal year". */
export function FiDocumentLink({ companyCode, value }) {
  const [open, setOpen] = useState(false);
  const [document, fiscalYear] = String(value).split("/");
  return (
    <>
      <button type="button" className="text-button pp-link" title="Open the FI document in SAP" onClick={() => setOpen(true)}>
        {unpad(document)}/{fiscalYear}
      </button>
      {open && <FiDocumentDialog companyCode={companyCode} document={document} fiscalYear={fiscalYear} onClose={() => setOpen(false)} />}
    </>
  );
}

const CATEGORY = { D: "Customer", G: "G/L", K: "Supplier" };

export function FiDocumentDialog({ companyCode, document, fiscalYear, onClose }) {
  const [state, setState] = useState({ loading: true });
  useEffect(() => {
    getJournalEntry({ companyCode, document, fiscalYear }).then(
      (r) => setState({ doc: r.document }),
      (e) => setState({ error: e.message || String(e) }),
    );
  }, [companyCode, document, fiscalYear]);
  const d = state.doc;
  const debit = d ? d.items.filter((i) => i.amount > 0).reduce((t, i) => t + i.amount, 0) : 0;
  const credit = d ? -d.items.filter((i) => i.amount < 0).reduce((t, i) => t + i.amount, 0) : 0;
  return (
    <Modal wide title={`FI Document ${unpad(document)}/${fiscalYear}`} subtitle={`Company code ${companyCode} · as SAP holds it`} onClose={onClose}>
      <div className="modal-body rf-body">
        {state.loading && <Skeleton variant="table" rows={4} cols={6} label="Reading the document from SAP" />}
        {state.error && (
          <p className="rc-err" role="alert">
            {state.error}
          </p>
        )}
        {d && (
          <>
            <div className="rf-summary sl-summary">
              <div>
                <span>Document Type</span>
                <b>{d.type || "—"}</b>
              </div>
              <div>
                <span>Posting · Document Date</span>
                <b>
                  {date(d.postingDate)} · {date(d.documentDate)}
                </b>
              </div>
              <div>
                <span>Reference</span>
                <b>{d.reference || "—"}</b>
              </div>
              <div>
                <span>Status</span>
                <b>
                  {d.reversed ? (
                    <StatusBadge tone="red">Reversed{d.reverseDocument ? ` by ${d.reverseDocument}` : ""}</StatusBadge>
                  ) : (
                    <StatusBadge tone="green">Posted</StatusBadge>
                  )}
                </b>
              </div>
            </div>
            <p className="panel-note">
              {d.headerText || "—"} · period {d.period || "—"} · created by {d.createdBy || "—"} · {d.currency}
            </p>
            <div className="table-wrap">
              <table aria-label="Document lines">
                <thead>
                  <tr>
                    <th>Item</th>
                    <th>Type</th>
                    <th>Account</th>
                    <th>Text</th>
                    <th>Assignment</th>
                    <th className="num">Debit</th>
                    <th className="num">Credit</th>
                  </tr>
                </thead>
                <tbody>
                  {d.items.map((i) => (
                    <tr key={i.item}>
                      <td>{i.item}</td>
                      <td>{CATEGORY[i.category] || i.category}</td>
                      <td>
                        {i.customer ? `Customer ${unpad(i.customer)}` : i.supplier ? `Supplier ${unpad(i.supplier)}` : ""}
                        {i.glAccount ? `${i.customer || i.supplier ? " · GL " : "GL "}${i.glAccount}` : ""}
                      </td>
                      <td>{i.text || "—"}</td>
                      <td>{i.assignment || "—"}</td>
                      <td className="num">{i.amount > 0 ? num(i.amount) : ""}</td>
                      <td className="num">{i.amount < 0 ? num(-i.amount) : ""}</td>
                    </tr>
                  ))}
                </tbody>
                <tfoot>
                  <tr>
                    <td colSpan={5}>
                      <b>Total</b>
                    </td>
                    <td className="num">
                      <b>{num(debit)}</b>
                    </td>
                    <td className="num">
                      <b>{num(credit)}</b>
                    </td>
                  </tr>
                </tfoot>
              </table>
            </div>
          </>
        )}
      </div>
      <footer className="modal-foot">
        <Button secondary onClick={onClose}>
          Close
        </Button>
      </footer>
    </Modal>
  );
}
