# Prompt for the Customer Onboarding (portal) repo: key individuals and document grouping

Paste this into Claude Code in `C:\Users\FSL020 OM\OneDrive\Desktop\TL\Customer Onboarding`, **followed by the whole
"Key Individuals and Document Grouping: Feature Guide"** (the guide is the specification; this prompt only adds how it
fits this product and what LAS expects). The LAS side is tracked in `Loans-Against-Securities/docs/KEY-INDIVIDUALS-PLAN.md`.

---

You are working in the Customer Onboarding repo only (`backend/` Flask under `backend/portal/`, `frontend/` React).
Do not touch the Loans-Against-Securities repo (LAS); it is built by someone else against the contract below.

## What to build

Implement the attached feature guide in full, in this repo, in stages, and keep a tracker file
(`docs/KEY-INDIVIDUALS-TRACKER.md`) with one checkbox per numbered item of the guide (A1-A8, B1-B9, the appendix,
C1-C6) so nothing is missed; tick them as they land.

1. Database first (guide B1, C1): the key-individuals child table and the `holder` column on documents, as additive
   migrations in the existing migrations folder, safe on a live database, "only if the column is absent". Ship these
   before any code that sends the new fields.
2. Backend (B2-B6): role per entity type, save validation with the guide's exact messages, PAN verification with a
   signed attestation (reuse the verification service this repo already calls for the signatory PAN), the completion
   gate feeding the existing "what is missing" list, the checklist groups, upload with `holder`.
3. Cross-portal fields with LAS (B8), additive and optional.
4. Frontend (A1-A7): the step, Verify per person, copy to the authorised signatory, the review card, the grouped
   documents list and the upload dropdown.
5. Tests (A8, B9) for each rule in the guide.

Use this repo's own conventions (its validation helpers, audit log, i18n or wording style, address component) and say
which existing file each part of the guide maps to before you change it. Do not invent a legal entity type list: read
how this repo records the entity type today and map the guide's types and aliases onto it.

## The contract with LAS (do not change the names)

LAS lends against securities and onboards the same customers as SAP business partners. It reads the portal's
profile and documents (see `docs/LAS-DOCUMENT-PUSH.md` and `docs/LAS-AGREEMENT-INTEGRATION.md` in this repo). The three
additions are all optional on the wire, so LAS must accept them before this repo emits them (guide B8, C3):

- `key_individuals`: `[{ pan, name, aadhaar_masked?, mobile: { dialCode, number }, address, pan_verified,
  pan_verified_at, role }]`. `aadhaar_masked` only when the sender has it (a sender without it erases nothing in LAS).
  The address carries the seven fields of the guide's A2 in this repo's existing address spelling; tell LAS the
  spelling in your report.
- `document_groups`: `[{ id, kind, title, holder, types[] }]` on every profile, from the checklist. Kinds: `base`,
  `keyIndividuals`, `signatory`, `banking`, `fieldInvestigation`.
- `holder`: an optional string on the document uploaded and removed events: `""`, `"signatory"` or `"ki:<PAN>"`
  (pattern `^(signatory|ki:[A-Z]{5}[0-9]{4}[A-Z])?$`; anything else is a 422). Absent means `""`.
- Document **type ids** are shared exactly with LAS: lower-case letters, digits and underscores, starting with a letter,
  at most 64 characters. Export the full list of ids this repo uses (id, English label, which entity types and groups
  use it) in your report; LAS maps them onto its SAP document types.
- Inbound from LAS (partners onboarded in LAS): LAS will send `key_individuals` with the same shape and
  `pan_verified` set by LAS's own verification. Apply the guide's rule: verified status is trusted only from an
  authenticated event of the other system, matched by row position **and** the same PAN.

Partners that originate in LAS and have no key individuals yet are exempt from the "at least one" requirement until LAS
sends them (the guide's single exemption switch, B3); keep it one constant.

## Report back

When each stage is done, list: the files changed, the migration names, the document type id list, the address field
spelling, the exemption switch's location, anything in the guide you could not map and why, and what you tested.
