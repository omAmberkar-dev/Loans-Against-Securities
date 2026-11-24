/*
 * Request customer account: the steps, option lists and field rules of the form, and the one
 * function that checks a request against them. The screen (src/pages/customers) and the
 * server (vendor-request.mjs) both import this file, so they cannot disagree about what a
 * valid request is. Plain data and functions only: no Node and no browser APIs, so it is
 * safe to bundle into the frontend.
 */
export const FORM_STEPS = [
  { id: 1, title: "Customer", longTitle: "Customer Information" },
  { id: 2, title: "Address", longTitle: "Address Details" },
  { id: 3, title: "Bank", longTitle: "Bank Details" },
  { id: 4, title: "Review", longTitle: "Review and Submit" },
];

/* The fields each step asks for (the review step has none of its own). */
export const STEP_FIELDS = [
  ["gstin", "vendorLegalName", "pan", "aadhaar", "vendorPhone", "vendorEmail", "vendorType", "legalEntityType", "dateOfBirth", "yearEstablished", "currency", "msmeStatus", "cin", "assignedRm", "udyamNumber", "dematId", "dpId", "boId", "depository"],
  ["registeredAddress1", "registeredCity", "registeredState", "registeredPostalCode", "registeredCountry"],
  ["accountHolderName", "bankName", "branchName", "accountNumber", "ifsc"],
];

/* The parts of the form a checker can send a request back for (the steps the maker filled in). */
export const CORRECTION_AREAS = ["Customer information", "Demat account details", "Address details", "Bank details", "Supporting documents"];
/* The shortest reason or remark a rejection or a return takes. */
export const MIN_REASON_LENGTH = 5;

export const VENDOR_TYPES = ["Individual", "Organization"];
export const MSME_STATUSES = ["Registered", "Not registered", "Not applicable"];
/* The MSME status decides which registration the customer gives, for every customer type (human,
   2026-11-16, as the portal does; this replaces the 2026-11-15 rule that an Organization always
   gives its CIN): "Registered" only its Udyam registration number (required), "Not registered" or
   "Not applicable" only its CIN (required, 21 letters or digits). A value left over from another
   status is neither checked, shown nor sent. Callers may still pass the customer type; it is ignored. */
export const cinApplies = (msmeStatus) => msmeStatus !== "Registered";
export const udyamApplies = (msmeStatus) => msmeStatus === "Registered";
/* An Organization gives PAN and GSTIN, and no Aadhaar (human, 2026-11-15); its CIN or Udyam number
   follows the MSME status, as for any customer (2026-11-16). */
export const isOrganization = (values) => String(values?.vendorType ?? "").trim() === "Organization";
export const CIN_PATTERN = /^[A-Z0-9]{21}$/;
export const RELATIONSHIP_MANAGERS = ["Priya Nair", "Arjun Verma", "Kavita Rao"];
export const CURRENCIES = ["INR", "USD", "EUR", "GBP", "SGD", "AED"];
export const INDIAN_STATES = ["Andaman and Nicobar Islands", "Andhra Pradesh", "Arunachal Pradesh", "Assam", "Bihar", "Chandigarh", "Chhattisgarh", "Dadra and Nagar Haveli and Daman and Diu", "Delhi", "Goa", "Gujarat", "Haryana", "Himachal Pradesh", "Jammu and Kashmir", "Jharkhand", "Karnataka", "Kerala", "Ladakh", "Lakshadweep", "Madhya Pradesh", "Maharashtra", "Manipur", "Meghalaya", "Mizoram", "Nagaland", "Odisha", "Puducherry", "Punjab", "Rajasthan", "Sikkim", "Tamil Nadu", "Telangana", "Tripura", "Uttar Pradesh", "Uttarakhand", "West Bengal"];

/* India first (the default), then every other country alphabetically. */
export const DEFAULT_COUNTRY = "India";
export const COUNTRIES = [DEFAULT_COUNTRY, ...["Afghanistan", "Albania", "Algeria", "Andorra", "Angola", "Antigua and Barbuda", "Argentina", "Armenia", "Australia", "Austria", "Azerbaijan", "Bahamas", "Bahrain", "Bangladesh", "Barbados", "Belarus", "Belgium", "Belize", "Benin", "Bhutan", "Bolivia", "Bosnia and Herzegovina", "Botswana", "Brazil", "Brunei", "Bulgaria", "Burkina Faso", "Burundi", "Cabo Verde", "Cambodia", "Cameroon", "Canada", "Central African Republic", "Chad", "Chile", "China", "Colombia", "Comoros", "Congo", "Costa Rica", "Croatia", "Cuba", "Cyprus", "Czech Republic", "Democratic Republic of the Congo", "Denmark", "Djibouti", "Dominica", "Dominican Republic", "Ecuador", "Egypt", "El Salvador", "Equatorial Guinea", "Eritrea", "Estonia", "Eswatini", "Ethiopia", "Fiji", "Finland", "France", "Gabon", "Gambia", "Georgia", "Germany", "Ghana", "Greece", "Grenada", "Guatemala", "Guinea", "Guinea-Bissau", "Guyana", "Haiti", "Honduras", "Hong Kong", "Hungary", "Iceland", "Indonesia", "Iran", "Iraq", "Ireland", "Israel", "Italy", "Ivory Coast", "Jamaica", "Japan", "Jordan", "Kazakhstan", "Kenya", "Kiribati", "Kuwait", "Kyrgyzstan", "Laos", "Latvia", "Lebanon", "Lesotho", "Liberia", "Libya", "Liechtenstein", "Lithuania", "Luxembourg", "Macau", "Madagascar", "Malawi", "Malaysia", "Maldives", "Mali", "Malta", "Marshall Islands", "Mauritania", "Mauritius", "Mexico", "Micronesia", "Moldova", "Monaco", "Mongolia", "Montenegro", "Morocco", "Mozambique", "Myanmar", "Namibia", "Nauru", "Nepal", "Netherlands", "New Zealand", "Nicaragua", "Niger", "Nigeria", "North Korea", "North Macedonia", "Norway", "Oman", "Pakistan", "Palau", "Palestine", "Panama", "Papua New Guinea", "Paraguay", "Peru", "Philippines", "Poland", "Portugal", "Qatar", "Romania", "Russia", "Rwanda", "Saint Kitts and Nevis", "Saint Lucia", "Saint Vincent and the Grenadines", "Samoa", "San Marino", "Sao Tome and Principe", "Saudi Arabia", "Senegal", "Serbia", "Seychelles", "Sierra Leone", "Singapore", "Slovakia", "Slovenia", "Solomon Islands", "Somalia", "South Africa", "South Korea", "South Sudan", "Spain", "Sri Lanka", "Sudan", "Suriname", "Sweden", "Switzerland", "Syria", "Taiwan", "Tajikistan", "Tanzania", "Thailand", "Timor-Leste", "Togo", "Tonga", "Trinidad and Tobago", "Tunisia", "Turkey", "Turkmenistan", "Tuvalu", "Uganda", "Ukraine", "United Arab Emirates", "United Kingdom", "United States", "Uruguay", "Uzbekistan", "Vanuatu", "Vatican City", "Venezuela", "Vietnam", "Yemen", "Zambia", "Zimbabwe"]];

export const DEFAULT_COUNTRY_CODE = "+91";
/* A national number is 4-14 digits worldwide (E.164 caps the whole number at 15 with the
   code). India is stricter: exactly 10 digits, and a mobile number starts with 6-9. */
const PHONE_RULES = {
  "+91": { max: 10, pattern: /^[6-9]\d{9}$/, message: "Enter a valid 10-digit mobile number" },
};
const DEFAULT_PHONE_RULE = { max: 14, pattern: /^\d{4,14}$/, message: "Enter a valid phone number (4-14 digits)" };
export const phoneRuleFor = (code) => PHONE_RULES[code] || DEFAULT_PHONE_RULE;
export const isValidPhone = (code, number) => phoneRuleFor(code).pattern.test(String(number ?? "").replace(/\s/g, ""));
/* The code and number run together: "+919998832823". */
export const joinPhone = (code, number) => (number ? `${code || DEFAULT_COUNTRY_CODE}${number}` : "");

export const AADHAAR_LENGTH = 12;
export const aadhaarDigits = (value = "") => String(value).replace(/\D/g, "").slice(0, AADHAAR_LENGTH);

export const EMAIL_PATTERN = /^(?!\.)(?!.*\.\.)([A-Za-z0-9_'+\-.]*)[A-Za-z0-9_+-]@([A-Za-z0-9][A-Za-z0-9-]*\.)+[A-Za-z]{2,}$/;
export const PAN_PATTERN = /^[A-Z]{5}[0-9]{4}[A-Z]$/;
export const GSTIN_PATTERN = /^[0-9]{2}[A-Z]{5}[0-9]{4}[A-Z][1-9A-Z]Z[0-9A-Z]$/;
/* A GSTIN's last character is a check digit over the other fourteen (the GSTN's mod-36
   scheme): each character's value (0–9, A–Z → 0–35) times 1 or 2 in turn, the product's two
   base-36 digits summed, and the check is what brings the sum to a multiple of 36. */
const GSTIN_CHARS = "0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZ";
export function gstinChecksumOk(gstin) {
  const g = String(gstin ?? "").trim().toUpperCase();
  if (!GSTIN_PATTERN.test(g)) return false;
  let sum = 0;
  for (let i = 0; i < 14; i++) {
    const product = GSTIN_CHARS.indexOf(g[i]) * (i % 2 ? 2 : 1);
    sum += Math.floor(product / 36) + (product % 36);
  }
  return GSTIN_CHARS[(36 - (sum % 36)) % 36] === g[14];
}
/* The PAN inside a GSTIN (its 3rd to 12th characters, human, 2026-11-02), or "" when the
   GSTIN is not a well-formed one with a correct check digit, so a typo never fills a PAN. */
export function panFromGstin(gstin) {
  const g = String(gstin ?? "").trim().toUpperCase();
  if (!gstinChecksumOk(g)) return "";
  const pan = g.slice(2, 12);
  return PAN_PATTERN.test(pan) ? pan : "";
}
export const PIN_PATTERN = /^[1-9]\d{5}$/;

/* Demat Account Details: all four optional (2026-11-17: none is required, not even the depository
   beside an ID; it was required with one until then). The three IDs are alphanumeric (human, 2026-10-16: they are CHAR fields), at
   the lengths SAP keeps: Demat ID 8–16, DP ID 8, BO ID 16 characters (NSDL's IN300214 and
   CDSL's 12081600 both fit). Checked trimmed, without spaces, in capitals (which is how they
   are sent to SAP). */
export const DEPOSITORIES = ["CDSL", "NSDL"];
export const DEMAT_FIELDS = ["dematId", "dpId", "boId"];
export const dematText = (value = "") => String(value ?? "").replace(/\s/g, "").toUpperCase();
const DEMAT_RULES = {
  dematId: [/^[A-Z0-9]{8,16}$/, "Enter a valid Demat ID: 8–16 letters or digits"],
  dpId: [/^[A-Z0-9]{8}$/, "Enter a valid DP ID: 8 letters or digits, e.g. IN300214 or 12081600"],
  boId: [/^[A-Z0-9]{16}$/, "Enter a valid BO ID: 16 letters or digits"],
};

/* Supporting documents: the types are SAP's (DMS category C67, server/services/customer-document-rules.mjs),
   every one optional; these are the rules for one file. */
export const DOCUMENT_ACCEPT = ".pdf,.jpg,.jpeg,.png";
export const DOCUMENT_MAX_BYTES = 5 * 1024 * 1024;
const DOCUMENT_EXTENSIONS = [".pdf", ".jpg", ".jpeg", ".png"];

/* Why a file (anything with a name and a size) cannot be attached, or "". */
export function documentProblem({ name, size }) {
  const lower = String(name ?? "").toLowerCase();
  if (!DOCUMENT_EXTENSIONS.some((e) => lower.endsWith(e))) return `${name}: only PDF, JPG or PNG files are accepted.`;
  if (size > DOCUMENT_MAX_BYTES) return `${name}: each file must be 5 MB or smaller.`;
  if (!size) return `${name}: the file is empty.`;
  return "";
}

export const emptyRequest = () => ({
  vendorLegalName: "", vendorPhoneCode: DEFAULT_COUNTRY_CODE, vendorPhone: "", vendorEmail: "",
  vendorType: "", legalEntityType: "", dateOfBirth: "", yearEstablished: "", currency: "INR", registrationNumber: "", msmeStatus: "Not registered",
  assignedRm: "", udyamNumber: "",
  registeredAddress1: "", registeredCity: "", registeredState: "", registeredPostalCode: "", registeredCountry: DEFAULT_COUNTRY,
  pan: "", gstin: "", aadhaar: "", cin: "",
  accountHolderName: "", bankName: "", branchName: "", accountNumber: "", ifsc: "",
  dematId: "", dpId: "", boId: "", depository: "",
  accurateDeclaration: false, termsDeclaration: false,
});

/* The youngest an Individual customer may be (human, 2026-11-02). */
export const MIN_AGE = 21;
/* A date as "YYYY-MM-DD", from that form or DD-MM-YYYY / DD/MM/YYYY (how an Aadhaar record
   may give it); "" for anything else or a day that does not exist. */
export function isoDate(value) {
  const v = String(value ?? "").trim();
  const m = v.match(/^(\d{4})-(\d{2})-(\d{2})/) || v.match(/^(\d{2})[-/](\d{2})[-/](\d{4})$/);
  if (!m) return "";
  const [y, mo, d] = m[1].length === 4 ? [m[1], m[2], m[3]] : [m[3], m[2], m[1]];
  const iso = `${y}-${mo}-${d}`;
  const t = new Date(`${iso}T00:00:00Z`);
  return !Number.isNaN(t.getTime()) && t.toISOString().slice(0, 10) === iso ? iso : "";
}
/* Whole years from a "YYYY-MM-DD" birth date to `on` (also "YYYY-MM-DD"). */
export function ageOn(birth, on) {
  const [by, bm, bd] = birth.split("-").map(Number),
    [y, m, d] = on.split("-").map(Number);
  return y - by - (m < bm || (m === bm && d < bd) ? 1 : 0);
}
const todayIso = () => {
  const n = new Date();
  return `${n.getFullYear()}-${String(n.getMonth() + 1).padStart(2, "0")}-${String(n.getDate()).padStart(2, "0")}`;
};
/* An Individual's date of birth: the problem with it, or "". */
export function dateOfBirthProblem(value, today = todayIso()) {
  const birth = isoDate(value);
  if (!birth) return "Enter a valid date of birth";
  if (birth > today) return "The date of birth cannot be in the future";
  if (ageOn(birth, today) < MIN_AGE) return `The customer must be at least ${MIN_AGE} years old`;
  return "";
}
/* The date of birth against the one the Aadhaar record gives: the mismatch, or "" (also when
   the record gives none, as there is then nothing to compare). */
export function aadhaarBirthMismatch(entered, recorded) {
  const onRecord = isoDate(recorded);
  if (!onRecord) return "";
  return isoDate(entered) === onRecord ? "" : "The date of birth does not match the Aadhaar record";
}

/*
 * Every problem with a request, as { field: message } (empty when it is valid). A missing
 * required field says so; a format rule only speaks once the field has something in it.
 */
export function validateVendorRequest(values) {
  const text = (name) => String(values[name] ?? "").trim();
  const errors = {};
  const need = (name, label) => {
    if (!text(name)) errors[name] = `${label} is required`;
    return !errors[name];
  };
  const format = (name, ok, message) => {
    if (text(name) && !ok) errors[name] = message;
  };

  need("vendorLegalName", "Customer legal name");
  need("vendorPhoneCode", "Country code");
  need("vendorPhone", "Phone number");
  if (need("vendorEmail", "Email address")) format("vendorEmail", EMAIL_PATTERN.test(text("vendorEmail")), "Enter a valid email address");
  need("vendorType", "Customer type");
  // An Individual gives an Aadhaar number and may give a date of birth (optional since 2026-11-17),
  // which, given, must be valid and 21 or over; an Organization its year of establishment (human, 2026-11-02).
  if (text("vendorType") === "Individual") {
    if (text("dateOfBirth")) {
      const problem = dateOfBirthProblem(text("dateOfBirth"));
      if (problem) errors.dateOfBirth = problem;
    }
    need("aadhaar", "Aadhaar number");
  } else {
    if (text("vendorType") === "Organization") {
      need("yearEstablished", "Year of establishment");
      // The legal entity type decides who the key individuals are and which documents are asked for (human, 2026-11-24).
      if (need("legalEntityType", "Legal entity type")) format("legalEntityType", !!legalEntityTypeOf(text("legalEntityType")), "Select a legal entity type from the list");
      // The company's GSTIN is mandatory; its Aadhaar is not asked for (human, 2026-11-15).
      need("gstin", "GSTIN");
    }
    format(
      "yearEstablished",
      /^\d{4}$/.test(text("yearEstablished")) && +text("yearEstablished") >= 1800 && +text("yearEstablished") <= new Date().getFullYear(),
      "Enter a valid year",
    );
  }
  need("currency", "Currency");
  // No company registration number (removed from the form 2026-11-17; an old request's stays in SAP as it was).
  need("msmeStatus", "MSME status");
  need("registeredAddress1", "Address");
  need("registeredCity", "City");
  need("registeredState", "State");
  need("registeredPostalCode", "Postal code");
  if (need("registeredCountry", "Country")) format("registeredCountry", COUNTRIES.includes(text("registeredCountry")), "Select a country from the list");
  need("pan", "Tax identification number");
  // The Bank details are optional when a customer is onboarded (human, 2026-11-20): a drawdown asks for them
  // (customer-readiness-rules.mjs). One that is filled in must still be well formed.
  format("accountNumber", /^\d{6,17}$/.test(text("accountNumber")), "Enter a valid 6–17 digit account number");

  if (udyamApplies(text("msmeStatus")) && !text("udyamNumber")) errors.udyamNumber = "Udyam registration number is required";
  if (cinApplies(text("msmeStatus")) && need("cin", "CIN")) format("cin", CIN_PATTERN.test(text("cin").toUpperCase()), "Enter a valid 21-character CIN");
  format("pan", PAN_PATTERN.test(text("pan")), "Enter a valid PAN, e.g. ABCDE1234F");
  format("registeredPostalCode", /^\d{6}$/.test(text("registeredPostalCode")), "Enter a valid 6-digit PIN code");
  format("gstin", GSTIN_PATTERN.test(text("gstin")), "Enter a valid 15-character GSTIN");
  format("aadhaar", /^[2-9]\d{11}$/.test(text("aadhaar").replace(/\s/g, "")), "Enter a valid 12-digit Aadhaar number");
  const phone = phoneRuleFor(text("vendorPhoneCode"));
  format("vendorPhone", phone.pattern.test(text("vendorPhone").replace(/\s/g, "")), phone.message);
  format("ifsc", /^[A-Z]{4}0[A-Z0-9]{6}$/.test(text("ifsc")), "Enter a valid IFSC, e.g. HDFC0001234");

  // Every Demat field is optional; one that is filled in must still be well formed.
  format("depository", DEPOSITORIES.includes(text("depository")), "Select CDSL or NSDL");
  for (const [name, [pattern, message]] of Object.entries(DEMAT_RULES)) format(name, pattern.test(dematText(values[name])), message);
  return errors;
}

/*
 * The legal entity type of an Organization (docs/KEY-INDIVIDUALS-PLAN.md, D1 and Stage 2; the key-individuals
 * guide's A1): it decides the role of the people behind it (key-individuals-rules.mjs roleOf) and the documents
 * asked for. An Individual has none, the person being the entity. Only the pure rules are here so far: the field is
 * not yet in the form, in validateVendorRequest or in storage (Stage 3), so nothing in a request changes.
 */
export const LEGAL_ENTITY_TYPES = ["Sole proprietorship", "Partnership", "LLP", "Private limited company", "Public limited company", "HUF", "Trust", "Other"];
/* A value as the rules take it: one of LEGAL_ENTITY_TYPES (exact, ignoring case), else "". */
export const legalEntityTypeOf = (value) => LEGAL_ENTITY_TYPES.find((t) => t.toLowerCase() === String(value ?? "").trim().toLowerCase()) || "";
/* The type the PAN or GSTIN verification names in its own words (entity_type / constitution), best effort: "" when
   it names none we know, never a guess. */
export function legalEntityFromProvider(value) {
  const t = String(value ?? "").trim().toLowerCase().replace(/[._]/g, " ").replace(/\s+/g, " ");
  if (!t) return "";
  if (/individual|person/.test(t)) return "";
  if (/propriet/.test(t)) return "Sole proprietorship";
  if (/limited liability partnership|\bllp\b/.test(t)) return "LLP";
  if (/partnership|firm/.test(t)) return "Partnership";
  if (/public/.test(t) && /(limited|ltd|company)/.test(t)) return "Public limited company";
  if (/(private|pvt)/.test(t) && /(limited|ltd|company)/.test(t)) return "Private limited company";
  if (/hindu undivided|\bhuf\b/.test(t)) return "HUF";
  if (/trust/.test(t)) return "Trust";
  return "";
}
