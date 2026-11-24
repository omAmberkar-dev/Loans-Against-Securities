/*
 * Request customer account: the dialog behind Customer onboarding → + Customer, a four-step
 * form (contact, customer information and demat account, address, bank and documents, review). It opens in
 * the same dialog frame as the workflow forms (components/Modal.jsx); closing it asks before
 * discarding what was entered. Email and WhatsApp phone verification, the PAN / GSTIN / Aadhaar checks
 * (useIdentityChecks.js), the PIN-code lookup and the Send request go through the server
 * (api/endpoints.js), which saves it as a Pending request for the checker. The PAN is
 * mandatory and must verify: Continue and Send request refuse an unverified one, and the
 * server checks it again on submit. The Udyam registration number (while the MSME status is
 * Registered) and the bank account number stay optional, but one that is entered must verify
 * too (human, 2026-11-23): a blank one is never held up. The supporting documents (step 3, SAP's document types)
 * stay in the browser until SAP has saved the request; each is then uploaded to SAP DMS on its
 * own (CustomerDocuments.jsx), and one that fails is reported, never failing the request.
 */
import React, { useEffect, useMemo, useState } from "react";
import { AlertCircle, ArrowLeft, ArrowRight, Check, X } from "lucide-react";
import { submitVendorRequest } from "../../api/endpoints.js";
import { Button } from "../../components/Button.jsx";
import { Modal } from "../../components/Modal.jsx";
import { useWorkspace } from "../../context/WorkspaceContext.jsx";
import {
  FORM_STEPS,
  aadhaarBirthMismatch,
  isValidPhone,
  udyamApplies,
  validateVendorRequest,
} from "../../../server/services/vendor-request-rules.mjs";
import { AddressDetails, BankStep } from "./vendorRequest/StepAddressBank.jsx";
import {
  ReviewRequest,
  SubmissionSuccess,
} from "./vendorRequest/StepReview.jsx";
import {
  ContactDetails,
  DematDetails,
  VendorInformation,
} from "./vendorRequest/StepVendor.jsx";
import { useEmailVerification } from "./vendorRequest/useEmailVerification.js";
import { usePhoneVerification } from "./vendorRequest/usePhoneVerification.js";
import { useDematLookup, useIdentityChecks } from "./vendorRequest/useIdentityChecks.js";
import { useVendorForm } from "./vendorRequest/useVendorForm.js";
import { KeyIndividuals } from "./vendorRequest/KeyIndividuals.jsx";
import { useKeyIndividuals } from "./vendorRequest/useKeyIndividuals.js";
import { SCREEN_STEP_FIELDS as STEP_FIELDS, validateOnScreen, withoutConfirmation } from "./vendorRequest/accountConfirm.js";
import { applyDocumentChanges, pendingChanges, shownEntries, useDocumentDraft } from "./CustomerDocuments.jsx";
import { mandatoryMessage, missingMandatory, typesFor } from "../../../server/services/customer-document-rules.mjs";
import { flagField } from "../../utils/fieldFocus.js";

export function VendorRequestScreen({ onClose, onSent, request }) {
  const { reload, setNotice } = useWorkspace();
  // `request`: a returned request being corrected, or a pending one the maker edits (2026-11-17,
  // `pendingEdit`). It keeps its id; the form starts from its values.
  const editing = Boolean(request);
  const pendingEdit = editing && request.status === "Pending";
  const title = pendingEdit ? "Edit customer request" : editing ? "Correct customer request" : "Request customer account";
  const form = useVendorForm(request?.values);
  const { values, errors } = form;
  const [step, setStep] = useState(1);
  const [attempted, setAttempted] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [submitError, setSubmitError] = useState("");
  const [cancelOpen, setCancelOpen] = useState(false);
  const [result, setResult] = useState(null);
  // The PAN, GSTIN and Aadhaar checks live here, so they still stand when you come back to step 1.
  const ids = useIdentityChecks(form);
  const demat = useDematLookup(form);
  // Supporting documents: SAP's types and the draft of files (a returned request's saved ones first).
  const draft = useDocumentDraft(editing ? request.id : "");
  // The mandatory types as they hold for this customer type: an Individual's Aadhaar card, an Organization's PAN card.
  const docTypes = useMemo(() => typesFor(draft.types, values), [draft.types, values.vendorType]);
  const docs = { ...draft, types: docTypes };
  // The people behind a firm, company, HUF or trust (an Organization whose legal entity type has them): see useKeyIndividuals.js.
  const kis = useKeyIndividuals(values.vendorType === "Organization" ? values.legalEntityType : "", editing ? request.id : "");
  const [kiTried, setKiTried] = useState(false);
  const keyProblem = () =>
    kis.role && kis.issues.length ? `Complete the ${kis.role.plural.toLowerCase()}: ${kis.issues.slice(0, 3).join("; ")}${kis.issues.length > 3 ? "…" : ""}.` : "";
  // The documents' upload to SAP once the request is saved: { running } or { done, failed }.
  const [uploads, setUploads] = useState(null);
  // Lives here (not in step 1) so the verified email survives moving between steps.
  const verification = useEmailVerification(values.vendorEmail, request?.email);
  // The phone number is verified on WhatsApp (human, 2026-11-04); a returned request's, as sent, counts.
  const phoneVerification = usePhoneVerification(values.vendorPhoneCode, values.vendorPhone, request?.phone);
  // The customer information stays locked until a verified email and a verified phone number are in.
  const contactReady =
    verification.verified &&
    isValidPhone(values.vendorPhoneCode, values.vendorPhone) &&
    phoneVerification.verified;
  const declarationsComplete =
    values.accurateDeclaration && values.termsDeclaration;
  const currentFields = STEP_FIELDS[step - 1] || [];
  const errorCount = currentFields.filter((name) => errors[name]).length;

  /* The PAN is mandatory, so it must be verified as it now is: the reason it is not, or "". */
  const panProblem = () =>
    ids.isVerified("PAN") ? "" : ids.checks.PAN.failed ? ids.checks.PAN.message || "This PAN could not be verified." : "Verify the PAN to continue.";
  /* An Organization's GSTIN is mandatory and must be verified too (human, 2026-11-15): the reason
     it is not, or "". An Individual's GSTIN is optional and need not verify. */
  const gstinProblem = () =>
    values.vendorType !== "Organization" || ids.isVerified("GSTIN")
      ? ""
      : ids.checks.GSTIN.failed
        ? ids.checks.GSTIN.message || "This GSTIN could not be verified."
        : "Verify the GSTIN to continue.";
  /* A Udyam registration number is optional, but one that is entered (the MSME status Registered)
     must be verified as it now is (human, 2026-11-23): the reason it is not, or "". A blank one
     is not held up here (its own rule says when it is required). */
  const udyamProblem = () =>
    !udyamApplies(values.msmeStatus) || !String(values.udyamNumber ?? "").trim() || ids.isVerified("UDYAM")
      ? ""
      : ids.checks.UDYAM.failed
        ? ids.checks.UDYAM.message || "This Udyam registration number could not be verified."
        : "Verify the Udyam registration number to continue.";
  /* The bank account number is optional too (human, 2026-11-20), but one that is entered must be
     verified as it now is, with the IFSC, holder name and PAN it was checked against (2026-11-23):
     the reason it is not, or "". A blank one, or one the shared rules already refuse, is not held up here. */
  const bankProblem = () =>
    !String(values.accountNumber ?? "").trim() || validateVendorRequest(values).accountNumber || ids.isVerified("BANK")
      ? ""
      : ids.checks.BANK.failed
        ? ids.checks.BANK.message || "This bank account could not be verified."
        : "Verify the bank account to continue.";
  /* An Individual's Aadhaar must be verified and, when a date of birth is entered (optional since
     2026-11-17), its record's date of birth match it (human, 2026-11-02): { field, message } for
     what is wrong, or null. */
  const birthProblem = () => {
    if (values.vendorType !== "Individual" || validateVendorRequest(values).aadhaar) return null;
    if (!ids.isVerified("AADHAAR"))
      return {
        field: "aadhaar",
        message: ids.checks.AADHAAR.failed
          ? ids.checks.AADHAAR.message || "This Aadhaar number could not be verified."
          : "Verify the Aadhaar number to continue.",
      };
    const mismatch =
      String(values.dateOfBirth ?? "").trim() && !validateVendorRequest(values).dateOfBirth && aadhaarBirthMismatch(values.dateOfBirth, ids.aadhaarBirthDate());
    return mismatch ? { field: "dateOfBirth", message: mismatch } : null;
  };
  /* The mandatory documents (an Individual's Aadhaar card, an Organization's PAN card; 2026-11-17): why the request cannot
     go on without them, or "". SAP's types not loaded: they cannot be checked, so it waits. */
  const [docsTried, setDocsTried] = useState(false);
  const missingDocs = docs.types ? missingMandatory(docs.types, docs.documents) : [];
  const documentsProblem = () => {
    if (docs.error) return "The document types could not be loaded from SAP, so the mandatory documents cannot be attached. Retry loading them.";
    if (!docs.types) return "The document types are still loading from SAP. Wait for them, then attach the mandatory documents.";
    return missingDocs.length ? mandatoryMessage(missingDocs) : "";
  };
  // Once the last mandatory document is attached, its message goes at once (human, 2026-11-09).
  useEffect(() => {
    if (docsTried && docs.types && !missingDocs.length) setSubmitError("");
  }, [docsTried, docs.types, missingDocs.length]);
  /* What the server checks the mandatory documents against: each type's files by name and size. */
  const documentNames = () =>
    Object.fromEntries(
      Object.entries(docs.documents)
        .map(([code, entries]) => [code, shownEntries(entries).map((e) => ({ name: e.file?.name || e.saved?.fileName, size: e.file?.size ?? e.saved?.size }))])
        .filter(([, files]) => files.length),
    );
  const goTo = (n) => {
    setAttempted(false);
    setStep(n);
    document.querySelector(".modal")?.scrollTo({ top: 0, behavior: "smooth" });
  };

  const next = () => {
    setAttempted(true);
    setSubmitError("");
    const fieldsOk = form.trigger(currentFields);
    // An unverified PAN is said at once, with the other problems (unless its format is the problem).
    const panUnverified = step === 1 && !validateVendorRequest(values).pan && panProblem();
    if (panUnverified) form.setError("pan", panUnverified);
    const gstinUnverified = step === 1 && !validateVendorRequest(values).gstin && gstinProblem();
    if (gstinUnverified) form.setError("gstin", gstinUnverified);
    const udyamUnverified = step === 1 && udyamProblem();
    if (udyamUnverified) form.setError("udyamNumber", udyamUnverified);
    const bankUnverified = step === 3 && bankProblem();
    if (bankUnverified) form.setError("accountNumber", bankUnverified);
    const birth = step === 1 && birthProblem();
    if (birth) form.setError(birth.field, birth.message);
    const keysIncomplete = step === 1 && keyProblem();
    if (keysIncomplete) setKiTried(true);
    if (!fieldsOk) return;
    if (step === 1 && !verification.verified) {
      form.setError("vendorEmail", "Verify your email address to continue.");
      return;
    }
    if (step === 1 && !phoneVerification.verified) {
      form.setError("vendorPhone", "Verify the phone number on WhatsApp to continue.");
      return;
    }
    if (keysIncomplete) {
      setSubmitError(keysIncomplete);
      setTimeout(() => document.querySelector(".ki-section")?.scrollIntoView?.({ block: "start" }), 0);
      return;
    }
    if (panUnverified) {
      setTimeout(() => document.querySelector('[data-field="pan"] input')?.focus(), 0);
      return;
    }
    if (gstinUnverified) {
      setTimeout(() => document.querySelector('[data-field="gstin"] input')?.focus(), 0);
      return;
    }
    if (udyamUnverified) {
      setTimeout(() => document.querySelector('[data-field="udyamNumber"] input')?.focus(), 0);
      return;
    }
    if (birth) {
      setTimeout(() => document.querySelector(`[data-field="${birth.field}"] input`)?.focus(), 0);
      return;
    }
    if (bankUnverified) {
      setTimeout(() => document.querySelector('[data-field="accountNumber"] input')?.focus(), 0);
      return;
    }
    if (step === 3 && documentsProblem()) {
      setDocsTried(true);
      setSubmitError(documentsProblem());
      setTimeout(() => document.querySelector(".vr-doc-missing")?.scrollIntoView?.({ block: "center" }), 0);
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
    if (!phoneVerification.verified) {
      setSubmitError("Verify the phone number on WhatsApp before submitting.");
      return goTo(1);
    }
    // Everything is checked once more, so a step reached by Edit cannot slip through.
    // The shared rules and the account number's confirmation.
    const problems = validateOnScreen(values);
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
    if (panProblem()) {
      setSubmitError(panProblem());
      goTo(1);
      setTimeout(() => form.setError("pan", panProblem()), 0);
      return;
    }
    if (gstinProblem()) {
      setSubmitError(gstinProblem());
      goTo(1);
      setTimeout(() => form.setError("gstin", gstinProblem()), 0);
      return;
    }
    if (udyamProblem()) {
      setSubmitError(udyamProblem());
      goTo(1);
      setTimeout(() => form.setError("udyamNumber", udyamProblem()), 0);
      return;
    }
    const birth = birthProblem();
    if (birth) {
      setSubmitError(birth.message);
      goTo(1);
      setTimeout(() => form.setError(birth.field, birth.message), 0);
      return;
    }
    if (keyProblem()) {
      setKiTried(true);
      setSubmitError(keyProblem());
      goTo(1);
      return;
    }
    if (bankProblem()) {
      setSubmitError(bankProblem());
      goTo(3);
      setTimeout(() => form.setError("accountNumber", bankProblem()), 0);
      return;
    }
    if (documentsProblem()) {
      const message = documentsProblem();
      goTo(3);
      setDocsTried(true);
      setSubmitError(message);
      return;
    }
    setSubmitting(true);
    setSubmitError("");
    let sent;
    try {
      sent = await submitVendorRequest({
        // The confirmation is checked above and never sent: SAP keeps the one account number.
        values: withoutConfirmation(values),
        // The files' names only (they go to SAP DMS once the request is saved): the server checks
        // the mandatory types are there.
        documents: documentNames(),
        verificationId: verification.verificationId,
        phoneVerificationId: phoneVerification.verificationId,
        // The people with their proofs of verification (an Organization whose legal entity type has them).
        ...(kis.role && { keyIndividuals: kis.payload() }),
        ...(editing && { requestId: request.id }),
      });
      setResult(sent);
      // Only once SAP has saved it: the message names SAP's number for the request.
      if (sent.message) setNotice(sent.keyIndividualsWarning ? `${sent.message} ${sent.keyIndividualsWarning}` : sent.message);
      // The queue reads the request again: a reapplied one is Pending, no longer Reversed.
      reload?.();
      onSent?.(sent);
    } catch (err) {
      setSubmitError(
        err.message || "The request could not be sent. Please try again.",
      );
      // The field the server says is wrong: its step, its message under it, and focus.
      if (err.field === "keyIndividuals") {
        setKiTried(true);
        goTo(1);
      }
      const step = err.field ? STEP_FIELDS.findIndex((names) => names.includes(err.field)) : -1;
      if (step !== -1) {
        goTo(step + 1);
        setTimeout(() => {
          form.setError(err.field, err.message);
          flagField(err.field);
        }, 0);
      }
    } finally {
      setSubmitting(false);
    }
    if (sent) await sendDocuments(sent.requestId);
  };

  /* The draft's document changes, sent to SAP for the saved request; what failed stays in the
     draft, so Retry sends only that. */
  const sendDocuments = async (requestId) => {
    if (!pendingChanges(docs.documents)) return;
    setUploads({ running: true });
    const out = await applyDocumentChanges(requestId, docs.documents, docs.types);
    docs.setDocuments(out.documents);
    setUploads({ done: out.done, failed: out.failed });
  };

  const restart = () => {
    form.reset();
    docs.reset();
    kis.reset();
    setKiTried(false);
    setUploads(null);
    ids.reset();
    demat.reset();
    verification.restart();
    phoneVerification.restart();
    setResult(null);
    goTo(1);
  };

  const renderStep = () => {
    if (step === 1)
      return (
        <>
          <ContactDetails form={form} verification={verification} phoneVerification={phoneVerification} />
          <VendorInformation form={form} ids={ids} disabled={!contactReady} />
          <DematDetails form={form} demat={demat} disabled={!contactReady} />
          <KeyIndividuals kis={kis} disabled={!contactReady} tried={kiTried} />
        </>
      );
    if (step === 2)
      return <AddressDetails form={form} ids={ids} />;
    if (step === 3)
      return (
        <BankStep form={form} ids={ids} docs={docs} missing={docsTried ? missingDocs.map((t) => t.code) : []} />
      );
    return (
      <ReviewRequest
        form={form}
        masked={ids.maskedValues}
        docs={docs}
        keyIndividuals={kis}
        onEdit={goTo}
        onBack={() => goTo(3)}
        submitting={submitting}
        declarationsComplete={declarationsComplete}
        editing={editing}
        saving={pendingEdit}
      />
    );
  };

  if (result)
    return (
      <Modal
        title={title}
        subtitle={pendingEdit ? "Changes saved" : "Submission confirmed"}
        // A short confirmation, not a form: the narrow dialog (human, 2026-11-13: shrink it).
        wide="narrow"
        onClose={onClose}
      >
        <div className="modal-body">
          <SubmissionSuccess
            result={result}
            maskedName={ids.masked("vendorLegalName")}
            uploads={uploads}
            onRetry={() => sendDocuments(result.requestId)}
            onNew={editing ? undefined : restart}
            onClose={onClose}
          />
        </div>
      </Modal>
    );

  return (
    <>
      <Modal
        title={title}
        subtitle={`${editing ? request.id + " · " : ""}${FORM_STEPS[step - 1].longTitle} · Fields marked with an asterisk are required.`}
        wide="form"
        art="onboarding"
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
                  disabled={step === 1 && !(verification.verified && phoneVerification.verified)}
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
