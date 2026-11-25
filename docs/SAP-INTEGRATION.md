# SAP integration boundary

## Current implemented behavior

Customer onboarding follows a four-eyes flow: `Draft` → `In review` (maker submits) →
`Verified` (checker verifies KYC; this is where the LAS customer code, `LASC-000001` and
upward, is allocated) → `Ops approved` (operations approves; this is where the SAP
customer is created). The operations approver must be neither the maker (`createdBy`)
nor the checker (`verifiedBy`) — enforced in `customerOpsApprove` in `server/services/commands/customers.mjs`.

A LAS customer carries two separate identifiers:

- `customerCode` — LAS's own commercial identifier, allocated at checker verification,
  independent of SAP.
- `sapCustomer` — the SAP business partner number, allocated at operations approval.

LAS always works against SAP; there is no simulation mode. On operations approval,
`server/integrations/sap/customer.mjs` posts a deep-insert create to SAP's
`API_BUSINESS_PARTNER` service before the local transaction commits, and `sapCustomer`
becomes the real SAP business partner number SAP returns (or the number of an existing
partner, if one is adopted — see Idempotency below). A missing service or an unset
password (`SAP_DS4_100_NIIF_PASSWORD`) fails with a 503 error, as does SAP being
unreachable; the customer is not approved and no number is assigned locally.

Audit actions recorded for this: `SAP_CUSTOMER_CREATED` (customer created or an existing
one adopted), `SAP_CUSTOMER_FAILED` (logged server-side; the caller sees the HTTP
rejection), and `SAP_CUSTOMER_ORPHANED` (SAP committed the business partner but the
local LAS transaction did not — e.g. another request moved the customer, or a later
validation failed — so the real, permanent SAP business partner is recorded in the audit
trail even though no field on the customer record points at it).

### Customer requests (ZFS_SD_LASWEB, OData V4)

The Request customer account form's Send request is one `POST LasWebTP` row
(`server/integrations/sap/customer-requests.mjs`, `toRow`; read back by `rowToRequest`); see
`docs/SAP-PERSISTENCE-REQUIREMENTS.md` for the store and what its table cannot hold.

| Form (Customer step, Demat Account Details) | LasWebTP property |
|---|---|
| Demat ID | `demat_id` (16) |
| Depository Participant ID (DP ID) | `dp_id` (8) |
| Beneficial Owner Identification Number (BO ID) | `bo_id` (16) |
| Depository (CDSL / NSDL) | `depository` (4) |
| The request's status | `status` (2): `01` Pending on POST; the checker's PATCH writes `02` Approved (with `BusinessPartner`), `03` Rejected or `04` Reversed |

The properties are in `$metadata` since 2026-10-19, under the table's column names. The four demat
fields are optional; LAS sends them trimmed, without spaces, in capitals, and a blank as an empty
string. `status` takes the codes in `requestCodes.status` of `config/sap-customer-fields.json`
(confirmed 2026-10-19: `01` Pending, `02` Approved, `03` Rejected, `04` Reversed); a row with a
blank or unknown code is Approved when it has a `BusinessPartner`, else Pending.

Portal customer approvals are also recorded in `LasWebTP` with the SAP `BusinessPartner`. LAS
copies the portal's Demat Account Details to this row; if a row for that partner already exists
without them, the next portal SAP-customer sync fills only the blank Demat fields. Collateral
pledging reads the Demat ID from this row by `BusinessPartner`, not from the SAP business-partner
record or the portal directly.

The checker's actions (`server/controllers/customer-request-sap.controller.mjs`), each a `PATCH` of the
row with its ETag and `ChangedBy/Date/Time`:

| Action | From | Writes | Also |
|---|---|---|---|
| Approve (`customerRequestApprove`) | Pending | `status` 02, `BusinessPartner` | SAP creates the business partner first; the customer and maker are emailed |
| Reject (`customerRequestReject`) | Pending | `status` 03 | Reason required; emailed to the customer and written to the server log, not to SAP (no column) |
| Reverse (`customerRequestReverse`) | Approved | `status` 04 | Reason required (server log only); the business partner stays in SAP and on the row |

Return for correction and resubmit are still refused: the table has no remarks or history. A
rejected or reversed request no longer holds its PAN, so a fresh request for it can be sent. The email address
follows the same rule (2026-10-28): Send request, and a Reapply that changes the email, are refused while another
Pending, Returned or Approved request holds it (`Email eq '<lower case>'` on `LasWebTP`; LAS writes the column in
lower case), and the error points at the email field. The business partner
created on approval carries none of the demat fields: `API_BUSINESS_PARTNER` has no demat node.

### Customer documents (SAP DMS + ZAPI_FS_LAS_WEB_T017_O4, OData V4)

A customer request's supporting documents (Request customer account, step 3) are SAP's: each file is an
SAP DMS document, and a row of ZFS_LAS_WEB_T017 links it to the request
(`server/integrations/sap/customer-documents.mjs`; routes in `server/controllers/customer-document.controller.mjs`).
The same pattern as the LAS Application's sanction and drawdown documents (T015 / T016).

| Service (registry key) | What LAS does with it |
|---|---|
| `ZFS_SD_DMSCATEGORY` (`lasDocTypes`) | `GET DmsDocType?$filter=Category eq 'C67'`: the document types the form offers (C67 "Customer Documents": D01 PAN card, D02 Aadhaar card, D03 GST registration certificate, D04 Bank account proof, D05 CIN / certificate of incorporation, D06 Other supporting documents). The category is `defaults.CustomerCategory`. Read only; LAS keeps no list of its own |
| `ZFS_SB_ALMDMSDOC_O4_API` (`lasDms`) | `POST Document/SAP__self.Upload` {FileName, MimeType, Description, Content}; `Document(DocumentNumber='<25 digits>',DocumentVersion='nn')/SAP__self.CreateNewVersion`, `/SAP__self.GetOriginal()`, `/SAP__self.SetDeletionFlag`. Content is base64url **with** its `=` padding (without it the gateway drops the last bytes); the number is padded to 25 in URLs. DMS has no physical delete |
| `ZAPI_FS_LAS_WEB_T017_O4` (`lasCustomerDoc`) | Entity set `LasCustomerDocument`, key **RequestID** (the T009 request) + **DocNumber** (the DMS number, without leading zeros). LAS writes DocVersion, DocCategory `C67`, DocType `D01`..`D06`, Description (the type's name, 40), FileName (200, case kept), MimeType, FileSize, CreatedBy/Date/Time, ChangedBy/Date/Time. PATCH and DELETE send the row's `@odata.etag` as If-Match. DocDate and Comments are not used by LAS yet |

| Step | SAP calls | On failure |
|---|---|---|
| Upload (after Send request, one call per file) | DMS Upload, then `POST LasCustomerDocument` | A refused link flags the new DMS document for deletion; the request stays saved and the file is reported as not uploaded (Retry, or later from the request) |
| Replace (a returned request, or the record's Replace) | DMS CreateNewVersion of the stored version, then `PATCH` DocVersion and the file details | A refused PATCH flags the new version |
| View / Download | Read the link (only a document linked to this request), then GetOriginal of its DocVersion | 404 if not linked |
| Remove | `DELETE` the link, then SetDeletionFlag on every version 00..DocVersion | A flag that fails after the link is gone is a warning |

Rules: every document is optional (whatever `IsRequired` says; human, 2026-10-28); PDF, JPG or PNG, up to
5 MB each; D06 takes up to 3 files, every other type 1 (`services/customer-document-rules.mjs`); the MIME
type stored is the extension's. The upload routes take a body of up to 8 MB (5 MB as base64); every other
route keeps 3 MB. Any signed-in role lists, views and downloads; only `permissions.customerCreate`
(maker, admin) uploads, replaces and removes (403). Writes are refused (409) once the request is Approved
(02), Rejected (03) or has a business partner (an approval later reversed); a request returned for
correction (04, no business partner) can still change its documents. On this release SAP answers a GET on
the HTTP session that just did a PATCH or DELETE of a T017 row with 501; `client.mjs` drops the session and
reads again.

### Loan application pick lists (ZFS_LAS_SANC_2026_SRV)

The loan application's **Company code** and **Customer** dropdowns are read from SAP
(service `lasSanc`) each time the form opens, through `GET /api/sap/company-codes`
(`companyCodeSet`: `Companycode`, `Companyname`) and `GET /api/sap/business-partners`
(`businessPartnerSet`: `BusinessPartner`, `PartnerCategory`, `Name1`, `Name2`). These
are reads from SAP. There is no fallback list: an outage,
an SAP error or an unexpected response shape shows under the field and blocks the save.
The service implements no `$top`, `$filter` or single-entity GET (501), so each lookup
reads the whole set.

Customer type follows `PartnerCategory`: `1` Individual, `2` Organization. The form
submits the BP number as `partner` and `loanType: "LAS"` (stored as product LAS01).
Before `proposalCreate` runs, `prepareApplication` (`server/integrations/sap/lookups.mjs`)
re-reads both lists and confirms the company code and partner; the partner's name and
type are taken from SAP, never from the request. The application is then raised
against the LAS customer whose `sapCustomer` equals that BP. If there is none, a
`Draft` customer carrying the BP number is created (audit `customerLinkedFromSap`); its
KYC must be completed before the application passes stage 40, and its operations
approval adopts the existing BP rather than creating another.

**The SAP write path has now been exercised against DS4 with a real write.** See "Live
verification, 2026-09-23" below. Automated tests still run against a local fake SAP
server (`tests/helpers/fake-sap.mjs`); the live run was manual and is deliberately not
repeatable in CI, because each run creates a permanent business partner.

### Checker's Approve → SecurityDeal, Facility, LasSanction (OData V4)

The maker's save creates no facility, and the application has no Sanction No until a
checker approves it. The checker's **Approve** in the application pop-up (any pending
application, Status 01) runs three SAP stages, strictly in order, each
only after the one before has succeeded (`approveApplication` in
`server/integrations/sap/facility.mjs`):

1. **SecurityDeal** (`trmSecDeal`, `security-deal.mjs`): one POST per collateral line.
   Mapping: company code, the security's product type and class, the borrower's BP as
   `Partner`, quantity → `NumberOfUnits`, collateral value (per unit) → `Price`, total
   value (quantity × collateral value) → `PaymentAmount`, the approval date for the four
   dates. `TransactionType`, `SecuritiesAccount` and `ValuationClass` come from the
   service's `defaults` in `config/sap-services.json` (`100` purchase, `1000`, `3`; confirmed 2026-10-06).
   Right after each deal, its collateral line (`LasSanctionCollateral`, ZFS_LAS_WEB_T003,
   key CompanyCode + SrNo + Security) is PATCHed with If-Match from SAP's 201:
   `PurCoCode` ← `CompanyCode`, `PurPrdType` ← `ProductType`, `PurTransaction` ←
   `FinancialTransaction`, `Quantity` ← `NumberOfUnits` (all four writable; verified on
   `$metadata` 2026-10-06). A 412 is retried once with a fresh ETag. A line whose
   `PurTransaction` SAP already holds is skipped (never a second deal). A line that fails
   does not stop the others; the stage then fails with a ✓/✗ summary of every line, and
   the next Approve reuses the deals made, repeating only a line write that failed.
2. **Facility** (`trmFac`): SAP's generated `FinancialTransaction` is the Sanction No.
   The application's Fee/Charges are posted on it, then the same service **settles** it:
   `POST Facility(CompanyCode='…',FinancialTransaction='…')/com.sap.gateway.srvd_a2x.zfs_sd_trmfac.v0001.Settle`
   with `{}` (`BAPI_FTR_FAC_SETTLE`, added 2026-10-28), so `ActivityCategory` goes from `10`
   (contract) to `20` (settled) and the facility can carry drawdowns. SAP's answer to a
   second settlement, `T4/018` "Settlement already carried out", counts as settled, so a
   retry never settles twice. A refused settlement fails the approval
   (`SAP_FACILITY_SETTLE_FAILED`); the next Approve reuses the facility and only settles it.
3. **LasSanction** (`lasSanction`): the application's row is PATCHed with that Sanction
   No and Status `02`. The `Sale*` fields of the lines stay blank. The Sanction details
   show each line's transaction number.

All three happen before the local transaction, and only after the approval has passed
every LAS check (checker role, four eyes, eligible collateral) on a throwaway copy. Each
service fetches its own CSRF token and session cookie (`client.mjs`). The browser never
holds SAP credentials and never sends a Sanction No or status. A failed stage stops the
approval: LAS saves nothing, and the checker sees "SecurityDeal creation failed", "Facility
creation failed" or "LAS Sanction update failed" with SAP's own message. What SAP already
created is kept on the application (`sapApproval`) and reused by the next Approve, so a
retry creates no second deal or facility. No POST is retried automatically. On success
the application moves to stage 31 and the checker sees "Successfully Approved / Sanction
No: …". No Sanction No is ever assigned locally. Audit:
`SAP_SECURITY_DEAL_CREATED`, `SAP_SECURITY_DEAL_FAILED`, `SAP_FACILITY_CREATED`,
`SAP_FACILITY_FAILED`, `SAP_LAS_SANCTION_FAILED`, `SAP_FACILITY_ORPHANED`.

Mapping: company code → `CompanyCode`; BP → `Partner`; start date → `StartTerm`,
`ContractDate` and `CreditLineValidFrom`; end date → `EndTerm`; requested amount →
`CreditLineAmount`; `Currency` `INR`; loan type LAS → `ProductType` `LAS` (Facility - Loan
Against Sec, category 560), `TransactionType` `100` ("Loan Application (Sanction)"), configurable as
`trmFac.defaults.ProductType` in `config/sap-services.json`. Since 2026-10-14 the API accepts FAC and LAS
(`ZCL_FS_TRM_FAC_QUERY=>is_supported_product`, used by its create, read, update and delete, and by the
list query) and refuses every other category-560 type, `PSL` included, with `ZFS_TRM_MSG/060` ("only FAC,
LAS"). Penal interest, collateral, LTV and max loan have no property or related entity in
the service and stay on the LAS application only.

**Valuation class.** SAP requires `VTBFHA-RCOMVALCL` (the API's `ValuationClass`) and,
when it is not sent, derives it from the partner; with no derivation procedure the
facility is refused ("no derivation procedure found for partner …"). Since 2026-10-06
every LAS facility is sent `ValuationClass` `006` (long term), `FACILITY_VALUATION_CLASS`
in `facility.mjs`.

**Open item: payment details.** SAP also refuses a facility with "no payment details
entered for transaction". The service has no payment property, so this is SAP setup:
standing instructions on the business partner (role TR0151), or defaults filled inside
ZFS_SD_TRMFAC.

### Collateral master maintenance (ZFS_SD_TRMSECCLASS, OData V4)

The Collateral master maintenance tab lists TRM security classes; "New collateral" and
Edit open the form in the shared form dialog, as "New application" does. Classes are
created, changed and deleted directly (no maker-checker) through service `trmSecClass`
(`server/integrations/sap/security-class.mjs`). The product type decides the entity set:
`Stock` (category 010), `InvestmentCertificate` (020) or `Bond` (040). SAP numbers the
class (`SecurityClass`). Creates, updates and deletes always go to SAP; if SAP is not
configured or unreachable they are refused.

- Product types come from ZFS_SD_TRMMASTER (service `trmMaster`, read-only): its
  `ProductType` rows of categories 10, 20 and 40, shown with `ProductTypeName`.
- ISIN is checked to ISO 6166 (country letters, nine characters, Luhn check digit) on the
  form and again on the server.
- `ShortName` (required, 15 characters) is the first 15 characters of the long name, as
  on the DS4 classes, and the form shows it. `Quotation` `2` (per unit) is sent on
  create: SAP requires it, and it is the value almost every DS4 class carries.
- ISIN and LTV %: for a **Bond** or **InvestmentCertificate** they are SAP's. Since
  2026-10-01 both entities have `Isin` and `Ltv`, kept in `ZFS_LAS_WEB_T002` (the LAS collateral table, keyed by class id). LAS sends both
  on create and update and reads them back from SAP. A bond without a T002 row answers
  `Isin ""` / `Ltv 0`. `Ltv` cannot be `$filter`ed ("The database column 'LTV' is
  unknown"), so LAS filters after reading. Stock has no such property.
- The list shows **only the classes that have a row in `ZFS_LAS_WEB_T002`** (2026-10-01).
  For bonds SAP applies this itself: the Bond set returns only class ids present in T002
  (`ZCL_FS_TRM_SECCLASS_QUERY`). For investment certificates LAS filters.
  Bond and InvestmentCertificate are read, and a class counts as having a row when SAP answers a non-blank `Isin`
  or a non-zero `Ltv`. A T002 row holding neither cannot be told apart from no row. "New
  collateral" offers the `ZFS_SD_TRMMASTER` `ProductType` rows of categories **20 and 40**
  (investment certificates and bonds), and both write their T002 row on create and update.
- Of those, the bonds whose row holds an LTV (`lendable`) are the loan application's
  collateral lines, at that LTV.
- DELETE is a logical deletion: SAP sets `Status` 0 → 2 and keeps the class, so the list
  leaves status-2 classes out.

Live-verified on 2026-09-30: security class **200244** (Bond, 22B) was created, updated
and deleted through the application's own API.

### Loan application record (ZFS_SD_LASSANCTION, OData V4)

Service `lasSanction` (`server/integrations/sap/loan-sanction.mjs`): one row of
`ZFS_LAS_WEB_T001` per application, keyed by `CompanyCode` + `SrNo`. SAP draws `SrNo`
from number range `ZFS_LAS01`. Every application save writes this row; the Sanctions tab
always reads SAP.

| LAS event | SAP call | When |
|---|---|---|
| Application saved (`proposalCreate`) | `POST LasSanction`; SAP's `SrNo` is stored as `sapSrNo` | Before the transaction. A refusal refuses the save (`SAP_LAS_SANCTION_FAILED`) |
| Every stage change (`proposalAdvance`) and rejection (`proposalReject`) | `GET` for the ETag, then `PATCH` with `If-Match` | After the commit. A refusal leaves the stage saved, returns a `warning` and audits `SAP_LAS_SANCTION_SYNC_FAILED` |
| Delete application (`proposalDelete`, maker, stage 10/20, no collateral recorded) | `GET` for the ETag, then `DELETE` with `If-Match`; a 404 counts as gone | Before the transaction |
| Sanctions tab (`GET /api/sanctions`) | `GET LasSanction` (all pages) | Joined to the LAS application by company code + `SrNo` for LAN, term, rate and utilisation |

Mapping: `Status` is `01` on create and is never changed by LAS (no other ZDE_LAS_STATUS
values are defined yet). `CustomerCode` is the BP, `CustomerName`/`CustomerType` come from
SAP's partner list, `PenalInterest` is penal charges, `LoanType` is `LAS`, and
`RequestedAmount` is the requested amount. `SanctionNo` is the facility number set at
approval. `CollateralValue`, `MaxLoanAmount` and the blended `LtvPct` are always sent.
Every collateral line is a row of `ZFS_LAS_WEB_T003`: the child entity
`LasSanctionCollateral` (key `CompanyCode`, `SrNo`, `Security`), created with
`POST LasSanction(...)/_Collateral` (`Security`, `Quantity`, `CollateralValue`, `LtvPct`,
`MaxLoanAmount`, `Currency`) right after the header. The header's own `CollateralType` /
`Security` / `Quantity` stay blank. Deep insert is refused on this gateway (virus-scan profile
`/IWBEP/V4/ODATA_UPLOAD` inactive), hence one POST per line. A refused line deletes the header
again, so the save is refused whole. Deleting the header deletes its lines, and the Sanctions
tab reads them with `$expand=_Collateral`. Amounts always travel with
`Currency`, or SAP refuses them. If the local save fails after SAP created or deleted the
row, LAS logs and audits `SAP_LAS_SANCTION_ORPHANED`.

Observed on DS4/100: SAP stores `CustomerCode` without leading zeros (`700000046`) and
upper-cases `CustomerType` (`ORGANIZATION`).

Live-verified on 2026-10-01 with T003 lines: header 10000009 plus 2 lines (200245, 200246) read
back with their stamps, PATCH, then DELETE with the lines cascading (T003 empty again). Earlier,
through LAS's own integration code: POST → `SrNo` 10000004,
list read, PATCH with If-Match (`SanctionNo`, name changed, `Status` kept `01`), DELETE,
and a second DELETE answered "already gone". The table was empty again afterwards.

### Customer receipts (ZAPI_FS_LAS_WEB_T007_O4, OData V4)

Service `lasReceipt` (`server/integrations/sap/receipt.mjs`): one row of `ZFS_LAS_WEB_T007`
per receipt, entity `LasWebReceipt`. Every receipt list on the Collections page reads it.

| LAS event | SAP call | When |
|---|---|---|
| Maker's Submit for Approval (`receiptSubmit`) | one `POST LasWebReceipt` per row; SAP's `SrNo` is the Receipt No. | Before anything else, after the whole submission passed LAS's checks. A refused row DELETEs the rows already made, so SAP keeps all of the submission or none |
| Checker's Approve / Reject (`receiptApprove`, `receiptReject`) | `GET` for the ETag, then `PATCH` `Zstatus` `02` / `03` (+ `Remark`, the rejection reason), `ChangedBy/Date/Time`; a 412 is retried once | A row SAP already holds as decided is refused |
| Any read (`GET /api/state`) | `GET LasWebReceipt` (all pages) | Joined to the application of its sanction and the drawdown of its TRM deal |

Key (all eight are the key; the BO's `semanticKey`): `CompanyCode`, `CustomerNo` (the BP),
`ProductType` (`lasReceipt.defaults.ProductType`, `LAS`), `SanctionNo` (the facility, blank when
none), `CollateralID` (always blank), `DisbursementNo` (the drawdown's TRM deal, the Interest Rate
Instrument its approval made; blank when none), `ZrecDate` (Receipt Date), `SrNo`. **`SrNo` is
SAP's**: early numbering from number range `ZFS_LAS03` interval `01` (10000000–99999999, one
interval, no sub-object, so unique across company codes), added to the BO on 2026-10-14.
Fields: `UtrType`, `UtrNo` (22), `Zpurpose`, `Amount`, `Currency`, `Zstatus` (`01` pending, `02`
approved, `03` rejected — the same `ZDE_LAS_STATUS` as LasSanction), `Remark`.

- **`Amount` is a 13-character string**, not an amount: the column is typed `TB_RFHA` (a
  transaction number, conversion exit ALPHA). LAS always sends two decimals (`"1234.50"`), which
  ALPHA leaves alone, so a receipt is at most 9,999,999,999.99. Open with the SAP team: the column
  should be an amount with a currency reference (`ZbAmt` and `ZrefundAmt` have the same type).
- **Who made and decided it** are LAS users: SAP stamps none of `CreatedBy`/`ChangedBy`, so LAS
  writes the maker and the checker (SAP upper-cases them; LAS reads them back lower-case). That is
  what the four-eyes rule compares after a reload.
- `SanctionNo`, `DisbursementNo` and `CustomerNo` are ALPHA: SAP answers them without leading
  zeros, and LAS compares them unpadded.
- Allocation (`ZallcNo`, `ZaFull`, `DocumentNo`) and refunds/cancellations are not sent; allocating
  a receipt is refused until SAP holds dues.

Live-verified on 2026-10-14 through LAS's own server: receipt **10000000** (company code 9990,
BP 700000461, sanction 100049, TRM deal 70000010, ₹1,234.50) was submitted by the maker, read
back, refused to the maker's own approval and to a second approval, approved by the checker
(`Zstatus` 02, `ChangedBy` CHECKER), then deleted. T007 was empty again afterwards; number
10000000 of `ZFS_LAS03` is used.

### Dues and their allocation (ZAPI_FS_LAS_WEB_T008_O4, OData V4)

Service `lasAllocation` (`server/integrations/sap/allocation.mjs`): `ZFS_LAS_WEB_T008`, entity
`AllocationItem`. SAP writes one row per flow of a TRM deal when the deal is made; a *due* is a
deal's flows falling due on one date, without money paid out (flow category 10, e.g. 1106).

How a receipt (T007) links to a flow (T008), for fetching the dues and for which receipt may
pay which flow (human, 2026-10-14):

| T007 `LasWebReceipt` | T008 `AllocationItem` | Notes |
|---|---|---|
| `CompanyCode` | `Zbukrs` | |
| `CustomerNo` | `Zcustomer` | SAP matches nothing on `Zcustomer` with `eq`, padded or not (2026-10-14): LAS sends `contains(Zcustomer,'<BP>')` and compares exactly itself |
| `DisbursementNo` | `ZdisburseRfha` | The drawdown's TRM deal |
| `SanctionNo` | `ZsanctionNo` | Added to T008 **as a key field** on 2026-10-14 (`TB_RFHA`). Blank on every row SAP made before, so the sanction filter also takes the sanction's drawdowns' TRM deals: `(ZsanctionNo eq … or ZdisburseRfha eq …)`. SAP's ABAP that writes T008 must fill it at insert, ALPHA to 13 digits (a key cannot be changed afterwards) |

The checker's **Allocations** page follows the SAP prototype the human gave on 2026-10-14
(the screen "Reciept Allocaiton HTML" and its ABAP `ZFS_LMSDEMO_R007`): pick receipts and a
Key Date, preview the **waterfall**, confirm. Rules (`server/services/allocation-waterfall.mjs`,
shared by the preview and the posting):

- **Dues:** open (`Zamt − ZaAmt > 0`), due on or before the Key Date. They are paid in order
  of due date, then sanction, then disbursement, then priority (`lasAllocation.defaults.FlowPriority`:
  1200, then 1120, then the rest at 99), then largest amount first.
- **Receipts:** approved, something left, received on or before the Key Date, and not
  cancelled or written off (`ZcancFlag`, `ZcancApp`, `ZwriteOff`). Oldest first, then by
  number. A sanction's receipts come before customer-level ones; customer-level receipts are
  only used in a customer run.
- **Scope:** a receipt pays only its own sanction, and only its own disbursement when it names
  one. A one-disbursement run uses only the receipts tagged to that disbursement.
- **Charge plus GST:** a charge and its CGST / SGST / IGST (`GstFlowTypes`: 1916 / 1917 / 1915)
  falling due on one date are drawn together. Paid in full, each row gets its own balance.
  Paid in part, each GST row gets 9% (at most its balance) and the charge the rest; any surplus
  on the charge goes back to the receipts that paid it.
- **Bulk:** the selected receipts make one run per sanction and disbursement, plus one per
  customer for customer-level receipts. Sanction runs are posted before customer runs.
- **Deliberate differences from the ABAP:**
  - It pays a date's later-priority dues before its first one when there is no GST
    (`lt_grp_rows`). LAS follows its stated rule instead: lowest priority first.
  - It splits a GST draw across the rows proportionally, which can attribute a paisa more to a
    receipt than it gave. LAS takes each row's share from the receipts in turn.

| LAS event | SAP call | When |
|---|---|---|
| The page, on Company Code + Key Date (`GET /api/sap/allocation-book`) | `GET AllocationItem?$filter=Zbukrs eq … and ZdueDate le <key date> and ZaFull eq false`, all pages; flow types from `ZFS_SD_TRMMASTER FlowType` (category 10, money paid out, is left out) | The preview runs on these dues in the browser |
| Checker's Confirm Allocation (`allocationPost`, checker / admin) | For each run, read again: the book, and `GET LasWebReceipt`. Work the waterfall out again, then post each due. **1.** `GET AllocationItem?$filter=<key fields>`: the due is posted only if `ZaAmt` is still what was read. **2.** For each receipt that pays it, `GET LasWebReceipt(<key>)`: only if its remainder is still what was read. **3.** `PATCH AllocationItem(<key>)` with `ZaAmt` (cumulative), `ZbAmt` (`Zamt − ZaAmt`), `ZaFull`, `Zcurr`, `ZrecNo` / `ZrecDate` (the latest receipt), `ZallocDate`, `ChangedBy/Date/Time`. **4.** `PATCH LasWebReceipt(<key>)` with `ZbAmt`, `ZaFull` for each receipt | **Moved meanwhile:** a due whose data changed in SAP is skipped and named, and the run goes on. **Receipt refused after the due was updated:** the due's own updates are reversed. **SAP refusing a due:** its run stops. **Nothing posted at all:** the command fails with SAP's reasons. **One run at a time** per company code (409) |
| Any read (`GET /api/state`) | `GET AllocationItem?$filter=ZrecNo ne '0'` (an amount cannot be filtered: SAP wants its blank currency with it) | The Allocated tab: the dues receipts paid. A failure leaves it empty |

Semantics (the prototype's, adopted 2026-10-14, superseding "ZaAmt = latest allocation only"):
- **T008 flow:** `Zamt` is the flow's scheduled amount. `ZaAmt` is **everything allocated to
  it so far**; what remains is `Zamt − ZaAmt`. `ZaFull` (`X`) is set once nothing remains.
  **Since 2026-11-03** `ZbAmt` is signed, `ZaAmt − Zamt`: negative while short, positive for an
  advance (a receipt's excess parked on the last due it paid, carried to the next dues of its
  sanction first in every run and by a daily job). LAS still works it out from `ZaAmt` and
  `Zamt`. SAP's side: `docs/abap/ZBP_FS_LAS_WEB_T007-signed-balance.md`.
- **T007 receipt:** its remainder is `LasWebReceipt.ZbAmt` (a two-decimal string, like
  `Amount`) and `ZaFull`. A receipt with `ZaFull` is *Allocated*.
- **History:** a flow names only the latest receipt that paid it (`ZrecNo`).

Not in DS4, so not done:
- the prototype's allocation register (`ZFS_LMSDEMO_T009`, one row per receipt per due);
- its Allocation ID number range;
- the FI document (commented out in the prototype's own posting too);
- the refund flag on a sanction's receipts after its end date (the codes, `c_refund-pending`,
  were not given).

**Open with SAP (2026-10-14), so allocation fails today with SAP's own error:**

- **Likely cause found 2026-10-14:** `ZCUSTOMER` has data element `TB_RFHA` (13 characters, ALPHA) but holds the 10-character BP as written (`0700000461`); `contains(Zcustomer,'0700000461')` matches, `'0000700000461'` does not. So every `eq` and key literal is converted to 13 digits and never matches. Fix: data element `BU_PARTNER` (SE14 adjust), or the writer stores it ALPHA to 13.
- The key has eleven fields since `ZsanctionNo` was added; LAS sends all of them.
- `AllocationItem` cannot be read or changed by its key: `GET AllocationItem(<key>)` answers 404
  "Resource not found for entity 'ZC_FS_LAS_WEB_T008'" for every key form tried, and `PATCH`
  answers 404 "Unspecified provider error". `Zcustomer eq '<BP>'` also finds nothing while
  `contains(Zcustomer,'<BP>')` does: the key or its conversion on `Zcustomer` looks wrong.
- `Zcurr` is blank on every row, yet SAP requires it with an amount; LAS sends `INR`
  (`lasAllocation.defaults.Currency`).
- `LocalLastChangedAt` is null on every row, so the ETag is one placeholder for all rows and
  cannot detect a concurrent change in SAP.

### DPD / Ageing Report (reads ZAPI_FS_LAS_WEB_T008_O4 and ZFS_SD_TRMMASTER)

`GET /api/reports/dpd?keyDate=&customer=&disbursement=&testRun=true`
(`server/controllers/report.controller.mjs`, `server/services/dpd-report.mjs`) is LAS's port of
the SAP GUI prototype `ZFS_LMSDEMO_R009` (FORM `build_final`) and its sapevent `dpd_generate`.
It reads every `AllocationItem` (no `$filter`, so the `Zcustomer` key problem above does not
affect it) and the flow categories, and matches Customer No. and Disbursement No.
(`ZdisburseRfha`) in LAS, leading zeros or not.

| Prototype (`ZFS_LMSDEMO_*`) | LAS |
|-----------------------------|-----|
| T007 schedule: `ZDISB_NO`, `ZFLOW` 1120 / 1200, `ZDUE_DATE`, `ZAMT`, `ZA_AMT`, `ZA_FULL`, `ZREC_DATE` | T008 `AllocationItem`: `ZdisburseRfha`, flow categories 11 / 12 / 13 (principal: 1108 and 1120 in DS4) and 20 (interest: 1200), `ZdueDate` (or `ZpayDate`), `Zamt`, `ZaAmt`, `ZaFull`, `ZrecDate` |
| T005 `KONTRH` (customer, through the sanction) | T008 `Zcustomer` |
| T001 `CLIENT_NAME1/2` | the workspace customer whose `sapCustomer` matches |
| T010 bands (`DAYS_FROM`, `DAYS_TO`) | `config/dpd-policy.json` (T010 has no OData service) |
| Test Run off: `save_results` writes T012, T013, `VTBFHA-ZASSET_CLASS` | refused with 501: no service exposes those tables |
| T012 / T013 "Overall Portfolio Insights (All-Time)" | not shown: not readable |

Verified live 2026-10-15 (read only): at Key Date 15-10-2026 one disbursement qualifies
(70000014: principal flow 1108 of ₹100 due 14-10-2026 unpaid → DPD 1, SMA-0); at 31-03-2027 ten,
all NPA; no duplicates; totals reconcile with the rows; each filter, with leading zeros, matches.

Where LAS corrects the prototype (every principal flow rather than 1120 alone, DPD from the
oldest unpaid due, the unpaid remainder rather than the whole scheduled amount, the receipt
date applied to amounts too), and the matching
ABAP changes, are in `docs/abap/ZFS_LMSDEMO_R009-dpd-changes.md`.

**Needed from SAP to complete it:** an OData service on T010 (so the bands, including
Substandard, Doubtful-1/2/3, Loss, are SAP's rather than a copy); a write service for T012 /
T013 and the asset class (for a final run); a read service on T012 / T013 (for the all-time
insights).

## Collateral pledging is not in SAP (2026-11-03)

Between the Sanction Maker and the Sanction Checker, TPI pledges a new application's collateral. Nothing of it is written to SAP or stored by LAS, and the T001 Status (ZDE_LAS_STATUS) is untouched: TPI's pledging API is the store, keyed by CompanyCode + the T001 SrNo (sent in TPI's SanctionNo). The checker's Approve, Reject and Pushback are refused before any SAP write unless TPI holds the application as Pledged. See [COLLATERAL-PLEDGING.md](COLLATERAL-PLEDGING.md).

## Verified target system

```
https://vhnlqds4ap01.sap.niififl.in:44300/sap/opu/odata/SAP/API_BUSINESS_PARTNER
NIIF DS4, client 100, OData V2, basic auth, self-signed TLS
```

Configured in `config/sap-services.json` as service `bp`. Authentication is basic, as
technical user `FS_DEV3`, with the password read from `SAP_DS4_100_NIIF_PASSWORD` and
never stored in the repository (`server/integrations/sap/client.mjs`). TLS verification is off
(`tlsVerify: false`) because the host presents a self-signed certificate.

### Reachability

The hostname `vhnlqds4ap01.sap.niififl.in` resolves only through a `hosts` entry
pointing at `10.40.1.33`, and only while the NIIF VPN tunnel is up. Off the tunnel,
every request to this service reports HTTP status 502 (`server/integrations/sap/client.mjs` treats 502 as
the sole "request never completed" status — every other status means SAP answered).
There is no simulation fallback when the tunnel is down; a request off the VPN simply
fails and the action is refused.

## Probe findings, 2026-09-22

A read-only probe of DS4/100 established the following, copied from spec section 1.1 of
the design that produced this task:

- `A_Customer` is declared `sap:creatable="false"` in the service metadata. A customer
  cannot be created directly; it exists only as a deep insert on `A_BusinessPartner`
  through the `to_Customer` navigation property, with `to_CustomerCompany` nested inside
  that.
- Customer role: `FLCU00`.
- Business partner grouping / account group for organisations: `7000`.
- Company code: `1000`.
- Reconciliation account: `106040`.
- Tax types: PAN as `IN2`, GSTIN as `IN3`.
- No bank node is sent. LAS holds demat account details for a customer, not a bank
  account, so there is nothing to map to `to_BankDetail`.
- No sales-area data is sent. These are FI-only customers; the design does not create a
  sales view.

**`1000` (company code) and `106040` (reconciliation account) are observed values read
back from DS4 on the probe date. They are not an approved FI design.** They are recorded
here, and in a comment at the top of `server/integrations/sap/customer.mjs`, so that anyone reviewing
a live create knows to treat them as provisional pending FI sign-off, not as a
finance-approved chart-of-accounts mapping.

## Live verification, 2026-09-23

An organisation customer was created end to end through the product itself — maker
creates, checker verifies, operations approves — with the NIIF tunnel
up. Nothing was posted by hand; the write was the application's own `customerOpsApprove`.

| | |
| --- | --- |
| LAS customer | `CUS-2D3A987E` · Fourth Signal Test Trading Pvt Ltd · `LASC-000005` |
| SAP business partner | **700000655** (category `2`, grouping `7000`) |
| Roles | `FLCU00` |
| Company code | `1000`, reconciliation account `106040` |
| Tax | `IN2` = `AAACF0601K` |
| External id | `BusinessPartnerIDByExtSystem` = `CUS-2D3A987E`, as LAS wrote it |
| Created by | `FS_DEV3` |

Sequence observed in the server log: dedupe `GET A_BusinessPartner` (200, no rows) → CSRF
fetch (200) → deep-insert `POST A_BusinessPartner` (201 in 3.8 s). The record was then
read back from SAP — business partner, roles, customer company and tax number all match
what was sent. That partner is permanent: SAP can block or archive a business partner,
never delete one.

Two earlier attempts in the same session failed at the dedupe query with a transport
failure (502, logged as "did not complete") while a standalone probe from the same machine
succeeded seconds later, so the tunnel drops intermittently. LAS behaved as the contract
requires: it refused to read "the query failed" as "the customer does not exist", created
nothing, and recorded `SAP_CUSTOMER_FAILED` for both attempts. A retry then created
exactly one partner.

## Payload shape

Built by `buildCustomerPayload` in `server/integrations/sap/customer.mjs`:

- `BusinessPartnerCategory`: `"1"` for an individual, `"2"` for an organisation.
- `BusinessPartnerGrouping`: the organisation grouping `7000` for organisations; for
  individuals, see "Open item 1" below — creation of individuals is refused before
  this is ever sent.
- Name: `FirstName`/`LastName` for an individual; for an organisation, the name is split
  across the four 40-character `OrganizationBPName1..4` fields SAP provides.
- `SearchTerm1` and `BusinessPartnerIDByExtSystem`: both set to the LAS customer id,
  truncated to 20 characters (SAP's cap on that field) — see Idempotency below.
- `CorrespondenceLanguage`: `"EN"`.
- `to_BusinessPartnerRole`: role `FLCU00`.
- `to_BusinessPartnerAddress`: country `IN`, `Region` from `regionFor(state)` (see
  "Open item 2" below), city, postal code, street, plus one default email and one
  default mobile number.
- `to_BusinessPartnerTax`: PAN under `IN2`, and GSTIN under `IN3` when present.
- `to_Customer.to_CustomerCompany`: `CompanyCode: "1000"`,
  `ReconciliationAccount: "106040"`.

## Idempotency and failure contract

The LAS customer id travels in `BusinessPartnerIDByExtSystem` (truncated to 20
characters, the same truncation on both the write and the dedupe-query side, so a
mismatch can never make the query silently miss a match that exists). Before every
create, `findByExternalId` queries `A_BusinessPartner` filtered on that field:

- No match → proceed to create.
- Exactly one match → adopt it; report the existing SAP business partner number rather
  than creating a duplicate.
- More than one match → throw. The idempotency design assumes at most one business
  partner per LAS id; if that invariant has already been broken (a hand-created BP, or a
  partially completed earlier run), LAS refuses to guess which one is correct and names
  all of them in the error.
- The dedupe query itself failing (any non-200, including a transport-level 502) also
  throws, rather than being treated as "no match" — letting a failed check fall through
  to a create would duplicate customers whenever SAP was merely unreachable.

On a create call, status 201 is success. Status 502 (the request never completed) is
handled by re-querying `findByExternalId` rather than by blindly reposting — SAP may
have committed the create even though the response was lost, and a blind retry could
create a duplicate business partner. If that re-query also finds nothing, the create is
reported as failed with a note that the customer may already exist and should be
verified before retrying. Any other status is reported using the human-readable message
SAP returns (or a generic message pointing at `/IWFND/ERROR_LOG` if SAP's error body has
no readable message).

A per-process, in-memory claim (`inFlight` in `server/integrations/sap/customer.mjs`) prevents two
overlapping approval requests for the same customer from both reaching SAP — for
example a double-click on a slow SAP call. This is deliberately not a persisted lock:
LAS runs as a single Node process, and an in-memory claim clears itself on restart
instead of needing its own expiry logic. If LAS is ever run as more than one process,
this must become a database-level claim.

## Open item 1: individual customers cannot be created in live SAP

Of the 22 natural-person business partners observed on DS4, none carries a customer
role. That means there is no observed `BusinessPartnerGrouping` for an individual
customer to copy — unlike the organisation grouping `7000`, which is directly observed.

`server/integrations/sap/customer.mjs` defines `PERSON_GROUPING = "3000"` as an inference (the
grouping natural-person business partners use generally, and what a sibling application
uses for individual *vendors* — a different role) and a separate flag,
`PERSON_GROUPING_CONFIRMED = false`. `createCustomer` checks this flag before any
network call and refuses outright for `customer.type === "Individual"` with a 501 error
naming this document. Organisation customers are unaffected.

A read of DS4 on 2026-09-23 sharpens this gap rather than closing it: of the natural-person
business partners on that system, those in grouping `3000` carry `FLVN00` — the vendor role
the sibling DSA application creates, and the precedent behind the `3000` inference — and the
only person outside that grouping carries a treasury role. No natural person on DS4 carries
`FLCU00`. The DSA precedent is therefore evidence that `3000` is a working grouping for a
*person*, not that it is the right one for a person who is a *customer*: the customer account
group SAP derives from the grouping is what settles that, and it is FI configuration rather
than something a caller can assert.

**What closes this:** SAP business partners can be blocked or archived but never
deleted, so creating an individual customer under a guessed grouping is not reversible.
Closing this requires the SAP team to confirm the correct `BusinessPartnerGrouping` for
an individual FI customer on DS4/100. Once confirmed, the one-line change is setting
`PERSON_GROUPING_CONFIRMED = true` in `server/integrations/sap/customer.mjs` (and updating
`PERSON_GROUPING` first if the confirmed value differs from `3000`).

## Open item 2: `config/sap-regions.json` is incomplete by design

`Region` on the SAP address is an SAP T005S region key, **not** a GST state code —
Maharashtra is `13` in SAP and `27` in a GSTIN. `config/sap-regions.json` maps LAS's
free-text state field to these SAP keys. It was first seeded with nine states observed in
live DS4 address data, and on 2026-11-26 completed from the T005S rows for country IN
(every state and union territory with a name in T005U, plus alternative spellings such as
Odisha/Orissa). Keys 28, 29 and 37 have no name in T005U and the city-style keys
(A1–A4, AMB, BAN, BOM, …) are not states, so those are not mapped.

A state not in the file fails loudly (`regionFor` throws a `DomainError`) rather than
defaulting to something — a wrong region would silently land master data in the wrong
tax jurisdiction. A customer in an unlisted state cannot be created in SAP until someone
adds that state's key from T005S.

Delhi is mapped to `30`, as T005S names it (`33` is Chhattisgarh there). DS4 address data
once showed both `30` and `33` against Delhi city names; FI has not confirmed which of
those older addresses was correct, but `33` cannot be Delhi's key.

## Official documentation consulted

The authoritative source for the payload shape above was the target service's own
`$metadata` on DS4/100, read during the probe, not published SAP documentation. No
create has been exercised against DS4 in this application; where behavior above depends
on how SAP responds to a real write (for example the exact idempotency and 502
semantics), it is inferred from `server/integrations/sap/client.mjs`'s general transport contract and from
the equivalent, already-write-tested vendor-creation path in the sibling DSA
application, not from a write performed by this application.
