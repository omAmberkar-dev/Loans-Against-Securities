/*
 * Identity verification of a PAN, a GSTIN or an Aadhaar number (human, 2026-10-16): the
 * third-party verification service (the TPI sandbox) answers whether it holds an active
 * record for the number, and with it the record's details, which pre-fill the form.
 *
 *   request   POST <the service's URL> { "pan" | "gstin" | "aadhaar": "<number>" }; the URLs
 *             are the TPI group rows of SAP's URL master (ZFS_LAS_WEB_URLM), keyed PAN, GSTIN and AADHAAR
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

/* The checks, by the service's name in the TPI group of SAP's URL master. `field`: the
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
  /* The Verify beside the Udyam registration number (human, 2026-11-23): spaces removed, capitals,
     as UDYAM-MH-12-1234567. See recordResult. */
  UDYAM: {
    label: "Udyam registration number",
    field: "udyam_number",
    normalize: (v) => text(v).replace(/\s/g, "").toUpperCase(),
    pattern: /^UDYAM-[A-Z]{2}-\d{2}-\d{7}$/,
    invalid: "Enter a valid Udyam registration number, e.g. UDYAM-MH-12-1234567",
  },
  /* The Verify beside the bank account number (human, 2026-11-23): digits only, 6–17 of them, the
     form's own rule. See recordResult. */
  BANK: {
    label: "bank account number",
    field: "account_number",
    normalize: (v) => text(v).replace(/\D/g, ""),
    pattern: /^\d{6,17}$/,
    invalid: "Enter a valid 6–17 digit account number",
  },
};
/* The details that are never shown, by check: they fill the form, masked. */
const HIDDEN = { PAN: ["name"], AADHAAR: ["address"] };

/* The check asked for, and its number normalized; a DomainError for an unknown check or a
   number in the wrong format (nothing is sent to the service then). */
export function verificationRequest(type, value) {
  const key = text(type).toUpperCase();
  const check = CHECKS[key];
  if (!check) throw new DomainError(`Unknown verification "${text(type)}": use PAN, GSTIN, AADHAAR, DEMAT, UDYAM or BANK.`);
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
 * for an answer that is neither verified nor a refusal with its reason. `context`: the form's
 * other values a UDYAM or BANK check compares with the record (see recordResult).
 */
export function verificationResult(type, number, answer, context = {}) {
  if (type === "DEMAT") return dematResult(number, answer);
  if (type === "UDYAM" || type === "BANK") return recordResult(type, number, answer, context);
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

/*
 * The Udyam and bank account services' answers (human, 2026-11-23). Read from the services:
 *
 *   request   POST <config UDYAM> { "udyam_number": "<UDYAM-MH-12-1234567>" }
 *             POST <config BANK>  { "account_number": "<digits>" }
 *   answer    200 { service, verified, message, found, record_count, records: [...], truncated,
 *             checked_at }, each record
 *               udyam  { udyam_number, registration_status, enterprise_name, pan, enterprise_type, ... }
 *               bank   { account_number, account_status, account_holder_name, holder_pan, ifsc,
 *                        bank_name, branch_name, ... }
 *
 * Verified only when `verified` is true, `found` is not false, a record's number (normalized) is
 * the one asked for, and that record's status is ACTIVE. The record is another person's business
 * (anyone can type any account number), so it never leaves the server: the screen is given
 * whether it was verified and a message, nothing else. What is compared with the form is compared
 * here (`context`), and a mismatch only says that it does not match, never what the record holds:
 *
 *   UDYAM  { pan }                           the record's pan, when both are given
 *   BANK   { ifsc, accountHolderName, pan }  the IFSC must equal the record's, the holder name must
 *                                            agree with it (namesAgree), the PAN must equal the
 *                                            record's holder_pan when both are given; the IFSC and
 *                                            the holder name must be entered to verify at all
 *
 * A 4xx with its reason is the service refusing the number (a DomainError saying why); no answer, a
 * 5xx or an answer that is not the service's is a DomainError (502): the check fails closed.
 */
const RECORD_CHECKS = {
  UDYAM: { numberField: "udyam_number", statusField: "registration_status", noun: "Udyam registration", none: "No record was found for this Udyam registration number." },
  BANK: { numberField: "account_number", statusField: "account_status", noun: "bank account", none: "No record was found for this bank account." },
};
const NAME_SHORT = { PVT: "PRIVATE", LTD: "LIMITED" };
/* Words that say the form of a business, not which one: two names do not agree by sharing only these. */
const NAME_FILLER = new Set(["PRIVATE", "LIMITED", "LLP", "AND", "THE", "OF", "CO", "COMPANY", "INC"]);

/* A holder's name as it is compared: capitals, M/S and punctuation gone, PVT = PRIVATE,
   LTD = LIMITED. A list of words. */
const nameWords = (v) =>
  text(v)
    .toUpperCase()
    .replace(/\bM\s*\/\s*S\b\.?/g, " ")
    .replace(/[^A-Z0-9]+/g, " ")
    .split(" ")
    .filter(Boolean)
    .map((w) => NAME_SHORT[w] || w);

/* Whether two names are the same holder's (human, 2026-11-23): equal, or one inside the other (whole
   words, in order), or at least half of the significant words (the longer name's) shared. */
export function namesAgree(a, b) {
  const x = nameWords(a);
  const y = nameWords(b);
  if (!x.length || !y.length) return false;
  const [xs, ys] = [` ${x.join(" ")} `, ` ${y.join(" ")} `];
  if (xs.includes(ys) || ys.includes(xs)) return true;
  const significant = (words) => new Set(words.filter((w) => !NAME_FILLER.has(w)));
  const [sx, sy] = [significant(x), significant(y)];
  const shared = [...sx].filter((w) => sy.has(w)).length;
  return shared > 0 && shared * 2 >= Math.max(sx.size, sy.size);
}

const panText = (v) => text(v).toUpperCase();
const ifscText = (v) => text(v).replace(/\s/g, "").toUpperCase();

export function recordResult(type, number, answer, context = {}) {
  const check = CHECKS[type];
  const { numberField, statusField, noun, none } = RECORD_CHECKS[type];
  const body = answer?.body;
  if (answer && answer.status >= 400 && answer.status < 500 && body && (body.error || body.message))
    throw new DomainError(`The ${check.label} could not be verified: ${text(body.error || body.message)}`);
  if (!answer || answer.status >= 400 || !body || typeof body.verified !== "boolean")
    throw new DomainError(`The ${check.label} could not be verified right now: the verification service did not answer. Try again shortly.`, 502);
  const no = (message) => ({ type, number, verified: false, message });
  const record =
    body.verified && body.found !== false && Array.isArray(body.records) ? body.records.find((r) => check.normalize(r?.[numberField]) === number) : undefined;
  if (!record) return no(none);
  if (text(record[statusField]).toUpperCase() !== "ACTIVE") return no(`This ${noun} is not active.`);
  const given = context && typeof context === "object" ? context : {};
  if (type === "UDYAM") {
    if (panText(given.pan) && panText(record.pan) && panText(given.pan) !== panText(record.pan))
      return no("The PAN on this Udyam registration does not match the customer's PAN.");
  } else {
    if (!ifscText(given.ifsc) || !text(given.accountHolderName)) return no("Enter the IFSC code and the account holder name, then verify the account.");
    if (ifscText(given.ifsc) !== ifscText(record.ifsc)) return no("The IFSC code does not match the bank's record.");
    if (!namesAgree(given.accountHolderName, record.account_holder_name)) return no("The account holder name does not match the bank's record.");
    if (panText(given.pan) && panText(record.holder_pan) && panText(given.pan) !== panText(record.holder_pan))
      return no("The PAN on this bank account does not match the customer's PAN.");
  }
  return { type, number, verified: true, message: type === "BANK" ? "Bank account verified." : "Udyam registration number verified." };
}
