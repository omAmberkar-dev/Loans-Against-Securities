# Key individuals and document grouping: plan and tracker

Source: the "Key Individuals and Document Grouping: Feature Guide" the human gave on 2026-11-24 (Part A frontend,
Part B backend, the required-documents appendix, Part C rollout). Decision (2026-11-24): build it in LAS **and** write
the prompt for the Customer Onboarding (portal) repo (`docs/CO-PROMPT-KEY-INDIVIDUALS.md`), in stages, with this file
as the tracker so nothing in the guide is missed. Update the boxes as each item lands; never edit the portal repo.

`[x]` done in this repo · `[ ]` not done · `[~]` needs a decision or another team first (see Open decisions).

## What the guide assumes, and what LAS has (found 2026-11-24)

| The guide assumes | LAS today | Consequence |
|---|---|---|
| A legal entity type (Partnership, LLP, Private/Public limited, HUF, Trust, Proprietorship, Individual) | Only `vendorType` Individual / Organization (`vendor-request-rules.mjs`). The PAN check returns `entity_type` / `constitution`, used only to pick Individual or Organization (`useIdentityChecks.js:158`). | Stage 2 adds the legal entity type; every role and document rule hangs on it. |
| A relational store LAS owns (child table, `holder` column) | A customer request lives in SAP (T009 request, DMS C67 documents, SAP business partner); LAS's own stores are JSON files in `data/` and MySQL (TPI). **SAP is read-only for Claude: new SAP tables/fields are written as ABAP specs for the human's team** (`docs/abap/`). | Decision D2: where the people and the document holder are kept. |
| A signed attestation from the verification call | `identity-verification.mjs` answers `{ verified, data }`; no attestation. | Decision D4: LAS signs its own proof (HMAC over check, value, status, time), or the server re-verifies on save. |
| An "authorised signatory" section in the customer form | None in the form. The portal signatory is derived from the portal contact (`portal-signatory.mjs`). | Stage 4 adds the signatory block the copy button fills; or the copy targets what LAS already keeps. |
| Required documents per entity type, any-of / coverage rules | Document types are SAP's (DMS category C67: D01 PAN card, D02 Aadhaar, ..., D06 other); only the identity card is mandatory (`customer-document-rules.mjs`). | Stage 5 needs more C67 types in SAP (ABAP/DMS config), or LAS-side type ids. |

## Open decisions (answer before the stage that needs them)

- [x] **D1 legal entity type** (Stage 2), decided yes 2026-11-24: a new required field on the customer request for an Organization, with the
  guide's list; filled from the PAN verification when its `entity_type` / `constitution` is one of them, else chosen.
- [x] **D2 storage** (Stage 3), decided 2026-11-24: **SAP only**, no LAS-side store. LAS reads and writes SAP's OData services; the ABAP team builds the tables (spec `docs/abap/ZFS_LAS_WEB-key-individuals-and-holder.md`); LAS builds its client against the live `$metadata`.
  applies; or (b) LAS's own MySQL / JSON store with the request id as the key. The document `holder` has the same choice
  (a new field on the T017 link table, or a LAS-side map).
- [x] **D3 document types** (Stage 5), decided 2026-11-24: use SAP's existing C67 types, and **every other document type
  goes under D06 "Other supporting documents" with its proper name** (no SAP change). SAP's C67 today (read 2026-11-24):
  D01 PAN card, D02 Aadhaar card, D03 GST registration certificate, D04 Bank account proof, D05 CIN / certificate of
  incorporation, D06 Other supporting documents. Consequences: (1) the guide's type ids map to D01-D05 where one exists
  (pan_card D01, aadhaar_card D02, gst_certificate D03, bank_proof D04, certificate_of_incorporation D05) and to D06 plus
  the type's name for the rest (passport, driving licence, voter ID, partnership deed, LLP resolution, MoA/AoA, board
  resolution, authority letter, trust deed, HUF letters, Udyam, shop licence, registration certificate, field
  investigation report...); (2) the type id and the holder are kept in LAS's own store keyed by the DMS document number,
  and the name is also put in the file's description so SAP shows it; (3) `MULTI_FILE_TYPES` D06 allows 3 files today:
  raise it (a person's kit alone can need more) when Stage 5 lands.
- [x] **D4 attestation** (Stage 3/4), decided A on 2026-11-24: LAS signs its own proof (HMAC over check, value, status, time, with a secret in `.env`) when Verify answers "verified"; the browser sends it back with the row and the server checks it; no re-verification on save.
- [~] **D5 exemption** (Stage 3): which customers count as "arrived from the portal" (`externalId` `PORTAL-<id>`) and stay
  exempt until the portal collects key individuals (`EXEMPT_PORTAL_ARRIVALS` in the rules file is the one switch).
- [~] **D6 backfill** (Stage 8): whether already-onboarded organisations are asked to add their people.

## Stages

### Stage 1: the rules, shared by screen and server (done 2026-11-24)
`server/services/key-individuals-rules.mjs`, pure, bundled into the frontend like `vendor-request-rules.mjs`.
- [x] A1 role per entity type, case-insensitive, with the alias spellings (`roleOf`, `hasKeyIndividuals`)
- [x] A2 PAN format, Aadhaar 12 digits or mask, name ≥ 3, mobile ten digits starting 6-9, PIN 6 digits, at most 20, no repeated PAN
- [x] A3 the issue list (`keyIndividualIssues`): `<Role> 1`, `<Role> n: PAN / PAN Format / PAN Verification / Aadhaar Number / Name / Mobile Number / Address / PIN Code / PAN Repeated`
- [x] A4 "verified only for the same PAN" (`isVerifiedForPan`)
- [x] A5 name split for the signatory copy (`splitName`)
- [x] B2 role per entity type (same function)
- [x] B3 save validation with the exact messages (`checkKeyIndividuals`), mobile normalised to `+91` plus ten digits, Aadhaar masked only (`maskAadhaar`)
- [x] B3 completion gate sentences (`completionRequirements`) and the portal-arrival exemption switch
- [ ] B9 / A8 unit tests for the above (the human said: no tests unless asked; add when asked)

### Stage 2: legal entity type on the customer request (D1)
- [x] The option list (`LEGAL_ENTITY_TYPES`), `legalEntityTypeOf` and the provider mapping `legalEntityFromProvider` in `vendor-request-rules.mjs` (pure; checked on sample words). Not yet in `emptyRequest`, `STEP_FIELDS` or `validateVendorRequest`, so no request changes yet
- [x] The field in `emptyRequest`, `STEP_FIELDS` and `validateVendorRequest` (required for an Organization, must be one of `LEGAL_ENTITY_TYPES`), the Select on the Customer step (shown for an Organization), the Review step and the checker's request popup (2026-11-24)
- [x] Filled from the verification's `entity_type` with `legalEntityFromProvider` when none is chosen yet, editable (`useIdentityChecks.js`)
- [ ] Individuals and proprietorships have no key-individuals step; "the person is the entity" (A1)
- [x] Carried to SAP: `toRow` writes `LegalEntityType` (blank for an Individual, length 30 in `LIMITS`), `rowToRequest` reads it back as `legalEntityType`, a create and an Edit & Reapply both go through `toRow` (`customer-requests.mjs`); LAS's own-database mode keeps it in the request's values
- [ ] What the screens and the review show for it

### Stage 3: persistence and API (D2, D4, D5)
Storage is SAP only (D2). Blocked on the ABAP team: `legal_entity_type` on T009, a new key-individuals table and service (`LasKeyIndividual`), `Holder` and `DocTypeId` on T017; see the spec. LAS cannot be built or tested end to end until those are live and their `$metadata` can be read (read-only). The attestation secret is a BE env var; the SAP calls run in the browser in relay mode (`sap-relay-architecture`).
- [ ] B1 key-individuals table in SAP (ABAP spec above): one row per person keyed by (request id, row number from 1), delete with the request, text columns initial-valued, aadhaar masked only, mobile normalised, `PanVerified` + date/time written by LAS only; role label derived, never stored
- [ ] B1 additive: every new SAP column is NOT NULL with an initial value, so existing rows read as blank; the SAP changes ship before LAS or the portal send the fields
- [ ] B3 whole-list semantics: absent key keeps the stored rows, empty list clears; Aadhaar omitted keeps what the same PAN held, empty clears
- [ ] B4 verified is server-derived and read-only; the attestation proves it, is write-only, never stored or echoed; same PAN stays verified, a changed PAN loses it
- [ ] B4 cross-portal: verified status only from an authenticated event, matched by position and the same PAN
- [ ] B7 API shape in and out (`keyIndividuals[]`, `panVerified`, `panVerifiedAt`, masked `aadhaar`; 400 with one message)
- [ ] B3 completion gate wired into the request's "what is missing" list; D5 exemption
- [x] ABAP spec written 2026-11-24: `docs/abap/ZFS_LAS_WEB-key-individuals-and-holder.md` (legal entity type, key individuals table, Holder + DocTypeId on T017; optional C67 types)
- [x] ABAP team built it (2026-11-24, verified by reading SAP): `LegalEntityType` String(30) on `LasWebTP`; `LasKeyIndividual` published as binding `ZAPI_FS_LAS_WEB_T023_O`; `Holder` String(30) and `DocTypeId` String(64) on `LasCustomerDocument`. Tested 2026-11-24 on the test request `TEST000001` (create 201, bad PAN 400 "PAN ABC must be 5 letters, 4 digits and 1 letter", delete by key 204, list empty after): see the log.
- [ ] LAS reads `$metadata` (done) and writes its clients: `customer-requests.mjs` (legal entity type), a new key-individuals client, `customer-documents.mjs` (Holder, DocTypeId)

### Stage 4: the key-individuals step on the customer request form
- [ ] A3 step titled by the role, inserted straight before the Authorised Signatory step, only for the entity types in A1
- [ ] A3 one card per person: Identity (PAN + Verify, optional Aadhaar beside it), `<Role> Details` (name, mobile with country code), the seven-field address
- [ ] A3 `Add Another <Role>`, Remove on every card when more than one, starts with one empty person, headings `<Role> 1..n`
- [ ] A3 progress and the step's issue indicator count the people; drafts never blocked, the gates apply on moving on and on submit
- [ ] A3 review card per person with a masked Aadhaar
- [ ] A4 Verify per person: own field key per row, prefill name and mobile only into empty or untouched fields, editing the PAN invalidates, a saved row is verified only for the same PAN, attestation sent only for an unchanged PAN
- [ ] A5 "Copy from `<Role>`" card on the signatory step, `Copy Details as They Are`, re-run signatory PAN verification, hidden when nobody qualifies
- [ ] A6 wire shape
- [ ] D4 attestation

### Stage 5: required documents and the checklist (D3)
- [ ] Appendix: document type ids (`^[a-z][a-z0-9_]{0,63}$`), shared with the portal exactly
- [ ] Appendix: identity kit (PAN card + ID proof / address proof / signature coverage), entity documents per type, banking and tax, field investigation, the two multi-file types; configuration, not code
- [ ] B5 groups in order: base, one per key individual (`ki:<PAN>`), signatory (or the individual's own kit), banking, field investigation; modes `all`, `anyOf` need N, `coverage`
- [ ] B5 counting: a file counts only for a holder the group accepts (one PAN card never satisfies two people), the latest non-superseded upload decides, conditional documents
- [ ] B5 output: `groups[]`, `typeGroups[]`, `missing[]`, `missingSlots[]`, `unapproved[]`, `types[]`, `labels{}`, `satisfied`; slot status Missing / Pending review / Approved
- [ ] B1 `Holder` and `DocTypeId` on the T017 link (`''`, `signatory`, `ki:<PAN>`); legacy rows read as `''`; D06 file limit raised in LAS (`MULTI_FILE_TYPES`)
- [ ] B6 upload: optional `holder` (≤ 20), validated against the group and its types ("Invalid document holder", 400); replacement = same type and same holder; a stale holder's files stay viewable and count for nothing

### Stage 6: documents on screen
- [ ] A7 one table with a heading per group (title and count): uploaded first, then missing; empty groups omitted; placement rules (holder's group, else entity's group if it accepts the type, else signatory's, else "Other Documents")
- [ ] A7 upload dropdown as option groups, value `<groupId>|<type>`, holder fixed by the group; Replace and "upload this missing item" pre-select it
- [ ] A7 `""` and `signatory` are one slot; fallback when the server sends no `missingSlots`
- [ ] A7 choice-of-N documents; flatten as "Item: Choice" where option groups cannot nest
- [ ] A7 dark-theme note: re-apply the select arrow as a `background-image` with higher specificity

### Stage 7: the portal
- [x] `docs/CO-PROMPT-KEY-INDIVIDUALS.md` written (2026-11-24), the contract below included
- [ ] B8 `key_individuals`, `document_groups`, `holder` accepted by LAS before the portal emits them (additive, optional)
- [ ] B6 inbound events resolve the holder instead of rejecting (valid kept; `signatory` with no separate group files as `''`; anything else `''` + "other supporting document" + unmapped flag; a malformed holder is 422)
- [ ] B8 echo suppression compares type, content hash and holder

### Stage 8: tests, rollout
- [ ] A8 / B9 tests (when asked)
- [ ] C1-C6 order: migration, backend, cross-portal fields on both sides, frontend; existing data keeps working (old documents are holder `''`; existing organisations show the step incomplete); D6 backfill; the exemption lifted in one place

## Log
- 2026-11-24: plan written; Stage 1 (rules module) done; portal prompt written.
- 2026-11-24: the human gave the portal prompt to the Customer Onboarding repo. Deploy-order reminder (guide C3, B8): LAS must tolerate the portal's new optional fields (`key_individuals`, `document_groups`, `holder`) before the portal starts emitting them; check how LAS's inbound portal calls treat unknown fields (Stage 7) before the portal ships Stage 3.
- 2026-11-24: decisions D1 (yes) and D3 (existing C67 types, everything else under D06 with its proper name) recorded; D2 assumed LAS's own store; D4 recommendation A explained, waiting for OK.
- 2026-11-24: D4 decided A. Stage 2 pure rules added (`LEGAL_ENTITY_TYPES`, `legalEntityTypeOf`, `legalEntityFromProvider`). Asked the portal session (customer-onboarding-3d) for its type id list, address spelling, entity type field and migration names; told it not to emit the new fields to LAS until LAS confirms it accepts them.
- 2026-11-24: portal session (customer-onboarding-3d) had not received the guide; saved it as `docs/KEY-INDIVIDUALS-GUIDE.md` and sent it the path. Agreed with it: (1) the portal keeps its six existing document ids (pan, aadhaar, gstin, bank, cin, other) and LAS maps them to D01-D06 itself (so the guide's pan_card, aadhaar_card, gst_certificate, bank_proof, certificate_of_incorporation are the portal's pan, aadhaar, gstin, bank, cin); new ids follow the guide's format and LAS files any id without a SAP type under D06 with its name; (2) the portal adds a legal entity type under Organization and sends it as optional `legal_entity_type` using LAS's list (Sole proprietorship, Partnership, LLP, Private limited company, Public limited company, HUF, Trust, Other); (3) key individuals' address on the wire is snake_case `address_line_1/2/3, district, city, state, pin_code`; (4) the portal must not emit `key_individuals`, `document_groups`, `holder` or `legal_entity_type` to LAS until LAS confirms it accepts them (Stage 7). The portal's planned migrations: `backend/migrations/key_individual.sql`, `backend/migrations/document_holder.sql`.
- 2026-11-24: D2 decided SAP only (the human, after the portal session reported it). Wrote the ABAP spec `docs/abap/ZFS_LAS_WEB-key-individuals-and-holder.md`; it adds `DocTypeId` on T017 (the portal's own SAP note missed it: without it LAS cannot tell a passport from a partnership deed under D06). Stage 3 is now blocked on the ABAP team.
- 2026-11-24: portal session sent its final lists. Migrations (files, not run): `key_individual.sql`, `onboarding_document_holder.sql`, `legal_entity_type.sql`; the portal keeps the draft in its own database (A) or `audit_log` / file metadata (B), its own call, SAP is the record from Send request. Legal entity strings exactly as in `LEGAL_ENTITY_TYPES`. Document type ids (25, source of truth the portal's `backend/portal/services/document_requirements.json`): pan, aadhaar, passport, driving_licence, voter_id, signature_verification, udyam_certificate, gstin, shop_establishment_licence, partnership_deed, registration_certificate, authority_letter, llp_resolution, memorandum_articles, cin, board_resolution, huf_declaration, huf_ca_letter, huf_authorisation_letter, huf_bank_statement, trust_deed, trust_resolution, bank, field_investigation_report, other (one file each, other 3). Groups match the guide's appendix; the portal has no per-file approval state, so a held file reads "Pending review". The portal still emits nothing to LAS.
- 2026-11-24: resolved a merge conflict in `src/pages/OverviewPage.jsx` after the human's pull (kept the new Overview; upstream's only change there was the Handshake icon on the old Pledged collateral card, which the new KPI carousel no longer has).
- 2026-11-24: the human asked for help with the ABAP and the new table. Rewrote `docs/abap/ZFS_LAS_WEB-key-individuals-and-holder.md` as a full ADT-ready spec (table T023 DDL, interface and projection views, managed behavior, handler class with format checks and audit fields, service definition and binding; the T009 and T017 additions as exact lines; Gateway-client tests; checklist). Not compiled or activated: Claude cannot write to SAP. The existing T009 and T017 CDS and behavior object names are not in this repo, so those parts say where to add the lines.
- 2026-11-24: portal correction: its user chose B, so the portal has no migrations (the three SQL files were deleted); until Send request the people and legal entity type are `audit_log` rows and the holder is file metadata. SAP is the record from Send request; the wire and the ABAP spec are unchanged; the portal still emits nothing to LAS.
- 2026-11-24 (SAP read, read-only): `ZFS_SD_LASWEB` `$metadata` now declares `LegalEntityType` (String, 30) on `LasWebTP` (the property is CamelCase, not `legal_entity_type`); `ZAPI_FS_LAS_WEB_T017_O4` has no `Holder` / `DocTypeId` yet; `ZAPI_FS_LAS_WEB_T023_O4` answers "Service group not published" (the binding exists, unpublished or incomplete). LAS code not started.
- 2026-11-24 (SAP read): the key individuals service is PUBLISHED. The binding was created as `ZAPI_FS_LAS_WEB_T023_O` (no `4`), published and created; service definition `ZFS_SD_LASKEYIND` as in the spec. URL: `/sap/opu/odata4/sap/zapi_fs_las_web_t023_o/srvd_a2x/sap/zfs_sd_laskeyind/0001/`, entity set `LasKeyIndividual`, key `RequestID`+`RowNo`, all 22 properties as in the spec (types and lengths match), a GET answers 200 with no rows. Still to do on SAP: `Holder` + `DocTypeId` on T017 (section 3), and a Gateway-client create/delete test of T023. LAS client not started.
- 2026-11-24 (SAP read): SAP side complete. T017 now has `holder` (char30) and `doc_type_id` (char64) in the table, `ZR_FS_LAS_WEB_T017`, `ZC_FS_LAS_WEB_T017` and the `ZR_FS_LAS_WEB_T017` mapping; the service shows `Holder` String(30) and `DocTypeId` String(64) (a 30-character holder, longer than the 20 asked: fine, LAS writes at most 20). T023 service answers 200, `LegalEntityType` is on `LasWebTP`. LAS side (Stage 3 onwards) can start: register the services in `config/sap-services.json` (`lasKeyInd` = `zapi_fs_las_web_t023_o`).
- 2026-11-24: the human lifted the SAP read-only rule for named LAS objects (memory `sap-read-only`). T023 first dumped on create (`LCX_ABAP_BEHV_DETVAL_ERROR`, from the `setAudit` determination). Via ADT as FS_DEV (transport DS4K906954) edited and activated `ZFS_R_LASKEYINDTP` (determination removed, only `LocalLastChangedAt` readonly, `authorization master ( global )`) and the class `ZBP_FS_LASKEYINDTP` local types (`setaudit` removed, global authorization method). Test on `TEST000001`: create 201 with the Created*/Changed* fields LAS sends; a bad PAN 400 `SABP_BEHV/100` "PAN ABC must be 5 letters, 4 digits and 1 letter"; delete by key with `If-Match: *` 204; list empty afterwards (test row removed). NOTE: `RowNo` comes back as "1" (no leading zero) although "01" was sent; delete worked with `RowNo='1'`: LAS must read RowNo as a number and key with the value SAP returns. LAS writes the Created*/Changed* fields itself, as for T017/T019. Activation warning only: the POSIX regex in `checkformat` is deprecated (harmless).
- 2026-11-24: Stage 2 built in LAS (build passes; no tests run, no browser check): legal entity type in the form, the rules, the SAP mapping and the popups. Not yet seen end to end: a real submit to SAP (needs the maker to send a test Organization request) and the portal-origin path (`portal-customer.mjs` fills requests from the portal without this field; its requests are not validated by `validateVendorRequest`, so nothing breaks, but their legal entity type stays blank until the portal sends `legal_entity_type`).

## Status at the end of 2026-11-24 (built, not yet seen by the human; build passes, no tests run, no browser check)

| Stage | State | Where |
|---|---|---|
| 1 rules | done | `server/services/key-individuals-rules.mjs` |
| 2 legal entity type | done | rules, form (Customer step), review, popup, `toRow` / `rowToRequest` (`LegalEntityType`) |
| 3 SAP client, proof, API | done | `integrations/sap/key-individuals.mjs` (tested live on `TEST000001`: create with masked Aadhaar and verified flag, update keeping Aadhaar and verification, refusal, forced empty for an Individual, delete); `services/key-proof.mjs` (HMAC; `KEY_PROOF_SECRET` in `.env`, placeholder in `.env.example`; the verify answer carries `proof`); `vendor-checks.mjs` `checkKeyIndividualProofs` + shim; `vendor-submit.controller.mjs` (checks first, saves after the request); `GET /api/key-individuals` |
| 4 the step | done, as a section | `vendorRequest/KeyIndividuals.jsx`, `useKeyIndividuals.js`, Review card, checker popup. DEVIATIONS: it is a section at the bottom of step 1 (LAS's form has four fixed steps), not a step of its own; A5 copy-to-signatory does not apply (LAS's form has no signatory section: the portal's signatory comes from its contact); the name registered with a PAN is not prefilled (LAS's own rule since 2026-10-16) |
| 5 checklist | done | `services/document-requirements.mjs` (25 type ids, SAP mapping D01-D06, appendix lists), `document-checklist.mjs` (groups, modes all / anyOf / coverage, placement, missing slots, `holderProblem`, `resolveInboundHolder`); `customer-documents.mjs` writes/reads `Holder` and `DocTypeId`, the holder check, one file per type and holder, `GET /api/customer-documents/checklist`; D06 limit 3 to 30. The checklist INFORMS: only the customer type's identity card still blocks a request |
| 6 documents on screen | done in the request popup | `RequestDocuments` (CustomerDocuments.jsx): groups with counts, files then missing items, a picker with option groups (value `<groupId>|<type>`), Upload per missing item. NOT done: the form's own step 3 still uses SAP's six type slots (holder blank), and the dark-theme select arrow note |
| 7 portal | LAS side done, portal may send | `portal-customer.mjs` reads `legal_entity_type`, `key_individuals` (verified only from its authenticated call, `aadhaar_masked` only when named) and each document's type id and `holder` (a holder outside the pattern 422, one that fits no group filed as "other" and logged) |
| 8 tests, rollout | open | tests only when asked; the deployed backend needs `KEY_PROOF_SECRET`; existing Organizations show no legal entity type until a maker edits them (D6 backfill undecided) |
