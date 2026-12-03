# Portal drawdowns in SAP: what the SAP side must add

Status: **SAP side not built; LAS code not written.** Written 2026-12-03 from the live `$metadata` of `ZFS_SD_LASDRAWDOWN` (service `lasDrawdown`,
entity `LasDrawdown`, T004) and `server/workspace/portal-drawdown-store.mjs`. This is the "drawdowns → T004 portal fields" item of the
migration plan (#las, 2026-12-02), which was waiting on the table shapes.

## 1. What LAS keeps in `data/portal-drawdowns.json` today

One record per portal-requested drawdown, key `<companyCode>-<SrNo>` (the LasDrawdown row's own key):

| Field | Meaning |
|---|---|
| `portalId` | the portal customer's RequestID (`CR…`, 10 characters) |
| `partner` | SAP business partner |
| `sanctionId`, `sanctionNo` | the sanction the drawdown is on (`1000/123` form, and the 13-character number) |
| `stage` | `maker` (with the LAS maker), `checker` (verified and forwarded), `returned` (sent back to the customer). Approved and rejected are the row's own Status |
| `round` | 1, then +1 on every resubmit |
| `submittedAt` | when the customer submitted |
| `terms` | the terms the customer sent (an object of about 15 fields: amount, dates, interest and repayment codes) |
| `history` | `[{ at, by, action, remark, round }]`: submit, forward, return (with the maker's remark), resubmit |

## 2. What `LasDrawdown` (T004) has

Key `CompanyCode` + `SrNo`. Columns: TransactionNo, ProductType, BusinessPartner, StartDate, EndDate, DrawdownAmount, Currency, InterestCategory,
InterestRate, InterestCalculationMethod, InterestFrequency, SanctionNo, MonthEnd, PrincipleRepaymentType, PrincipleRepaymentFreq, **Status (2)**,
**Remark (255)**, CreatedBy/Time/Date, ChangedBy/Time/Date, LocalLastChangedAt.

It has **no** field for the portal id, the stage, the round, the submission time, the customer's terms or the history. Status and Remark already
carry "returned to the customer" (Status 04 plus the maker's remark), as the code says today. Everything else is missing.

## 3. Proposed SAP objects (for the SAP developer to confirm or change)

A new table rather than more columns on T004, so that T004's own behaviour (the maker's drawdowns) is untouched:

**`LasPortalDrawdown` (table number to be assigned), key `company_code` (4) + `sr_no` (8)**

| Column | Type | From |
|---|---|---|
| `portal_id` | CHAR 10 | `portalId` |
| `business_partner` | CHAR 10 | `partner` |
| `sanction_no` | CHAR 13 | `sanctionNo` |
| `stage` | CHAR 10 | `stage` (`maker`, `checker`, `returned`) |
| `round_no` | NUMC 3 | `round` |
| `submitted_at` | TIMESTAMP | `submittedAt` |
| `terms_json` | STRING | `terms`, as JSON |
| `local_last_changed_at` | computed | ETag |

History: **no column.** Each history entry is a pushback round or an event that SAP already has: the maker's return with its remark is a row of the
single pushback set (T024/T025, entity type `DRAWDOWN`), and submit, forward and resubmit are `T030` events (`drawdown.submitted`, `.forwarded`,
`.resubmitted`). LAS rebuilds the history from those, as it does for closure requests. This needs the pushback set to accept a `DRAWDOWN` entity
type (the plan lists "return rounds for sanction, drawdown, receipt …" under Phase 3).

Published in a service LAS can read and write (either `ZFS_SD_LASREQ`, `lasReq`, or a new one; LAS only needs the service name for
`config/sap-services.json`). Same ETag rules as the other `lasReq` entities.

## 4. LAS changes once SAP has it (not done)

1. `server/integrations/sap/portal-drawdowns.mjs`: read and save, as `sap/closure-requests.mjs` (snapshot, changed rows only, ETag on PATCH).
2. `portal-drawdown-store.mjs`: `loadPortalDrawdowns` and `updatePortalDrawdown` use it when `LAS_SAP_STORES=on`, the file otherwise.
3. `portal-drawdown-guard.mjs` reads the store synchronously and is swapped for a browser build in relay mode
   (`src/local-api/browser/portal-drawdown-guard.js`, `vite.config.mjs`): both must become async together.
4. `sap/client.mjs runPortalLoanWrite`: the portal key may write only the loan-application and `LasDrawdown` rows today. It needs the new
   entity added to that scope, and nothing else.
5. `scripts/migrate-portal-drawdowns.mjs` (dry run by default) to copy the existing records; `data/portal-drawdowns.json` is deleted in step 4 of
   the plan, by the user.
6. Tests with SAP doubles, as for the other stores.

## 5. Questions

1. New table (as proposed) or columns on T004? What is the table number?
2. Does the pushback set accept entity type `DRAWDOWN`, and are `drawdown.submitted`, `.forwarded` and `.resubmitted` accepted event types in T030?
3. Is a `terms_json` string acceptable, or should the customer's terms be real columns? (They duplicate what T004 holds once the drawdown is created,
   but they differ after a return and before a resubmit.)
4. Records to migrate: `data/portal-drawdowns.json` holds 9 on this machine (2026-12-03). Are the other machines' files to be merged, or is this the set?
