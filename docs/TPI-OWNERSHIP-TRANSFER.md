# TPI: change of account holder (Sale of Securities, shares)

**For:** the TPI team. **From:** LAS, 2026-11-17. **Related:** `docs/SALE-OF-SECURITIES.md` (the LAS workflow),
`docs/abap/ZFS_LAS_WEB_T019-sale-request.md` (the SAP side, built and published on DS4 on 2026-11-16).

## What it is

When a loan's collateral stays below its LTV for 3 end-of-day checks in a row, the lender may sell the
pledged shares. LAS raises a **sale request** (maker), a checker approves it, and LAS asks TPI to **change
the account holder** of the pledged shares: from the customer to the lender (the shares move from the
customer's demat to the lender's own demat). How TPI does this with the depository is TPI's; LAS only sends
the request and reads its status, exactly as it does for pledging (`/api/v1/pledging`).

The pledged line is identified as in pledging: **CompanyCode + SanctionNo (the SAP Request Id) + LineNo**
(T003's line number, TPI's key of a pledged line since 2026-11-16).

## 1. TPI's tables (proposal)

Two tables, as pledging has a record and its collateral lines.

### `ownership_transfer` (one per sale request)

| Column | Type | Null | Notes |
|---|---|---|---|
| id | bigint, identity | no | TPI's own id |
| company_code | varchar(4) | no | |
| sanction_no | varchar(13) | no | the SAP Request Id, as in pledging's SanctionNo |
| sale_req_no | varchar(8) | no | SAP's Sale Request No. (T019), 8 digits, e.g. `00000001` |
| customer_no | varchar(10) | no | 10 digits, with leading zeros (`0700000763`), as in pledging |
| customer_name | varchar(80) | no | |
| new_account_holder | varchar(120) | no | the lender's name as the depository needs it |
| target_demat | varchar(16) | no | the lender's demat (DP ID + client ID) |
| status | char(2) | no | see section 3; the record's status follows its lines |
| status_desc | varchar(40) | no | |
| tpi_ref | varchar(40) | yes | TPI's / the depository's reference for the transfer |
| reject_reason | varchar(255) | yes | |
| created_at | datetime (UTC) | no | |
| updated_at | datetime (UTC) | no | |

**Unique:** (`company_code`, `sale_req_no`): one transfer per sale request. A second POST of the same sale
request is refused (409), so LAS can retry safely.

### `ownership_transfer_line` (one per pledged line transferred)

| Column | Type | Null | Notes |
|---|---|---|---|
| id | bigint, identity | no | |
| transfer_id | bigint, FK → ownership_transfer.id | no | |
| line_no | varchar(8) | no | the pledged line's LineNo (T003 line number), e.g. `00000002` |
| security | varchar(13) | no | security class |
| isin | varchar(12) | no | |
| demat_number | varchar(16) | yes | the customer's demat the shares leave |
| transfer_quantity | decimal(21,3) | no | asked by LAS, > 0, ≤ the line's pledged quantity |
| transferred_quantity | decimal(21,3) | yes | what the depository moved |
| status | char(2) | no | section 3 |
| status_desc | varchar(40) | no | |
| transferred_at | datetime (UTC) | yes | |
| reject_reason | varchar(255) | yes | |
| created_at, updated_at | datetime (UTC) | no | |

**Unique:** (`transfer_id`, `line_no`).

### Effect on the pledging record

A transferred quantity is no longer pledged. On the pledging line with the same CompanyCode + SanctionNo +
LineNo, TPI either reduces its quantity by the transferred quantity (the rest stays **02 Pledged**), or, when
all of it is transferred, marks it **05 Ownership Transferred** (03 / 04 are TPI's unpledging). LAS reads both lists, so either is fine as long as the
pledging list never shows more pledged than is still pledged.

## 2. API

Base: alongside pledging, e.g. `https://fs-tpi-gthkfdcnddcha6gv.centralindia-01.azurewebsites.net/api/v1/ownership-transfer`.
JSON both ways; no auth (as pledging), or tell LAS what to send.

### POST: create a transfer

```json
{
  "CompanyCode": "9990",
  "SanctionNo": "00000123",
  "SaleReqNo": "00000001",
  "CustomerNo": "0700000763",
  "CustomerName": "TEST PERSON 1",
  "NewAccountHolder": "Fourth Signal Capital",
  "TargetDemat": "IN30012399999999",
  "Collateral": [
    { "LineNo": "00000002", "Security": "400118", "ISIN": "INE002A01018",
      "DematNumber": "IN30012312345678", "TransferQuantity": 60 }
  ]
}
```

Checks TPI makes, each refused with a 4xx and `{ "error": "<sentence for the user>", "fields": { ... } }`
(as pledging):

| Check | Answer |
|---|---|
| a field missing | 400 `"<Field> is required."` |
| no pledging line with that CompanyCode + SanctionNo + LineNo | 404 |
| the pledging line is not **02 Pledged** | 409 |
| `TransferQuantity` ≤ 0 or more than the line's pledged quantity | 422 |
| a transfer of this `SaleReqNo` already exists | 409 (LAS reads it instead of sending again) |
| an open transfer (03) of the same pledging line exists | 409 |

Success: **201** with the record as GET returns it (status 03 on every line).

### GET: every transfer

`GET <base>` returns all records, as the pledging list does (no filters needed):

```json
{
  "record_count": 1,
  "truncated": false,
  "checked_at": "2026-11-18T10:05:00Z",
  "records": [
    {
      "CompanyCode": "9990", "SanctionNo": "00000123", "SaleReqNo": "00000001",
      "CustomerNo": "0700000763", "CustomerName": "TEST PERSON 1",
      "NewAccountHolder": "Fourth Signal Capital", "TargetDemat": "IN30012399999999",
      "Status": "04", "StatusDesc": "Transferred", "TpiRef": "NSDL-889123", "RejectReason": "",
      "CreatedAt": "2026-11-18T09:40:00Z", "UpdatedAt": "2026-11-18T10:02:00Z",
      "Collateral": [
        { "Id": 12, "LineNo": "00000002", "Security": "400118", "ISIN": "INE002A01018",
          "DematNumber": "IN30012312345678", "TransferQuantity": 60, "TransferredQuantity": 60,
          "Status": "04", "StatusDesc": "Transferred", "TransferredAt": "2026-11-18T10:02:00Z",
          "RejectReason": "", "CreatedAt": "2026-11-18T09:40:00Z", "UpdatedAt": "2026-11-18T10:02:00Z" }
      ]
    }
  ]
}
```

Optional, if easy: `GET <base>/<CompanyCode>/<SaleReqNo>` for one record (404 when none).

## 3. Statuses

| Code | Text | Meaning |
|---|---|---|
| 03 | Transfer Initiated | TPI accepted LAS's request and sent it to the depository |
| 04 | Transferred | the depository moved the shares; they are in `TargetDemat` |
| 07 | Transfer Rejected | refused (reason in `RejectReason`); the pledging line stays 02 Pledged |

The record's `Status` is its lines': 04 when every line is 04, 07 when any line is 07, else 03.

## 4. What LAS does with it

1. The checker approves the sale request in LAS; LAS saves it in SAP (T019/T020, status 02).
2. LAS POSTs the transfer (above). On 201, SAP's request goes to **03 Transfer Initiated** with `TpiRef`.
3. LAS reads the list (on screen and on Refresh). A record at **04** moves SAP's request and lines to
   **04 Transferred** with `TransferredQuantity`; **07** to **07 Rejected** with the reason.
4. A POST with no answer is not resent blindly: LAS reads the list first and finds the record by
   CompanyCode + SaleReqNo.

## 5. Questions for TPI

1. `NewAccountHolder`: is the lender's name enough, or does the depository need a PAN / DP ID too?
2. Is the change of holder immediate, or does TPI wait for the depository (then 03 can last hours or days)?
3. Can TPI call LAS back on 04 / 07 later (a webhook), instead of LAS polling?
