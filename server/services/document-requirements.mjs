/*
 * The documents asked of a customer, by what the customer legally is (docs/KEY-INDIVIDUALS-GUIDE.md, the appendix; the
 * human's decision 2026-11-24, D3: SAP's existing document types are used as they are, and every other type is filed
 * under D06 "Other supporting documents" with its proper name). Configuration, not logic: change the lists below and
 * the checklist (document-checklist.mjs) follows, with no change to anything else. Plain data: safe in the frontend.
 *
 * A document TYPE has one stable id (`^[a-z][a-z0-9_]{0,63}$`) shared with the customer portal exactly. `sap` is the
 * SAP DMS type of category C67 it is filed under: D01 PAN card, D02 Aadhaar card, D03 GST registration certificate,
 * D04 Bank account proof, D05 CIN / certificate of incorporation, D06 Other supporting documents (every other id).
 * The six ids the portal already had (pan, aadhaar, gstin, bank, cin, other) are unchanged.
 */
export const TYPE_ID_PATTERN = /^[a-z][a-z0-9_]{0,63}$/;
/* The holder of a document: "" (the customer itself, banking and tax), "signatory", or "ki:<PAN>" (one key individual). */
export const HOLDER_PATTERN = /^(signatory|ki:[A-Z]{5}[0-9]{4}[A-Z])?$/;
export const HOLDER_MAX = 20;

export const DOCUMENT_TYPES = [
  { id: "pan", label: "PAN card", sap: "D01" },
  { id: "aadhaar", label: "Aadhaar card", sap: "D02" },
  { id: "passport", label: "Passport", sap: "D06" },
  { id: "driving_licence", label: "Driving licence", sap: "D06" },
  { id: "voter_id", label: "Voter ID", sap: "D06" },
  { id: "signature_verification", label: "Banker signature verification", sap: "D06" },
  { id: "udyam_certificate", label: "Udyam MSME certificate", sap: "D06" },
  { id: "gstin", label: "GST registration certificate", sap: "D03" },
  { id: "shop_establishment_licence", label: "Shop and establishment licence", sap: "D06" },
  { id: "partnership_deed", label: "Partnership deed", sap: "D06" },
  { id: "registration_certificate", label: "Registration certificate", sap: "D06" },
  { id: "authority_letter", label: "Authority letter from partners", sap: "D06" },
  { id: "llp_resolution", label: "LLP resolution", sap: "D06" },
  { id: "memorandum_articles", label: "Memorandum and Articles of Association", sap: "D06" },
  { id: "cin", label: "CIN / certificate of incorporation", sap: "D05" },
  { id: "board_resolution", label: "Board resolution", sap: "D06" },
  { id: "huf_declaration", label: "HUF letter signed by all co-parceners", sap: "D06" },
  { id: "huf_ca_letter", label: "CA-certified letter confirming all co-parceners", sap: "D06" },
  { id: "huf_authorisation_letter", label: "HUF authorisation letter signed by all co-parceners", sap: "D06" },
  { id: "huf_bank_statement", label: "Bank statement of the HUF (address proof)", sap: "D06" },
  { id: "trust_deed", label: "Trust deed", sap: "D06" },
  { id: "trust_resolution", label: "Trust resolution", sap: "D06" },
  { id: "bank", label: "Bank account proof", sap: "D04" },
  // Not in this solution yet (human, 2026-12-07):
  // { id: "field_investigation_report", label: "Field investigation report", sap: "D06" },
  { id: "other", label: "Other supporting document", sap: "D06" },
];
const BY_ID = new Map(DOCUMENT_TYPES.map((t) => [t.id, t]));
export const typeById = (id) => BY_ID.get(String(id ?? "").trim()) || null;
export const isKnownType = (id) => BY_ID.has(String(id ?? "").trim());
export const labelOfType = (id) => BY_ID.get(id)?.label || String(id || "Document");
/* A type's SAP DMS type code (D01 to D06); D06 for an id SAP has no code of its own for. */
export const sapCodeOf = (id) => BY_ID.get(id)?.sap || "D06";
/* The id a legacy SAP-typed document stands for (a row with no DocTypeId): D01 pan, D02 aadhaar, D03 gstin, D04 bank, D05 cin, D06 other. */
const SAP_TO_ID = { D01: "pan", D02: "aadhaar", D03: "gstin", D04: "bank", D05: "cin", D06: "other" };
export const typeIdOfSap = (code) => SAP_TO_ID[String(code ?? "").trim()] || "other";

/* How many files one (type, holder) takes: "other" up to 30 (a person's kit alone can need several), every other type one. */
export const OTHER_MAX_FILES = 30;
export const maxFilesOf = (id) => (id === "other" ? OTHER_MAX_FILES : 1);
/* Types that are never the customer's to upload: the bank's own. */
export const BANK_ONLY_TYPES = ["field_investigation_report"];

/* The identity kit of every individual (a key individual, the signatory, an Individual customer): the PAN card is required
   outright, and each attribute is covered by ANY ONE of its options (one passport covers all three; a voter ID never
   covers the signature). */
export const IDENTITY_KIT = {
  mandatory: ["pan"],
  attributes: [
    { id: "id_proof", label: "ID proof", options: ["aadhaar", "passport", "driving_licence", "voter_id"] },
    { id: "address_proof", label: "Address proof", options: ["aadhaar", "passport", "driving_licence", "voter_id"] },
    { id: "signature", label: "Signature", options: ["pan", "passport", "signature_verification"] },
  ],
};

/* The entity's own documents by legal entity type: { title, mode: "all" | "anyOf", items, need?, conditional? }.
   `conditional: "registered"` = only for a registered firm or trust (the customer's registration number is given). */
const PARTNERSHIP_ITEMS = [{ id: "pan" }, { id: "partnership_deed" }, { id: "registration_certificate", conditional: "registered" }, { id: "authority_letter" }];
export const ENTITY_DOCUMENTS = {
  "Sole proprietorship": { title: "Business Registration", mode: "anyOf", need: 2, items: [{ id: "udyam_certificate" }, { id: "gstin" }, { id: "shop_establishment_licence" }] },
  Partnership: { title: "Partnership Documents", mode: "all", items: PARTNERSHIP_ITEMS },
  LLP: { title: "LLP Documents", mode: "all", items: [...PARTNERSHIP_ITEMS, { id: "llp_resolution" }] },
  "Private limited company": { title: "Company Documents", mode: "all", items: [{ id: "pan" }, { id: "memorandum_articles" }, { id: "cin" }, { id: "board_resolution" }] },
  "Public limited company": { title: "Company Documents", mode: "all", items: [{ id: "pan" }, { id: "memorandum_articles" }, { id: "cin" }, { id: "board_resolution" }] },
  HUF: { title: "HUF Documents", mode: "all", items: [{ id: "pan" }, { id: "huf_declaration" }, { id: "huf_ca_letter" }, { id: "huf_authorisation_letter" }, { id: "huf_bank_statement" }] },
  Trust: { title: "Trust Documents", mode: "all", items: [{ id: "pan" }, { id: "trust_deed" }, { id: "registration_certificate", conditional: "registered" }, { id: "trust_resolution" }] },
};
/* Every other entity type (Other): no list of its own (the separate authorised signatory's kit is not in this solution yet). */
export const UNMAPPED_NOTE = "This legal entity type has no list of its own: no documents are required for it yet.";

/* Banking and tax, and the bank's own report. */
export const BANKING_ITEMS = [{ id: "bank" }, { id: "gstin", conditional: "gstRegistered" }];
export const FIELD_INVESTIGATION_ITEMS = [{ id: "field_investigation_report" }];
