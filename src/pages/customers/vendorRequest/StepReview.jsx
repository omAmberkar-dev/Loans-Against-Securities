/*
 * Step 4 of Request customer account: the review (each step's details, the demat account
 * included), the declarations (the terms must be read to
 * the end before they can be accepted) and the confirmation shown once a request is sent.
 */
import React, { useEffect, useRef, useState } from "react";
import { ArrowLeft, Check, Edit3, LockKeyhole, Send } from "lucide-react";
import { Illustration } from "../../../components/Illustration.jsx";
import { Button } from "../../../components/Button.jsx";
import { Loader } from "../../../components/Loader.jsx";
import { Modal } from "../../../components/Modal.jsx";
import { Panel } from "../../../components/Panel.jsx";
import { DOCUMENT_TYPES, joinPhone } from "../../../../server/services/vendor-request-rules.mjs";
import { CheckboxField } from "./controls.jsx";
import { displayValue, maskAccountNumber } from "./formatters.js";

const SECTIONS = [
  {
    title: "Customer information",
    step: 1,
    fields: [
      ["GSTIN", "gstin"], ["Legal name", "vendorLegalName"], ["PAN / Tax ID", "pan"], ["Aadhaar number", "aadhaar"],
      ["Phone number", "vendorPhone"], ["Email address", "vendorEmail"], ["Customer type", "vendorType"],
      ["Currency", "currency"], ["Registration no.", "registrationNumber"], ["MSME status", "msmeStatus"],
      ["CIN", "cin"], ["Relationship manager", "assignedRm"], ["Udyam no.", "udyamNumber"],
    ],
  },
  {
    title: "Demat Account Details",
    step: 1,
    fields: [
      ["Demat ID", "dematId"], ["DP ID", "dpId"], ["BO ID", "boId"], ["Depository", "depository"],
    ],
  },
  {
    title: "Address details",
    step: 2,
    fields: [
      ["Address", "registeredAddress1"], ["City", "registeredCity"],
      ["State", "registeredState"], ["Postal code", "registeredPostalCode"], ["Country", "registeredCountry"],
    ],
  },
  {
    title: "Bank details",
    step: 3,
    fields: [
      ["Account holder", "accountHolderName"], ["Bank", "bankName"], ["Branch", "branchName"],
      ["Account number", "accountNumber", true], ["IFSC", "ifsc"],
    ],
  },
];

function Policy({ number, title, children }) {
  return (
    <section>
      <h4>
        <i>{number}</i>
        {title}
      </h4>
      <p>{children}</p>
    </section>
  );
}

function TermsModal({ onClose, onAccept }) {
  const [reachedEnd, setReachedEnd] = useState(false);
  const body = useRef(null);
  // A short document needs no scrolling to reach its end.
  useEffect(() => {
    const el = body.current;
    if (el && el.scrollHeight - el.clientHeight <= 8) setReachedEnd(true);
  }, []);
  return (
    <Modal title="Terms and policies" subtitle="Please read this document completely before accepting." onClose={onClose}>
      <div
        ref={body}
        className="modal-body vr-terms"
        tabIndex={0}
        onScroll={(e) => {
          const el = e.currentTarget;
          if (el.scrollHeight - el.scrollTop - el.clientHeight <= 8) setReachedEnd(true);
        }}
      >
        <div className="notice info">
          By accepting these terms, you confirm that you are authorised to submit information on behalf of the
          customer and that the information provided is complete and accurate.
        </div>
        <Policy number="1" title="Purpose and scope">
          These terms govern the use of this portal to apply for customer registration, provide onboarding information, complete verification checks, and maintain an approved customer profile. Submitting an application does not guarantee approval, any credit facility, or any minimum limit.
        </Policy>
        <Policy number="2" title="Authority and accurate information">
          You confirm that you have authority to act for the customer. All company, ownership, contact, registration, tax, address, and banking information must be current, truthful, and complete. You must promptly correct any information that becomes inaccurate or outdated.
        </Policy>
        <Policy number="3" title="Verification and due diligence">
          You authorise the organisation and its approved service providers to validate submitted information against government, tax, banking, sanctions, fraud-prevention, and other lawful verification sources. Additional documents or clarification may be requested before or after approval.
        </Policy>
        <Policy number="4" title="Tax and banking details">
          GSTIN, PAN, registration records, account-holder information, account numbers, and IFSC details must belong to the applying customer. The customer is responsible for ensuring payment instructions are correct. Any bank-detail change may be held for additional verification before it becomes effective.
        </Policy>
        <Policy number="5" title="Legal and ethical compliance">
          The customer agrees to comply with applicable laws, tax obligations, labour and environmental requirements, anti-bribery and anti-corruption rules, sanctions, competition law, and the organisation’s code of conduct. Fraudulent, misleading, or unlawful submissions may be rejected or reported to the appropriate authorities.
        </Policy>
        <Policy number="6" title="Privacy and information security">
          Submitted personal and business information may be collected, stored, reviewed, and shared with authorised teams and service providers for onboarding, risk assessment, payment, audit, compliance, and customer-management purposes. Access credentials must be kept confidential, and suspected unauthorised access must be reported promptly.
        </Policy>
        <Policy number="7" title="Application decisions and suspension">
          The organisation may approve, reject, pause, request changes to, suspend, or deactivate a customer profile based on its onboarding requirements, risk controls, incomplete verification, policy violations, inactivity, or applicable law. Where appropriate, the customer may be asked to remediate an issue before reconsideration.
        </Policy>
        <Policy number="8" title="Ongoing responsibilities">
          Approved customers must maintain accurate profile information and supporting records throughout the relationship. Material changes—including ownership, legal status, tax registration, address, contacts, or bank details—must be updated through the portal and may trigger renewed verification.
        </Policy>
        <Policy number="9" title="Electronic acceptance">
          Selecting “Yes, I agree” constitutes an electronic acknowledgement of these terms on behalf of the customer. The date, time, user, and application reference may be recorded as evidence of acceptance.
        </Policy>
        <p className="vr-terms-end">
          <LockKeyhole size={16} />
          You have reached the end of the customer onboarding terms. You may now confirm your acceptance below.
        </p>
      </div>
      <footer className="modal-foot">
        <small>{reachedEnd ? "Terms reviewed. You can now accept." : "Scroll to the end to enable acceptance."}</small>
        <div className="button-row">
          <Button secondary type="button" onClick={onClose}>
            Cancel
          </Button>
          <Button type="button" onClick={onAccept} disabled={!reachedEnd}>
            <Check size={16} /> {reachedEnd ? "Yes, I agree" : "Scroll to continue"}
          </Button>
        </div>
      </footer>
    </Modal>
  );
}

/* `masked`: { field: what is shown } for the verified details that are not to be revealed. */
export function ReviewRequest({ form, masked = {}, documents, onEdit, onBack, submitting, declarationsComplete, editing = false }) {
  const { values } = form;
  const [termsOpen, setTermsOpen] = useState(false);
  // The terms are accepted from inside the policy, not by ticking the box.
  const askTerms = (e) => {
    if (values.termsDeclaration) return;
    e.preventDefault();
    setTermsOpen(true);
  };
  const Edit = ({ step }) => (
    <button type="button" className="button secondary small" onClick={() => onEdit(step)}>
      <Edit3 size={13} /> Edit
    </button>
  );
  return (
    <>
      {SECTIONS.map((section) => (
        <Panel key={section.title} title={section.title} action={<Edit step={section.step} />} className="vr-section">
          <dl className="vr-review">
            {section.fields.map(([label, key, secret]) => (
              <div key={key} className={key === "registeredAddress1" ? "wide" : ""}>
                <dt>{label}</dt>
                <dd>
                  {secret
                    ? maskAccountNumber(values[key])
                    : key in masked
                      ? masked[key]
                      : displayValue(key === "vendorPhone" ? joinPhone(values.vendorPhoneCode, values.vendorPhone) : values[key])}
                </dd>
              </div>
            ))}
          </dl>
        </Panel>
      ))}
      <Panel title="Supporting documents" action={<Edit step={3} />} className="vr-section">
        <dl className="vr-review">
          {DOCUMENT_TYPES.map(({ key, label }) => (
            <div key={key}>
              <dt>{label}</dt>
              <dd>{documents[key]?.length ? documents[key].map((f) => f.name).join(", ") : "—"}</dd>
            </div>
          ))}
        </dl>
      </Panel>
      <Panel title="Confirm declarations" subtitle="All confirmations are required to submit this request." className="vr-section">
        <div className="vr-body">
          <div className="vr-declarations">
            <CheckboxField form={form} name="accurateDeclaration" label="The provided information is accurate." />
            <CheckboxField
              form={form}
              name="termsDeclaration"
              label="I agree to the customer onboarding terms and policies."
              description="Open and read the policy to accept."
              onClick={askTerms}
            />
          </div>
          <div className="vr-actions inline">
            <Button secondary type="button" onClick={onBack}>
              <ArrowLeft size={16} /> Back
            </Button>
            <Button type="submit" disabled={!declarationsComplete || submitting}>
              {submitting ? <><Loader /> {editing ? "Reapplying…" : "Sending…"}</> : <><Send size={16} /> {editing ? "Reapply to checker" : "Send request"}</>}
            </Button>
          </div>
        </div>
      </Panel>
      {termsOpen && (
        <TermsModal
          onClose={() => setTermsOpen(false)}
          onAccept={() => {
            form.set("termsDeclaration", true, { check: true });
            setTermsOpen(false);
          }}
        />
      )}
    </>
  );
}

/* What replaces the form once the request has been sent. */
/* `maskedName`: shown for the customer name when it came, hidden, from a PAN or GSTIN check. */
export function SubmissionSuccess({ result, maskedName, onNew, onClose }) {
  const again = Boolean(result.resubmitted);
  const submitted = new Date(result.submittedAt).toLocaleDateString("en-IN", { day: "numeric", month: "short", year: "numeric" });
  const details = [
    ["Customer name", maskedName ?? result.vendorName],
    ["Submission date", submitted],
    ["Status", result.status || "Pending"],
    // Assigned by SAP only when the checker approves: never shown before it exists.
    ["SAP Customer No.", "Pending checker approval"],
  ];
  return (
    <Panel title={again ? "Request resubmitted" : "Request sent"} subtitle={again ? "Corrected and back with the checker for approval." : "Saved and waiting for the checker's approval."} className="vr-section">
      <div className="vr-body vr-success">
        <Illustration name="success" size={120} label="Customer request saved in SAP" />
        <p className="vr-success-label">SAP Request No.</p>
        <p className="vr-success-id">{result.requestId}</p>
        <dl className="vr-review">
          {details.map(([label, value]) => (
            <div key={label}>
              <dt>{label}</dt>
              <dd>{value}</dd>
            </div>
          ))}
        </dl>
        {result.notificationError && (
          <div className="error" role="alert">
            The request was saved, but an email notification failed: {result.notificationError}
          </div>
        )}
        <div className="notice info">
          The request is Pending until a checker approves it. It then appears under Approval queue on Customer onboarding.
        </div>
        <div className="button-row">
          <Button secondary onClick={onClose}>
            Back to customers
          </Button>
          {onNew && <Button onClick={onNew}>New customer request</Button>}
        </div>
      </div>
    </Panel>
  );
}
