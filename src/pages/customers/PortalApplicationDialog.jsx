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
 *
 * The maker's form (2026-11-18), the same editability as a sanction received from the portal (workflowForms.js: the fields the
 * portal supplied are locked, the rest are open): a value the customer entered, and a verified one, is read-only with a lock; an
 * empty field the customer left blank is an input the maker fills in. The Demat and Bank details are required: Submit for Approval
 * stays off until they are all complete (the portal refuses it too, las_integration.py). The checker's Approve is held the same way.
 */
import React, { useEffect, useState } from "react";
import { AlertTriangle, BadgeCheck, CheckCircle2, ExternalLink, RotateCcw, Save, Search, Send, UserPlus, XCircle } from "lucide-react";
import { useDematLookup } from "./vendorRequest/useIdentityChecks.js";
import { Button } from "../../components/Button.jsx";
import { Modal } from "../../components/Modal.jsx";
import { Field, ReadonlyField } from "../../components/Field.jsx";
import { details, section, verbatim } from "../../modals/details/detailsGrid.jsx";
import { alphaOut } from "../../utils/sapNumber.js";
import { titleCase } from "../../utils/format.js";
import { cinApplies, udyamApplies } from "../../../server/services/vendor-request-rules.mjs";
import { LOCKED_FIELDS, MAKER_REQUIRED, REQUIRED_LABELS, isFilled, missingRequired } from "../../../server/services/portal-application-rules.mjs";
import {
  actOnPortalApplication,
  createPortalSapCustomer,
  editPortalApplication,
  getPortalApplication,
  getPortalDocument,
  getPortalSapCustomer,
} from "../../api/endpoints.js";
import { Loader } from "../../components/Loader.jsx";
import { Skeleton } from "../../components/Skeleton.jsx";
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
   maker must see that it is missing. The portal sends no demat fields at all while its database lacks
   the columns (its demat_account.sql not run). */
const DEMAT_TITLE = "Demat Account Details";
export const DEMAT_MISSING =
  "The portal sent no demat account details for this customer. A loan against securities needs the demat account the securities are pledged from: return the application for correction and flag the demat fields.";
/* The maker's form: the same fact, with the maker's own step (the Demat details are filled in here and are required). */
const DEMAT_KEYS = ["demat_id", "dp_id", "bo_id", "depository"];
const MAKER_DEMAT_MISSING =
  "The portal sent no demat account details for this customer. Fill in the Demat ID, DP ID, BO ID and Depository below: they are required before the application is submitted.";

/* The verified fields: they come from the GSTIN / PAN / Aadhaar / MSME checks, so they read as verified, not as typed. */
const VERIFIED = ["pan", "gstin", "msme_status", "cin", "udyam_number", "registration_number", "aadhaar_no"];

/* The fields the maker may fill in when the customer left them empty (the portal's editable list, less the locked ones). */
const FILLABLE = [
  "currency", "contact_no", "date_of_birth",
  "account_holder_name", "bank_name", "branch_name", "bank_account_no", "ifsc_code",
  "demat_id", "dp_id", "bo_id", "depository",
  "street", "city", "district", "region", "postal_code",
];
const canFillKey = (key) => FILLABLE.includes(key) && !LOCKED_FIELDS.includes(key);
const SELECTS = { depository: ["CDSL", "NSDL"] };

/* [label, value, kind, key] by tab and section; kind "wide" spans the row, "mono" is a code, key the portal's field. */
function tabs(a, d, sap) {
  const contact = [
    ["Contact Person", [d.title, d.name].filter(Boolean).join(" "), "", "contact_person"],
    ["Email", d.email, "", "email"],
    ["Contact No", d.contact_no, "", "contact_no"],
  ];
  if (Object.prototype.hasOwnProperty.call(d, "date_of_birth")) contact.push(["Date of Birth", d.date_of_birth, "", "date_of_birth"]);
  return [
    {
      label: "Overview",
      sections: [
        {
          title: "Identity & Classification",
          fields: [
            ["Customer Legal Name", d.vendor_legal_name, "wide", "vendor_legal_name"],
            ["Customer Type", d.vendor_type, "", "vendor_type"],
            ["Year Established", d.year_established, "", "year_established"],
            ["Relationship Manager", d.assigned_rm, "", "assigned_rm"],
          ],
        },
        { title: "Contact", fields: contact },
      ],
    },
    {
      label: "Compliance & Banking",
      sections: [
        {
          title: "Registration & Compliance",
          fields: [
            ["PAN", d.pan, "mono", "pan"],
            ["GSTIN", d.gstin, "mono", "gstin"],
            // The MSME status decides which one the customer gives (2026-11-16); a leftover of the other is not shown.
            ["CIN", cinApplies(d.msme_status) ? d.cin : "", "mono", "cin"],
            ["Registration No", d.registration_number, "mono", "registration_number"],
            ["Udyam No", udyamApplies(d.msme_status) ? d.udyam_number : "", "mono", "udyam_number"],
            ["MSME Status", d.msme_status, "", "msme_status"],
            ["Aadhaar No", d.aadhaar_no, "mono", "aadhaar_no"],
          ],
        },
        {
          title: "Banking Details",
          fields: [
            ["Account Holder", d.account_holder_name, "", "account_holder_name"],
            ["Bank", d.bank_name, "", "bank_name"],
            ["Branch", d.branch_name, "", "branch_name"],
            ["Account No", maskAccount(d.bank_account_no), "mono", "bank_account_no"],
            ["IFSC", d.ifsc_code, "mono", "ifsc_code"],
            ["Currency", d.currency, "", "currency"],
          ],
        },
        {
          title: DEMAT_TITLE,
          fields: [
            // As entered: a numeric ID keeps its leading zeros (not an SAP number to ALPHA-convert).
            ["Demat ID", verbatim(d.demat_id), "mono", "demat_id"],
            ["DP ID", verbatim(d.dp_id), "mono", "dp_id"],
            ["BO ID", verbatim(d.bo_id), "mono", "bo_id"],
            ["Depository", d.depository, "", "depository"],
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
            ["Street", d.street, "wide", "street"],
            ["City", d.city, "", "city"],
            ["District", d.district, "", "district"],
            ["State", d.region, "", "region"],
            ["Postal Code", d.postal_code, "", "postal_code"],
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

/* The read-only value of a field in the form: its text, from the portal's value when it is text, else the raw one. */
const textOf = (value, d, key) => (typeof value === "string" ? value : key ? String(d[key] ?? "") : "");

/* Why a field is read-only in the maker's form: verified, entered by the customer, or not something the maker fills in. */
const lockTip = (key, d) => {
  if (VERIFIED.includes(key)) return "Verified. It cannot be changed here.";
  if (isFilled(d[key])) return "Entered by the customer. It cannot be changed here.";
  return "Not filled in by the customer, and not part of what the maker fills in.";
};

export function PortalApplicationDialog({ id, role, canCreateSap, onDone, onClose }) {
  const [app, setApp] = useState(null);
  const [loadError, setLoadError] = useState("");
  const [busy, setBusy] = useState("");
  const [error, setError] = useState("");
  const [rejecting, setRejecting] = useState(false);
  const [returning, setReturning] = useState(false);
  const [draft, setDraft] = useState({}); // what the maker has typed into the empty fields, not yet saved
  const [confirmAccount, setConfirmAccount] = useState(""); // the maker's re-entry of the account number, never saved
  const [saved, setSaved] = useState(""); // what the last save did, shown above the details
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

  /* The maker fills in the form here: the queue is the maker's, and the user holds the maker role. */
  const canFill = !!app && role === "maker" && app.queue === "maker";
  const details_ = app?.details || {};
  const missing = app ? missingRequired(details_) : [];
  const typed = Object.keys(draft).filter((k) => String(draft[k] ?? "").trim() !== "");
  const set = (key, value) => setDraft((d) => ({ ...d, [key]: value }));
  /* A typed account number must be entered twice, the same both times, before it can be saved. */
  const accountTyped = String(draft.bank_account_no ?? "").trim();
  const accountMismatch = accountTyped !== "" && confirmAccount.trim() !== accountTyped;

  /* The Verify beside the Demat ID: the same lookup the maker's own customer form uses (useDematLookup, POST /api/verification
     DEMAT), over this form's fields. It fills only what is still open: a value the customer entered stays as it is. */
  const dematForm = {
    values: { dematId: draft.demat_id ?? details_.demat_id ?? "" },
    clearErrors: () => {},
    setMany: (patch) => {
      const keys = { dpId: "dp_id", boId: "bo_id", depository: "depository" };
      setDraft((d) => {
        const next = { ...d };
        for (const [from, key] of Object.entries(keys))
          if (patch[from] && !isFilled(details_[key])) next[key] = patch[from];
        if (patch.dematId && !isFilled(details_.demat_id)) next.demat_id = patch.dematId;
        return next;
      });
    },
  };
  const demat = useDematLookup(dematForm);
  const verifyDemat = canFill ? (
    <div className="pa-verify">
      {demat.verified ? (
        <span className="vr-verified">
          <BadgeCheck size={14} /> Verified
        </span>
      ) : (
        <button
          type="button"
          className="button secondary small"
          onClick={demat.verify}
          disabled={demat.loading || !!busy || !dematForm.values.dematId.trim()}
          aria-label="Verify Demat ID"
        >
          {demat.loading ? <Loader /> : <Search size={14} />}
          Verify
        </button>
      )}
      {demat.verified && demat.message && (
        <small className="muted" role="status">
          {demat.message}
        </small>
      )}
      {demat.failed && (
        <small role="alert" className="vr-verify-error">
          {demat.message}
        </small>
      )}
    </div>
  ) : null;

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

  /* The maker's typed values, saved on the portal; the form then shows them as the customer's, locked. */
  async function saveDetails() {
    setBusy("details");
    setError("");
    try {
      const payload = Object.fromEntries(typed.map((k) => [k, String(draft[k]).trim()]));
      const r = await editPortalApplication(app.id, payload);
      setDraft({});
      setConfirmAccount("");
      setSaved(`Saved ${r.changed.length} detail${r.changed.length > 1 ? "s" : ""}. The application stays with you until you submit it.`);
      load();
    } catch (e) {
      setError(e.message);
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
  const tabSections = app ? tabs(app, details_, sap).flatMap((t) => t.sections) : [];

  /* The Demat and Bank details block Submit (maker) and Approve (checker) until they are all complete. */
  const gate = accountMismatch
    ? "Account No and Confirm Account Number must match."
    : !missing.length && typed.length && canFill
      ? "Save the details you entered before submitting."
      : "";

  /* One field in the maker's form: an input when the maker fills it in, else read-only with its reason. */
  function formField([label, value, kind, key]) {
    const wide = kind === "wide" ? "wide" : "";
    if (canFill && key && canFillKey(key) && !isFilled(details_[key])) {
      const options = SELECTS[key];
      const required = MAKER_REQUIRED.includes(key);
      const input = (
        <Field key={key} label={label} required={required} className={wide} tip={required ? "Required before the application is submitted." : undefined}>
          {options ? (
            <select value={draft[key] ?? ""} onChange={(e) => set(key, e.target.value)} disabled={!!busy}>
              <option value="">—</option>
              {options.map((o) => (
                <option key={o} value={o}>
                  {o}
                </option>
              ))}
            </select>
          ) : (
            <input
              type={key === "date_of_birth" ? "date" : "text"}
              value={draft[key] ?? ""}
              onChange={(e) => set(key, e.target.value)}
              disabled={!!busy}
            />
          )}
          {key === "demat_id" && verifyDemat}
        </Field>
      );
      if (key !== "bank_account_no") return input;
      // The number is typed twice; the second entry shows as dots so it is typed, not pasted from the first.
      return (
        <React.Fragment key={key}>
          {input}
          <Field label="Confirm Account Number" required tip="Re-enter the account number. It must match Account No." className={accountMismatch ? "has-error" : ""}>
            <input
              type="password"
              autoComplete="off"
              value={confirmAccount}
              onChange={(e) => setConfirmAccount(e.target.value)}
              onPaste={(e) => e.preventDefault()}
              aria-invalid={accountMismatch}
              disabled={!!busy}
            />
            {accountMismatch && <small role="alert">Account numbers do not match.</small>}
          </Field>
        </React.Fragment>
      );
    }
    // A Demat ID the customer already entered is read-only, but still verifies, to fill the account's empty DP ID, BO ID and depository.
    if (canFill && key === "demat_id" && isFilled(details_[key])) {
      return (
        <div key={key} className={`pa-demat-id ${wide}`}>
          <ReadonlyField label={label} value={textOf(value, details_, key)} tip={lockTip(key, details_)} />
          {verifyDemat}
        </div>
      );
    }
    // A read-only value left empty is not shown, as the details list leaves it out (a CIN that does not apply, for one).
    const text = textOf(value, details_, key);
    if (text === "") return null;
    return (
      <ReadonlyField
        key={key || label}
        label={label}
        value={text}
        tip={key ? lockTip(key, details_) : "Not filled in by the customer, and not part of what the maker fills in."}
        className={wide}
      />
    );
  }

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
          ? !loadError && <Skeleton variant="form" rows={5} label="Loading the application from the portal" />
          : (
            <>
              {saved && (
                <p className="pa-saved" role="status">
                  {saved}
                </p>
              )}
              <EarlierReturns history={app.history} />
              {tabSections.map((s) => {
                // The maker's form: the same sections, with the fields the customer left empty open for the maker.
                if (canFill && s.title !== "System & Audit")
                  return (
                    <section key={s.title} className="detail-section">
                      <h3>{titleCase(s.title)}</h3>
                      {s.title === DEMAT_TITLE && !DEMAT_KEYS.some((k) => Object.prototype.hasOwnProperty.call(details_, k)) && (
                        <p className="muted demat-missing">{MAKER_DEMAT_MISSING}</p>
                      )}
                      <div className="pa-edit-grid">{s.fields.map(formField)}</div>
                    </section>
                  );
                return (
                  <React.Fragment key={s.title}>
                    {details(s.fields.map(([label, value]) => [label, value]), s.title) ??
                      (s.title === DEMAT_TITLE && section(DEMAT_TITLE, <p className="muted demat-missing">{DEMAT_MISSING}</p>))}
                  </React.Fragment>
                );
              })}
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
          {canFill && gate && (
            <span className="muted pa-gate">
              <AlertTriangle size={13} /> {gate}
            </span>
          )}
          {canFill && typed.length > 0 && (
            <Button secondary loading={busy === "details"} disabled={!!busy || accountMismatch} onClick={saveDetails}>
              <Save size={14} /> Save Details
            </Button>
          )}
          <Button secondary danger disabled={!!busy} onClick={() => setRejecting(true)}>
            <XCircle size={14} /> Reject
          </Button>
          <Button warning disabled={!!busy} onClick={() => setReturning(true)}>
            <RotateCcw size={14} /> {role === "maker" ? "Return for Correction" : "Pushback"}
          </Button>
          <Button
            loading={busy === "submit" || busy === "approve"}
            disabled={!!busy || missing.length > 0 || accountMismatch || (canFill && typed.length > 0)}
            onClick={() => act(role === "maker" ? "submit" : "approve")}
          >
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
