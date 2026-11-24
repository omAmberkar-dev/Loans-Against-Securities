/*
 * Step 1 of Request customer account: the contact details (a verified email and a phone number
 * verified on WhatsApp)
 * and, once those are done, the customer information and, just after it (human, 2026-10-16),
 * the demat account details (all optional).
 */
import React, { useEffect, useState } from "react";
import { BadgeCheck, Lock, MailCheck, MessageCircle, Search } from "lucide-react";
import { Button } from "../../../components/Button.jsx";
import { Loader } from "../../../components/Loader.jsx";
import {
  CURRENCIES,
  DEPOSITORIES,
  EMAIL_PATTERN,
  MIN_AGE,
  MSME_STATUSES,
  RELATIONSHIP_MANAGERS,
  LEGAL_ENTITY_TYPES,
  VENDOR_TYPES,
  aadhaarBirthMismatch,
  cinApplies,
  isValidPhone,
  isoDate,
  udyamApplies,
} from "../../../../server/services/vendor-request-rules.mjs";
import { AadhaarField, PhoneField, SelectField, Section, TextField } from "./controls.jsx";

const CODE_PATTERN = /^\d{6}$/;

/* Shown under a field being verified while a code is pending (or a verification just failed):
   the code is typed here (or, for an email, the link in it opened on any device: the status is
   polled, so this panel disappears either way). `sent`: what was sent where. */
function VerificationPanel({ sent, verification, label = "6-digit verification code" }) {
  const { pending, busy, error, attemptsRemaining, resendAt, send, submitCode } = verification;
  const [code, setCode] = useState("");
  const [now, setNow] = useState(() => Date.now());

  useEffect(() => {
    setNow(Date.now());
    if (resendAt <= Date.now()) return undefined;
    const timer = setInterval(() => {
      const tick = Date.now();
      setNow(tick);
      if (tick >= resendAt) clearInterval(timer);
    }, 1000);
    return () => clearInterval(timer);
  }, [resendAt]);

  if (!pending && !error) return null;
  const wait = Math.max(0, Math.ceil((resendAt - now) / 1000));
  const confirm = () => {
    if (CODE_PATTERN.test(code) && !busy) submitCode(code);
  };

  return (
    <div className="vr-verify" aria-live="polite">
      {pending && (
        <>
          <p>{sent}</p>
          <div className="vr-verify-row">
            <input
              className="vr-code"
              inputMode="numeric"
              autoComplete="one-time-code"
              maxLength={6}
              placeholder="000000"
              aria-label={label}
              aria-invalid={Boolean(error)}
              value={code}
              onChange={(e) => setCode(e.target.value.replace(/\D/g, "").slice(0, 6))}
              onKeyDown={(e) => {
                if (e.key !== "Enter") return;
                e.preventDefault(); // would otherwise submit the whole form
                confirm();
              }}
            />
            <Button type="button" onClick={confirm} disabled={busy || !CODE_PATTERN.test(code)}>
              {busy ? (
                <>
                  <Loader /> Checking…
                </>
              ) : (
                "Confirm code"
              )}
            </Button>
            <Button
              type="button"
              secondary
              disabled={busy || wait > 0}
              onClick={async () => {
                setCode("");
                await send();
              }}
            >
              {wait > 0 ? `Resend in ${wait}s` : "Resend code"}
            </Button>
          </div>
        </>
      )}
      {error && (
        <p role="alert" className="vr-verify-error">
          {error}
          {pending && attemptsRemaining != null && ` ${attemptsRemaining} ${attemptsRemaining === 1 ? "attempt" : "attempts"} left.`}
        </p>
      )}
    </div>
  );
}

/* The Verify button beside a contact field, or, once verified, the badge and Change. */
function ContactVerifyAction({ verification, canVerify, icon, label }) {
  return verification.verified ? (
    <span className="vr-contact-actions">
      <span className="vr-verified">
        <BadgeCheck size={14} /> Verified
      </span>
      <button type="button" className="vr-link" onClick={verification.reset}>
        Change
      </button>
    </span>
  ) : (
    <button type="button" className="button secondary small" onClick={verification.send} disabled={!canVerify} aria-label={label}>
      {verification.busy && !verification.pending ? <Loader /> : icon}
      Verify
    </button>
  );
}

/* The first thing filled in: a verified email and a phone number verified on WhatsApp. Until
   both are done the customer information below stays locked (see VendorRequestScreen). */
export function ContactDetails({ form, verification, phoneVerification }) {
  const email = form.values.vendorEmail.trim();
  const canVerify = EMAIL_PATTERN.test(email) && !form.errors.vendorEmail && !verification.busy && !verification.pending;
  const { vendorPhoneCode: phoneCode, vendorPhone: phone } = form.values;
  const canVerifyPhone =
    isValidPhone(phoneCode, phone) && !form.errors.vendorPhone && !phoneVerification.busy && !phoneVerification.pending;
  return (
    <Section title="Contact details" subtitle="Verify your email and your phone number on WhatsApp to unlock the rest of the form.">
      <TextField
        form={form}
        name="vendorEmail"
        label="Email address"
        example="name@company.com"
        type="email"
        required
        locked={verification.verified}
        hint={verification.verified ? "Email verified." : "Verify your email address to continue."}
        action={
          <ContactVerifyAction
            verification={verification}
            canVerify={canVerify}
            icon={<MailCheck size={14} />}
            label="Send a verification code to this email address"
          />
        }
      />
      <VerificationPanel
        verification={verification}
        sent={
          <>
            <MailCheck size={16} />
            <span>
              We sent a 6-digit code to <b>{email}</b>. Enter it below, or open the link in that email. It may take a minute and can land in spam.
            </span>
          </>
        }
      />
      <PhoneField
        form={form}
        name="vendorPhone"
        codeName="vendorPhoneCode"
        label="Phone number"
        required
        example={form.values.vendorPhoneCode === "+91" ? "9876543210" : undefined}
        locked={phoneVerification.verified}
        hint={
          phoneVerification.verified
            ? "Phone number verified on WhatsApp."
            : `${phoneCode === "+91" ? "10-digit mobile number" : "Number without the country code"}. Verify it on WhatsApp to continue.`
        }
        action={
          <ContactVerifyAction
            verification={phoneVerification}
            canVerify={canVerifyPhone}
            icon={<MessageCircle size={14} />}
            label="Send a verification code to this number on WhatsApp"
          />
        }
      />
      <VerificationPanel
        verification={phoneVerification}
        label="6-digit WhatsApp code"
        sent={
          <>
            <MessageCircle size={16} />
            <span>
              We sent a 6-digit code on WhatsApp to <b>{`${phoneCode} ${phone}`}</b>. Enter it below. It is valid for 10 minutes.
            </span>
          </>
        }
      />
    </Section>
  );
}

/* The Verify button beside a PAN, GSTIN, Aadhaar, Udyam or bank account field, or, once its number is
   verified, the badge saying so (useIdentityChecks). */
export function VerifyAction({ ids, type, label, value }) {
  if (ids.isVerified(type))
    return (
      <span className="vr-verified">
        <BadgeCheck size={14} /> Verified
      </span>
    );
  const busy = ids.checks[type].loading;
  return (
    <button type="button" className="button secondary small" onClick={() => ids.verify(type)} disabled={busy || !value.trim()} aria-label={`Verify ${label}`}>
      {busy ? <Loader /> : <Search size={14} />}
      Verify
    </button>
  );
}

/* A check's own line under its field: what it found, or why it found nothing. */
export const checkHint = (ids, type, fallback) => {
  const c = ids.checks[type];
  return ids.isVerified(type) ? c.message : fallback;
};

/* The latest date of birth an Individual can have: MIN_AGE years ago today. */
const latestBirthDate = () => {
  const d = new Date();
  d.setFullYear(d.getFullYear() - MIN_AGE);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
};
/* What the date of birth field says under it: whether it matches the verified Aadhaar record. */
function birthHint(ids, values) {
  const recorded = ids.aadhaarBirthDate();
  if (!ids.isVerified("AADHAAR")) return `Optional. At least ${MIN_AGE} years old; verify the Aadhaar number to confirm it.`;
  if (!isoDate(recorded)) return "Optional. The Aadhaar record gives no date of birth to compare with.";
  return values.dateOfBirth && !aadhaarBirthMismatch(values.dateOfBirth, recorded) ? "Matches the Aadhaar record." : `Optional. At least ${MIN_AGE} years old; must match the Aadhaar record.`;
}

export function VendorInformation({ form, ids, disabled }) {
  const { values } = form;
  const individual = values.vendorType === "Individual";
  const organization = values.vendorType === "Organization";
  return (
    <Section title="Customer information" subtitle="Provide the customer’s legal and commercial profile." columns={false}>
      {disabled && (
        <p role="status" className="vr-locked-note">
          <Lock size={14} />
          Verify your email and your phone number above to fill in the customer information.
        </p>
      )}
      {/* A disabled fieldset disables every control inside it, the pick lists included. */}
      <fieldset disabled={disabled} className={"vr-fieldset form-grid cols-3" + (disabled ? " vr-dim" : "")}>
        {/* GSTIN first (human, 2026-10-16): its check fills the legal name, the PAN and the address. */}
        <TextField
          form={form}
          name="gstin"
          label="GSTIN"
          example="29AAACH7409R1ZX"
          // An Organization's GSTIN is mandatory (human, 2026-11-15).
          required={organization}
          hint={checkHint(ids, "GSTIN", `15-character GST identification number${organization ? "" : ", if applicable"}. Verify it to fill in the legal name, PAN and address.`)}
          action={<VerifyAction ids={ids} type="GSTIN" label="GSTIN" value={values.gstin} />}
        />
        <TextField
          form={form}
          name="pan"
          label="PAN"
          required
          example="ABCDE1234F"
          hint={checkHint(ids, "PAN", "Format: ABCDE1234F. It is verified as soon as it is complete.")}
          // Verified, it cannot be edited (useIdentityChecks: it verifies itself).
          locked={ids.isVerified("PAN") || ids.locked("pan")}
          action={<VerifyAction ids={ids} type="PAN" label="PAN" value={values.pan} />}
        />
        <AadhaarField
          form={form}
          name="aadhaar"
          label="Aadhaar number"
          example="2345 6789 0123"
          required={individual}
          hint={checkHint(ids, "AADHAAR", individual ? "12-digit Aadhaar number. Verify it to confirm the date of birth." : "12-digit Aadhaar number, if applicable")}
          action={<VerifyAction ids={ids} type="AADHAAR" label="Aadhaar number" value={values.aadhaar} />}
        />
        <TextField
          form={form}
          name="vendorLegalName"
          label="Customer legal name"
          example="Acme Industries Private Limited"
          span={2}
          required
          hint={ids.isVerified("GSTIN") && values.vendorLegalName ? "Filled from GSTIN verification; you can edit it." : undefined}
        />
        {/* No company registration number (removed 2026-11-17). */}
        <SelectField form={form} name="vendorType" label="Customer type" options={VENDOR_TYPES} required />
        {values.vendorType === "Organization" && (
          <SelectField form={form} name="legalEntityType" label="Legal entity type" options={LEGAL_ENTITY_TYPES} placeholder="Select legal entity type" required />
        )}
        {/* An Individual may give a date of birth (optional since 2026-11-17), checked against the
            Aadhaar record when given; an Organization its year of establishment (human, 2026-11-02). */}
        {individual && (
          <TextField
            form={form}
            name="dateOfBirth"
            label="Date of birth"
            type="date"
            max={latestBirthDate()}
            hint={birthHint(ids, values)}
          />
        )}
        {values.vendorType === "Organization" && (
          <TextField form={form} name="yearEstablished" label="Year of establishment" inputMode="numeric" maxLength={4} placeholder="2014" example="2014" required />
        )}
        <SelectField form={form} name="currency" label="Transaction currency" options={CURRENCIES} required />
        <SelectField form={form} name="msmeStatus" label="MSME status" options={MSME_STATUSES} required />
        {/* One or the other, by the MSME status, for every customer type (2026-11-16). */}
        {cinApplies(values.msmeStatus) && <TextField form={form} name="cin" label="CIN" required example="U12345MH2014PTC123456" />}
        {udyamApplies(values.msmeStatus) && (
          <TextField
            form={form}
            name="udyamNumber"
            label="MSME / Udyam registration number"
            required
            example="UDYAM-MH-12-1234567"
            hint={checkHint(ids, "UDYAM", "Verify it to confirm the registration is active and matches the PAN.")}
            action={<VerifyAction ids={ids} type="UDYAM" label="Udyam registration number" value={values.udyamNumber} />}
          />
        )}
        <SelectField form={form} name="assignedRm" label="Relationship manager" options={RELATIONSHIP_MANAGERS} placeholder="Select RM" />
      </fieldset>
    </Section>
  );
}

/* The examples follow the depository chosen (vendor-request-rules.mjs, DEMAT_RULES). */
const DEMAT_EXAMPLES = {
  NSDL: { dpId: "IN300214", boId: "IN30021412345678" },
  CDSL: { dpId: "12081600", boId: "1208160012345678" },
  "": { dpId: "IN300214 or 12081600", boId: "1208160012345678" },
};

/* Optional: the customer's demat account. Every field is optional (2026-11-17: the depository too,
   even beside an ID); one filled in must be well formed. Locked, as the customer information is, until the contact details are done. The Verify
   beside the Demat ID fetches the rest of the account (useDematLookup). */
export function DematDetails({ form, demat, disabled }) {
  const example = DEMAT_EXAMPLES[form.values.depository] || DEMAT_EXAMPLES[""];
  const verifyDemat = demat.verified ? (
    <span className="vr-verified">
      <BadgeCheck size={14} /> Verified
    </span>
  ) : (
    <button type="button" className="button secondary small" onClick={demat.verify} disabled={demat.loading || !form.values.dematId.trim()} aria-label="Verify Demat ID">
      {demat.loading ? <Loader /> : <Search size={14} />}
      Verify
    </button>
  );
  return (
    <Section title="Demat Account Details" subtitle="The customer’s demat account, if they have one. All are optional." columns={false}>
      <fieldset disabled={disabled} className={"vr-fieldset form-grid cols-3" + (disabled ? " vr-dim" : "")}>
        <TextField
          form={form}
          name="dematId"
          label="Demat ID"
          example="12345678"
          autoComplete="off"
          hint={demat.verified ? demat.message : demat.loading ? "Verifying the Demat ID…" : "8–16 letters or digits. Verify it to fill in the DP ID, BO ID and depository."}
          action={verifyDemat}
        />
        <TextField form={form} name="dpId" label="Depository Participant ID (DP ID)" hint="8 letters or digits" example={example.dpId} autoComplete="off" />
        <TextField
          form={form}
          name="boId"
          label="Beneficial Owner Identification Number (BO ID)"
          hint="16 letters or digits"
          example={example.boId}
          autoComplete="off"
        />
        <SelectField form={form} name="depository" label="Depository" options={DEPOSITORIES} placeholder="Select depository" />
      </fieldset>
      {demat.failed && (
        <p role="alert" className="vr-verify-error">
          {demat.message}
        </p>
      )}
    </Section>
  );
}
