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
import React, { useEffect, useRef, useState } from "react";
import { SearchSelect } from "../../components/Combo.jsx";
import { AlertTriangle, ArrowRight, BadgeCheck, CheckCircle2, Download, FileText, RotateCcw, Save, Search, Send, UserPlus, XCircle } from "lucide-react";
import { useDematLookup } from "./vendorRequest/useIdentityChecks.js";
import { Button } from "../../components/Button.jsx";
import { Modal } from "../../components/Modal.jsx";
import { Field, ReadonlyField } from "../../components/Field.jsx";
import { NOT_PROVIDED, details, section, verbatim } from "../../modals/details/detailsGrid.jsx";
import { alphaOut } from "../../utils/sapNumber.js";
import { titleCase } from "../../utils/format.js";
import { cinApplies, udyamApplies } from "../../../server/services/vendor-request-rules.mjs";
import { BANK_REQUIRED, DEMAT_REQUIRED, LOCKED_FIELDS, MAKER_REQUIRED, REQUIRED_LABELS, isFilled, missingRequired } from "../../../server/services/portal-application-rules.mjs";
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
import "../../styles/portalApplication.css";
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
    "Correction Remarks",
    <div className="pa-returns">
      {done.map((r) => (
        <article key={`${r.round_no}-${r.rejected_at}`} className="pa-return">
          <header>
            <span className="pa-return-round">Round {r.round_no}</span>
            <span className="pa-return-who">
              Returned by the {r.role}
              {r.by ? ` (${r.by})` : ""}
            </span>
            <span className="pa-return-when">
              {stamp(r.rejected_at)} <ArrowRight size={12} aria-hidden="true" /> resubmitted {stamp(r.resubmitted_at)}
            </span>
          </header>
          {r.remark && <p className="pa-return-remark">{r.remark}</p>}
          {r.items.length > 0 && (
            <ul className="pa-return-items">
              {r.items.map((i) => (
                <li key={`${i.field_key}-${i.reason_label}`}>
                  <b>{i.field_label}</b>
                  <span>
                    {i.reason_label}
                    {i.remark ? ` · ${i.remark}` : ""}
                  </span>
                  <em className={i.fixed ? "fixed" : "kept"}>{i.fixed ? "Changed by the customer" : "Kept as it was"}</em>
                </li>
              ))}
            </ul>
          )}
        </article>
      ))}
    </div>,
  );
}

/* The Demat section is never left out, as an empty section otherwise is: the securities a LAS loan is
   made against are pledged from this account (the depository pledge names the borrower's BO ID), so a
   maker must see that it is missing. The portal sends no demat fields at all while its database lacks
   the columns (its demat_account.sql not run). */
const DEMAT_TITLE = "Demat Account Details";
/* The Basic details tab in two columns: the customer on the left, how to reach and pay it on the right. */
// In row order, two to a row: each row is as tall as its taller section, so the headings of a row share a line.
const BASIC_ORDER = ["Identity & Classification", DEMAT_TITLE, "Registration & Compliance", "Banking Details", "Address", "Contact"];
export const DEMAT_MISSING ="";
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
/* A Demat or Bank field still empty is outlined in the warning colour, its tooltip saying at which stage it is needed
   (customer-readiness-rules.mjs: Demat before a sanction, Bank before a drawdown). */
const pendingStage = (key) =>
  DEMAT_REQUIRED.includes(key) ? "Needed before a sanction can be raised for this customer." : BANK_REQUIRED.includes(key) ? "Needed before a drawdown can be raised for this customer." : "";
const canFillKey = (key) => FILLABLE.includes(key) && !LOCKED_FIELDS.includes(key);
const LOCKED_FOR_CUSTOMER = ["vendor_legal_name", "street", "region", "postal_code", "pan", "email", "registration_number", "contact_person"];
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

/* The MSME status decides whether a CIN or an Udyam No applies; the one that does not is not listed at all.
   Any other field with no value stays listed, as "Not provided" (human, 2026-11-26). */
const applies = (key, d) => !(key === "cin" && !cinApplies(d.msme_status)) && !(key === "udyam_number" && !udyamApplies(d.msme_status));

/* The read-only value of a field in the form: its text, from the portal's value when it is text, else the raw one. */
const textOf = (value, d, key) => (typeof value === "string" ? value : key ? String(d[key] ?? "") : "");

/* Why a field is read-only in the maker's form: verified, entered by the customer, or not something the maker fills in. */
const lockTip = (key, d) => {
  if (VERIFIED.includes(key)) return "Verified. It cannot be changed here.";
  if (isFilled(d[key])) return "Entered by the customer. It cannot be changed here.";
  return "Not filled in by the customer, and not part of what the maker fills in.";
};

/* The History tab's rows, oldest first: when, by (the role), who (the person), what. Built from the application's own
   dates and the portal's returns (each with who returned it and whether the customer resubmitted). */
const timeOf = (v) => {
  const t = new Date(String(v || "").replace(" ", "T")).getTime();
  return Number.isNaN(t) ? 0 : t;
};
const cap = (v) => (v ? String(v).charAt(0).toUpperCase() + String(v).slice(1) : "");
export function historyRows(a, d) {
  const customer = d.name || a.legal_name || "";
  const rows = [];
  const add = (at, by, who, what) => at && rows.push({ at, by, who, what });
  add(d.created_at, "Customer", customer, "Application created on the portal");
  add(a.submitted_at, "Customer", customer, "Submitted");
  const returns = a.history?.returns || [];
  for (const r of returns) {
    add(r.rejected_at, cap(r.role), r.by, `Returned to the customer${r.remark ? `: ${r.remark}` : ""}`);
    add(r.resubmitted_at, "Customer", customer, `Resubmitted (round ${Number(r.round_no) + 1})`);
  }
  if (!returns.length) add(d.returned_at, "", "", "Returned to the customer");
  add(d.updated_at, "System", "", "Last updated");
  return rows.sort((x, y) => timeOf(x.at) - timeOf(y.at));
}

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
  const [tab, setTab] = useState("basic"); // basic | documents | history
  const [picked, setPicked] = useState(""); // the document shown in the Documents tab
  const [preview, setPreview] = useState(null); // { url, type, name } of the picked document
  const [previewing, setPreviewing] = useState(false);
  const files = useRef(new Map()); // document id -> { url, type }: each opened once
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
  const covered = rejecting || returning;
  useEffect(() => () => files.current.forEach((f) => URL.revokeObjectURL(f.url)), []);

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

  /* The picked document in the previewer: fetched through the portal once, then kept for the dialog's life. */
  async function pick(doc) {
    setPicked(doc.id);
    setError("");
    const label = doc.original_name || doc.type || "Document";
    const kept = files.current.get(doc.id);
    if (kept) return setPreview({ ...kept, name: label });
    setPreview(null);
    setPreviewing(true);
    try {
      const blob = await getPortalDocument(app.id, doc.id);
      // The portal's content type can come back empty or generic: fall back to the file's extension.
      const ext = String(doc.original_name || "").split(".").pop().toLowerCase();
      const byExt = { pdf: "application/pdf", png: "image/png", jpg: "image/jpeg", jpeg: "image/jpeg", gif: "image/gif", webp: "image/webp" }[ext];
      const type = /^(image\/|application\/pdf)/.test(blob.type) ? blob.type : byExt || blob.type || "";
      const file = { url: URL.createObjectURL(new Blob([blob], { type })), type };
      files.current.set(doc.id, file);
      setPreview({ ...file, name: label });
    } catch (e) {
      setError(`${label} could not be opened: ${e.message}`);
    } finally {
      setPreviewing(false);
    }
  }
  // The first document is shown as the tab opens.
  useEffect(() => {
    if (tab === "documents" && app?.documents?.length && !picked) pick(app.documents[0]);
  }, [tab, app]);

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
      const stage = pendingStage(key);
      const input = (
        <Field
          key={key}
          label={label}
          required={required}
          className={[wide, stage && "pa-pending"].filter(Boolean).join(" ")}
          tip={required ? "Required before the application is submitted." : stage || undefined}
        >
          {options ? (
            <SearchSelect value={draft[key] ?? ""} onChange={(e) => set(key, e.target.value)} disabled={!!busy}>
              <option value="">—</option>
              {options.map((o) => (
                <option key={o} value={o}>
                  {o}
                </option>
              ))}
            </SearchSelect>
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
          <Field
            label="Confirm Account Number"
            required
            tip={`Re-enter the account number. It must match Account No. ${pendingStage("bank_account_no")}`}
            className={["pa-pending", accountMismatch && "has-error"].filter(Boolean).join(" ")}
          >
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
    // A read-only value left empty keeps its label and reads "Not provided"; a CIN or Udyam No that does not apply is not listed.
    if (!applies(key, details_)) return null;
    const text = textOf(value, details_, key);
    return (
      <ReadonlyField
        key={key || label}
        label={label}
        value={text === "" ? NOT_PROVIDED : text}
        tip={key ? lockTip(key, details_) : "Not filled in by the customer, and not part of what the maker fills in."}
        className={[wide, text === "" && "is-empty"].filter(Boolean).join(" ")}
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
        {app && (
          <div className="tabs sub pa-tabs" role="tablist" aria-label="Application sections">
            {[
              ["basic", "Basic Details"],
              ["documents", `Documents${app.documents?.length ? ` (${app.documents.length})` : ""}`],
              ["history", "History"],
            ].map(([key, label]) => (
              <button type="button" key={key} role="tab" aria-selected={tab === key} className={tab === key ? "active" : ""} onClick={() => setTab(key)}>
                {label}
              </button>
            ))}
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
              {tab === "basic" && (
                <>
                  <EarlierReturns history={app.history} />
                  <div className="pa-cols">
                    {[BASIC_ORDER].map((titles, i) => (
                      <React.Fragment key={i}>
                        {titles.map((title) => {
                          const s = tabSections.find((x) => x.title === title);
                          if (!s) return null;
                          // The maker's form: the same sections, with the fields the customer left empty open for the maker.
                          if (canFill)
                            return (
                              <section key={s.title} className="detail-section">
                                <h3>{titleCase(s.title)}</h3>
                                {s.title === DEMAT_TITLE && !DEMAT_KEYS.some((k) => Object.prototype.hasOwnProperty.call(details_, k)) && (
                                  <p className="muted demat-missing">{MAKER_DEMAT_MISSING}</p>
                                )}
                                <div className="pa-edit-grid">{s.fields.map(formField)}</div>
                              </section>
                            );
                          const rows = s.fields.filter(([, , , key]) => applies(key, details_)).map(([label, value]) => [label, value]);
                          // The Demat section keeps its warning when the portal sent no demat value at all.
                          if (s.title === DEMAT_TITLE && !DEMAT_KEYS.some((k) => isFilled(details_[k])))
                            return section(DEMAT_TITLE, <><p className="muted demat-missing">{DEMAT_MISSING}</p>{details(rows, undefined, { keepEmpty: true })}</>);
                          return <React.Fragment key={s.title}>{details(rows, s.title, { keepEmpty: true, gridClass: s.title === "Contact" ? "contact-grid" : "" })}</React.Fragment>;
                        })}
                      </React.Fragment>
                    ))}
                  </div>
                </>
              )}
              {tab === "documents" &&
                (app.documents === null ? (
                    <p className="muted">The portal's document storage is not configured, so its documents cannot be listed.</p>
                  ) : app.documents.length === 0 ? (
                    <p className="muted">No documents attached.</p>
                  ) : (
                    <div className="pa-docs">
                      <div className="pa-card pa-doc-table">
                        <table aria-label="Documents">
                          <thead>
                            <tr>
                              <th>Type</th>
                              <th>File</th>
                              <th>Status</th>
                            </tr>
                          </thead>
                          <tbody>
                            {app.documents.map((doc) => (
                              <tr key={doc.id} className={picked === doc.id ? "active" : ""} onClick={() => pick(doc)}>
                                <td>
                                  <button type="button" aria-pressed={picked === doc.id}>
                                    {titleCase(doc.type || "Document")}
                                  </button>
                                </td>
                                <td className="muted">
                                  {doc.original_name || "—"}
                                  {doc.size != null && ` · ${size(doc.size)}`}
                                </td>
                                <td>
                                  <span className="pa-status">
                                    <CheckCircle2 size={12} aria-hidden="true" /> Uploaded
                                  </span>
                                </td>
                              </tr>
                            ))}
                          </tbody>
                        </table>
                      </div>
                      <div className="pa-card pa-doc-view">
                        <header>
                          <span className="pa-doc-icon">
                            <FileText size={16} aria-hidden="true" />
                          </span>
                          <span className="pa-doc-title">
                            <b>{app.documents.find((d) => d.id === picked)?.type ? titleCase(app.documents.find((d) => d.id === picked).type) : "Preview"}</b>
                            <small>{preview ? preview.name : previewing ? "Opening…" : "No file selected"}</small>
                          </span>
                          {preview && !previewing && (
                            <a className="button secondary small" href={preview.url} download={preview.name}>
                              <Download size={14} /> Download
                            </a>
                          )}
                        </header>
                        <div className={"pa-doc-stage" + (preview && !previewing ? " filled" : "")}>
                          {previewing && <Skeleton variant="form" rows={4} label="Opening the document" />}
                          {!previewing && preview &&
                            (/^image\//.test(preview.type) ? (
                              <img src={preview.url} alt={preview.name} />
                            ) : (
                              <iframe title={preview.name} src={preview.url} />
                            ))}
                          {!previewing && !preview && (
                            <div className="pa-doc-empty">
                              <FileText size={26} aria-hidden="true" />
                              <b>No Document to Preview</b>
                              <small>Pick a document type on the left to see it here.</small>
                            </div>
                          )}
                        </div>
                      </div>
                    </div>
                ))}
              {tab === "history" && (
                <>
                  {details(
                    (tabSections.find((x) => x.title === "System & Audit")?.fields || [])
                      .filter(([label]) => !["Submitted", "Returned", "Created", "Updated"].includes(label))
                      .map(([label, value]) => [label, value]),
                  )}
                  <div className="prv-table-wrap pa-history">
                      <table className="prv-table" aria-label="History">
                        <thead>
                          <tr>
                            <th>When</th>
                            <th>By</th>
                            <th>Who</th>
                            <th>What</th>
                          </tr>
                        </thead>
                        <tbody>
                          {historyRows(app, details_).map((r, i) => (
                            <tr key={`${r.at}-${i}`}>
                              <td>{stamp(r.at)}</td>
                              <td>{r.by || "—"}</td>
                              <td>{r.who || "—"}</td>
                              <td>{r.what}</td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                  </div>
                </>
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
          // Not something the customer can correct on the portal's form (confirmed with its frontend): filled in from the verified
          // GSTIN, the login name, or with no input on the form at all. The portal's reasons for them would lead nowhere.
          locked={LOCKED_FOR_CUSTOMER}
          form={tabs(app, details_, sap)
            .flatMap((t) => t.sections)
            .filter((s) => BASIC_ORDER.includes(s.title))
            .sort((x, y) => BASIC_ORDER.indexOf(x.title) - BASIC_ORDER.indexOf(y.title))
            .map((s) => ({ title: s.title, fields: s.fields.map(([label, value, , key]) => ({ label, key, text: textOf(value, details_, key) })) }))}
          pending={busy === "return"}
          error={error}
          onConfirm={async (details) => (await act("return", details)) && setReturning(false)}
          onClose={() => {
            setReturning(false);
            setError("");
          }}
        />
      )}
    </>
  );
}
