/*
 * Steps 2 and 3 of Request customer account: the registered address, then the bank details
 * (the account number has a Verify) and supporting documents. (The CIN and the demat account details are on step 1, with the
 * customer information: StepVendor.jsx.)
 */
import React, { useRef, useState } from "react";
import { AlertCircle, Eye, EyeOff, FileText, ShieldAlert, UploadCloud, X } from "lucide-react";
import {
  DOCUMENT_ACCEPT,
  COUNTRIES,
  INDIAN_STATES,
  documentProblem,
} from "../../../../server/services/vendor-request-rules.mjs";
import { AutocompleteField, SelectField, Section, TextField } from "./controls.jsx";
import { VerifyAction, checkHint } from "./StepVendor.jsx";
import { newKey, shownEntries } from "../CustomerDocuments.jsx";
import { formatFileSize } from "./formatters.js";
import { pincodeStatusHint, usePincodeAutofill } from "./usePincodeAutofill.js";
import { Skeleton } from "../../../components/Skeleton.jsx";

/* `ids`: the PAN / GSTIN / Aadhaar checks (useIdentityChecks), which lock what they filled in. */
export function AddressDetails({ form, ids }) {
  const { values, setMany } = form;
  const postal = ids.locked("registeredPostalCode");
  // City is filled in from the PIN code, but stays editable.
  const pincodeStatus = usePincodeAutofill({
    pincode: values.registeredPostalCode.trim(),
    getCurrent: () => ({ city: values.registeredCity }),
    apply: ({ city }) => setMany({ ...(city && { registeredCity: city }) }),
  });
  return (
    <Section title="Registered address" subtitle="Enter the address shown on the customer’s official registration.">
      <TextField
        form={form}
        name="registeredAddress1"
        label="Address"
        example="Plot 12, MIDC Industrial Area, Andheri East"
        span={2}
        required
        locked={ids.locked("registeredAddress1")}
        display={ids.masked("registeredAddress1")}
        hint={ids.lockHint("registeredAddress1")}
      />
      <TextField
        form={form}
        name="registeredPostalCode"
        label="Postal / PIN code"
        example="400093"
        inputMode="numeric"
        required
        locked={postal}
        hint={pincodeStatusHint[pincodeStatus] || (postal ? ids.lockHint("registeredPostalCode") : "City fills in from the PIN code")}
      />
      <TextField form={form} name="registeredCity" label="City" example="Mumbai" required />
      <SelectField
        form={form}
        name="registeredState"
        label="State"
        options={INDIAN_STATES}
        required
        locked={ids.locked("registeredState")}
      />
      <AutocompleteField form={form} name="registeredCountry" label="Country" example="India" suggestions={COUNTRIES} required />
    </Section>
  );
}

/* `ids`: the identity checks (useIdentityChecks); the Verify beside the account number checks it
   with the IFSC, holder name and PAN entered (human, 2026-11-23). */
function BankDetails({ form, ids }) {
  const [showConfirm, setShowConfirm] = useState(false);
  return (
    <Section title="Bank details" subtitle="Optional now. The customer’s bank account is needed before a drawdown is requested." grid="vr-bank-grid">
      <p className="vr-note">
        <ShieldAlert size={16} />
        Enter the account number, then confirm it. It is masked wherever this request is reviewed.
      </p>
      {/* One line (human, 2026-10-30): the holder, the bank, its IFSC and the account number
          twice; the branch on the line below. */}
      <TextField form={form} name="accountHolderName" label="Account holder name" example="Acme Industries Private Limited" autoComplete="off" />
      <TextField form={form} name="bankName" label="Bank name" example="HDFC Bank" autoComplete="off" />
      <TextField form={form} name="ifsc" label="IFSC code" hint="11 characters" example="HDFC0001234" maxLength={11} />
      {/* Typed twice: readable the first time, masked the second (with an eye to check it), and
          the request cannot go until they match (accountConfirm.js). Only the first is sent.
          At most 17 digits (human, 2026-10-29). */}
      <TextField
        form={form}
        name="accountNumber"
        label="Account number"
        example="123456789012"
        inputMode="numeric"
        maxLength={17}
        autoComplete="off"
        spellCheck={false}
        hint={checkHint(ids, "BANK", "If entered, verify it with the IFSC code and holder name above.")}
        action={<VerifyAction ids={ids} type="BANK" label="account number" value={form.values.accountNumber} />}
      />
      <TextField
        form={form}
        name="confirmAccountNumber"
        label="Confirm account number"
        type={showConfirm ? "text" : "password"}
        inputMode="numeric"
        maxLength={17}
        autoComplete="new-password"
        spellCheck={false}
        hint="Re-enter the account number"
        action={
          <button
            type="button"
            className="icon-button"
            onClick={() => setShowConfirm((v) => !v)}
            aria-label={showConfirm ? "Hide the confirmed account number" : "Show the confirmed account number"}
            aria-pressed={showConfirm}
            data-tip={showConfirm ? "Hide" : "Show"}
          >
            {showConfirm ? <EyeOff size={15} /> : <Eye size={15} />}
          </button>
        }
      />
      <TextField form={form} name="branchName" label="Branch name" example="Andheri East, Mumbai" />
    </Section>
  );
}


/* One SAP document type's files (`entries`, see CustomerDocuments.jsx). A one-file type swaps its
   file for a new one (a document already in SAP gets a new version); "Other supporting documents"
   adds until it holds its `max`. A document in SAP that is removed shows until the request is
   sent, with Undo. */
/* `missing`: a mandatory type without a file once the maker tried to go on (human, 2026-11-11);
   it says so under the slot until a file is added. */
function DocumentSlot({ type, entries, onChange, missing = false }) {
  const input = useRef(null);
  const replacing = useRef(null);
  const [drag, setDrag] = useState(false);
  const [problem, setProblem] = useState("");
  const shown = shownEntries(entries);
  const removed = entries.filter((e) => e.remove);
  const full = shown.length >= type.max;
  const set = (key, entry) => onChange(type.code, entries.map((e) => (e.key === key ? entry : e)));
  const withFile = (e, file) => (e.saved ? { key: e.key, saved: e.saved, file } : { key: e.key, file });

  const add = (list) => {
    const incoming = Array.from(list || []);
    if (!incoming.length) return;
    const bad = incoming.map(documentProblem).find(Boolean);
    if (bad) return setProblem(bad);
    setProblem("");
    const target = replacing.current;
    replacing.current = null;
    if (target) return set(target, withFile(entries.find((e) => e.key === target), incoming[0]));
    if (type.max === 1) {
      // The one file there (or the one in SAP marked for removal) is replaced.
      const current = shown[0] || removed.find((e) => e.saved);
      return current ? set(current.key, withFile(current, incoming[0])) : onChange(type.code, [...entries, { key: newKey(), file: incoming[0] }]);
    }
    if (shown.length + incoming.length > type.max) return setProblem(`You can attach up to ${type.max} files here.`);
    onChange(type.code, [...entries, ...incoming.map((file) => ({ key: newKey(), file }))]);
  };

  return (
    <div className={"vr-doc" + (missing ? " vr-doc-missing" : "")} data-type={type.code} aria-invalid={missing || undefined}>
      <b>
        {type.label}
        {type.required && <em className="vr-doc-required" aria-label="mandatory"> *</em>}
      </b>
      {(type.hint || type.max > 1) && <small>{[type.hint, type.max > 1 && `Up to ${type.max} files`].filter(Boolean).join(" · ")}</small>}
      <input
        ref={input}
        type="file"
        accept={DOCUMENT_ACCEPT}
        multiple={type.max > 1}
        hidden
        tabIndex={-1}
        onChange={(e) => {
          add(e.target.files);
          e.target.value = "";
        }}
      />
      {entries.length > 0 && (
        <ul>
          {shown.map((e) => {
            const name = e.file?.name || e.saved.fileName;
            return (
              <li key={e.key}>
                <FileText size={15} />
                <span title={name}>{name}</span>
                <small>{formatFileSize(e.file?.size ?? e.saved.size)}</small>
                {e.saved && <em className="vr-doc-tag">{e.file ? `Replaces ${e.saved.fileName}` : "In SAP"}</em>}
                {e.saved && type.max > 1 && (
                  <button
                    type="button"
                    className="icon-button"
                    aria-label={`Replace ${name}`}
                    onClick={() => {
                      replacing.current = e.key;
                      input.current?.click();
                    }}
                  >
                    <UploadCloud size={14} />
                  </button>
                )}
                <button
                  type="button"
                  className="icon-button"
                  aria-label={`Remove ${name}`}
                  onClick={() => {
                    setProblem("");
                    if (e.saved) set(e.key, { key: e.key, saved: e.saved, remove: true });
                    else onChange(type.code, entries.filter((x) => x.key !== e.key));
                  }}
                >
                  <X size={14} />
                </button>
              </li>
            );
          })}
          {removed.map((e) => (
            <li key={e.key} className="removed">
              <FileText size={15} />
              <span title={e.saved.fileName}>{e.saved.fileName}</span>
              <em className="vr-doc-tag">Removed when sent</em>
              <button type="button" className="button secondary small" onClick={() => set(e.key, { key: e.key, saved: e.saved })}>
                Undo
              </button>
            </li>
          ))}
        </ul>
      )}
      {(!full || type.max === 1) && (
        <button
          type="button"
          className={"vr-drop" + (drag ? " drag" : "")}
          onClick={() => input.current?.click()}
          onDragOver={(e) => {
            e.preventDefault();
            setDrag(true);
          }}
          onDragLeave={() => setDrag(false)}
          onDrop={(e) => {
            e.preventDefault();
            setDrag(false);
            add(e.dataTransfer.files);
          }}
          aria-label={`${shown.length === 0 ? "Upload" : type.max === 1 ? "Replace" : "Add another file to"} ${type.label}`}
        >
          <UploadCloud size={16} />
          {shown.length === 0 ? "Click or drag a file" : type.max === 1 ? "Replace file" : "Add another file"}
        </button>
      )}
      {problem && (
        <p role="alert" className="vr-doc-error">
          <AlertCircle size={13} /> {problem}
        </p>
      )}
      {missing && !problem && (
        <p role="alert" className="vr-doc-error">
          <AlertCircle size={13} /> The {type.label} is mandatory. Attach it to continue.
        </p>
      )}
    </div>
  );
}

/* Supporting documents, one slot per SAP document type (DMS category C67). `docs` is the
   screen's useDocumentDraft: the files stay in the browser and go to SAP DMS once Send request
   has the request's id. The mandatory types (an Individual's Aadhaar card, an Organization's PAN card; 2026-11-17) are
   marked *; `missing`: the codes of those still without a file, once the maker tried to go on. */
function SupportingDocuments({ docs, missing = [] }) {
  return (
    <Section
      title="Upload supporting documents"
      subtitle="Attach documents that support the details above. Those marked * are mandatory; the rest are optional. PDF, JPG or PNG, up to 5 MB each. They are uploaded to SAP when you send the request."
      columns={false}
    >
      {docs.error ? (
        <div role="alert" className="error">
          <AlertCircle size={15} /> The document types could not be loaded from SAP: {docs.error}{" "}
          <button type="button" className="button secondary small" onClick={docs.retry}>
            Retry
          </button>
        </div>
      ) : !docs.types ? (
        <Skeleton variant="lines" rows={4} label="Loading the document types from SAP" />
      ) : !docs.types.length ? (
        <p className="vr-note">SAP lists no customer document types, so no documents can be attached.</p>
      ) : (
        <div className="vr-docs">
          {docs.types.map((type) => (
            <DocumentSlot
              key={type.code}
              type={type}
              entries={docs.documents[type.code] || []}
              onChange={docs.setEntries}
              missing={missing.includes(type.code)}
            />
          ))}
        </div>
      )}
    </Section>
  );
}

export function BankStep({ form, ids, docs, missing }) {
  return (
    <>
      <BankDetails form={form} ids={ids} />
      <SupportingDocuments docs={docs} missing={missing} />
    </>
  );
}
