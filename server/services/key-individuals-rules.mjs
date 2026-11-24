/*
 * Key individuals of a non-individual customer: the partners, directors, co-parceners or trustees behind a
 * firm, company, HUF or trust (docs/KEY-INDIVIDUALS-PLAN.md, Stage 1; the feature guide's Part A2-A5, B2, B3).
 * The screen (src/pages/customers) and the server both import this file, so they cannot disagree about what a
 * valid person is. Plain data and functions only: no Node and no browser APIs, safe to bundle into the frontend.
 *
 *   roleOf(entityType)             the role wording of an entity type, or null (no key individuals)
 *   checkKeyIndividuals(...)       the save check (B3): only what was entered, the first violation wins
 *   keyIndividualIssues(...)       the step's issue list (A3): what stops a person being complete
 *   completionRequirements(...)    the gate before the request is sent (B3 completion gate)
 *   splitName(name)                the signatory's first, middle and last name from a full name (A5)
 *
 * Nothing here stores anything or calls a service: where the people are kept and how a PAN is verified are
 * Stages 3 and 4 of the plan.
 */

/* The role wording per legal entity type (A1). Matched case-insensitively on the trimmed type; the aliases are the
   common spellings older records and the portal use. */
const ROLES = [
  { singular: "Partner", plural: "Partners", types: ["partnership", "llp", "limited liability partnership"] },
  { singular: "Director", plural: "Directors", types: ["private limited company", "public limited company", "private limited", "public limited", "pvt ltd", "pvt. ltd."] },
  { singular: "Co-Parcener", plural: "Co-Parceners", types: ["huf"] },
  { singular: "Trustee", plural: "Trustees", types: ["trust"] },
];
export const roleOf = (entityType) => {
  const t = String(entityType ?? "").trim().toLowerCase();
  const r = t && ROLES.find((x) => x.types.includes(t));
  return r ? { singular: r.singular, plural: r.plural } : null;
};
export const hasKeyIndividuals = (entityType) => roleOf(entityType) !== null;

export const MAX_KEY_INDIVIDUALS = 20;
export const MIN_NAME_LENGTH = 3;
export const PAN_PATTERN = /^[A-Z]{5}\d{4}[A-Z]$/;
const PIN_PATTERN = /^\d{6}$/;
const MOBILE_PATTERN = /^[6-9]\d{9}$/;

/* A partner that arrived from another portal, where this data is not collected, is exempt from the requirement
   until that portal collects it. The one switch (guide A3, B3): set it false to lift the exemption. */
export const EXEMPT_PORTAL_ARRIVALS = true;

const text = (v) => String(v ?? "").trim();
export const normalizePan = (v) => text(v).toUpperCase();
/* Ten digits of a mobile, whatever came with them: "+91 98765-43210", "919876543210", "09876543210". */
export const mobileDigits = (v) => {
  const d = text(v).replace(/[\s-]/g, "").replace(/\D/g, "");
  if (d.length === 12 && d.startsWith("91")) return d.slice(2);
  if (d.length === 11 && d.startsWith("0")) return d.slice(1);
  return d;
};
/* "+91" and ten digits, or "" when there is no valid mobile (the caller decides if that is a problem). */
export const normalizeMobile = (v) => {
  const d = mobileDigits(v);
  return MOBILE_PATTERN.test(d) ? `+91${d}` : "";
};
/* Aadhaar: twelve digits as typed (spaces and dashes tolerated), or the mask the server returns. */
export const aadhaarDigits = (v) => text(v).replace(/[\s-]/g, "");
const MASKED_AADHAAR = /^X{4} X{4} \d{4}$/;
export const isMaskedAadhaar = (v) => MASKED_AADHAAR.test(text(v));
export const aadhaarProblem = (v) => {
  const raw = text(v);
  if (!raw || isMaskedAadhaar(raw)) return "";
  return /^\d{12}$/.test(aadhaarDigits(raw)) ? "" : "Aadhaar must be 12 digits";
};
/* The only form of an Aadhaar number ever stored or shown back: "XXXX XXXX 1234". Already masked stays as it is. */
export const maskAadhaar = (v) => {
  const raw = text(v);
  if (!raw) return "";
  if (isMaskedAadhaar(raw)) return raw;
  const d = aadhaarDigits(raw);
  return /^\d{12}$/.test(d) ? `XXXX XXXX ${d.slice(8)}` : "";
};

export const EMPTY_ADDRESS = { addressLine1: "", addressLine2: "", addressLine3: "", district: "", city: "", state: "", pinCode: "" };
export const emptyKeyIndividual = () => ({ pan: "", aadhaar: "", name: "", mobile: "", address: { ...EMPTY_ADDRESS } });
const addressOf = (a) => ({ ...EMPTY_ADDRESS, ...Object.fromEntries(Object.keys(EMPTY_ADDRESS).map((k) => [k, text(a?.[k])])) });

/* "<Role> n" with n from 1. */
export const roleHeading = (role, n) => `${role.singular} ${n}`;

/* The PAN counts as verified only when the row was verified for the very PAN still in the field (A4.4, A4.5). */
export const isVerifiedForPan = (row) => !!row?.panVerified && !!row?.verifiedPan && normalizePan(row.verifiedPan) === normalizePan(row.pan);

/* The row as it is kept: PAN in capitals, the mobile as "+91" and ten digits (as typed when it is not valid yet, so a
   draft keeps what was entered), the Aadhaar masked only, the address trimmed. */
export function normalizeKeyIndividual(row) {
  const mobile = text(row?.mobile);
  return {
    pan: normalizePan(row?.pan),
    aadhaar: maskAadhaar(row?.aadhaar),
    name: text(row?.name),
    mobile: normalizeMobile(mobile) || mobile,
    address: addressOf(row?.address),
  };
}

/*
 * The save check (B3): drafts save, so only what has been entered is checked; the first violation wins and the
 * messages read "<Role> <n>: ...". Returns { problem, rows }: `problem` is "" when the list can be saved, `rows`
 * the normalised list. An entity type without key individuals always gives an empty list.
 */
export function checkKeyIndividuals(entityType, list) {
  const role = roleOf(entityType);
  if (!role) return { problem: "", rows: [] };
  if (!Array.isArray(list)) return { problem: "Key individuals must be a list", rows: [] };
  if (list.length > MAX_KEY_INDIVIDUALS) return { problem: `At most ${MAX_KEY_INDIVIDUALS} ${role.plural.toLowerCase()} can be added`, rows: [] };
  const seen = new Map();
  const rows = [];
  for (let i = 0; i < list.length; i++) {
    const n = i + 1;
    const head = roleHeading(role, n);
    const raw = list[i];
    if (!raw || typeof raw !== "object" || Array.isArray(raw)) return { problem: `${head} is not valid`, rows: [] };
    const row = normalizeKeyIndividual(raw);
    if (row.pan) {
      if (!PAN_PATTERN.test(row.pan)) return { problem: `${head}: PAN must contain 5 letters, 4 digits and 1 letter`, rows: [] };
      if (seen.has(row.pan)) return { problem: `${head}: this PAN is already entered for ${roleHeading(role, seen.get(row.pan))}`, rows: [] };
      seen.set(row.pan, n);
    }
    if (row.name && row.name.length < MIN_NAME_LENGTH) return { problem: `${head}: name must have at least ${MIN_NAME_LENGTH} characters`, rows: [] };
    const bad = aadhaarProblem(raw?.aadhaar);
    if (bad) return { problem: `${head}: ${bad}`, rows: [] };
    if (row.mobile && !MOBILE_PATTERN.test(mobileDigits(row.mobile))) return { problem: `${head}: a valid 10-digit mobile number is required`, rows: [] };
    if (row.address.pinCode && !PIN_PATTERN.test(row.address.pinCode)) return { problem: `${head}: pin code must be 6 digits`, rows: [] };
    rows.push(row);
  }
  return { problem: "", rows };
}

/*
 * What stops each person being complete, as sentences (A3), so the review card, the next-step guard and the submit
 * guard all read one source. `rows` are the screen's rows; a row carries `panVerified` and `verifiedPan` (see
 * isVerifiedForPan). No person yet: ["<Role> 1"]. A problem reads "<Role> n: <what>".
 */
export function keyIndividualIssues(entityType, rows) {
  const role = roleOf(entityType);
  if (!role) return [];
  if (!rows?.length) return [roleHeading(role, 1)];
  const firstAt = new Map();
  rows.forEach((r, i) => {
    const pan = normalizePan(r?.pan);
    if (pan && !firstAt.has(pan)) firstAt.set(pan, i);
  });
  const issues = [];
  rows.forEach((r, i) => {
    const head = roleHeading(role, i + 1);
    const add = (what) => issues.push(`${head}: ${what}`);
    const pan = normalizePan(r?.pan);
    if (!pan) add("PAN");
    else if (!PAN_PATTERN.test(pan)) add("PAN Format");
    else {
      if (!isVerifiedForPan(r)) add("PAN Verification");
      if (firstAt.get(pan) !== i) add("PAN Repeated");
    }
    if (aadhaarProblem(r?.aadhaar)) add("Aadhaar Number");
    if (text(r?.name).length < MIN_NAME_LENGTH) add("Name");
    if (!MOBILE_PATTERN.test(mobileDigits(r?.mobile))) add("Mobile Number");
    const a = r?.address || {};
    if (!text(a.addressLine1) || !text(a.city) || !text(a.state)) add("Address");
    if (!PIN_PATTERN.test(text(a.pinCode))) add("PIN Code");
  });
  return issues;
}

/*
 * The gate before the request is sent (B3 completion gate): what the onboarding "what is missing" list says. No
 * requirement for an entity type without key individuals, nor for a partner that arrived from another portal while
 * EXEMPT_PORTAL_ARRIVALS holds. Aadhaar, address lines 2 and 3 and district are optional.
 */
export function completionRequirements(entityType, rows, { arrivedFromPortal = false } = {}) {
  const role = roleOf(entityType);
  if (!role || (arrivedFromPortal && EXEMPT_PORTAL_ARRIVALS)) return [];
  if (!rows?.length) return [`At least one ${role.singular} is required`];
  const out = [];
  rows.forEach((r, i) => {
    const head = roleHeading(role, i + 1);
    const a = r?.address || {};
    const empty = [
      ["PAN", !text(r?.pan)],
      ["Name", !text(r?.name)],
      ["Mobile Number", !text(r?.mobile)],
      ["Address Line 1", !text(a.addressLine1)],
      ["City", !text(a.city)],
      ["State", !text(a.state)],
      ["Pin Code", !text(a.pinCode)],
    ];
    for (const [what, missing] of empty) if (missing) out.push(`${head}: ${what}`);
    if (text(r?.pan) && !r?.panVerified) out.push(`${head}: PAN is not verified`);
  });
  return out;
}

/* A full name as the signatory's three names (A5): the first word is the first name, the last word the last name,
   anything between the middle name; a two-word name has no middle name. The name is kept exactly as typed. */
export function splitName(name) {
  const words = text(name).split(/\s+/).filter(Boolean);
  if (!words.length) return { firstName: "", middleName: "", lastName: "" };
  if (words.length === 1) return { firstName: words[0], middleName: "", lastName: "" };
  return { firstName: words[0], middleName: words.slice(1, -1).join(" "), lastName: words.at(-1) };
}
