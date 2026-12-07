/*
 * The key individuals section of the customer request (step 1, below the customer information): one card per
 * person behind a firm, company, HUF or trust, named by the legal entity type's role (Partner, Director, Co-Parcener,
 * Trustee). Each card: Identity (PAN with its Verify, the optional Aadhaar beside it), the person's details (name,
 * mobile) and the postal address. docs/KEY-INDIVIDUALS-PLAN.md Stage 4; the rules are
 * server/services/key-individuals-rules.mjs, the state useKeyIndividuals.js.
 *
 * An Aadhaar SAP holds is shown masked and read only (only the mask is ever kept); Replace clears it to type another.
 */
import React from "react";
import { SearchSelect } from "../../../components/Combo.jsx";
import { BadgeCheck, Plus, Search, Trash2 } from "lucide-react";
import { Button } from "../../../components/Button.jsx";
import { Loader } from "../../../components/Loader.jsx";
import { Panel } from "../../../components/Panel.jsx";
import { INDIAN_STATES } from "../../../../server/services/vendor-request-rules.mjs";
import { isMaskedAadhaar, isVerifiedForPan, normalizePan, roleHeading, PAN_PATTERN } from "../../../../server/services/key-individuals-rules.mjs";
import { Fld } from "./controls.jsx";
import { maskAadhaarInput } from "./formatters.js";

const ADDRESS_FIELDS = [
  ["addressLine1", "Address line 1", true],
  ["addressLine2", "Address line 2", false],
  ["addressLine3", "Address line 3", false],
  ["district", "District", false],
  ["city", "City", true],
  ["state", "State", true],
  ["pinCode", "PIN code", true],
];

function Person({ kis, row, index, only, disabled, tried }) {
  const { role } = kis;
  const verified = isVerifiedForPan(row);
  const pan = normalizePan(row.pan);
  const issues = tried ? kis.issues.filter((s) => s.startsWith(`${roleHeading(role, index + 1)}:`)) : [];
  const has = (what) => issues.some((s) => s.endsWith(`: ${what}`));
  const masked = isMaskedAadhaar(row.aadhaar);
  const set = (field) => (e) => kis.update(row.key, { [field]: e.target.value });
  const addr = (field) => (e) => kis.setAddress(row.key, field, e.target.value);
  return (
    <div className="ki-card" data-ki={row.key}>
      <div className="ki-card-head">
        <b>{roleHeading(role, index + 1)}</b>
        {!only && (
          <button type="button" className="vr-link ki-remove" onClick={() => kis.remove(row.key)} disabled={disabled} aria-label={`Remove ${roleHeading(role, index + 1)}`}>
            <Trash2 size={14} /> Remove
          </button>
        )}
      </div>
      <div className="form-grid cols-3 ki-grid">
        <Fld name="kiPan" label="PAN" required action error={has("PAN") ? "Enter the PAN." : has("PAN Format") ? "Enter a valid PAN, e.g. ABCDE1234F." : has("PAN Repeated") ? "This PAN is already entered above." : ""}>
          <div className="vr-inline">
            <input value={row.pan} onChange={(e) => kis.setPan(row.key, e.target.value)} maxLength={10} placeholder="e.g. ABCDE1234F" disabled={disabled} aria-label={`${roleHeading(role, index + 1)} PAN`} />
            {verified ? (
              <span className="vr-verified">
                <BadgeCheck size={14} /> Verified
              </span>
            ) : (
              <button type="button" className="button secondary small" onClick={() => kis.verify(row.key)} disabled={disabled || row.checking || !PAN_PATTERN.test(pan)} aria-label={`Verify ${roleHeading(role, index + 1)} PAN`}>
                {row.checking ? <Loader /> : <Search size={14} />}
                Verify
              </button>
            )}
          </div>
          {(row.message || (has("PAN Verification") && !verified)) && (
            <small className={verified ? "ki-ok" : "ki-note"} role="status">
              {row.message || "Verify the PAN to continue."}
            </small>
          )}
        </Fld>
        <Fld name="kiAadhaar" label="Aadhaar number" error={has("Aadhaar Number") ? "Enter the 12-digit Aadhaar number." : ""} action={masked}>
          <div className={masked ? "vr-inline" : undefined}>
            <input
              className="vr-digits"
              inputMode="numeric"
              autoComplete="off"
              placeholder="XXXX XXXX XXXX"
              maxLength={14}
              value={row.aadhaar}
              readOnly={masked}
              onChange={(e) => kis.update(row.key, { aadhaar: maskAadhaarInput(e.target) })}
              disabled={disabled}
              aria-label={`${roleHeading(role, index + 1)} Aadhaar number (optional)`}
            />
            {masked && (
              <button type="button" className="vr-link" onClick={() => kis.update(row.key, { aadhaar: "" })} disabled={disabled}>
                Replace
              </button>
            )}
          </div>
        </Fld>
        <Fld name="kiName" label="Name" required error={has("Name") ? "Enter the full name (at least 3 characters)." : ""}>
          <input value={row.name} onChange={set("name")} disabled={disabled} aria-label={`${roleHeading(role, index + 1)} name`} />
        </Fld>
        <Fld name="kiMobile" label="Mobile number" required error={has("Mobile Number") ? "Enter a valid 10-digit mobile number." : ""}>
          <input value={row.mobile} onChange={(e) => kis.update(row.key, { mobile: e.target.value.replace(/[^\d+\s-]/g, "") })} inputMode="tel" placeholder="9876543210" maxLength={16} disabled={disabled} aria-label={`${roleHeading(role, index + 1)} mobile number`} />
        </Fld>
        {ADDRESS_FIELDS.map(([field, label, required]) => (
          <Fld key={field} name={`ki_${field}`} label={label} required={required} error={(field === "pinCode" && has("PIN Code") ? "Enter a valid 6-digit PIN code." : "") || (required && field !== "pinCode" && has("Address") && !row.address[field].trim() ? `${label} is required.` : "")}>
            {field === "state" ? (
              <SearchSelect value={row.address.state} onChange={addr("state")} disabled={disabled} aria-label={`${roleHeading(role, index + 1)} state`}>
                <option value="">Select state</option>
                {INDIAN_STATES.map((s) => (
                  <option key={s} value={s}>
                    {s}
                  </option>
                ))}
              </SearchSelect>
            ) : (
              <input value={row.address[field]} onChange={addr(field)} maxLength={field === "pinCode" ? 6 : 100} inputMode={field === "pinCode" ? "numeric" : undefined} disabled={disabled} aria-label={`${roleHeading(role, index + 1)} ${label.toLowerCase()}`} />
            )}
          </Fld>
        ))}
      </div>
    </div>
  );
}

/* `kis`: useKeyIndividuals. `tried`: the maker pressed Continue, so what is missing is shown under each field. */
export function KeyIndividuals({ kis, disabled = false, tried = false }) {
  const { role } = kis;
  if (!role) return null;
  return (
    <Panel title={role.plural} className="vr-section ki-section">
      <div className="vr-body ki-body">
        <p className="ki-lead">
          Add every {role.singular.toLowerCase()} of this customer (at least one, up to {kis.max}). Each PAN must be verified.
        </p>
        {kis.loading && <p className="muted">Reading the {role.plural.toLowerCase()} from SAP…</p>}
        {kis.loadError && (
          <p className="error" role="alert">
            {kis.loadError}
          </p>
        )}
        {kis.rows.map((row, i) => (
          <Person key={row.key} kis={kis} row={row} index={i} only={kis.rows.length === 1} disabled={disabled || kis.loading} tried={tried} />
        ))}
        <div className="ki-actions">
          <Button type="button" secondary onClick={kis.add} disabled={disabled || kis.loading || kis.rows.length >= kis.max}>
            <Plus size={16} /> Add Another {role.singular}
          </Button>
        </div>
      </div>
    </Panel>
  );
}
