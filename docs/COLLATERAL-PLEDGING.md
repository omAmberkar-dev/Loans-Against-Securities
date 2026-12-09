# Collateral pledging (human, 2026-11-03)

> **Changed 2026-11-17, once SAP has T001 SancStage** (`lasSanction.defaults.StageProperty`; see
> docs/LAS-PROMPT-SANCTION-AGREEMENT.md and `src/utils/sanctionAgreement.js`). Pledging no longer
> comes before the checker:
>
> 1. The checker approves on the Dossier.
> 2. The customer signs the agreement.
> 3. LAS initiates pledging when it receives the signed agreement. A retry is the job's, or the
>    maker's Initiate Pledging at SancStage 20.
> 4. The facility is created after TPI pledges (`server/integrations/sanction-pipeline.mjs`).
>
> While `StageProperty` is blank, the flow below applies unchanged.

A stage between the Sanction Maker and the Sanction Checker:

    Sanction Maker  →  Collateral Pledging (TPI)  →  Sanction Checker

The maker's **Save and Initiate Pledging** saves the application in SAP as before (the
`proposalCreate` command: the ZFS_LAS_WEB_T001 row and its T003 lines), then sends its collateral
to TPI's pledging API. TPI pledges it. The Sanction Checker sees the application, and may decide
it, only once TPI holds every collateral line as Pledged. A pledging never approves the sanction:
the checker still approves, rejects or pushes back as before.

Pledging is **not** the SAP sanction Status (ZDE_LAS_STATUS: 01 Pending, 02 Approved, 03 Rejected,
04 Reversed). Nothing of it is written to SAP, and LAS stores nothing of it: **TPI is the store.**

## Statuses

TPI keeps a status per collateral line. Pledging has only two statuses:

| Code | Meaning   | Badge |
| ---- | --------- | ----- |
| 01   | Initiated | amber |
| 02   | Pledged   | green |

There is no rejected status. An application's status follows from its lines
(`src/utils/pledging.js` `pledgingOf`, used by the screens and the server alike):

| Application status               | When                                                                 | With the checker? |
| -------------------------------- | -------------------------------------------------------------------- | ----------------- |
| Not initiated                    | TPI holds no record for it                                           | no                |
| Initiated                        | any line is 01                                                       | no                |
| Pledged                          | every line is 02                                                     | **yes**           |
| TPI's StatusDesc                 | a code other than 01 or 02 (unexpected), and no line is 01           | no                |
| Collateral changed after pledging | every line 02, but the application's securities or quantities differ from TPI's | no |
| TPI not readable                 | TPI could not be read                                                | no                |

## The key: SanctionNo carries the SAP SrNo (decided)

TPI requires a `SanctionNo`, but SAP's Sanction No exists only after the checker's approval. So LAS
sends the application's SAP **SrNo** (the T001 key the screens show as Request Id) in `SanctionNo`,
without leading zeros, and matches a TPI record to an application on **CompanyCode + SrNo**,
compared without leading zeros. An application SAP has not numbered cannot be pledged. The real
Sanction No, once the checker approves, is LAS's (SAP's) and is shown beside TPI's data.

## TPI's API

The `PLEDGING` row of the TPI group in SAP's URL master (`ZFS_LAS_WEB_URLM`), beside the other TPI rows. No auth.

- `GET <url>`: every record; there are no filters (a query parameter is 400, `/<id>` is 404).
  `{ found, record_count, collateral_count, truncated, checked_at, records: [{ CompanyCode,
  SanctionNo, CustomerNo, CustomerName, Collateral: [{ Id, CollateralType, Security, ISIN,
  DematNumber, Quantity, CollateralValue, TotalValue, LTV, MaxLoanAmount, Status, StatusDesc,
  CreatedAt, UpdatedAt }] }] }`. `truncated: true` is shown as "the list may be incomplete"; no
  paging is assumed.
- `POST <url>`: the body of `buildTpiCollateralRequest` (`server/services/tpi-collateral.mjs`) with
  the SrNo in SanctionNo (`server/services/pledging.mjs` `buildPledgingRequest`). Any 2xx is taken,
  kept as it is, and the record is confirmed by reading the list again. Errors are
  `{ error, fields }`; `error` is what the user is told.

## Where it lives

| Part | File |
| ---- | ---- |
| HTTP mapping, a 5-second cache of the GET (reads at the same moment share one call) | `server/integrations/tpi-pledging.mjs` |
| Status from the lines, the key | `src/utils/pledging.js` |
| Workflow rules: the body, duplicate refusal, what the checker may decide | `server/services/pledging.mjs` |
| Routes, the save's preflight, initiation, the checker's gate | `server/controllers/pledging.controller.mjs` |
| The pledging data in the workspace (`pledging`) | `server/controllers/workspace.controller.mjs` |
| Screen | `src/pages/CollateralPledgingPage.jsx` (sidebar: Collateral pledging) |
| On an application's preview, Initiate Pledging | `src/modals/details/pledging.jsx` |

Routes: `GET /api/pledging[?fresh=1]` (Refresh), `GET /api/pledging/preview?companyCode=&srNo=`
(the body that would be sent), `POST /api/pledging/initiate { companyCode, srNo }` (maker).
`GET /api/state` carries `pledging: { records, truncated, checkedAt, error? }`: TPI's records of
LAS's applications only.

## The flow

1. **Save and Initiate Pledging** (new application). A confirmation first. Then, in one request
   (`proposalCreate` with `initiatePledging: true`):
   - before SAP is written: the application as the save would make it, the customer's Demat ID
     (LasWebTP), every rule of the TPI body, and TPI reachable. A refusal saves nothing.
   - the SAP save, unchanged.
   - TPI read fresh; a record already under the key is refused (409); then the POST, and a fresh
     read to confirm.
   - If the SAP save succeeded but TPI did not take it, the answer says so plainly
     ("Saved in SAP — Request Id … Collateral pledging was NOT initiated", with TPI's `error`),
     and the application opens with its **Initiate Pledging** button.
2. **Initiate Pledging** (`POST /api/pledging/initiate`) on any pending application TPI holds no
   record of: a retry, an application saved without it, and every application pending from before
   this stage (shown as Not initiated). The same duplicate refusal.
3. **The checker**: the Pending list shows only Pledged applications (an admin, maker too, sees all
   with their pledging status), and the decision buttons appear only then. The server enforces it:
   Approve, Reject and Pushback read TPI fresh and refuse with 409 unless Pledged, and with 503
   when TPI cannot be read. Nothing is written to SAP before that check.
4. **Pushback (04) and resubmission**: the TPI record stays. A resubmission (or an Edit) that keeps
   the securities and quantities stays Pledged and goes back to the checker. One that changes them
   shows "Collateral changed after pledging" and does not reach the checker.

The "Send to TPI" button on an approved sanction, and its `POST /api/tpi/collateral` to a
"COLLATERAL" URL, are removed: pledging is the one flow that sends collateral to TPI.
`GET /api/tpi/collateral` (the body, read only) stays.

## Open points

- **Changed collateral after pledging.** TPI has no update or delete, and LAS refuses a second
  record under the same key. Ask TPI how a corrected application is pledged again.
- **Truncated list.** When TPI says its list is truncated, an application not found in it may still
  have a record. LAS says so but still sends, so a duplicate is possible then. No paging is known.
- **POST answer.** Its success shape is unknown. LAS confirms by reading the list again and warns
  when the record is not there yet.
- **Several records under one key** (made outside LAS): their lines are taken together.
- **A pledged application deleted or rejected in LAS**: nothing is released in TPI.
