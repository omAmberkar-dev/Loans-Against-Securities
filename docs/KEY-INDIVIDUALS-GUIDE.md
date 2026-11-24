# Key Individuals and Document Grouping: Feature Guide

(The human's specification, given 2026-11-24, kept here verbatim as the source for both repos. The LAS tracker is
`docs/KEY-INDIVIDUALS-PLAN.md`; the portal's prompt is `docs/CO-PROMPT-KEY-INDIVIDUALS.md`.)

A general guide to two connected features for an onboarding product that registers organisations
(firms, companies, trusts and the like) as partners:

1. **Key individuals**: collecting the people behind a non-individual entity (partners, directors,
   co-parceners, trustees), each with a verified PAN, an optional Aadhaar, a name, a mobile number
   and an address.
2. **Document grouping by holder**: splitting the required documents into groups (the entity's own,
   each key individual's, the authorised signatory's, banking) and filing every uploaded document
   under the person or entity it is about.

The guide describes behaviour, rules, wording and data shapes. It deliberately says nothing about
how any particular codebase is laid out; map each part onto your own structure.

The backend half is in Part B. Part A is the frontend half.

---

## Part A: Frontend

### A1. Who is a "key individual"

Entity types that ask for key individuals, and what each calls them:

| Legal entity type | Singular | Plural |
|---|---|---|
| Partnership | Partner | Partners |
| LLP (limited liability partnership) | Partner | Partners |
| Private limited company | Director | Directors |
| Public limited company | Director | Directors |
| HUF | Co-Parcener | Co-Parceners |
| Trust | Trustee | Trustees |

- Match entity types case-insensitively and accept the common spellings (for example
  "limited liability partnership" for LLP). Older records and partner-facing portals often use the
  lower-cased spellings.
- Individuals and proprietorships have no key individuals step. For them the person is the entity,
  and their identity documents are the signatory's.
- The role wording is used everywhere: the step title, the section headings, buttons, messages and
  the review card.

### A2. What is captured per person

| Field | Rule |
|---|---|
| PAN | Required. Format `AAAAA9999A` (five letters, four digits, one letter), upper-cased as typed. Must be **verified** through the verification service (see A4). |
| Aadhaar Number | Optional, sits directly beside the PAN. Twelve digits; spaces and dashes are tolerated while typing. A masked value returned by the server (`XXXX XXXX 1234`) is also accepted. A malformed value shows "Enter the 12-digit Aadhaar number." and blocks moving on, because a wrong number is worse than none. |
| Name | Required, at least 3 characters. Prefilled from PAN verification when the service returns one, and editable. |
| Mobile | Required. Ten digits starting 6 to 9, with a country-code selector (+91 default). Prefilled from verification when available, and editable. |
| Address | Required: line 1, city, state, PIN code (6 digits). Lines 2 and 3 and district are optional. Use the same address component you use for any other postal address (seven fields: address line 1, 2 and 3, district, city, state, PIN code), so that any state, district or PIN-code helpers behave the same for people as for the entity. |

Limits:
- At least one person is required for these entity types.
- At most 20.
- The same PAN cannot appear on two rows. The second row is flagged "PAN Repeated".

### A3. The step

- A step named after the role (for example "Directors") is **inserted straight before the Authorised
  Signatory step**, so the signatory can be copied from someone already entered. It appears only for
  entity types in A1.
- The step shows one card per person: an Identity section (PAN with a Verify button and the optional
  Aadhaar field side by side), a "<Role> Details" section (name, mobile), and the address block.
- "Add Another <Role>" appends a person. A Remove button appears on every card when there is more
  than one. The list starts with one empty person.
- Each person's card is headed "<Role> 1", "<Role> 2", and so on.
- Progress and the step's issue indicator count the individuals: the step is incomplete until every
  person is complete, every PAN is verified and no PAN repeats.
- The review screen gets a card per person (PAN, a masked Aadhaar, name, mobile, address). Show the
  Aadhaar masked everywhere it is displayed back.
- A partner that arrived from another portal where this data is not collected is exempt from the
  requirement until that portal collects it. Make this exemption a single switch so it can be
  lifted in one place.
- Drafts are never blocked. The gates below apply when the user moves on and when they submit.

Completeness is expressed as a list of sentences so the review card, the next-step guard and the
submit guard all read one source:

- No person yet: `"<Role> 1"`
- Per problem: `"<Role> 2: PAN"`, `"PAN Format"`, `"PAN Verification"`, `"Aadhaar Number"`, `"Name"`,
  `"Mobile Number"`, `"Address"`, `"PIN Code"`, `"PAN Repeated"`.

### A4. PAN verification per person

1. The user types the PAN and presses a Verify button beside it. (You may also verify automatically
   once a complete, correctly formatted PAN has been typed.)
2. The call goes to your own server, which checks the PAN with an external identity-verification
   provider. You send a **check name** (the PAN check), the **value** (the PAN) and a **field key**
   that says which input this is. The response contains a **status** (verified, not verified, or
   unavailable), an **attestation** (a signed proof the server can check later, see B4) and a
   **prefill** (the registered name, and a mobile number when the provider has one).
3. On a verified result, fill name and mobile **only into empty fields or fields the user has not
   edited**, and keep them editable.
4. Remember the check against the exact PAN string it was run for. Editing the PAN afterwards
   invalidates it: the row goes back to unverified until it is verified again.
5. A row loaded from saved data counts as verified only if it was saved as verified **for the same
   PAN** that is still in the field.
6. When saving, send the attestation along with the row only if the PAN has not changed since the
   check. The server uses it to confirm the verification was real and not claimed by the client.
7. If the same verification call also serves another PAN on the form (such as the authorised
   signatory's), give each input its own field key (for example one per person row) so results never
   cross over between rows.

### A5. Copy a key individual into the Authorised Signatory

At the top of the signatory step, when at least one person has a PAN or a name entered:

- A card "Copy from <Role>" with a select listing those people (by name or PAN) and a button
  **Copy Details as They Are**.
- The authorised signatory is the one person who signs for the entity. Their section holds a PAN,
  first name, middle name, last name, mobile and a postal address (plus other details this feature does
  not touch, such as date of birth, designation and email). Copying sets: the signatory PAN; first,
  middle and last name (split the full name on whitespace:
  first word is first name, last word is last name, anything between is middle name; a two-word name
  has no middle name; keep the name exactly as typed, no re-casing); the mobile; and the address.
- After copying, **re-run signatory PAN verification** for the copied PAN so the signatory record
  carries its own verified proof.
- Copying overwrites what is in those signatory fields; it is a convenience, not a link. Later edits
  to either side do not propagate.
- The card is hidden when no person qualifies.

### A6. Wire shape (what the frontend sends and reads)

```json
{
  "keyIndividuals": [
    {
      "pan": "ABCPD1234E",
      "aadhaar": "123412341234",
      "name": "Asha Rao",
      "mobile": "+919876543210",
      "address": {
        "addressLine1": "", "addressLine2": "", "addressLine3": "",
        "district": "", "city": "", "state": "", "pinCode": ""
      },
      "attestation": "<proof from the verification call, when the PAN was verified in this session>"
    }
  ]
}
```

On read, each row also carries `panVerified`, `panVerifiedAt` and a masked `aadhaar`. Remember the
saved PAN beside the edited one so the "saved as verified for this PAN" rule in A4 can be applied.

### A7. Document grouping by holder (frontend)

**The model.** Every document has a **holder**: who it is about.

| Holder value | Meaning |
|---|---|
| `""` (empty) | The entity itself (company PAN, incorporation papers) or banking and tax; also every document uploaded before holders existed |
| `"signatory"` | The authorised signatory |
| `"ki:<PAN>"` | One key individual, identified by PAN |

The same document type (for example "PAN Card") can therefore appear once per person plus once for
the signatory. A document is identified by **type and holder together**.

**The groups.** The server's checklist names the groups in display order. Typical groups:

1. Entity documents (for example "Company Documents", titled per entity type)
2. One group per key individual ("Director 1 KYC", "Director 2 KYC", ...), only for entity types with
   key individuals
3. Authorised signatory KYC
4. Banking and tax
5. Field investigation (organisations only; a report from a site visit, see B5)
6. "Other Documents": a catch-all for anything that fits no group, so nothing disappears

Each group has: `id`, `kind` (base, keyIndividuals, signatory, banking, fieldInvestigation), `title`,
`holder`, and the document `types` it accepts. The server may also send `missingSlots`: each missing
requirement with its `groupId`, `holder`, `type` and `label`. When the server sends neither, fall back
to reading the groups off the checklist items and matching missing labels of the form
`"<group title>: <label>"`. This keeps an older server usable.

**Documents list.** One table, with a heading row per group (group title plus a count). Under each
heading: the uploaded documents of that group, then its missing items. Groups that have nothing
uploaded and nothing missing are left out. Placement rule for an uploaded document:

- If it has a holder, it sits in that holder's group. If that holder's group no longer exists (the
  person was removed or their PAN changed), it falls to "Other Documents".
- If it has no holder, it sits in the entity's group if that group accepts its type, otherwise in the
  signatory's group (this is what makes legacy and partner-portal uploads still count).

**Upload dropdown.** The same groups, as option groups (`<optgroup>`) in the type select. The option
value names both the group and the type (`"<groupId>|<type>"`) because a type repeats across groups.
Picking an option fixes the holder from the group; the upload request sends `type` and `holder`.
"Replace" and "upload this missing item" actions pre-select the right option the same way.

**Slots.** A "slot" is one required document for one holder. `""` and `"signatory"` count as the same
slot for the signatory's kit, so a document uploaded without a holder still satisfies the signatory's
requirement. Individuals and proprietorships have a single signatory-kind group.

**Choice-of-N documents.** Some requirements are "any one of these" (identity proof: Aadhaar,
passport, driving licence). The checklist expresses these as an attribute with options. In the
dropdown they appear as normal types of that group. Where a rendering surface cannot nest option
groups (plain HTML cannot nest `<optgroup>`), flatten as "Item: Choice".

**Dark theme note.** In dark mode the native select arrow is easy to lose when a component sets a
shorthand `background` on the select (it wipes the arrow image). Re-apply the arrow as a
`background-image` with higher specificity in the dark theme.

### A8. Frontend test coverage worth copying

- Role mapping per entity type, including alias spellings.
- Issue list per person (each rule in A2), duplicate PAN flagging, empty list gives "<Role> 1".
- Verified-for-this-PAN logic (edit after verify invalidates).
- Copy-to-signatory name splitting (one, two and three-plus words).
- Step insertion order (before the signatory) and absence for individuals.
- Grouping: placement of documents by type and holder, legacy no-holder placement, strays to
  "Other Documents", missing slots by server data and by fallback label parsing, empty groups omitted,
  dropdown value round trip and rejection of a type not in the group.

---

## Part B: Backend

### B1. Data model and persistence

**Key individuals**: one child table, keyed by (partner id, row number), row number starting at 1,
with a foreign key to the partner that cascades on delete.

| Column | Notes |
|---|---|
| pan | 10 characters |
| name | up to 100 |
| aadhaar | up to 20; the **masked form only** is ever stored (`XXXX XXXX 1234`) |
| mobile | stored normalised as `+91` plus ten digits |
| address line 1 to 3 | up to 100 each |
| district, city, state | up to 60 each |
| pin code | up to 10 |
| pan verified | 0 or 1 |
| pan verified at | timestamp |

- Every text column is `NOT NULL DEFAULT ''`, so a half-filled draft row can be saved.
- Row order is the order entered.
- The role label (Partner, Director, Co-Parcener, Trustee) is **derived from the entity type and never
  stored**, so a change of vocabulary or entity type needs no data fix.

**Holder on documents**: one column on the documents table, `holder VARCHAR(20) NOT NULL DEFAULT ''`.
Values are `""` (the entity's own files, and every file that predates the column), `"signatory"`, and
`"ki:<PAN>"`.

**Additive migration**, safe on a live database:
- The new table is created with `CREATE TABLE IF NOT EXISTS` at start-up.
- New columns come from a list of (table, column, definition) entries, each applied **only if the
  column is absent** (`ALTER TABLE ... ADD COLUMN ... DEFAULT ''`). Nothing existing is altered and
  nothing needs a backfill: old rows read as holder `""` and keep working.
- Run the same list at start-up on every database engine you support.
- **Ship the migration before any consumer that sends the new fields.**

### B2. Role per entity type

Partnership and LLP (also "limited liability partnership") give Partner(s). Private and public
limited companies give Director(s). HUF gives Co-Parcener(s). Trust gives Trustee(s). Individual,
Proprietorship and any other type have none, and their list is forced to empty. Match
case-insensitively on the trimmed entity type. Maximum 20 rows.

### B3. Validation on save

Checked on every save and **only for what has been entered**, so drafts save. Messages are
`"<Role> <n>: ..."`, with n starting at 1; the first violation wins.

| Rule | Message |
|---|---|
| list is not an array | "Key individuals must be a list" |
| more than 20 rows | "At most 20 <plural, lower case> can be added" |
| a row is not an object | "<Role> n is not valid" |
| PAN (upper-cased) not `^[A-Z]{5}\d{4}[A-Z]$` | "PAN must contain 5 letters, 4 digits and 1 letter" |
| PAN repeated in the list | "this PAN is already entered for <Role> k" |
| name present but under 3 characters | "name must have at least 3 characters" |
| Aadhaar present and neither 12 digits (spaces and dashes stripped) nor the mask | "Aadhaar must be 12 digits" |
| mobile present and not ten digits (optional +91 or 91 prefix, spaces and dashes stripped) | "a valid 10-digit mobile number is required" (blank is allowed in a draft) |
| PIN code present and not 6 digits | "pin code must be 6 digits" |

Semantics worth copying:
- **Whole-list**: a missing `keyIndividuals` key keeps the stored rows (so an older client or a
  background sync cannot erase them); an empty list clears them.
- **Aadhaar**: stored as the mask only. A row that omits the key keeps what the same PAN already held;
  an empty string clears it.
- **Mobile** is normalised to `+91` plus ten digits.

**Completion gate** (separate from save; it feeds the onboarding "what is missing" list):
- No requirement for entity types without key individuals.
- No requirement for a partner that arrived from the other portal (a single exemption, easy to lift).
- Otherwise: "At least one <Role> is required"; per row, "<Role> n: PAN / Name / Mobile Number /
  Address Line 1 / City / State / Pin Code" when empty; and "<Role> n: PAN is not verified" when a PAN
  is present but not verified.
- Aadhaar, address lines 2 and 3, and district are optional.

### B4. PAN verification interaction

- The verified status is **server-derived and read-only**. The client calls the verification service
  for that PAN and receives a **signed attestation**, which it sends (write-only) on the row.
- The server marks the row verified only if the attestation verifies **and** the check name matches
  the PAN check, the status is verified, and the attested value equals the row's PAN. The
  verified-at time comes from the attestation.
- A PAN that was already verified stays verified when the same PAN comes back without a new
  attestation. A changed PAN loses its verification.
- The attestation is never stored and never echoed back.
- Between two portals, verified status is trusted **only from an authenticated event** of the other
  portal, matched by row position **and** the same PAN. It never comes from a browser.

### B5. Document groups and the checklist

Compute the checklist as a pure function of the partner and its documents.

**Groups, in display order:**
1. Base: the entity's own documents (kind `base`).
2. One per key individual (kind `keyIndividuals`; id and holder `ki:<PAN>`; title "<Role> n KYC").
   Only rows that have a PAN get a group.
3. The authorised signatory (kind `signatory`).
4. Banking (kind `banking`).
5. Field investigation (kind `fieldInvestigation`), for organisations only: a report produced after a
   site visit to the partner's premises, required before onboarding completes.

**Signatory.** An individual or proprietor is their own signatory, so they have **one kit**: id
`individual`, holder `""`. Everyone else has a separate signatory group with id and holder
`signatory`. Holders `""` and `signatory` are **one slot**: a legacy un-held file fills the
signatory kit, and a corrected upload replaces the legacy one.

**Group modes:**
- `all`: every listed item is needed.
- `anyOf` with `need = N`: for example any 2 of 3 registrations.
- `coverage`: individual KYC. One mandatory type (for example PAN card), plus attributes (identity,
  address, signature), each satisfied by any of several document types. A passport can cover
  identity, address and signature; a voter ID never covers signature.

Mandatory versus choice is therefore expressed as: `items` (a fixed list), `need` (a choice of N),
and `attributes[].options` (alternatives).

**Counting rules:**
- A file counts toward a group only if its holder is one the group accepts, so **one PAN card cannot
  satisfy two people**.
- The latest non-superseded upload of a type decides. A replaced file is history and never counts.
- Conditional documents are functions of the partner (for example a registration certificate only for
  a registered firm, a GST certificate only if GST-registered).

**Output** of the checklist:

| Field | Content |
|---|---|
| `groups[]` | each group with its items, attributes and a satisfied flag |
| `typeGroups[]` | `{ id, kind, title, holder, types[] }`: what each group's picker may offer |
| `missing[]` | display sentences, prefixed with the group title where the same document is asked per person |
| `missingSlots[]` | `{ groupId, holder, kind, groupTitle, type or attribute, label }`, so screens need no parsing |
| `unapproved[]`, `types[]`, `labels{}`, `satisfied` | the rest |

Each slot has a status: Missing, Pending review or Approved (with a reason when not approved).

### B6. Upload and holder validation

- Request: `{ partnerId, type, holder?, name, base64 }`. `holder` is optional, at most 20 characters.
- The type is checked against the checklist's types plus the multi-file ones (agreement, other).
- A non-empty holder must equal some group's holder **and** that group's types must include the
  document type, otherwise "Invalid document holder" (400). A director's file therefore cannot be
  filed under the company.
- An omitted holder means `""`, so older clients and the other portal's uploads behave as before.
- **Replacement**: the same type and the same holder (signatory equals `""`) supersedes the earlier
  file, and the replacement is audited. Multi-file types (agreement, other) may hold several.
- **Stale holder.** If a key individual is removed or their PAN is edited, the group `ki:<old PAN>`
  disappears from the checklist. Files that held it still exist and are viewable but match no group
  and never count toward a slot.
- **Inbound events from the other portal** resolve the holder instead of rejecting: a valid group and
  type is kept; `signatory` with no separate signatory group files as `""`; anything else files as
  holder `""` with type "other supporting document" and an unmapped flag, never rejected. A holder
  that does not match `^(signatory|ki:[A-Z]{5}[0-9]{4}[A-Z])?$` is a 422.

### B7. API shapes (browser side)

- Partner payload, in and out: `keyIndividuals: [{ pan, name, aadhaar, mobile: "+91XXXXXXXXXX",
  address: { addressLine1, addressLine2, addressLine3, district, city, state, pinCode }, panVerified,
  panVerifiedAt, attestation }]`. `attestation` is write-only; `panVerified` and `panVerifiedAt` are
  read-only.
- A document record out always carries `holder` (`""` when none).
- The checklist is as in B5, plus the role label.
- Errors are a 400 with a single message string.

### B8. Cross-portal exchange (snake_case wire)

Use this section if two products share partner records.

- `key_individuals`: `[{ pan, name, aadhaar_masked (optional), mobile: { dialCode, number }, address,
  pan_verified, pan_verified_at }]`. The phone shape is `{ dialCode: "+91", number: "9876543210" }`;
  the address carries the same seven fields as in A2, spelled however your two products already agree
  for addresses. The sender also carries
  the role label. `aadhaar_masked` is passed through **only when the sender names it**, so a sender
  that lacks it erases nothing. Inbound rows are mapped back and verification is applied by position
  plus same PAN.
- `document_groups`: on every profile, `[{ id, kind, title, holder, types[] }]` taken from the
  checklist, so the other portal can render the same grouping. Kinds: base, keyIndividuals,
  signatory, banking, fieldInvestigation.
- `holder`: an optional string on document uploaded and removed events, in the same three forms. The
  duplicate and echo check compares type, content hash **and** holder. Absent holder means `""`.
- **Deploy order**: everything is additive and optional, so the receiver must accept the new fields
  before the sender starts emitting them.

### B9. Backend test coverage worth copying

- **Validation**: each rule above with its exact message (PAN format, duplicate PAN, name length,
  Aadhaar 12 digits and mask round trip, mobile normalisation, PIN code, maximum count, role per
  entity type, not a list).
- **Persistence**: an absent key keeps rows; an empty list clears them; row order is stable; verified
  survives the same PAN; a changed PAN loses it; Aadhaar is kept when a row omits it; a round trip
  through every supported database engine.
- **Verification**: a valid attestation for the row's PAN verifies; an attestation for another PAN, a
  wrong check name or a non-verified status does not; a forged flag sent from a browser is ignored.
- **Completion gate**: each missing sentence; an unverified PAN blocks; the exempt cases.
- **Checklist**: group order and ids per entity type; separate versus own signatory; a legacy `""`
  file fills the signatory kit; one PAN card cannot satisfy two people; `anyOf` need N; coverage
  attributes (a passport covers three); a superseded file is ignored; conditional documents;
  `missingSlots` content.
- **Upload**: no holder works; a valid holder is accepted; a holder with a type outside its group is
  rejected; an unknown holder is rejected; a same-holder replacement supersedes while a different
  holder does not.
- **Cross-portal**: wire mapping in both directions; verification by position plus PAN; an orphaned or
  stale holder falls to `""` and "other" with a flag; a bad holder gives 422; echo suppression
  including the holder.

---

## Appendix: Required documents by entity type

This is the full content the checklist in B5 is built from. It comes from the onboarding
requirements the originating team worked from (a table of documents required per legal entity type).
Reproduce it as configuration, not code, so it can change without a release.

**Document type ids.** Each document type has one stable id: lower-case letters, digits and
underscores, starting with a letter, at most 64 characters (`^[a-z][a-z0-9_]{0,63}$`). The id is what
is stored, matched, sent between systems and used as a storage folder name. Screen wording ("label")
is separate, belongs to each product, and is never stored or sent. If two products exchange
documents they must share the id list exactly.

### Identity kit (for every individual: key individuals, the signatory, and individuals themselves)

One kit per person. The **PAN card** is required outright. In addition the person must supply cover
for three attributes, each satisfied by **any one** of the listed documents:

| Attribute | Accepted documents |
|---|---|
| ID Proof | Aadhaar Card, Passport, Driving Licence, Voter ID |
| Address Proof | Aadhaar Card, Passport, Driving Licence, Voter ID |
| Signature | PAN Card, Passport, banker signature verification |

So one passport satisfies ID, address and signature together; an Aadhaar card satisfies ID and address
but not signature; a voter ID never satisfies signature. The PAN card, which is mandatory anyway, also
serves as the signature specimen.

### Entity documents (the entity's own, holder empty)

| Entity type | Group title | Documents required |
|---|---|---|
| Individual | none (identity kit only) | none |
| Sole proprietorship | Business Registration | **Any two** of: Udyam MSME Certificate, GST Registration Certificate, Shop and Establishment Licence. Only a document that shows the business address counts. |
| Partnership | Partnership Documents | PAN Card of the partnership firm; Partnership Deed; Registration Certificate (**only if the firm is registered**); Authority Letter from Partners |
| LLP | LLP Documents (same list as partnership) | the partnership list plus an **LLP Resolution** (LLP only) |
| Private or public limited company | Company Documents | PAN Card of the Company; Memorandum and Articles of Association; Certificate of Incorporation; Board Resolution |
| HUF | HUF Documents | PAN Card of HUF; HUF Letter or declaration signed by all co-parceners; CA-certified letter confirming all co-parceners; HUF authorisation letter signed by all co-parceners; Bank Statement of HUF as address proof |
| Trust | Trust Documents | PAN Card of Trust; Trust Deed; Registration Certificate; Trust Resolution |
| Any other entity type | none | Only the signatory's identity kit. The checklist should say that the entity type is not mapped, rather than imply the list is complete. |

Each entity type with key individuals also gets one identity kit **per person**, titled
"<Role> n KYC" (see B5).

### Additions every product may want on top

| Group | Documents | Condition |
|---|---|---|
| Banking and tax | Bank proof | always |
| | GST Registration Certificate | only if the partner is GST-registered (it reuses the same document type id as the proprietorship list, so one upload answers both) |
| Field investigation | Field Investigation Report | organisations only |

Credit-assessment documents are deliberately **not** part of this checklist, because they vary by
loan product while identity documents vary only by what the partner legally is.

Two further types exist outside the checklist and may hold several files: an **agreement** and a
catch-all **other supporting document**.

---

## Part C: Rollout checklist

1. Ship the database migration (new table, new `holder` column) first.
2. Ship the backend: validation, verification, checklist groups, upload holder handling.
3. Ship the cross-portal fields as optional on both sides before either emits them.
4. Ship the frontend: the step, copy-to-signatory, the grouped documents list and dropdown.
5. Existing data keeps working untouched: old documents read as holder `""`, and existing partners
   simply show the new step as incomplete until their people are added. Decide deliberately whether
   already-onboarded partners are asked to backfill.
6. Keep the exemption for partners arriving from the other portal until that portal enforces the
   same capture; then remove it in one place.
