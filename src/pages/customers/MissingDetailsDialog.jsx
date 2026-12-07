import React, { useState } from "react";
import { SearchSelect } from "../../components/Combo.jsx";
import { AlertTriangle, Save } from "lucide-react";
import { completeCustomerDetails } from "../../api/endpoints.js";
import { Button } from "../../components/Button.jsx";
import { Field } from "../../components/Field.jsx";
import { Modal } from "../../components/Modal.jsx";
import { READINESS, missingMessage } from "../../../server/services/customer-readiness-rules.mjs";

/*
 * The customer's details a step cannot go on without (human, 2026-11-20): the Demat details before a sanction is
 * created, the Bank account details before a drawdown. The server refuses the save with 409 and the empty fields
 * (details: { code, kind, partner, missing }); this opens over the form, which stays as it is behind it.
 *
 *   1. a small pop-up: "Fields to be entered before proceeding", the ones missing, with Enter details
 *   2. the customer's edit: only those fields, and Update details, which writes them to the customer's T009 record
 *      in SAP (POST /api/customers/complete-details); the maker then saves the form again
 *
 * `issue`: the refusal's details. `onUpdated(message)`: the record was updated. `onClose`: closed without updating.
 */
export function MissingDetailsDialog({ issue, onUpdated, onClose }) {
  const spec = READINESS[issue.kind];
  const fields = spec.fields.filter((f) => issue.missing.some((m) => m.key === f.key));
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState({});
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  const update = async () => {
    const values = Object.fromEntries(fields.map((f) => [f.key, f.clean(draft[f.key])]).filter(([, v]) => v));
    const wrong = fields.map((f) => [f, values[f.key] ? f.check(values[f.key]) : `Enter the ${f.label}`]).find(([, why]) => why);
    if (wrong) return setError(`${wrong[0].label}: ${wrong[1]}`);
    setBusy(true);
    setError("");
    try {
      const r = await completeCustomerDetails(issue.partner, issue.kind, values);
      onUpdated(
        r.missing.length
          ? `${spec.title} saved in SAP, but ${r.missing.map((m) => m.label).join(", ")} still missing.`
          : `${spec.title} updated in SAP for customer ${issue.partner}. You can proceed now.`,
      );
    } catch (e) {
      setError(e.message);
      setBusy(false);
    }
  };

  if (!editing)
    return (
      <Modal title="Fields to be entered before proceeding" wide="narrow" onClose={onClose}>
        <div className="modal-body">
          <p role="alert" className="pa-gate">
            <AlertTriangle size={14} /> {missingMessage(issue.kind, issue.missing)}
          </p>
          <ul className="record-docs">
            {issue.missing.map((m) => (
              <li key={m.key}>{m.label}</li>
            ))}
          </ul>
        </div>
        <footer className="modal-foot">
          <Button secondary onClick={onClose}>
            Cancel
          </Button>
          <Button onClick={() => setEditing(true)}>Enter details</Button>
        </footer>
      </Modal>
    );

  return (
    <Modal title={`Update ${spec.title.toLowerCase()} · customer ${issue.partner}`} wide="narrow" onClose={() => !busy && onClose()}>
      <div className="modal-body">
        {fields.map((f) => (
          <Field key={f.key} label={f.label} required>
            {f.options ? (
              <SearchSelect value={draft[f.key] ?? ""} onChange={(e) => setDraft({ ...draft, [f.key]: e.target.value })} disabled={busy}>
                <option value="">—</option>
                {f.options.map((o) => (
                  <option key={o} value={o}>
                    {o}
                  </option>
                ))}
              </SearchSelect>
            ) : (
              <input className={f.mono ? "mono" : ""} value={draft[f.key] ?? ""} onChange={(e) => setDraft({ ...draft, [f.key]: e.target.value })} disabled={busy} autoComplete="off" />
            )}
          </Field>
        ))}
        {error && (
          <p className="error" role="alert">
            {error}
          </p>
        )}
      </div>
      <footer className="modal-foot">
        <Button secondary onClick={() => setEditing(false)} disabled={busy}>
          Back
        </Button>
        <Button loading={busy} onClick={update}>
          <Save size={14} /> Update details
        </Button>
      </footer>
    </Modal>
  );
}
