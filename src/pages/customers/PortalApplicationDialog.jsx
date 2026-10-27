/*
 * One application from the Customer Onboarding portal, laid out as the Customer Request
 * dialog (CustomerRequestDialog.jsx): a tinted header, tabs of bordered sections with every
 * detail the portal returns (the Demat section included), its documents (each opened in the
 * app through the portal's content endpoint) and a footer with the actions of the queue it is
 * in: the maker's Reject, Return to Customer and Submit for Approval; the checker's Reject,
 * Return and Approve. `role` is the queue the application is in, when this user may act there.
 * The portal's own message is shown when an action is refused (409: it moved meanwhile).
 * An approved application shows its SAP customer (found by its portal id); one approved
 * without it gets Create SAP Customer, for a checker (`canCreateSap`).
 */
import React, { useEffect, useState } from "react";
import { createPortal } from "react-dom";
import { AlertCircle, CheckCircle2, ExternalLink, RotateCcw, Send, UserPlus, X, XCircle } from "lucide-react";
import { actOnPortalApplication, createPortalSapCustomer, getPortalApplication, getPortalDocument, getPortalSapCustomer } from "../../api/endpoints.js";
import { Loader } from "../../components/Loader.jsx";
import { PdfViewer } from "../../components/PdfViewer.jsx";
import { PortalRejectDialog, PortalReturnDialog } from "./PortalActionDialogs.jsx";
import { StatusBadge, initials } from "./cqShared.jsx";

const maskAccount = (n = "") => (n ? `•••• •••• ${String(n).slice(-4)}` : "");
const stamp = (v) => {
  const d = new Date(String(v || "").replace(" ", "T"));
  return v && !Number.isNaN(d.getTime())
    ? d.toLocaleString("en-IN", { day: "2-digit", month: "short", year: "numeric", hour: "2-digit", minute: "2-digit" })
    : v || "";
};
const size = (bytes) => (bytes == null ? "" : bytes < 1024 * 1024 ? `${Math.max(1, Math.round(bytes / 1024))} KB` : `${(bytes / 1024 / 1024).toFixed(1)} MB`);
/* The portal's status, in the queue's words. */
export const portalStatus = (status) =>
  ({ pending: "Waiting for maker", "01": "Waiting for checker", active: "Approved", returned: "Returned to customer", rejected: "Rejected" })[
    String(status || "").toLowerCase()
  ] || status;

/* [label, value, kind] by tab and section; kind "wide" spans the row, "mono" is a code. */
function tabs(a, d, sap) {
  return [
    {
      label: "Overview",
      sections: [
        {
          title: "Identity & Classification",
          fields: [
            ["Customer Legal Name", d.vendor_legal_name, "wide"],
            ["Customer Type", d.vendor_type],
            ["Year Established", d.year_established],
            ["Relationship Manager", d.assigned_rm],
          ],
        },
        { title: "Contact", fields: [["Contact Person", [d.title, d.name].filter(Boolean).join(" ")], ["Email", d.email], ["Contact No", d.contact_no]] },
      ],
    },
    {
      label: "Compliance & Banking",
      sections: [
        {
          title: "Registration & Compliance",
          fields: [
            ["PAN", d.pan, "mono"],
            ["GSTIN", d.gstin, "mono"],
            ["CIN", d.cin, "mono"],
            ["Registration No", d.registration_number, "mono"],
            ["Udyam No", d.udyam_number, "mono"],
            ["MSME Status", d.msme_status],
            ["Aadhaar No", d.aadhaar_no, "mono"],
          ],
        },
        {
          title: "Banking Details",
          fields: [
            ["Account Holder", d.account_holder_name],
            ["Bank", d.bank_name],
            ["Branch", d.branch_name],
            ["Account No", maskAccount(d.bank_account_no), "mono"],
            ["IFSC", d.ifsc_code, "mono"],
            ["Currency", d.currency],
          ],
        },
        {
          title: "Demat Account Details",
          fields: [
            ["Demat ID", d.demat_id, "mono"],
            ["DP ID", d.dp_id, "mono"],
            ["BO ID", d.bo_id, "mono"],
            ["Depository", d.depository],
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
            ["Street", d.street, "wide"],
            ["City", d.city],
            ["District", d.district],
            ["State", d.region],
            ["Postal Code", d.postal_code],
          ],
        },
        {
          title: "System & Audit",
          fields: [
            ["Application ID", a.id, "mono"],
            ["Portal Status", portalStatus(a.status)],
            ["Stage", a.stage],
            ["Submission Round", a.submission_round],
            ["Submitted", stamp(a.submitted_at)],
            ["Returned", stamp(d.returned_at)],
            ["Created", stamp(d.created_at)],
            ["Updated", stamp(d.updated_at)],
            ["SAP Customer", sap, "mono"],
          ],
        },
      ],
    },
  ];
}

const Field = ({ label, value, mono, wide }) => (
  <div className={"cq-field" + (wide ? " wide" : "")}>
    <span>{label}</span>
    <b className={(value || value === 0 ? "" : "empty ") + (mono ? "mono" : "")}>{value || value === 0 ? value : "—"}</b>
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

export function PortalApplicationDialog({ id, role, canCreateSap, onDone, onClose }) {
  const [app, setApp] = useState(null);
  const [loadError, setLoadError] = useState("");
  const [active, setActive] = useState(0);
  const [busy, setBusy] = useState("");
  const [error, setError] = useState("");
  const [rejecting, setRejecting] = useState(false);
  const [returning, setReturning] = useState(false);
  const [viewer, setViewer] = useState(null); // { url, name }
  const [opening, setOpening] = useState("");
  const [sap, setSap] = useState(undefined); // the SAP customer: undefined while unknown, null when none

  const load = () => {
    setLoadError("");
    getPortalApplication(id)
      .then((a) => {
        setApp(a);
        if (String(a.status).toLowerCase() === "active")
          getPortalSapCustomer(a.id)
            .then((r) => setSap(r.sapCustomer))
            .catch((e) => setError(`Whether SAP has this customer could not be checked: ${e.message}`));
      })
      .catch((e) => setLoadError(e.message));
  };
  useEffect(load, [id]);

  // Esc closes this dialog only when nothing is open over it.
  const covered = rejecting || returning || viewer;
  useEffect(() => {
    const keys = (e) => e.key === "Escape" && !covered && onClose();
    const overflow = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    document.addEventListener("keydown", keys);
    return () => {
      document.body.style.overflow = overflow;
      document.removeEventListener("keydown", keys);
    };
  }, [onClose, covered]);
  useEffect(() => () => viewer && URL.revokeObjectURL(viewer.url), [viewer]);

  /* One action through the portal; on success the queue reloads and this closes. */
  async function act(action, extra = {}) {
    setBusy(action);
    setError("");
    try {
      const r = await actOnPortalApplication(app.id, { role, action, ...extra });
      onDone(r, action, extra.to);
      return true;
    } catch (e) {
      setError(e.message);
      return false;
    } finally {
      setBusy("");
    }
  }

  async function createSap() {
    setBusy("sap");
    setError("");
    try {
      const r = await createPortalSapCustomer(app.id);
      setSap(r.sapCustomer);
      onDone(r, "sap");
    } catch (e) {
      setError(e.message);
    } finally {
      setBusy("");
    }
  }

  async function openDocument(doc) {
    setOpening(doc.blob_name);
    setError("");
    try {
      const blob = await getPortalDocument(app.id, doc.blob_name);
      setViewer({ url: URL.createObjectURL(blob), name: doc.original_name || doc.type || "Document" });
    } catch (e) {
      setError(`${doc.original_name || "The document"} could not be opened: ${e.message}`);
    } finally {
      setOpening("");
    }
  }

  const name = app?.legal_name || "Portal application";
  const all = app ? tabs(app, app.details || {}, sap) : [];
  const labels = [...all.map((t) => t.label), "Supporting Documents"];

  return createPortal(
    <div className="overlay cq-overlay" onMouseDown={(e) => e.target === e.currentTarget && !covered && onClose()}>
      <div className="cq cq-dialog" role="dialog" aria-modal="true" aria-label={`Portal application: ${name}`}>
        <header className="cq-dialog-head">
          <div className="cq-dialog-id">
            <span className="cq-avatar large">{initials(name)}</span>
            <div>
              <p>Portal Application</p>
              <h3>{name}</h3>
            </div>
          </div>
          <div className="cq-dialog-chips">
            {app && <span className="cq-chip">#{app.id}</span>}
            {app?.submission_round > 1 && <span className="cq-chip">Round {app.submission_round}</span>}
            {sap && <span className="cq-chip">SAP Customer {sap}</span>}
            {app && <StatusBadge value={portalStatus(app.status)} bordered />}
            <button type="button" className="cq-close" aria-label="Close" onClick={onClose}>
              <X size={18} />
            </button>
          </div>
        </header>

        {(error || loadError) && (
          <div className="cq-dialog-error" role="alert">
            <AlertCircle size={16} />
            <div>{error || loadError}</div>
            {loadError && (
              <button type="button" className="cq-retry" onClick={load}>
                Retry
              </button>
            )}
          </div>
        )}

        {!app ? (
          !loadError && (
            <div className="cq-dialog-body">
              <p className="cq-modal-note">
                <Loader /> Loading the application from the portal…
              </p>
            </div>
          )
        ) : (
          <>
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
                      <Field key={label} label={label} value={value} wide={kind === "wide"} mono={kind === "mono"} />
                    ))}
                  </Section>
                ))
              ) : (
                <Section title="Supporting Documents">
                  {app.documents === null ? (
                    <Field label="Documents" value="The portal's document storage is not configured, so its documents cannot be listed." wide />
                  ) : app.documents.length === 0 ? (
                    <Field label="Attached" value="" />
                  ) : (
                    app.documents.map((doc) => (
                      <div key={doc.blob_name} className="cq-field wide pa-doc">
                        <span>{doc.type || "Document"}</span>
                        <button type="button" className="table-link" disabled={!!opening} onClick={() => openDocument(doc)}>
                          {opening === doc.blob_name ? <Loader /> : <ExternalLink size={13} />} {doc.original_name || doc.blob_name}
                          {doc.size != null && <small> · {size(doc.size)}</small>}
                        </button>
                      </div>
                    ))
                  )}
                </Section>
              )}
            </div>

            {canCreateSap && sap === null && (
              <footer className="cq-dialog-foot">
                <span className="cq-modal-note">Approved on the portal, but SAP has no customer for it yet.</span>
                <button type="button" className="cq-button primary" disabled={!!busy} onClick={createSap}>
                  {busy === "sap" ? (
                    <>
                      <Loader /> Creating in SAP…
                    </>
                  ) : (
                    <>
                      <UserPlus size={14} /> Create SAP Customer
                    </>
                  )}
                </button>
              </footer>
            )}
            {role && (
              <footer className="cq-dialog-foot">
                <button type="button" className="cq-button danger-outline" disabled={!!busy} onClick={() => setRejecting(true)}>
                  <XCircle size={14} /> Reject
                </button>
                <button type="button" className="cq-button warning" disabled={!!busy} onClick={() => setReturning(true)}>
                  <RotateCcw size={14} /> {role === "maker" ? "Return to Customer" : "Return"}
                </button>
                <button type="button" className="cq-button primary" disabled={!!busy} onClick={() => act(role === "maker" ? "submit" : "approve")}>
                  {busy === "submit" || busy === "approve" ? (
                    <>
                      <Loader /> {role === "maker" ? "Submitting…" : "Approving…"}
                    </>
                  ) : role === "maker" ? (
                    <>
                      <Send size={14} /> Submit for Approval
                    </>
                  ) : (
                    <>
                      <CheckCircle2 size={14} /> Approve
                    </>
                  )}
                </button>
              </footer>
            )}
          </>
        )}
      </div>
      {rejecting && (
        <PortalRejectDialog
          app={app}
          pending={busy === "reject"}
          error={error}
          onConfirm={async (remark) => (await act("reject", { remark })) && setRejecting(false)}
          onClose={() => {
            setRejecting(false);
            setError("");
          }}
        />
      )}
      {returning && (
        <PortalReturnDialog
          app={app}
          role={role}
          pending={busy === "return"}
          error={error}
          onConfirm={async (details) => (await act("return", details)) && setReturning(false)}
          onClose={() => {
            setReturning(false);
            setError("");
          }}
        />
      )}
      {viewer && <PdfViewer title={viewer.name} subtitle={name} url={viewer.url} fileName={viewer.name} onClose={() => setViewer(null)} />}
    </div>,
    document.body,
  );
}
