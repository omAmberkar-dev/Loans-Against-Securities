# Prompt for LAS: sanction → agreement → pledging → facility

> **Implemented 2026-11-18.** It is behind `lasSanction.defaults.StageProperty` (blank = the old
> flow; set it to `"SancStage"` after docs/abap/ZFS_LAS_WEB_T001-T015-sanction-agreement.md). The
> code:
>
> | Part                                       | File                                                      |
> | ------------------------------------------ | --------------------------------------------------------- |
> | Shared stages and helpers                  | `src/utils/sanctionAgreement.js`                          |
> | The PDFs                                   | `src/modals/details/agreementPdf.js`; `sanctionMemo.js` (`dossierOf`) |
> | T015 + DMS                                 | `server/integrations/sap/sanction-documents.mjs`          |
> | Offer / withdraw / sign / decline / expire | `server/integrations/sap/sanction-agreement.mjs`          |
> | The job                                    | `server/integrations/sanction-pipeline.mjs`               |
> | The portal API                             | `server/integrations/portal-agreements.mjs` + `controllers/customer-portal-agreements.controller.mjs` |
> | Screens                                    | `src/modals/details/agreement.jsx`; the Applications tab "Agreement & pledging" |
>
> These differ from the text below:
> - The stage is mapped to LAS stage **25**, not a new pending state.
> - The agreement's version and SHA-256 live in T015 Comments.
> - The facility job runs as the checker who approved.

> The LAS side of the new sanction flow (human, 2026-11-17). Scope: **this repository only**.
> The Customer Onboarding portal is a teammate's repo, and its side is in
> docs/CO-PROMPT-SANCTION-AGREEMENT.md; do not edit that repo. The SAP changes are a spec for the
> ABAP team (section A). LAS never writes SAP objects itself.

---

## The flow, old and new

**Old** (docs/COLLATERAL-PLEDGING.md, `server/integrations/sap/facility.mjs` `approveApplication`):

```
Maker: Save and Initiate Pledging → TPI pledges → Checker sees only Pledged → Approve
  = SecurityDeals + Facility (Sanction No) + Fees + Settle + T001 Status 02 → Drawdown
```

**New:**

```
Portal application or LAS maker → Maker completes it, with Fee/Charges → Checker
  → Checker opens the Dossier → Approve
       (no SecurityDeal, no Facility, no pledging; the Dossier PDF is saved; the agreement PDF
        is made, saved and offered to the customer on the portal)
  → Customer signs on the portal → LAS receives the signed agreement
       (it is saved; TPI pledging is initiated in the same request)
  → TPI: every line Pledged
  → LAS creates, in SAP: SecurityDeals + Facility (Sanction No) + Fees + Settle + T001 Status 02
  → Only then on the maker's Drawdown list
```

Stages on T001: new field **`SancStage`**. Status stays as it is today: 01 until the facility
exists, then 02.

| SancStage | Meaning                                                                  | Status | Who moves it on     |
| --------- | ------------------------------------------------------------------------ | ------ | ------------------- |
| (blank)   | With the maker / checker (as today)                                      | 01/04  | maker, checker      |
| `10`      | Approved by the checker; agreement offered, awaiting the customer's signature | 01 | portal (sign/decline) |
| `20`      | Agreement signed; pledging initiated with TPI                            | 01     | TPI sync            |
| `30`      | Pledged by TPI; facility being created in SAP                            | 01     | LAS job             |
| `40`      | Facility created: Sanction No set                                        | **02** | (done)              |
| `91`      | Customer declined                                                        | 03     | (end)               |
| `92`      | Agreement expired unsigned                                               | 03     | (end)               |

Status 01 is kept until the facility exists, so every drawdown, invoicing and limit screen
(which need Status 02 and a Sanction No) leaves the application out without any change. The maker
and checker Pending lists must now split on `SancStage`: blank = theirs to work; 10–30 = "After
approval" (read only, with its stage).

---

## A. SAP (spec for the ABAP team, docs/abap/SANCTION-AGREEMENT.md)

1. **ZFS_LAS_WEB_T001**: add fields, exposed on the `LasSanction` OData entity (ETag kept):
   - `SancStage` CHAR 2 (values in the table above), with a domain fixed-value list;
   - `CheckerApprovedBy` CHAR 12 and `CheckerApprovedOn` DATS: who approved, now that Status 02
     comes later and from the job;
   - `AgreementSignedOn` DATS;
   - `PledgedOn` DATS.
2. **Sanction documents, ZFS_LAS_WEB_T015** (the sanction documents' link table, the same pattern as
   T017 for customer documents):
   - confirm its OData service and entity set, keyed CompanyCode + SrNo + DocNumber, with
     DocVersion, DocCategory, DocType, FileName, MimeType, Size, CreatedBy and CreatedOn;
   - add DMS document types for the category:
     - `DOS`: Dossier;
     - `AGO`: agreement as offered;
     - `AGS`: agreement as signed.
   Files go to DMS through `ZFS_SB_ALMDMSDOC_O4_API` (`lasDms`), as the customer documents do.
3. Nothing else changes in SAP. SecurityDeal, Facility, Fees, Settle and the T003 lines are called
   as `approveApplication` calls them today; only **when** they are called changes.

Until the ABAP team delivers this, LAS must refuse the new Approve with a clear message, not fall
back to the old flow. Check for the field in `$metadata` once, cached, as other optional SAP
fields are detected (`remarksPropertyOf`).

## B. LAS changes

### B1. The checker's Approve stops before SAP's deals

- Split `approveApplication` (`server/integrations/sap/facility.mjs`):
  - `approveSanction` (the checker): the dry run and the LAS rules (checker role, four eyes,
    eligible collateral), as today. Then it:
    1. builds and saves the **Dossier** PDF (B2), DMS + T015 `DOS`;
    2. builds and saves the **agreement** PDF (B3), DMS + T015 `AGO`;
    3. PATCHes T001 with `SancStage 10`, `CheckerApprovedBy` and `CheckerApprovedOn`. Status
       stays 01;
    4. pushes the `agreement-offered:<agreementId>` notice through the portal outbox
       (`server/integrations/portal-outbox.mjs`).
    Each step is idempotent on retry: a document already linked in T015 is not uploaded again.
  - `createSanctionFacility` (the job, B5): what `approveApplication` does today from Stage 0
    (Treasury role) to Stage 4 (T003 Sanction No), unchanged, plus `SancStage 40`. Keep its
    `sapProgress` and resume-on-retry behaviour, and the `inFlight` guard.
- The **pledging gate** comes out of the checker's path:
  - `checkPledgedForChecker` in `command.controller.mjs` no longer gates Approve, Reject or
    Pushback;
  - "Save and Initiate Pledging" leaves the maker's form: the maker saves and sends;
  - the CollateralPledgingPage stays, showing applications at stages 20–30.
  - Update docs/COLLATERAL-PLEDGING.md.
- **Collateral addition** to an existing sanction (`collateral-addition.controller.mjs`) is out
  of scope and keeps its own pledging flow.
- An application at stage 10–30 cannot be edited, pushed back or deleted by the maker. The checker
  may **Withdraw** it at stage 10 only (the agreement becomes `withdrawn`; Status 04 back to the
  maker; `SancStage` blank). Once signed, it can only go forward.

### B2. The Dossier (checker's screen and PDF)

- **On the screen:** a new **Dossier** view on the checker's pending application, with the
  **Approve**, **Reject** and **Pushback** buttons on it. It shows:
  - **customer:** BP, name, PAN, KYC and bank, from SAP and the customer documents (T017);
  - **sanction details:** product type, amount, tenure, rate, penal interest, dates;
  - **Fee/Charges** (T005);
  - **collateral lines:** security, ISIN, quantity, price, value, LTV and eligible amount, as the
    sanction memo shows them, with the customer's Demat ID.
- **The PDF:** reuse `src/utils/pdf.js` and the sanction memo's layout and signature blocks
  (`src/modals/details/sanctionMemo.js`). Add a "Dossier as approved by <checker> on <date>"
  footer.
- It is built in the browser (relay architecture: the FE calls SAP) and uploaded once at Approve.

### B3. The agreement PDF

- Generated from a template: `config/sanction-agreement-template.json`, with the clause text and
  placeholders (`{customerName}`, `{sanctionAmount}`, `{interestRate}`, `{collateralTable}`, …).
  **The legal text comes from the business; ship a clearly marked placeholder template.**
- Store its SHA-256 with the T015 link (or in LAS's agreement store, B4) as `documentSha256`.
- `agreementId` = `<companyCode>/<srNo>/<version>`. Version 1 at the first Approve; a Withdraw
  followed by a new Approve gives version 2.
- Expiry: `SANCTION_AGREEMENT_DAYS` (default 15) from the offer.

### B4. The portal API (`portalKey`, scoped to one portal customer)

Add these to `server/routes/index.mjs` under the customer-portal block, in a new
`server/controllers/customer-portal-agreements.controller.mjs` and
`server/integrations/portal-agreements.mjs`, matching the contract in
docs/CO-PROMPT-SANCTION-AGREEMENT.md exactly:

- `GET /api/customer-portal/agreements?portalId=`: the customer's applications whose T001 has a
  stage ≥ 10, built from T001, T005, T003 and the T015 links. The customer is resolved to their BP
  as `portal-customer.mjs` does.
- `GET /api/customer-portal/agreements/content?portalId=&agreementId=&disposition=`: from DMS,
  after checking that the T015 link belongs to this customer.
- `POST /api/customer-portal/agreements/sign`:
  1. **Check.** The agreement is this customer's, at stage 10 and not expired. `originalSha256`
     equals the offered hash. The body is a real PDF (`%PDF-`) of at most 10 MB, and
     `signedPdfSha256` matches it.
  2. **Idempotent.** The same signed hash again answers 200 with the stored result.
  3. **Save.** Upload to DMS and link it in T015 `AGS`. Keep the signing evidence (method, OTP
     reference, IP, user agent, signedAt, signer) in a LAS store,
     `server/workspace/portal-agreement-store.mjs`, beside `portal-loan-origin-store.mjs`, since
     SAP has no field for it.
  4. **Stage.** PATCH T001 to `SancStage 20` with `AgreementSignedOn`.
  5. **Pledging.** Initiate it with TPI in the same request (`initiatePledging`, built from SAP
     with `tpiCollateralFor` as `postPledgingInitiate` does). When TPI does not take it, answer 200
     with `pledging: "pending"` (the signature stands) and leave it to the job (B5) to retry.
  6. **Notice.** Push `agreement-signed:<agreementId>`.
- `POST /api/customer-portal/agreements/decline`: allowed at stage 10. It sets `SancStage 91` and
  Status 03, with the reason in Remarks, and notifies the maker and checker (Notifications).

The SAP calls run without a browser, so they go through the job relay in the portal's scope
(`sap/client.mjs` `runPortalLoanWrite`). Widen that scope to the writes this needs:
- T001 PATCH of `SancStage` and the dates;
- DMS upload;
- the T015 link POST.
Nothing else.

### B5. The job: from signed to facility

A timer on the backend, beside the portal outbox and TPI sale sync (`startPortalOutbox`), runs
every `SANCTION_PIPELINE_MS` (default 2 minutes), plus a **Run now** button for an admin. It works
through every T001 row at stages 20 and 30:

- **Stage 20:**
  - when TPI holds no record, initiate pledging (a retry of B4.5);
  - when every line is Pledged (`pledgingOf` in `src/utils/pledging.js`), PATCH
    `SancStage 30` with `PledgedOn`.
- **Stage 30:**
  - run `createSanctionFacility`, which ends at Status 02 with the Sanction No and `SancStage 40`;
  - push the `facility-created` notice;
  - mail the sanction memo, as approval does today (`approval-mail.mjs`).
  - On a failure, keep `sapProgress` and retry on the next run. After 3 failed runs, raise a
    Notification to the checker and admin with SAP's message.
- **Stage 10:** past its expiry, set `SancStage 92` with Status 03, and notify the customer.

**Scope.** Widen the job relay's write scope for this job to the same services that
`approveApplication` uses:
- bp (Treasury role), securityDeal, facility, dealItem (fees), feeRegister, lasSanction.
Keep the scope narrower for the portal.

**Single run.** One run at a time across the process, as `flushOutbox` does. A row already being
worked is skipped.

### B6. Screens

- **Applications (maker and checker):**
  - a new tab, **After approval**, with the columns Stage, Agreement (offered or signed on),
    Pledging (TPI status) and Facility;
  - the stage shown as a badge;
  - links to the Dossier, the offered agreement and the signed agreement (DMS);
  - for the checker, **Withdraw** at stage 10;
  - for an admin, **Retry facility** at stage 30 after a failure.
- **Customer 360 / Lifecycle:** the same steps in order: Approved → Agreement signed → Pledged
  → Facility created.
- **Drawdown:** no change. Verify that a stage 10–30 application does not appear, because it is
  still Status 01 with no Sanction No.

### B7. Out of scope / unchanged

- The portal's own screens are the teammate's (CO prompt).
- The TPI API is unchanged (`SanctionNo` still carries the SrNo).
- Collateral addition, drawdown, invoicing, allocation, sale.

## Acceptance checks (verify with `vite build`; run tests only when asked)

1. The checker's Approve on a complete application:
   - T001 shows `SancStage 10` with Status still 01;
   - T015 has `DOS` and `AGO`;
   - no SecurityDeal or Facility exists in SAP;
   - the portal shows the agreement.
2. The application does not appear in Drawdown at stages 10, 20 or 30.
3. A sign from the portal:
   - T015 has `AGS`, T001 is at `SancStage 20`, and TPI holds the record (Initiated);
   - the same sign retried changes nothing.
4. When TPI marks every line Pledged, the next job run:
   - creates the deals, the facility, the fees and the settlement;
   - sets T001 to Status 02 with the Sanction No and `SancStage 40`;
   - the application is now in Drawdown.
5. A failed facility creation keeps what SAP created (`sapProgress`), and the next run resumes
   without a second facility.
6. A decline gives Status 03 and `SancStage 91`, and the reason shows for the maker and checker.
   An expiry gives `SancStage 92`.
7. A Withdraw at stage 10 sends the application back to the maker; a new Approve offers version 2.

## Open points to confirm with the business

- **Agreement text:** the legal clauses and stamp duty / e-stamp, if required.
- **Customers without a portal account** (applications raised by the maker): recommended fallback
  is **Upload signed agreement** for the maker (a scanned wet-signed copy), which goes into the same
  `AGS` step and moves to stage 20.
- **Expiry days** and whether a declined application may be re-offered.
- **Who approves when the facility job fails repeatedly:** recommended is that an admin uses
  Retry, with no new approval needed.
