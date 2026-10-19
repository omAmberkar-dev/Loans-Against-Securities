/*
 * Steps 2 and 3 of Request customer account: the registered address (and the CIN of an
 * incorporated entity), then the bank details and supporting documents. (The demat account
 * details are on step 1, after the customer information: StepVendor.jsx.)
 */
import React, { useRef, useState } from "react";
import { AlertCircle, Eye, EyeOff, FileText, ShieldAlert, UploadCloud, X } from "lucide-react";
import {
  DOCUMENT_ACCEPT,
  DOCUMENT_TYPES,
  COUNTRIES,
  INCORPORATED_TYPES,
  INDIAN_STATES,
  documentProblem,
} from "../../../../server/services/vendor-request-rules.mjs";
import { AutocompleteField, SelectField, Section, TextField } from "./controls.jsx";
import { formatFileSize } from "./formatters.js";
import { pincodeStatusHint, usePincodeAutofill } from "./usePincodeAutofill.js";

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
    <>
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
      {INCORPORATED_TYPES.includes(values.vendorType) && (
        <Section title="Compliance information" subtitle="Additional registration details required for incorporated entities.">
          <TextField form={form} name="cin" label="CIN" example="U12345MH2014PTC123456" />
        </Section>
      )}
    </>
  );
}

function BankDetails({ form }) {
  const [showAccount, setShowAccount] = useState(false);
  return (
    <Section title="Bank details" subtitle="The customer’s bank account, sent to the checker with this request.">
      <p className="vr-note">
        <ShieldAlert size={16} />
        The account number is masked wherever this request is reviewed.
      </p>
      <TextField form={form} name="accountHolderName" label="Account holder name" example="Acme Industries Private Limited" autoComplete="off" required />
      <TextField form={form} name="bankName" label="Bank name" example="HDFC Bank" autoComplete="off" required />
      <TextField form={form} name="branchName" label="Branch name" example="Andheri East, Mumbai" required />
      <TextField
        form={form}
        name="accountNumber"
        label="Account number"
        example="123456789012"
        type={showAccount ? "text" : "password"}
        inputMode="numeric"
        autoComplete="new-password"
        required
        action={
          <button
            type="button"
            className="icon-button"
            onClick={() => setShowAccount((v) => !v)}
            aria-label={showAccount ? "Hide account number" : "Show account number"}
            data-tip={showAccount ? "Hide account number" : "Show account number"}
          >
            {showAccount ? <EyeOff size={17} /> : <Eye size={17} />}
          </button>
        }
      />
      <TextField form={form} name="ifsc" label="IFSC code" required hint="11 characters" example="HDFC0001234" />
    </Section>
  );
}


function DocumentSlot({ type, files, onChange }) {
  const input = useRef(null);
  const [drag, setDrag] = useState(false);
  const [problem, setProblem] = useState("");
  const full = files.length >= type.max;

  const add = (list) => {
    const incoming = Array.from(list || []);
    if (!incoming.length) return;
    const bad = incoming.map(documentProblem).find(Boolean);
    if (bad) return setProblem(bad);
    // A single-file slot swaps its file for the new one; a multi-file slot adds until it is full.
    const next = type.max === 1 ? incoming.slice(0, 1) : [...files, ...incoming];
    if (next.length > type.max) return setProblem(`You can attach up to ${type.max} files here.`);
    setProblem("");
    onChange(type.key, next);
  };

  return (
    <div className="vr-doc">
      <b>{type.label}</b>
      {type.hint && <small>{type.hint}</small>}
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
      {files.length > 0 && (
        <ul>
          {files.map((file, i) => (
            <li key={`${file.name}-${file.size}-${file.lastModified}`}>
              <FileText size={15} />
              <span title={file.name}>{file.name}</span>
              <small>{formatFileSize(file.size)}</small>
              <button
                type="button"
                className="icon-button"
                aria-label={`Remove ${file.name}`}
                onClick={() => {
                  setProblem("");
                  onChange(type.key, files.filter((_, n) => n !== i));
                }}
              >
                <X size={14} />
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
          aria-label={`${files.length === 0 ? "Upload" : type.max === 1 ? "Replace" : "Add another file to"} ${type.label}`}
        >
          <UploadCloud size={16} />
          {files.length === 0 ? "Click or drag a file" : type.max === 1 ? "Replace file" : "Add another file"}
        </button>
      )}
      {problem && (
        <p role="alert" className="vr-doc-error">
          <AlertCircle size={13} /> {problem}
        </p>
      )}
    </div>
  );
}

/* Optional supporting documents. `documents` is { [typeKey]: File[] } and lives in the screen,
   so it survives moving between steps. The files stay in the browser: only their names are
   sent when the request is submitted. */
function SupportingDocuments({ documents, onChange }) {
  return (
    <Section
      title="Upload supporting documents"
      subtitle="Attach documents that support the details above. All are optional. PDF, JPG or PNG, up to 5 MB each."
      columns={false}
    >
      <div className="vr-docs">
        {DOCUMENT_TYPES.map((type) => (
          <DocumentSlot key={type.key} type={type} files={documents[type.key] || []} onChange={onChange} />
        ))}
      </div>
    </Section>
  );
}

export function BankStep({ form, documents, onDocumentsChange }) {
  return (
    <>
      <BankDetails form={form} />
      <SupportingDocuments documents={documents} onChange={onDocumentsChange} />
    </>
  );
}
