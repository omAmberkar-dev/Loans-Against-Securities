/*
 * Request customer account: the dialog behind Customer onboarding → + Customer, a four-step
 * form (contact and customer information, address, bank and documents, review). It opens in
 * the same dialog frame as the workflow forms (components/Modal.jsx); closing it asks before
 * discarding what was entered. Email verification, the GSTIN and PIN-code lookups and the
 * Send request goes through the server (api/endpoints.js), which saves it as a Pending request for the checker.
 */
import React, { useState } from "react";
import { AlertCircle, ArrowLeft, ArrowRight, Check, X } from "lucide-react";
import { submitVendorRequest } from "../../api/endpoints.js";
import { Button } from "../../components/Button.jsx";
import { Modal } from "../../components/Modal.jsx";
import { useWorkspace } from "../../context/WorkspaceContext.jsx";
import {
  FORM_STEPS,
  STEP_FIELDS,
  isValidPhone,
  validateVendorRequest,
} from "../../../server/services/vendor-request-rules.mjs";
import { AddressDetails, BankStep } from "./vendorRequest/StepAddressBank.jsx";
import {
  ReviewRequest,
  SubmissionSuccess,
} from "./vendorRequest/StepReview.jsx";
import {
  ContactDetails,
  VendorInformation,
} from "./vendorRequest/StepVendor.jsx";
import { useEmailVerification } from "./vendorRequest/useEmailVerification.js";
import { useVendorForm } from "./vendorRequest/useVendorForm.js";

export function VendorRequestScreen({ onClose, request }) {
  const { reload } = useWorkspace();
  // `request`: a returned request being corrected. It keeps its id; the form starts from its values.
  const editing = Boolean(request);
  const form = useVendorForm(request?.values);
  const { values, errors } = form;
  const [step, setStep] = useState(1);
  const [attempted, setAttempted] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [submitError, setSubmitError] = useState("");
  const [cancelOpen, setCancelOpen] = useState(false);
  const [result, setResult] = useState(null);
  // Fields a GSTIN lookup filled in: shown as read-only until the GSTIN is changed.
  const [lockedFields, setLockedFields] = useState([]);
  // The GSTIN verification lives here, so it is still shown as verified when you come back to step 1.
  const [gstLookup, setGstLookup] = useState({
    loading: false,
    gstin: "",
    message: "",
  });
  // Supporting documents as { [typeKey]: File[] }; files cannot live in the form's values.
  const [documents, setDocuments] = useState({});
  // Lives here (not in step 1) so the verified email survives moving between steps.
  const verification = useEmailVerification(values.vendorEmail, request?.email);
  // The customer information stays locked until a verified email and a valid phone number are in.
  const contactReady =
    verification.verified &&
    isValidPhone(values.vendorPhoneCode, values.vendorPhone);
  const declarationsComplete =
    values.accurateDeclaration && values.termsDeclaration;
  const currentFields = STEP_FIELDS[step - 1] || [];
  const errorCount = currentFields.filter((name) => errors[name]).length;

  const setDocumentFiles = (type, files) =>
    setDocuments((current) => {
      const next = { ...current };
      if (files.length) next[type] = files;
      else delete next[type];
      return next;
    });
  const lockGstFields = (fields) =>
    setLockedFields((current) => [...new Set([...current, ...fields])]);
  const goTo = (n) => {
    setAttempted(false);
    setStep(n);
    document.querySelector(".modal")?.scrollTo({ top: 0, behavior: "smooth" });
  };

  const next = () => {
    setAttempted(true);
    setSubmitError("");
    if (!form.trigger(currentFields)) return;
    if (step === 1 && !verification.verified) {
      form.setError("vendorEmail", "Verify your email address to continue.");
      return;
    }
    goTo(Math.min(step + 1, 4));
  };

  const submit = async (e) => {
    e.preventDefault();
    if (!declarationsComplete || submitting) return;
    if (!verification.verified) {
      setSubmitError("Verify your email address before submitting.");
      return goTo(1);
    }
    // Everything is checked once more, so a step reached by Edit cannot slip through.
    const problems = validateVendorRequest(values);
    const bad = STEP_FIELDS.findIndex((names) =>
      names.some((n) => problems[n]),
    );
    if (bad !== -1) {
      setSubmitError(
        "Some details need your attention. Fix them and send the request again.",
      );
      goTo(bad + 1);
      setTimeout(() => form.trigger(STEP_FIELDS[bad]), 0);
      return;
    }
    setSubmitting(true);
    setSubmitError("");
    try {
      // The files stay in the browser: only their names and sizes are sent.
      const named = Object.fromEntries(
        Object.entries(documents).map(([key, files]) => [
          key,
          files.map(({ name, size }) => ({ name, size })),
        ]),
      );
      setResult(
        await submitVendorRequest({
          values,
          documents: named,
          verificationId: verification.verificationId,
          ...(editing && { requestId: request.id }),
        }),
      );
    } catch (err) {
      setSubmitError(
        err.message || "The request could not be sent. Please try again.",
      );
    } finally {
      setSubmitting(false);
    }
  };

  const restart = () => {
    form.reset();
    setDocuments({});
    setLockedFields([]);
    setGstLookup({ loading: false, gstin: "", message: "" });
    verification.restart();
    setResult(null);
    goTo(1);
  };

  const renderStep = () => {
    if (step === 1)
      return (
        <>
          <ContactDetails form={form} verification={verification} />
          <VendorInformation
            form={form}
            lockedFields={lockedFields}
            disabled={!contactReady}
            gstLookup={gstLookup}
            setGstLookup={setGstLookup}
            onGstLookupSuccess={lockGstFields}
            onGstLockClear={() => setLockedFields([])}
          />
        </>
      );
    if (step === 2)
      return <AddressDetails form={form} lockedFields={lockedFields} />;
    if (step === 3)
      return (
        <BankStep
          form={form}
          documents={documents}
          onDocumentsChange={setDocumentFiles}
        />
      );
    return (
      <ReviewRequest
        form={form}
        documents={documents}
        onEdit={goTo}
        onBack={() => goTo(3)}
        submitting={submitting}
        declarationsComplete={declarationsComplete}
      />
    );
  };

  if (result)
    return (
      <Modal
        title={editing ? "Correct customer request" : "Request customer account"}
        subtitle="Submission confirmed"
        wide
        onClose={onClose}
      >
        <div className="modal-body">
          <SubmissionSuccess
            result={result}
            onNew={editing ? undefined : restart}
            onClose={onClose}
          />
        </div>
      </Modal>
    );

  return (
    <>
      <Modal
        title={editing ? "Correct customer request" : "Request customer account"}
        subtitle={`${editing ? request.id + " · " : ""}${FORM_STEPS[step - 1].longTitle} · Fields marked with an asterisk are required.`}
        wide
        onClose={() => setCancelOpen(true)}
      >
        <form className="vr-screen" onSubmit={submit} noValidate>
          <div className="modal-body">
            <ol
              className="vr-steps"
              aria-label={`Step ${step} of ${FORM_STEPS.length}`}
            >
              {FORM_STEPS.map((item) => (
                <li
                  key={item.id}
                  className={
                    item.id < step ? "done" : item.id === step ? "active" : ""
                  }
                  aria-current={item.id === step ? "step" : undefined}
                >
                  <i>{item.id < step ? <Check size={14} /> : item.id}</i>
                  <span>{item.title}</span>
                </li>
              ))}
            </ol>

            {editing && request.returnRemarks && (
              <div className="cq-return-note" role="note">
                <b>Returned by {request.returnedBy} for correction</b>
                <span>“{request.returnRemarks}”</span>
                {request.returnItems?.length > 0 && <small>Check: {request.returnItems.join(", ")}</small>}
              </div>
            )}
            {attempted && errorCount > 0 && (
              <div role="alert" className="error">
                <AlertCircle size={15} /> <b>Please review this step.</b>{" "}
                {errorCount} {errorCount === 1 ? "field needs" : "fields need"}{" "}
                your attention before you continue.
              </div>
            )}
            {submitError && (
              <div role="alert" className="error">
                <b>Submission failed.</b> {submitError}
              </div>
            )}

            {renderStep()}
          </div>

          {step !== 4 && (
            <footer className="modal-foot">
              <Button
                type="button"
                secondary
                onClick={() => setCancelOpen(true)}
              >
                <X size={16} /> Cancel
              </Button>
              <div className="button-row">
                {step > 1 && (
                  <Button
                    type="button"
                    secondary
                    onClick={() => goTo(step - 1)}
                  >
                    <ArrowLeft size={16} /> Back
                  </Button>
                )}
                <Button
                  type="button"
                  onClick={next}
                  disabled={step === 1 && !verification.verified}
                >
                  {step === 3 ? "Review request" : "Continue"}{" "}
                  <ArrowRight size={16} />
                </Button>
              </div>
            </footer>
          )}
        </form>
      </Modal>
      {cancelOpen && (
        <Modal
          title="Discard this request?"
          onClose={() => setCancelOpen(false)}
        >
          <div className="modal-body">
            Everything you have entered will be lost, because your progress is
            not saved anywhere. This cannot be undone.
          </div>
          <footer className="modal-foot">
            <span />
            <div className="button-row">
              <Button
                type="button"
                secondary
                onClick={() => setCancelOpen(false)}
              >
                Keep editing
              </Button>
              <Button type="button" danger onClick={onClose}>
                Discard request
              </Button>
            </div>
          </footer>
        </Modal>
      )}
    </>
  );
}
