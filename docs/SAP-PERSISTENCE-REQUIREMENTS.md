# Moving LAS storage from SQLite to SAP: what exists and what SAP must add

Status: findings only. Nothing in the application has been changed for this. Written 2026-10-14
from a read-only look at the SAP service (`$metadata` and an empty `LasWebTP` read, DS4 client 100).

## 1. What SQLite holds today

SQLite is Node's built-in `node:sqlite` (`server/db/connection.mjs`); there is no package to remove.
It holds two things:

- `workspace`: the whole application state as one JSON document: products, securities, customers,
  customerRequests, proposals (applications), collateral, loans, requests (drawdowns and others),
  receipts, invoices, margins, sales, mandates, presentations, journals, notifications, runs,
  collateralMaster, settings, counters and the audit trail.
- `sessions`: sign-in tokens (token, username, expiry).

Removing SQLite for the whole application means every item above needs a home outside it. Only
some already have one in SAP (the sanction and drawdown rows, the collateral master, business
partners). Collateral pledges, receipts, margins, sales, mandates, journals, notifications and the
audit trail have no SAP entity today. Sessions can be made stateless (a signed cookie) and need no
storage, which is a separate small change.

## 2. The SAP service provided: `ZFS_SD_LASWEB` (OData V4)

Root: `.../zfs_sb_lasweb_o4_api/srvd_a2x/sap/zfs_sd_lasweb/0001/` (client 100).

- One entity set: `LasWebTP`, key `RequestID` (Edm.String, MaxLength 10, annotated Immutable).
- Every property is NOT NULL except `CreatedDate` and `ChangedDate`.
- No Capabilities annotations (insert, update and delete are not declared), and no actions or
  functions. Whether create, update and delete work, and whether SAP assigns `RequestID`, is not
  stated in the metadata and can only be found by writing to the live system.
- Currently 0 records.

Properties (type, length): RequestID (String 10, key), BusinessPartner (10), Gstin (20), Pan (10),
Aadhar (12), CustomerType (2), YearEst (4), MsmeStatus (3), UdyamRegNo (20), Rm (10, labelled
Business Partner), ClientName (200), ClientAddress (200), Country (3), PostalCode (10),
StateName (20), City (40), CompRegno (20), MobileNo (30), Email (241), AcNo (20), AcName (20),
BankName (20), Branch (20), Ifsc (20), Currency (3), CreatedBy (12), CreatedTime, CreatedDate,
ChangedBy (12), ChangedTime, ChangedDate, LocalLastChangedAt (computed).

## 3. What the customer request form needs that LasWebTP does not give

Workflow (nothing to hold it today):
- A status: Pending, Returned, Rejected, Approved.
- The checker's return remarks and the correction areas; the rejection reason.
- Who approved, rejected or returned, and when.
- The request history (submitted, returned, resubmitted, approved or rejected, each with who, when and why).
- The SAP business partner number and integration status (`BusinessPartner` may serve for the number).
- The attached document names per document type. (Done 2026-10-28 outside the row: the files are in SAP DMS and
  ZFS_LAS_WEB_T017 links each to its RequestID; see `docs/SAP-INTEGRATION.md`, Customer documents.)

Values that do not fit as the form allows them (please confirm the intended handling):
- `RequestID` is 10 characters; LAS ids are `CR-` + 8 characters (11). Who generates the id, and in what format?
- `StateName`, `AcName`, `BankName`, `Branch`, `CompRegno` are 20 characters. The form accepts longer
  values (for example "Dadra and Nagar Haveli and Daman and Diu", a 31-character account holder).
- Code lists: `CustomerType` (2), `MsmeStatus` (3) and `Country` (3). The form has Individual or Organization;
  Registered, Not registered, Not applicable; and country names. What codes does SAP expect?
- `Rm` holds a business partner number; the form offers manager names.
- The form's District was removed; the CIN, transaction currency and the customer's phone code have no field
  except `Currency` and `MobileNo` (dialling code and number in one string).
- Demat Account Details (added to the form 2026-10-16, all optional): Demat ID, DP ID, BO ID and Depository
  (CDSL or NSDL): added 2026-10-19 as `demat_id` (16), `dp_id` (8), `bo_id` (16), `depository` (4),
  with `status` (2), and written by LAS.

## 4. Questions for the SAP team

1. Are insert (POST), update (PATCH, with `If-Match` ETag) and delete supported on `LasWebTP`? Is a CSRF token required (assumed yes, as on the other LAS services)?
2. Is `RequestID` assigned by SAP or supplied by the client? Format and length?
3. Will status, remarks, history, approver and the other workflow fields above be added, and under what names?
4. The code lists and the 20-character limits in section 3.
5. For each other LAS module in section 1 that is meant to leave SQLite, the SAP entity that will hold it.

## 5. What LAS will do once these are answered

Customer requests: create, update, read, filter and page through `LasWebTP` from the server only
(credentials stay in the server environment), show SAP's own error on a failure, show success only
after SAP confirms, and keep no local copy. The queue, the maker's corrections and the checker's
actions read their state from SAP's fields. Tests use a fake SAP gateway; a live write is only made
on an agreed test record.

## 6. What is built (CUSTOMER_STORE=sap)

Switch: `CUSTOMER_STORE=sap` in `.env` (default is LAS's own database, unchanged). Code:
`server/integrations/sap/customer-requests.mjs` (the LasWebTP client and the mapping),
`countries.mjs` (country name and SAP key), `server/controllers/customer-request-sap.controller.mjs`
(state, Send request, Approve), service `lasWeb` in `config/sap-services.json`.

With the switch on, a customer request is a LasWebTP row and nothing else: Send request POSTs it and reads
it back; the queue lists the rows from SAP (newest first, up to 500, with SAP's count); Approve creates the
SAP customer business partner, writes its number onto the row (PATCH with the ETag), then sends the emails.
A request with a business partner number is Approved, without is Pending. Failures are shown, never stored:
a 405 names the missing behavior-definition permission; an unconfirmed POST or PATCH is settled by reading
the row; a business partner created but not saved is named so the next Approve reuses it.

Not done while SAP is the store, because the table has no fields for them: Return for Correction,
Resubmit (refused with a message, the screens hide them), the status history and the CIN. The documents
are not on the row: SAP DMS files linked in ZFS_LAS_WEB_T017 (`docs/SAP-INTEGRATION.md`, Customer documents).
The Demat Account Details and the status code are written (`demat_id`, `dp_id`, `bo_id`, `depository`,
`status`, since 2026-10-19); `status` holds 01 Pending, 02 Approved, 03 Rejected and 04 Reversed. Reject
and Reverse are done; the reason is emailed and logged only, since the table has no remarks column.
The audit lines go to the server log. Sessions and every other module still use SQLite.

Before turning it on: confirm the SAP codes in `config/sap-customer-fields.json` (`requestCodes`, writes are
refused while `confirmed` is false), and shorten the values section 3 lists, or have SAP lengthen the fields.
Tests: `tests/customer-request-store.test.mjs` and `-store-e2e.test.mjs`, against fakes of the SAP services;
nothing has been written to the real LasWebTP.
