/*
 * The customer record popup of the Customer Onboarding Approvals queue, laid out as the
 * vendor app's VendorDetailDialog: a tinted header (avatar, "Customer Record" eyebrow, name,
 * chips, status, close), tabs of bordered sections with label / value fields, and a footer
 * with the checker's action. The fields are the customer request's own; the vendor popup's
 * SAP vendor, Reject and Relationship Manager picker have no LAS counterpart. The Supporting
 * Documents tab lists the request's files from SAP (RequestDocuments: View and Download; a
 * maker's Upload, Replace and Remove until the request is approved or rejected).
 */
import React, { useEffect, useState } from "react";
import { createPortal } from "react-dom";
import { AlertCircle, AlertTriangle, Pencil, RotateCcw, Undo2, X, XCircle } from "lucide-react";
import { Loader } from "../../components/Loader.jsx";
import { RequestDocuments } from "./CustomerDocuments.jsx";
import { StatusBadge, initials } from "./cqShared.jsx";

const MONO = new Set(["sapCustomer", "pan", "gstin", "cin", "registrationNumber", "udyamNumber", "aadhaar", "accountNumber", "ifsc", "dematId", "dpId", "boId"]);
const maskAccount = (n = "") => (n ? `•••• •••• ${n.slice(-4)}` : "");
const stamp = (v) => {
  const d = new Date(String(v).replace(" ", "T"));
  return v && !Number.isNaN(d.getTime())
    ? d.toLocaleString("en-IN", { day: "2-digit", month: "short", year: "numeric", hour: "2-digit", minute: "2-digit" })
    : v || "";
};

/* [label, value, mono?] by tab and section, from the request and its form values. */
function tabs(r) {
  const v = r.values;
  return [
    {
      label: "Overview",
      sections: [
        { title: "Identity & Classification", fields: [["Customer Legal Name", v.vendorLegalName, "wide"], ["Customer Type", v.vendorType], ["Status", r.status]] },
        { title: "Contact", fields: [["Email", v.vendorEmail], ["Contact No", r.phone]] },
      ],
    },
    {
      label: "Compliance & Banking",
      sections: [
        {
          title: "Registration & Compliance",
          fields: [
            ["PAN", v.pan, "pan"],
            ["GSTIN", v.gstin, "gstin"],
            ["CIN", v.cin, "cin"],
            ["Registration No", v.registrationNumber, "registrationNumber"],
            ["Udyam No", v.udyamNumber, "udyamNumber"],
            ["MSME Status", v.msmeStatus],
            ["Aadhaar No", v.aadhaar, "aadhaar"],
          ],
        },
        {
          title: "Banking Details",
          fields: [
            ["Account Holder", v.accountHolderName],
            ["Bank", v.bankName],
            ["Branch", v.branchName],
            ["Account No", maskAccount(v.accountNumber), "accountNumber"],
            ["IFSC", v.ifsc, "ifsc"],
            ["Currency", v.currency],
          ],
        },
        {
          title: "Demat Account Details",
          fields: [
            ["Demat ID", v.dematId, "dematId"],
            ["DP ID", v.dpId, "dpId"],
            ["BO ID", v.boId, "boId"],
            ["Depository", v.depository],
          ],
        },
      ],
    },
    {
      label: "Address & System",
      sections: [
        {
          title: "Address",
          fields: [
            ["Address", v.registeredAddress1, "wide"],
            ["City", v.registeredCity],
            ["State", v.registeredState],
            ["Postal Code", v.registeredPostalCode],
            ["Country", v.registeredCountry],
          ],
        },
        {
          title: "System & Audit",
          fields: [
            ["SAP Request No.", r.id, "sapCustomer"],
            ["SAP Customer No.", r.sapCustomer || (r.status === "Rejected" ? "Not created" : "Pending checker approval"), r.sapCustomer ? "sapCustomer" : undefined],
            ["SAP Status", r.sapStatus],
            ["Year Established", v.yearEstablished],
            ["Relationship Manager", v.assignedRm],
            ["Maker", r.createdBy],
            ["Raised", r.createdAt],
            ["Checker", r.approvedBy || r.rejectedBy || r.reversedBy],
            [r.status === "Rejected" ? "Rejected" : r.status === "Reversed" ? "Reversed" : "Approved", stamp(r.approvedAt || r.rejectedAt || r.reversedAt)],
          ],
        },
      ],
    },
  ];
}

const Field = ({ label, value, mono, wide }) => (
  <div className={"cq-field" + (wide ? " wide" : "")}>
    <span>{label}</span>
    <b className={(value ? "" : "empty ") + (mono ? "mono" : "")}>{value || "—"}</b>
  </div>
);
const Section = ({ title, children }) => (
  <section className="cq-section">
    <h4>
      <i />
      {title}
    </h4>
    <div className="cq-section-grid">{children}</div>
  </section>
);

/* `canChangeDocuments`: the user's role may upload, replace and remove documents (a maker). */
export function CustomerRequestDialog({ request, canAct, canEdit, canChangeDocuments = false, pending, error, onApprove, onReject, onReturn, onReverse, onEdit, onClose }) {
  const [active, setActive] = useState(0);
  useEffect(() => {
    const keys = (e) => e.key === "Escape" && onClose();
    const overflow = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    document.addEventListener("keydown", keys);
    return () => {
      document.body.style.overflow = overflow;
      document.removeEventListener("keydown", keys);
    };
  }, [onClose]);
  if (!request) return null;
  const all = tabs(request);
  const labels = [...all.map((t) => t.label), "Supporting Documents"];
  const rm = request.values.assignedRm;
  const isPending = request.status === "Pending";

  // Drawn at the end of <body> (a portal), above the page's own layers (see Frame).
  return createPortal(
    <div className="overlay cq-overlay" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <div className="cq cq-dialog" role="dialog" aria-modal="true" aria-label={`Customer record: ${request.name}`}>
        <header className="cq-dialog-head">
          <div className="cq-dialog-id">
            <span className="cq-avatar large">{initials(request.name)}</span>
            <div>
              <p>Customer Record</p>
              <h3>{request.name}</h3>
            </div>
          </div>
          <div className="cq-dialog-chips">
            {rm && <span className="cq-chip">RM: {rm}</span>}
            <span className="cq-chip">SAP Request No. {request.id}</span>
            {request.sapCustomer && <span className="cq-chip">SAP Customer No. {request.sapCustomer}</span>}
            <StatusBadge value={request.status} bordered />
            <button type="button" className="cq-close" aria-label="Close" onClick={onClose}>
              <X size={18} />
            </button>
          </div>
        </header>

        {request.status === "Returned" && (
          <div className="cq-banner-note returned" role="note">
            <span className="cq-banner-icon">
              <AlertTriangle size={16} />
            </span>
            <div>
              <b>Request Returned for Correction</b>
              <small>
                Returned by {request.returnedBy} · {request.returnedAt}
              </small>
              <p>“{request.returnRemarks}”</p>
              {request.returnItems?.length > 0 && (
                <span className="cq-chips">
                  {request.returnItems.map((a) => (
                    <span key={a} className="cq-chip">
                      {a}
                    </span>
                  ))}
                </span>
              )}
            </div>
            {canEdit && (
              <button type="button" className="cq-button primary" onClick={onEdit}>
                <Pencil size={14} /> Edit &amp; Reapply
              </button>
            )}
          </div>
        )}
        {request.status === "Rejected" && (
          <div className="cq-banner-note rejected" role="note">
            <span className="cq-banner-icon">
              <XCircle size={16} />
            </span>
            <div>
              <b>Request Rejected</b>
              <small>
                Rejected by {request.rejectedBy} · {request.rejectedAt}
              </small>
              {request.rejectionReason && <p>“{request.rejectionReason}”</p>}
            </div>
          </div>
        )}
        {request.status === "Reversed" && !request.sapCustomer && (
          <div className="cq-banner-note returned" role="note">
            <span className="cq-banner-icon">
              <AlertTriangle size={16} />
            </span>
            <div>
              <b>Request Reversed for Correction</b>
              <small>
                Returned by {request.returnedBy} · {stamp(request.returnedAt)}
              </small>
              {request.returnRemarks && <p>“{request.returnRemarks}”</p>}
            </div>
            {canEdit && (
              <button type="button" className="cq-button primary" onClick={onEdit}>
                <Pencil size={14} /> Edit &amp; Reapply
              </button>
            )}
          </div>
        )}
        {request.status === "Reversed" && request.sapCustomer && (
          <div className="cq-banner-note rejected" role="note">
            <span className="cq-banner-icon">
              <Undo2 size={16} />
            </span>
            <div>
              <b>Approval Reversed</b>
              <small>
                Reversed by {request.reversedBy} · {stamp(request.reversedAt)}
              </small>
            </div>
          </div>
        )}

        {error && (
          <div className="cq-dialog-error" role="alert">
            <AlertCircle size={16} />
            <div>{error}</div>
          </div>
        )}

        <div className="cq-tabs inset" role="tablist">
          {labels.map((label, i) => (
            <button key={label} type="button" role="tab" aria-selected={active === i} className={active === i ? "active" : ""} onClick={() => setActive(i)}>
              {label}
            </button>
          ))}
        </div>

        <div className="cq-dialog-body">
          {active < all.length ? (
            all[active].sections.map((s) => (
              <Section key={s.title} title={s.title}>
                {s.fields.map(([label, value, kind]) => (
                  <Field key={label} label={label} value={value} wide={kind === "wide"} mono={MONO.has(kind)} />
                ))}
              </Section>
            ))
          ) : (
            <section className="cq-section">
              <h4>
                <i />
                Supporting Documents
              </h4>
              <RequestDocuments request={request} canChange={canChangeDocuments} />
            </section>
          )}
          {active === 2 && request.history?.length > 0 && (
            <section className="cq-section">
              <h4>
                <i />
                History
              </h4>
              <ol className="cq-history">
                {request.history.map((h, i) => (
                  <li key={i}>
                    <b>{h.event}</b>
                    <small>
                      {h.by} · {h.at}
                    </small>
                    {h.detail && <p>{h.detail}</p>}
                  </li>
                ))}
              </ol>
            </section>
          )}
        </div>

        {isPending && canAct && (
          <footer className="cq-dialog-foot">
            {onReject && (
              <button type="button" className="cq-button danger-outline" disabled={pending} onClick={onReject}>
                <XCircle size={14} /> Reject
              </button>
            )}
            {onReturn && (
              <button type="button" className="cq-button warning" disabled={pending} onClick={onReturn}>
                <RotateCcw size={14} /> Return for Correction
              </button>
            )}
            <button
              type="button"
              className="cq-button primary"
              disabled={pending}
              onClick={onApprove}
            >
              {pending ? (
                <>
                  <Loader /> Approving…
                </>
              ) : (
                "Approve Customer"
              )}
            </button>
          </footer>
        )}
        {request.status === "Approved" && canAct && onReverse && (
          <footer className="cq-dialog-foot">
            <button type="button" className="cq-button warning" disabled={pending} onClick={onReverse}>
              <Undo2 size={14} /> Reverse Approval
            </button>
          </footer>
        )}
      </div>
    </div>,
    document.body,
  );
}
