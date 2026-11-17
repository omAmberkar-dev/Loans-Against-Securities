/*
 * One application from the Customer Onboarding portal, in the shared dialog as the Customer
 * Request record (CustomerRequestDialog.jsx): the header band, the label / value sections of
 * every detail the portal returns (the Demat section included) one under another, its
 * documents (each opened in the app through the portal's content endpoint) and a footer with
 * the actions of the queue it is in: the maker's Reject, Return for Correction (to the customer) and Submit for Approval;
 * the checker's Reject, Return and Approve. `role` is the queue the application is in, when this user may act there.
 * A resubmitted application (round 2 on) says so, and lists the earlier returns with their remarks and flagged fields and
 * when the customer resubmitted, from the portal's history (las_integration.py, application_history.las_history).
 * The portal's own message is shown when an action is refused (409: it moved meanwhile).
 * An approved application shows its SAP customer (found by its portal id); one approved
 * without it gets Create SAP Customer, for a checker (`canCreateSap`).
 */
import React, { useEffect, useState } from "react";
import { CheckCircle2, ExternalLink, RotateCcw, Send, UserPlus, XCircle } from "lucide-react";
import { Button } from "../../components/Button.jsx";
import { Modal } from "../../components/Modal.jsx";
import { details, section, verbatim } from "../../modals/details/detailsGrid.jsx";
import { alphaOut } from "../../utils/sapNumber.js";
import { cinApplies, udyamApplies } from "../../../server/services/vendor-request-rules.mjs";
import { actOnPortalApplication, createPortalSapCustomer, getPortalApplication, getPortalDocument, getPortalSapCustomer } from "../../api/endpoints.js";
import { Loader } from "../../components/Loader.jsx";
import { PdfViewer } from "../../components/PdfViewer.jsx";
import { PortalRejectDialog, PortalReturnDialog } from "./PortalActionDialogs.jsx";
import { RecordId, StatusBadge } from "./cqShared.jsx";
import { Badge } from "../../components/Badge.jsx";
import { localDate } from "../../utils/format.js";

const maskAccount = (n = "") => (n ? `•••• •••• ${String(n).slice(-4)}` : "");
const stamp = (v) => {
  const d = new Date(String(v || "").replace(" ", "T"));
  return v && !Number.isNaN(d.getTime())
    ? localDate(d, true)
    : v || "";
};
const size = (bytes) => (bytes == null ? "" : bytes < 1024 * 1024 ? `${Math.max(1, Math.round(bytes / 1024))} KB` : `${(bytes / 1024 / 1024).toFixed(1)} MB`);
/* The portal's status, in the queue's words. */
export const portalStatus = (status) =>
  ({ pending: "Waiting for maker", "01": "Waiting for checker", active: "Approved", returned: "Returned to customer", rejected: "Rejected" })[
    String(status || "").toLowerCase()
  ] || status;

/* "Resubmitted · round N" from round 2 on: the customer corrected it after a return. */
export const resubmittedLabel = (round) => (Number(round) > 1 ? `Resubmitted · round ${round}` : "");

/* The returns the customer has already answered, newest first: who returned it (role and LAS user), the remark, each
   flagged field with its remark and whether the customer changed it, and when it was resubmitted. */
function EarlierReturns({ history }) {
  const done = (history?.returns || []).filter((r) => r.resubmitted_at).reverse();
  if (!done.length) return null;
  return section(
    "Earlier Correction Remarks",
    <ul className="record-docs">
      {done.map((r) => (
        <li key={`${r.round_no}-${r.rejected_at}`}>
          <span>
            Round {r.round_no} · returned by the {r.role}
            {r.by ? ` (${r.by})` : ""} on {stamp(r.rejected_at)} · resubmitted {stamp(r.resubmitted_at)}
          </span>
          {r.remark && <p className="muted">{r.remark}</p>}
          {r.items.length > 0 && (
            <ul>
              {r.items.map((i) => (
                <li key={`${i.field_key}-${i.reason_label}`}>
                  {i.field_label}: {i.reason_label}
                  {i.remark ? ` (${i.remark})` : ""} · {i.fixed ? "changed by the customer" : "kept as it was"}
                </li>
              ))}
            </ul>
          )}
        </li>
      ))}
    </ul>,
  );
}

/* The Demat section is never left out, as an empty section otherwise is: the securities a LAS loan is
   made against are pledged from this account (the depository pledge names the borrower's BO ID), so a
   maker must see that it is missing and return the application for it. The portal sends no demat
   fields at all while its database lacks the columns (its demat_account.sql not run). */
const DEMAT_TITLE = "Demat Account Details";
export const DEMAT_MISSING =
  "The portal sent no demat account details for this customer. A loan against securities needs the demat account the securities are pledged from: return the application for correction and flag the demat fields.";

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
            // The MSME status decides which one the customer gives (2026-11-16); a leftover of the other is not shown.
            ["CIN", cinApplies(d.msme_status) ? d.cin : "", "mono"],
            ["Registration No", d.registration_number, "mono"],
            ["Udyam No", udyamApplies(d.msme_status) ? d.udyam_number : "", "mono"],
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
          title: DEMAT_TITLE,
          fields: [
            // As entered: a numeric ID keeps its leading zeros (not an SAP number to ALPHA-convert).
            ["Demat ID", verbatim(d.demat_id), "mono"],
            ["DP ID", verbatim(d.dp_id), "mono"],
            ["BO ID", verbatim(d.bo_id), "mono"],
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

export function PortalApplicationDialog({ id, role, canCreateSap, onDone, onClose }) {
  const [app, setApp] = useState(null);
  const [loadError, setLoadError] = useState("");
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

  // Esc and the backdrop close this dialog only when nothing is open over it.
  const covered = rejecting || returning || viewer;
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
  const sections = app ? tabs(app, app.details || {}, sap).flatMap((t) => t.sections) : [];

  /* The shared dialog, as the customer record and every other pop-up (human, 2026-10-29):
     the details in label / value sections one under another, the documents, the actions. */
  return (
    <>
    <Modal
      title={name}
      subtitle={
        app && (
          <span className="record-sub">
            <RecordId label="Portal Application" value={`#${app.id}`} />
            {app.submission_round > 1 && <RecordId label="Round" value={app.submission_round} />}
            {app.submission_round > 1 && <Badge tone="blue">{resubmittedLabel(app.submission_round)}</Badge>}
            {sap && <RecordId label="Customer Id" value={alphaOut(sap)} />}
            <StatusBadge value={portalStatus(app.status)} />
          </span>
        )
      }
      wide="preview"
      art="onboarding"
      onClose={() => !covered && onClose()}
    >
      <div className="modal-body record-body">
        {(error || loadError) && (
          <div className="error" role="alert">
            {error || loadError}{" "}
            {loadError && (
              <button type="button" className="text-button" onClick={load}>
                Retry
              </button>
            )}
          </div>
        )}
        {!app
          ? !loadError && (
              <p className="muted">
                <Loader /> Loading the application from the portal…
              </p>
            )
          : (
            <>
              <EarlierReturns history={app.history} />
              {sections.map((s) => (
                <React.Fragment key={s.title}>
                  {details(s.fields.map(([label, value]) => [label, value]), s.title) ??
                    (s.title === DEMAT_TITLE && section(DEMAT_TITLE, <p className="muted demat-missing">{DEMAT_MISSING}</p>))}
                </React.Fragment>
              ))}
              {section(
                "Supporting Documents",
                app.documents === null ? (
                  <p className="muted">The portal's document storage is not configured, so its documents cannot be listed.</p>
                ) : app.documents.length === 0 ? (
                  <p className="muted">No documents attached.</p>
                ) : (
                  <ul className="record-docs">
                    {app.documents.map((doc) => (
                      <li key={doc.blob_name} className="pa-doc">
                        <span>{doc.type || "Document"}</span>
                        <button type="button" className="table-link" disabled={!!opening} onClick={() => openDocument(doc)}>
                          {opening === doc.blob_name ? <Loader /> : <ExternalLink size={13} />} {doc.original_name || doc.blob_name}
                          {doc.size != null && <small> · {size(doc.size)}</small>}
                        </button>
                      </li>
                    ))}
                  </ul>
                ),
              )}
            </>
          )}
      </div>
      {/* Close, then the queue's actions in the order every screen uses (human, 2026-10-29):
          Reject, Pushback (return), then the approving action. */}
      <footer className="modal-foot record-foot">
        <Button secondary onClick={() => !covered && onClose()}>
          Close
        </Button>
        <span className="record-actions">
      {app && canCreateSap && sap === null && (
        <>
          <span className="muted">Approved on the portal, but SAP has no customer for it yet.</span>
          <Button loading={busy === "sap"} disabled={!!busy} onClick={createSap}>
            {busy === "sap" ? "Creating in SAP…" : (
              <>
                <UserPlus size={14} /> Create SAP Customer
              </>
            )}
          </Button>
        </>
      )}
      {app && role && (
        <>
          <Button secondary danger disabled={!!busy} onClick={() => setRejecting(true)}>
            <XCircle size={14} /> Reject
          </Button>
          <Button warning disabled={!!busy} onClick={() => setReturning(true)}>
            <RotateCcw size={14} /> {role === "maker" ? "Return for Correction" : "Pushback"}
          </Button>
          <Button loading={busy === "submit" || busy === "approve"} disabled={!!busy} onClick={() => act(role === "maker" ? "submit" : "approve")}>
            {busy === "submit" || busy === "approve" ? (
              role === "maker" ? "Submitting…" : "Approving…"
            ) : role === "maker" ? (
              <>
                <Send size={14} /> Submit for Approval
              </>
            ) : (
              <>
                <CheckCircle2 size={14} /> Approve
              </>
            )}
          </Button>
        </>
      )}
        </span>
      </footer>
    </Modal>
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
    </>
  );
}
