/*
 * Identity verification of a PAN, a GSTIN or an Aadhaar number (human, 2026-10-16): the
 * third-party verification service (the TPI sandbox) answers whether it holds an active
 * record for the number, and with it the record's details, which pre-fill the form.
 *
 *   request   POST <the service's URL> { "pan" | "gstin" | "aadhaar": "<number>" }; the URLs
 *             are config/verification-services.json, keyed PAN, GSTIN and AADHAAR
 *   answer    { verified: true, data: { name, mobile, email, address, city, state, pincode,
 *             pan_number, gstin_number, entity_type, constitution, ... } }, or
 *             { verified: false, message: "No active record found for this PAN" }
 *
 * What the screen is given (`result`): whether it was verified, the service's message, and
 * `fill`: the details in LAS's own names. Two of them are not to be shown (human,
 * 2026-10-16): the name registered with a PAN and the address of an Aadhaar record. They are
 * still sent, and each also comes `masked`, which is what a screen shows in their place
 * ("O****** S******** S*******"). A GSTIN's name is shown as it is (human, 2026-10-16: the
 * screen fills the customer legal name from the GSTIN alone, viewable and editable).
 *
 * Pure: the integration (integrations/identity-verification.mjs) makes the call.
 */
import { DomainError } from "./errors.mjs";

const text = (v) => String(v ?? "").trim();

/* The checks, by the service's name in config/verification-services.json. `field`: the
   request body's one field; `normalize`: the number as it is sent; `pattern`: its format. */
export const CHECKS = {
  PAN: {
    label: "PAN",
    field: "pan",
    normalize: (v) => text(v).toUpperCase(),
    pattern: /^[A-Z]{5}[0-9]{4}[A-Z]$/,
    invalid: "Enter a valid PAN, e.g. ABCDE1234F",
  },
  GSTIN: {
    label: "GSTIN",
    field: "gstin",
    normalize: (v) => text(v).toUpperCase(),
    pattern: /^[0-9]{2}[A-Z]{5}[0-9]{4}[A-Z][1-9A-Z]Z[0-9A-Z]$/,
    invalid: "Enter a valid 15-character GSTIN",
  },
  AADHAAR: {
    label: "Aadhaar number",
    field: "aadhaar",
    normalize: (v) => text(v).replace(/\s/g, ""),
    pattern: /^[2-9]\d{11}$/,
    invalid: "Enter a valid 12-digit Aadhaar number",
  },
  /* The Verify beside the Demat ID (human, 2026-10-16): the demat account asked for by its
     Demat ID, as the form keeps it (no spaces, capitals). See dematResult. */
  DEMAT: {
    label: "Demat ID",
    field: "demat_account_id",
    normalize: (v) => text(v).replace(/\s/g, "").toUpperCase(),
    pattern: /^[A-Z0-9]{8,16}$/,
    invalid: "Enter a valid Demat ID (8–16 letters or digits)",
  },
};
/* The details that are never shown, by check: they fill the form, masked. */
const HIDDEN = { PAN: ["name"], AADHAAR: ["address"] };

/* The check asked for, and its number normalized; a DomainError for an unknown check or a
   number in the wrong format (nothing is sent to the service then). */
export function verificationRequest(type, value) {
  const key = text(type).toUpperCase();
  const check = CHECKS[key];
  if (!check) throw new DomainError(`Unknown verification "${text(type)}": use PAN, GSTIN, AADHAAR or DEMAT.`);
  const number = check.normalize(value);
  if (!check.pattern.test(number)) throw new DomainError(`${check.invalid} before verifying.`);
  return { type: key, number, body: { [check.field]: number } };
}

/* A value shown in place of a hidden one: each word's first character, the rest as asterisks
   (letters and digits only, so the shape of the value, and nothing else, shows). */
export function mask(value) {
  return text(value).replace(/[A-Za-z0-9]+/g, (word) => word[0] + "*".repeat(word.length - 1));
}

/* An identity number as a document prints it (human, 2026-11-19, the Sanction Dossier): every letter
   and digit X but the last `keep`, separators kept. "ABCDE1234F" → "XXXXXX234F",
   "1234 5678 9012" → "XXXX XXXX 9012". "" stays "". */
export function maskNumber(value, keep = 4) {
  const s = text(value);
  const total = s.replace(/[^A-Za-z0-9]/g, "").length;
  let seen = 0;
  return s.replace(/[A-Za-z0-9]/g, (c) => (++seen > total - keep ? c : "X"));
}

/*
 * The service's answer as the screen takes it. `answer` is { status, body } or null (the
 * service could not be reached, or did not answer JSON): a DomainError (502) then, as it is
 * for an answer that is neither verified nor a refusal with its reason.
 */
export function verificationResult(type, number, answer) {
  if (type === "DEMAT") return dematResult(number, answer);
  const check = CHECKS[type];
  const body = answer?.body;
  if (!answer || answer.status >= 500 || !body || typeof body.verified !== "boolean")
    throw new DomainError(`The ${check.label} could not be verified right now: the verification service did not answer. Try again shortly.`, 502);
  if (!body.verified || !body.data) return { type, number, verified: false, message: text(body.message) || `No active record found for this ${check.label}.` };
  const d = body.data;
  const fill = Object.fromEntries(
    Object.entries({
      name: d.name,
      mobile: d.mobile,
      email: d.email,
      address: d.address,
      city: d.city,
      state: d.state,
      pincode: d.pincode,
      pan: type === "PAN" ? number : d.pan_number,
      gstin: type === "GSTIN" ? number : d.gstin_number,
      entityType: d.entity_type || d.constitution,
      birthDate: d.birth_date,
    })
      .map(([k, v]) => [k, text(v)])
      .filter(([, v]) => v),
  );
  const hidden = (HIDDEN[type] || []).filter((k) => fill[k]);
  return {
    type,
    number,
    verified: true,
    message: `${check.label} verified.`,
    fill,
    hidden,
    masked: Object.fromEntries(hidden.map((k) => [k, mask(fill[k])])),
  };
}

/*
 * The demat service's answer (human, 2026-10-16). Read from the service:
 *
 *   request   POST <config DEMAT> { "demat_account_id": "<Demat ID>" }
 *   answer    200 { service: "demat", found, record_count, records: [...], truncated, checked_at },
 *             each record { demat_account_id, dp_id, boid, depository: "NSDL" | "CDSL", client_id,
 *             holders, address, bank, KYC, ... }; 400 { error, fields }
 *
 * Verified only when `found` is true and a record's demat_account_id is the one asked for. Only
 * its DP ID, BO ID and depository are passed on (the rest of the record, the holders' and bank
 * details among them, never leaves the server), each only when the record has it: nothing is
 * made up, and a depository other than CDSL or NSDL is left for the maker to choose.
 */
const idText = (v) => text(v).replace(/\s/g, "").toUpperCase();

export function dematResult(number, answer) {
  const body = answer?.body;
  if (answer && answer.status >= 400 && answer.status < 500 && body && (body.error || body.message))
    throw new DomainError(`The Demat ID could not be verified: ${text(body.error || body.message)}`);
  if (!answer || answer.status >= 400 || !body || typeof body.found !== "boolean")
    throw new DomainError("The Demat ID could not be verified right now: the demat service did not answer. Try again shortly.", 502);
  const record = body.found && Array.isArray(body.records) ? body.records.find((r) => idText(r?.demat_account_id) === number) : undefined;
  if (!record) return { type: "DEMAT", number, verified: false, message: "No Demat details found for this Demat ID." };
  const depository = idText(record.depository);
  const fill = Object.fromEntries(
    Object.entries({ dpId: idText(record.dp_id), boId: idText(record.boid), depository: ["CDSL", "NSDL"].includes(depository) ? depository : "" }).filter(([, v]) => v),
  );
  return { type: "DEMAT", number, verified: true, message: "Demat ID verified. The DP ID, BO ID and depository are filled in.", fill };
}
