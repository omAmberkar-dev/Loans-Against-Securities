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

`SAP_MODE` controls what operations approval does:

- `simulation` (the default) — `sapCustomer` is stamped locally as `SIM-C-<id>`. No
  network call is made.
- `live` — `server/integrations/sap/customer.mjs` posts a deep-insert create to SAP's
  `API_BUSINESS_PARTNER` service before the local transaction commits, and `sapCustomer`
  becomes the real SAP business partner number SAP returns (or the number of an existing
  partner, if one is adopted — see Idempotency below). `live` without a configured
  service or an unset password fails with a 503 error; it never silently falls back to
  simulation.

Audit actions recorded for this: `SAP_CUSTOMER_CREATED` (customer created or an existing
one adopted), `SAP_CUSTOMER_FAILED` (logged server-side; the caller sees the HTTP
rejection), and `SAP_CUSTOMER_ORPHANED` (SAP committed the business partner but the
local LAS transaction did not — e.g. another request moved the customer, or a later
validation failed — so the real, permanent SAP business partner is recorded in the audit
trail even though no field on the customer record points at it).

### Loan application pick lists (ZFS_LAS_SANC_2026_SRV)

The loan application's **Company code** and **Customer** dropdowns are read from SAP
(service `lasSanc`) each time the form opens, through `GET /api/sap/company-codes`
(`companyCodeSet`: `Companycode`, `Companyname`) and `GET /api/sap/business-partners`
(`businessPartnerSet`: `BusinessPartner`, `PartnerCategory`, `Name1`, `Name2`). These
are reads, so they go to SAP in both `SAP_MODE`s. There is no fallback list: an outage,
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

**The live path has now been exercised against DS4 with a real write.** See "Live
verification, 2026-09-23" below. Automated tests still run against a local fake SAP
server (`tests/helpers/fake-sap.mjs`); the live run was manual and is deliberately not
repeatable in CI, because each run creates a permanent business partner.

### Loan application → SAP facility (ZFS_SD_TRMFAC, OData V4)

The maker's save creates no facility, and the application has no Sanction No until a
checker approves it. The checker's **Approve** in the application pop-up (stage 30,
sanction approval) then POSTs a `Facility` to service `trmFac` in `live` mode
(`server/integrations/sap/facility.mjs`). The POST happens before the local transaction,
and only after the approval has passed every LAS check (checker role, four eyes,
eligible collateral) on a throwaway copy. The server fetches the CSRF token and session
cookie and reuses them (`client.mjs`). The browser never holds SAP credentials and never
sends a Sanction No. SAP's generated `FinancialTransaction` becomes the Sanction No, and
the application moves to stage 31; simulation assigns a `SIM-SAN-` reference instead.
The POST is never retried. On success the checker sees "Successfully Approved /
Sanction No done: …". On any SAP error the checker sees SAP's message in an error
pop-up, and the application stays pending. Audit: `SAP_FACILITY_CREATED`,
`SAP_FACILITY_FAILED`, `SAP_FACILITY_ORPHANED`.

Mapping: company code → `CompanyCode`; BP → `Partner`; start date → `StartTerm`,
`ContractDate` and `CreditLineValidFrom`; end date → `EndTerm`; requested amount →
`CreditLineAmount`; `Currency` `INR`; loan type LAS → `ProductType` `FAC`,
`TransactionType` `100`. The API refuses `PSL`, which the older ABAP flow used ("only
FAC"). Penal interest, collateral, LTV and max loan have no property or related entity in
the service and stay on the LAS application only.

**Open item: not yet created live.** The 2026-09-30 attempt was refused by SAP's own
validation: `VTBFHA-RCOMVALCL` (general valuation class, the API's `ValuationClass`) is
required and "no derivation procedure found for partner 700000121", and "no payment
details entered for transaction". Existing facilities use several valuation classes even
for one partner, so LAS does not pick one. Either FI/TRM configures the derivation, or
the valuation class for LAS facilities is confirmed and added to `buildFacilityPayload`.

### Loan application → LasSanction, T001 / T003 (ZFS_SD_LASSANCTION, OData V4 RAP)

In `live` mode the maker's save also stores the application in SAP, through service
`lasSanction` (`server/integrations/sap/las-sanction.mjs`), as one deep-insert POST to
`LasSanction`. The customer and loan terms are the header (T001); each collateral line
is a `LasSanctionCollateral` child (T003) under `_Collateral`, so SAP stores both or
neither. As with the facility, the application first runs on a throwaway copy, so
nothing LAS would refuse reaches SAP. The POST is never retried. SAP's refusal blocks
the save and shows SAP's message. Simulation writes nothing. Audit:
`SAP_LAS_SANCTION_CREATED`, `SAP_LAS_SANCTION_FAILED`, `SAP_LAS_SANCTION_ORPHANED`.

Header: company code → `CompanyCode`; proposal date → `ProposalDate`; BP →
`CustomerCode`; SAP's name and category → `CustomerName`, `CustomerType` (upper case,
as DS4 stores it); `LoanType` `LAS`; requested amount → `RequestedAmount`; dates →
`StartDate`, `EndDate`; penal interest → `PenalInterest`; `Currency` `INR`. Each line:
SAP security class → `Security`, plus `Quantity`, `CollateralValue`, `LtvPct` (the
collateral master's), `MaxLoanAmount` and `Currency`. LAS never sends `Status`,
`SanctionNo` or `SrNo`, and leaves the header's collateral properties empty. SAP's key
(`CompanyCode`, `SrNo`) ties header and lines together; LAS keeps `SrNo` on the
application as `sapSrNo`.

**Not yet exercised live**: tests run against the fake gateway only. The first live save
creates a permanent T001/T003 record.

#### $metadata verified on 2026-10-05: open items

The service's `$metadata` (sap-client 100) differs from the target design in these
ways. Each needs a decision before the checker's Approve can move to this service, so
the approve flow still uses the Facility POST above.

- **No `approve` action.** The service exposes no action or function. The checker
  cannot call `LasSanction(CompanyCode='…',SrNo='…')/SAP__self.approve` until the
  behaviour definition adds it and the service binding is republished. <== VERIFY
- **Status and SanctionNo are writable.** Neither carries `Core.Computed` or
  `Core.Immutable`, so the behaviour definition does not yet make them read-only. LAS
  never sends them anyway. <== VERIFY
- **Status codes.** The existing DS4 record carries `Status` `01`; the target scheme
  has `00` Pending, `10` Approved, `20` Rejected, `90` Reversed. Which value RAP sets
  on create is not confirmed. <== VERIFY
- **No product type on T003.** `LasSanctionCollateral` has no product type (collateral
  type) or SALE_/PUR_ fields; only the header has `CollateralType` (3 characters).
  Collateral type stays on the LAS record for now. <== VERIFY
- **Keys.** `LasSanction`: `CompanyCode` + `SrNo` (SrNo computed by SAP).
  `LasSanctionCollateral`: `CompanyCode` + `SrNo` + `Security`. Children are insertable
  only through `_Collateral`.
- **BAPI mapping.** `BAPI_FTR_FAC_DEALCREATE` belongs to the ABAP behaviour
  implementation, which is not in this repository. Its associated types must be read
  in SE37. The target mapping's product type `PSL` conflicts with the Facility API's
  "only FAC". Valuation class `0005` is the value that would close the Facility
  open item above. <== VERIFY

### Collateral master maintenance (ZFS_SD_TRMSECCLASS, OData V4)

The Collateral master maintenance tab lists TRM security classes; "New collateral" and
Edit open the form in the shared form dialog, as "New application" does. Classes are
created, changed and deleted directly (no maker-checker) through service `trmSecClass`
(`server/integrations/sap/security-class.mjs`). The product type decides the entity set:
`Stock` (category 010), `InvestmentCertificate` (020) or `Bond` (040). SAP numbers the
class (`SecurityClass`). Writes need `SAP_MODE=live`; reads work in either mode.

- Product types come from ZFS_SD_TRMMASTER (service `trmMaster`, read-only): its
  `ProductType` rows of categories 10, 20 and 40, shown with `ProductTypeName`.
- ISIN is checked to ISO 6166 (country letters, nine characters, Luhn check digit) on the
  form and again on the server.
- `ShortName` (required, 15 characters) is the first 15 characters of the long name, as
  on the DS4 classes, and the form shows it. `Quotation` `2` (per unit) is sent on
  create: SAP requires it, and it is the value almost every DS4 class carries.
- ISIN and LTV % are sent as `Isin` and `Ltv` on `InvestmentCertificate` and `Bond`
  (added to the service after 2026-09-30); `Stock` has neither. LAS also keeps both in
  `collateralMaster`, keyed by entity set and security class. SAP fails a `$filter` or
  `$select` naming `Isin` ("database column 'ISIN' is unknown"), so LAS never names it.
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
from number range `ZFS_LAS01`. Live mode only. In simulation the application stays in
LAS and the Sanctions tab shows the sample records.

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
There is no automatic fallback to simulation when the tunnel is down; a `live`-mode
request off the VPN simply fails.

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
creates, checker verifies, operations approves — with `SAP_MODE=live` and the NIIF tunnel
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
  individuals, see "Open item 1" below — live creation of individuals is refused before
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
free-text state field to these SAP keys, and currently holds exactly nine states,
seeded only from what was observed in live DS4 address data on the probe date:

| State | SAP region |
| --- | --- |
| Gujarat | 06 |
| Haryana | 07 |
| Karnataka | 10 |
| Madhya Pradesh | 12 |
| Maharashtra | 13 |
| Rajasthan | 20 |
| Tamil Nadu | 22 |
| Uttar Pradesh | 24 |
| Telangana | 36 |

A state not in this table fails loudly (`regionFor` throws a `DomainError`) rather than
defaulting to something — a wrong region would silently land master data in the wrong
tax jurisdiction. A customer in any state not listed above cannot be created in live
mode until someone adds that state's key from T005S.

Delhi is deliberately absent. Both region `30` and region `33` appear against Delhi city
names in DS4 address data, and FI has not confirmed which is the correct key, so
guessing has been avoided rather than resolved.

## Official documentation consulted

The authoritative source for the payload shape above was the target service's own
`$metadata` on DS4/100, read during the probe, not published SAP documentation. No
create has been exercised against DS4 in this application; where behavior above depends
on how SAP responds to a real write (for example the exact idempotency and 502
semantics), it is inferred from `server/integrations/sap/client.mjs`'s general transport contract and from
the equivalent, already-write-tested vendor-creation path in the sibling DSA
application, not from a write performed by this application.
