# Portal drawdowns in SAP: what the SAP side must add

Status: **done in SAP 2026-12-03** (see section 6): the columns are on T004, exposed on `LasDrawdown`, and live in `$metadata`. LAS code is written and still off (`LAS_SAP_PORTAL_DRAWDOWNS`) until the 9 records are migrated.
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

## 3. Decision and the columns SAP must add to T004 (2026-12-03)

The portal workflow goes on **extra columns of T004 itself**, not a new table. SAP adds these to `ZFS_LAS_WEB_T004` and exposes them on
`LasDrawdown` (service `ZFS_SD_LASDRAWDOWN`, `lasDrawdown`) with these **exact property names** (the LAS code uses them as written):

| Property | Type | From the file store | Notes |
|---|---|---|---|
| `PortalCustomerId` | String(10) | `portalId` | the portal customer's RequestID (`CR…`); **empty = the maker's own drawdown**, not a portal request |
| `PortalSanctionId` | String(13) | `sanctionId` | the sanction's id in `1000/123` form (T004's `SanctionNo` is the sanction *number*, a different value) |
| `PortalStage` | String(10) | `stage` | `maker`, `checker`, `returned`, `rejected` |
| `PortalRound` | String(3), NUMC | `round` | 1, then +1 on every resubmit; sent as `"001"`, `"002"` … |
| `PortalSubmittedAt` | DateTimeOffset | `submittedAt` | |
| `PortalTermsJson` | String | `terms` | the customer's submitted terms, as JSON |
| `PortalHistoryJson` | String | `history` | `[{ at, by, action, remark, round }]`: submit, forward, return, resubmit |

All writable by the portal's technical user (it already has `LasDrawdown` POST and PATCH in its scope; nothing more is opened). `BusinessPartner` and
`SanctionNo` are read from the row's own columns. The row's ETag replaces the file's lock: LAS PATCHes with `If-Match`, reads again on a 412 and gives up
with a 409 on a second one.

History stays a JSON column for now, because the pushback set (T024/T025) has no `DRAWDOWN` entity type and T030 has no drawdown events. It can move to those
later without changing LAS's record.

## 4. LAS side (done, behind `LAS_SAP_STORES`, off by default)

- `server/integrations/sap/portal-drawdowns.mjs`: read every portal row (`PortalCustomerId ne ''`) and update one row with its ETag.
- `server/workspace/portal-drawdown-store.mjs`: `loadPortalDrawdowns` and `updatePortalDrawdown` use it when the flag is on, the file otherwise.
- `server/integrations/portal-drawdowns.mjs`, `portal-drawdown-guard.mjs` and the origins controller read through `loadPortalDrawdowns` (all were already async
  or are now). The browser build's guard already asks the backend, so it needs no change.
- `tests/sap-portal-drawdowns.test.mjs` (SAP doubles); `tests/portal-drawdowns.test.mjs` awaits the origins.
- Not done: `scripts/migrate-portal-drawdowns.mjs` for the 9 records in `data/portal-drawdowns.json`, because it needs the columns to exist to write to. It
  is a dry run by default, as for table layouts.

## 5. Left for the SAP side

1. Add the seven columns to T004 and expose them on `LasDrawdown`, with the property names above; tell LAS when `$metadata` shows them.
2. Then: the dry-run migration of the 9 records, the first live round, and turning `LAS_SAP_STORES` on.

Two switches: `LAS_SAP_STORES=on` moves the other stores; the portal drawdowns also need `LAS_SAP_PORTAL_DRAWDOWNS=on`, which stays off until the columns exist
(with only the first on, LAS keeps using `data/portal-drawdowns.json` for them, so nothing breaks in the meantime).

## 6. What was done in SAP (2026-12-03, through ADT with the LAS technical login)

T004 already had `portal_customer_id`, `portal_stage`, `portal_round` and `portal_submitted_at` (not yet exposed), so only the rest were added, and all seven exposed:

- `ZFS_LAS_WEB_T004`: added `portal_sanction_id` (CHAR 13), `portal_terms_json` (STRING), `portal_history_json` (STRING). Transport `DS4K906954`.
- `ZFS_R_LASDRAWDOWNTP` (root view), `ZFS_C_LASDRAWDOWNTP` (projection) and the behaviour definition's field mapping: the seven fields under the names above. Transport `DS4K907209`.
- Activated together; `$metadata` of `ZFS_SD_LASDRAWDOWN` then listed `PortalCustomerId`, `PortalStage`, `PortalRound` (String 3), `PortalSubmittedAt`, `PortalSanctionId`, `PortalTermsJson`, `PortalHistoryJson`.
- The property `PortalId` of the first draft is `PortalCustomerId` in SAP; LAS uses SAP's name.
- Originals of the four sources were saved before the change (the author's scratch folder), for a rollback.
- Not changed: `drawdown_product_key` on T004 (not exposed, not LAS's to expose here).
