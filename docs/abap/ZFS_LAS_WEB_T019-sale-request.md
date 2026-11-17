# ZFS_LAS_WEB_T019 / T020: Sale of Securities request (shares)

**Requested by:** the business, 2026-11-17 (`docs/SALE-OF-SECURITIES.md`). The request: a facility below
its LTV for 3 end-of-day checks in a row can have its pledged shares sold. LAS raises a **sale request**
(maker), a checker approves it, and LAS asks **TPI to change the account holder** of the pledged shares
from the customer to the lender (the shares move to our own demat). What TPI does with the depository is
TPI's; LAS only sends the request and reads the status back.
**Owner:** ABAP team. LAS reads and writes these tables only through the OData V4 service below.

Names follow the existing LAS objects (T003 `LasSanctionCollateral`, T007 `LasWebReceipt`, T014 `LasPrePayTP`).
Nothing exists yet; everything below is **to do**.

| Object | Type | Purpose |
|---|---|---|
| ZFS_LAS_WEB_T019 | Table | Sale request header (one per request) |
| ZFS_LAS_WEB_T020 | Table | Sale request lines (one per pledged line sold) |
| ZFS_LAS13 | Number range object | `SaleReqNo`, interval `01` |
| ZDE_LAS_SALE_STATUS / ZDO_LAS_SALE_STATUS | Data element / domain | Request and line status |
| ZDE_LAS_SALE_REASON / ZDO_LAS_SALE_REASON | Data element / domain | Why the sale was raised |
| ZFS_R_LASSALETP / ZFS_R_LASSALELINETP | CDS (root / child) | Interface views |
| ZFS_C_LASSALETP / ZFS_C_LASSALELINETP | CDS projections | What the service exposes |
| ZFS_R_LASSALETP (BDEF) / ZFS_C_LASSALETP (BDEF) | Behavior definitions | Managed, early numbering |
| ZBP_FS_LASSALETP | Class | Numbering and checks |
| ZFS_SD_LASSALE | Service definition | Exposes `LasSale`, `LasSaleLine` |
| ZAPI_FS_LAS_WEB_T019_O4 | Service binding | OData V4 - Web API |

---

## 1. Domains and data elements (SE11)

**ZDO_LAS_SALE_STATUS** (CHAR 2, fixed values). One status for the header and for each line:

| Value | Text | Set by |
|---|---|---|
| 01 | Raised | LAS (maker) |
| 02 | Approved | LAS (checker) |
| 03 | Transfer Initiated | LAS, once TPI took the request |
| 04 | Transferred | LAS, from TPI: the shares are in our demat |
| 05 | Sold | LAS, from TPI's sale order: the broker sold the shares (figures on each line) |
| 06 | Settled | LAS, proceeds posted as a receipt (T007) |
| 07 | Rejected | LAS (checker), or TPI refused the transfer |
| 08 | Cancelled | LAS (maker, before approval) |
| 09 | Sale Raised | LAS (maker): the Collateral Sale of a Transferred request, awaiting the checker (added 2026-11-17) |
| 10 | Sale Initiated | LAS (checker): the sale order is with TPI (added 2026-11-17) |

**2026-11-17 change:** add 09 and 10 to the domain's fixed values, and widen `checkStatus` below to
`BETWEEN '01' AND '10'`; until then SAP refuses LAS's Initiate Sale.

**ZDO_LAS_SALE_REASON** (CHAR 2): `01` Below LTV for 3 days in a row, `02` Other.

Data elements on these domains: **ZDE_LAS_SALE_STATUS**, **ZDE_LAS_SALE_REASON**.

For every other field, **reuse the data element T003 / T007 already use** (company code, SrNo, sanction
no., customer, security, ISIN, quantity, amounts), so values compare and convert the same way.

## 2. Tables (SE11, delivery class A, data browser allowed)

### ZFS_LAS_WEB_T019: header

| Field | Key | Type | Notes |
|---|---|---|---|
| mandt | X | MANDT | |
| company_code | X | BUKRS | |
| sale_req_no | X | NUMC 8 | from ZFS_LAS13, the **Sale Request No.** |
| sr_no | | as T003 `sr_no` | the sanction's Request Id |
| sanction_no | | TB_RFHA (13) | Facility No. |
| customer_no | | BU_PARTNER | |
| customer_name | | CHAR 80 | |
| reason | | ZDE_LAS_SALE_REASON | |
| sanction_amount | | CURR 23,2 → currency | at request time |
| max_loan_now | | CURR 23,2 → currency | updated max loan at request time |
| shortfall | | CURR 23,2 → currency | sanction_amount − max_loan_now |
| os_amount | | CURR 23,2 → currency | outstanding at request time |
| currency | | WAERS | |
| status | | ZDE_LAS_SALE_STATUS | |
| target_demat | | CHAR 16 | our own demat (the new account holder) |
| tpi_ref | | CHAR 40 | TPI's reference for the transfer |
| receipt_sr_no | | as T007 `sr_no` | the receipt of the proceeds, once posted |
| remarks | | CHAR 255 | rejection / cancellation reason |
| created_by, created_date, created_time | | CHAR 12, DATS, TIMS | written by LAS (the maker) |
| approved_by, approved_date, approved_time | | CHAR 12, DATS, TIMS | written by LAS (the checker) |
| changed_by, changed_date, changed_time | | CHAR 12, DATS, TIMS | written by LAS |
| local_last_changed_at | | TIMESTAMPL | ETag |
| last_changed_at | | TIMESTAMPL | total ETag |

### ZFS_LAS_WEB_T020: lines

| Field | Key | Type | Notes |
|---|---|---|---|
| mandt | X | MANDT | |
| company_code | X | BUKRS | |
| sale_req_no | X | NUMC 8 | the header's |
| line_no | X | NUMC 4 | 0001, 0002, … given by LAS |
| coll_line_no | | NUMC 8 | **T003 `line_no`** of the pledged line (= TPI `LineNo`) |
| security | | as T003 `security` | |
| isin | | CHAR 12 | |
| pledged_qty | | as T003 quantity | at request time |
| proposed_qty | | as T003 quantity | LAS's proposal |
| approved_qty | | as T003 quantity | the checker's |
| transferred_qty | | as T003 quantity | from TPI |
| sold_qty | | as T003 quantity | |
| price | | DEC 23,2 | FSDB price used for the proposal |
| ltv_pct | | DEC 5,2 | |
| sale_rate | | DEC 23,4 | per share |
| gross_amount, charges, net_amount | | CURR 23,2 → currency | |
| currency | | WAERS | |
| sale_transaction | | TB_RFHA (13) | TRM sale deal (later phase) |
| contract_note | | CHAR 40 | |
| settlement_date | | DATS | |
| status | | ZDE_LAS_SALE_STATUS | the line's |
| local_last_changed_at | | TIMESTAMPL | ETag |

Technical settings: data class APPL1, size category 0, no buffering.

## 3. Number range (SNRO)

Object **ZFS_LAS13**, number length domain NUMC 8, no sub-object, **interval `01`**:
`00000001` – `99999999`, not external. Same as ZFS_LAS03 (receipts).

## 4. CDS views (ADT)

### 4a. ZFS_R_LASSALETP (root)

```abap
@AccessControl.authorizationCheck: #NOT_REQUIRED
@EndUserText.label: 'LAS Sale of Securities - request'
define root view entity ZFS_R_LASSALETP
  as select from zfs_las_web_t019
  composition [0..*] of ZFS_R_LASSALELINETP as _Lines
{
  key company_code          as CompanyCode,
  key sale_req_no           as SaleReqNo,
      sr_no                 as SrNo,
      sanction_no           as SanctionNo,
      customer_no           as CustomerNo,
      customer_name         as CustomerName,
      reason                as Reason,
      @Semantics.amount.currencyCode: 'Currency'
      sanction_amount       as SanctionAmount,
      @Semantics.amount.currencyCode: 'Currency'
      max_loan_now          as MaxLoanNow,
      @Semantics.amount.currencyCode: 'Currency'
      shortfall             as Shortfall,
      @Semantics.amount.currencyCode: 'Currency'
      os_amount             as OsAmount,
      currency              as Currency,
      status                as Status,
      target_demat          as TargetDemat,
      tpi_ref               as TpiRef,
      receipt_sr_no         as ReceiptSrNo,
      remarks               as Remarks,
      created_by            as CreatedBy,
      created_date          as CreatedDate,
      created_time          as CreatedTime,
      approved_by           as ApprovedBy,
      approved_date         as ApprovedDate,
      approved_time         as ApprovedTime,
      changed_by            as ChangedBy,
      changed_date          as ChangedDate,
      changed_time          as ChangedTime,
      @Semantics.systemDateTime.localInstanceLastChangedAt: true
      local_last_changed_at as LocalLastChangedAt,
      @Semantics.systemDateTime.lastChangedAt: true
      last_changed_at       as LastChangedAt,
      _Lines
}
```

### 4b. ZFS_R_LASSALELINETP (child)

```abap
@AccessControl.authorizationCheck: #NOT_REQUIRED
@EndUserText.label: 'LAS Sale of Securities - line'
define view entity ZFS_R_LASSALELINETP
  as select from zfs_las_web_t020
  association to parent ZFS_R_LASSALETP as _Sale
    on $projection.CompanyCode = _Sale.CompanyCode
   and $projection.SaleReqNo   = _Sale.SaleReqNo
{
  key company_code          as CompanyCode,
  key sale_req_no           as SaleReqNo,
  key line_no               as LineNo,
      coll_line_no          as CollLineNo,
      security              as Security,
      isin                  as Isin,
      pledged_qty           as PledgedQty,
      proposed_qty          as ProposedQty,
      approved_qty          as ApprovedQty,
      transferred_qty       as TransferredQty,
      sold_qty              as SoldQty,
      price                 as Price,
      ltv_pct               as LtvPct,
      sale_rate             as SaleRate,
      @Semantics.amount.currencyCode: 'Currency'
      gross_amount          as GrossAmount,
      @Semantics.amount.currencyCode: 'Currency'
      charges               as Charges,
      @Semantics.amount.currencyCode: 'Currency'
      net_amount            as NetAmount,
      currency              as Currency,
      sale_transaction      as SaleTransaction,
      contract_note         as ContractNote,
      settlement_date       as SettlementDate,
      status                as Status,
      @Semantics.systemDateTime.localInstanceLastChangedAt: true
      local_last_changed_at as LocalLastChangedAt,
      _Sale
}
```

### 4c. Projections ZFS_C_LASSALETP / ZFS_C_LASSALELINETP

```abap
@AccessControl.authorizationCheck: #NOT_REQUIRED
@ObjectModel.semanticKey: [ 'CompanyCode', 'SaleReqNo' ]
define root view entity ZFS_C_LASSALETP
  provider contract transactional_query
  as projection on ZFS_R_LASSALETP
{
  key CompanyCode,
  key SaleReqNo,
      SrNo, SanctionNo, CustomerNo, CustomerName, Reason,
      SanctionAmount, MaxLoanNow, Shortfall, OsAmount, Currency,
      Status, TargetDemat, TpiRef, ReceiptSrNo, Remarks,
      CreatedBy, CreatedDate, CreatedTime,
      ApprovedBy, ApprovedDate, ApprovedTime,
      ChangedBy, ChangedDate, ChangedTime,
      LocalLastChangedAt, LastChangedAt,
      _Lines : redirected to composition child ZFS_C_LASSALELINETP
}
```

```abap
@AccessControl.authorizationCheck: #NOT_REQUIRED
@ObjectModel.semanticKey: [ 'CompanyCode', 'SaleReqNo', 'LineNo' ]
define view entity ZFS_C_LASSALELINETP
  as projection on ZFS_R_LASSALELINETP
{
  key CompanyCode,
  key SaleReqNo,
  key LineNo,
      CollLineNo, Security, Isin,
      PledgedQty, ProposedQty, ApprovedQty, TransferredQty, SoldQty,
      Price, LtvPct, SaleRate, GrossAmount, Charges, NetAmount, Currency,
      SaleTransaction, ContractNote, SettlementDate, Status,
      LocalLastChangedAt,
      _Sale : redirected to parent ZFS_C_LASSALETP
}
```

## 5. Behavior definitions

### 5a. ZFS_R_LASSALETP (managed)

```abap
managed implementation in class zbp_fs_lassaletp unique;
strict ( 2 );

define behavior for ZFS_R_LASSALETP alias LasSale
persistent table zfs_las_web_t019
early numbering
lock master
authorization master ( instance )
etag master LocalLastChangedAt
{
  create;
  update;
  delete ( features : instance );          // only while Raised (01) or Cancelled (08)
  association _Lines { create; }

  field ( readonly ) SaleReqNo, LocalLastChangedAt, LastChangedAt;
  field ( mandatory : create, readonly : update ) CompanyCode, SrNo, CustomerNo;
  field ( mandatory : create ) Status, Currency;

  validation checkStatus on save { create; field Status; }

  mapping for zfs_las_web_t019
  {
    CompanyCode = company_code;       SaleReqNo = sale_req_no;
    SrNo = sr_no;                     SanctionNo = sanction_no;
    CustomerNo = customer_no;         CustomerName = customer_name;
    Reason = reason;                  SanctionAmount = sanction_amount;
    MaxLoanNow = max_loan_now;        Shortfall = shortfall;
    OsAmount = os_amount;             Currency = currency;
    Status = status;                  TargetDemat = target_demat;
    TpiRef = tpi_ref;                 ReceiptSrNo = receipt_sr_no;
    Remarks = remarks;
    CreatedBy = created_by;           CreatedDate = created_date;   CreatedTime = created_time;
    ApprovedBy = approved_by;         ApprovedDate = approved_date; ApprovedTime = approved_time;
    ChangedBy = changed_by;           ChangedDate = changed_date;   ChangedTime = changed_time;
    LocalLastChangedAt = local_last_changed_at;
    LastChangedAt = last_changed_at;
  }
}

define behavior for ZFS_R_LASSALELINETP alias LasSaleLine
persistent table zfs_las_web_t020
lock dependent by _Sale
authorization dependent by _Sale
etag master LocalLastChangedAt
{
  update;
  delete;
  association _Sale;

  field ( readonly ) CompanyCode, SaleReqNo, LocalLastChangedAt;
  field ( mandatory : create, readonly : update ) LineNo, CollLineNo, Security;

  mapping for zfs_las_web_t020
  {
    CompanyCode = company_code;       SaleReqNo = sale_req_no;      LineNo = line_no;
    CollLineNo = coll_line_no;        Security = security;          Isin = isin;
    PledgedQty = pledged_qty;         ProposedQty = proposed_qty;   ApprovedQty = approved_qty;
    TransferredQty = transferred_qty; SoldQty = sold_qty;
    Price = price;                    LtvPct = ltv_pct;             SaleRate = sale_rate;
    GrossAmount = gross_amount;       Charges = charges;            NetAmount = net_amount;
    Currency = currency;              SaleTransaction = sale_transaction;
    ContractNote = contract_note;     SettlementDate = settlement_date;
    Status = status;                  LocalLastChangedAt = local_last_changed_at;
  }
}
```

`LineNo` is given by LAS (0001, 0002, …), so the lines need no number range. The header and its lines
are created in **one deep create** (section 8).

### 5b. ZFS_C_LASSALETP (projection)

```abap
projection;
strict ( 2 );

define behavior for ZFS_C_LASSALETP alias LasSale
use etag
{
  use create;
  use update;
  use delete;
  use association _Lines { create; }
}

define behavior for ZFS_C_LASSALELINETP alias LasSaleLine
use etag
{
  use update;
  use delete;
  use association _Sale;
}
```

## 6. Class ZBP_FS_LASSALETP

### 6a. Number the request (ZFS_LAS13)

```abap
CLASS lhc_lassale DEFINITION INHERITING FROM cl_abap_behavior_handler.
  PRIVATE SECTION.
    CONSTANTS:
      c_nr_object TYPE cl_numberrange_runtime=>nr_object   VALUE 'ZFS_LAS13',
      c_nr_range  TYPE cl_numberrange_runtime=>nr_interval VALUE '01'.
    METHODS earlynumbering_create FOR NUMBERING
      IMPORTING entities FOR CREATE LasSale.
    METHODS get_instance_features FOR INSTANCE FEATURES
      IMPORTING keys REQUEST requested_features FOR LasSale RESULT result.
    METHODS get_instance_authorizations FOR INSTANCE AUTHORIZATION
      IMPORTING keys REQUEST requested_authorizations FOR LasSale RESULT result.
    METHODS checkstatus FOR VALIDATE ON SAVE
      IMPORTING keys FOR LasSale~checkStatus.
ENDCLASS.

CLASS lhc_lassale IMPLEMENTATION.
  METHOD earlynumbering_create.
    DATA number TYPE cl_numberrange_runtime=>nr_number.
    LOOP AT entities INTO DATA(entity) WHERE SaleReqNo IS INITIAL.
      TRY.
          cl_numberrange_runtime=>number_get( EXPORTING nr_range_nr = c_nr_range
                                                        object      = c_nr_object
                                              IMPORTING number      = number ).
        CATCH cx_number_ranges.
          APPEND VALUE #( %cid = entity-%cid ) TO failed-lassale.
          APPEND VALUE #( %cid = entity-%cid
                          %msg = new_message( id       = 'ZFS_TRM_MSG'
                                              number   = '053'
                                              severity = if_abap_behv_message=>severity-error
                                              v1       = c_nr_object
                                              v2       = 'SaleReqNo' ) ) TO reported-lassale.
          CONTINUE.
      ENDTRY.
      APPEND VALUE #( %cid        = entity-%cid
                      CompanyCode = entity-CompanyCode
                      SaleReqNo   = number+12(8) ) TO mapped-lassale.
    ENDLOOP.
  ENDMETHOD.

  " Delete only while Raised (01) or Cancelled (08).
  METHOD get_instance_features.
    READ ENTITIES OF zfs_r_lassaletp IN LOCAL MODE
      ENTITY LasSale FIELDS ( Status ) WITH CORRESPONDING #( keys ) RESULT DATA(sales).
    result = VALUE #( FOR s IN sales
      ( %tky    = s-%tky
        %delete = COND #( WHEN s-Status = '01' OR s-Status = '08'
                          THEN if_abap_behv=>fc-o-enabled ELSE if_abap_behv=>fc-o-disabled ) ) ).
  ENDMETHOD.

  METHOD get_instance_authorizations.
    " As the other LAS services: the technical user's authorizations decide.
  ENDMETHOD.

  " Status must be one of the domain's values.
  METHOD checkstatus.
    READ ENTITIES OF zfs_r_lassaletp IN LOCAL MODE
      ENTITY LasSale FIELDS ( Status ) WITH CORRESPONDING #( keys ) RESULT DATA(sales).
    LOOP AT sales INTO DATA(s) WHERE NOT ( Status BETWEEN '01' AND '10' ).
      APPEND VALUE #( %tky = s-%tky ) TO failed-lassale.
      APPEND VALUE #( %tky = s-%tky
                      %msg = new_message_with_text( severity = if_abap_behv_message=>severity-error
                                                    text     = |Status { s-Status } is not a sale status| ) )
             TO reported-lassale.
    ENDLOOP.
  ENDMETHOD.
ENDCLASS.
```

Use the number length your other handlers use for the `number+…` offset (ZFS_LAS03 for receipts is the
model).

## 7. Service definition and binding

```abap
@EndUserText.label: 'LAS Sale of Securities'
define service ZFS_SD_LASSALE {
  expose ZFS_C_LASSALETP     as LasSale;
  expose ZFS_C_LASSALELINETP as LasSaleLine;
}
```

Binding **ZAPI_FS_LAS_WEB_T019_O4**: type **OData V4 - Web API**. Activate, then **Publish** (local
service endpoint). Check it in `/IWFND/V4_ADMIN` under the service group, and give the technical
user (FS_DEV) the same authorizations as the other LAS services (SU53 if the first call is refused).

The URL then follows the others:
`/sap/opu/odata4/sap/zapi_fs_las_web_t019_o4/srvd_a2x/sap/zfs_sd_lassale/0001/`

## 8. How LAS will call it (to test in the Gateway client, `/IWFND/GW_CLIENT`)

**Create (maker), header and lines in one deep create:**

```http
POST .../LasSale
Content-Type: application/json
X-CSRF-Token: <fetched>

{
  "CompanyCode": "9990", "SrNo": "00000123", "SanctionNo": "1234", "CustomerNo": "0700000763",
  "CustomerName": "TEST PERSON 1", "Reason": "01",
  "SanctionAmount": 500000.00, "MaxLoanNow": 420000.00, "Shortfall": 80000.00, "OsAmount": 480000.00,
  "Currency": "INR", "Status": "01",
  "CreatedBy": "MAKER1", "CreatedDate": "2026-11-17", "CreatedTime": "11:05:00",
  "_Lines": [
    { "LineNo": "0001", "CollLineNo": "00000002", "Security": "400118", "Isin": "INE002A01018",
      "PledgedQty": 65, "ProposedQty": 60, "Price": 1340.70, "LtvPct": 50, "Currency": "INR", "Status": "01" }
  ]
}
```
Answer 201 with `SaleReqNo` (e.g. `00000001`).

**Approve (checker):** `PATCH .../LasSale(CompanyCode='9990',SaleReqNo='00000001')` with `If-Match`
(the ETag from a GET): `{ "Status": "02", "ApprovedBy": "CHECKER1", "ApprovedDate": "…", "ApprovedTime": "…" }`,
and each line's `ApprovedQty` by `PATCH .../LasSaleLine(CompanyCode='9990',SaleReqNo='00000001',LineNo='0001')`.

**TPI took the transfer:** `PATCH` header `{ "Status": "03", "TpiRef": "…", "TargetDemat": "…" }`.
**Transferred (from TPI's status):** `PATCH` header and lines `{ "Status": "04", "TransferredQty": … }`.

**Read:** `GET .../LasSale?$filter=CompanyCode eq '9990' and Status eq '01'&$expand=_Lines`.

## 9. Checklist

1. Domains and data elements (1), tables T019 and T020 (2), activate.
2. SNRO ZFS_LAS13 with interval 01 (3).
3. CDS root, child and projections (4), activate together.
4. BDEFs (5) and class ZBP_FS_LASSALETP (6), activate together.
5. Service definition and binding (7), publish, authorize FS_DEV.
6. Test the create, PATCH and read of section 8 in `/IWFND/GW_CLIENT`; send LAS the service URL and its
   `$metadata`, and LAS adds the service (`lasSale` in `config/sap-services.json`).

---

## 10. Code: everything in ADT, in order

Create in one package (e.g. the one holding ZFS_LAS_WEB_T003), one transport. Activate each group before
the next.

### 10a. Domains and data elements

In ADT: *New → Other ABAP Repository Object → Dictionary → Domain* (form-based):

| Object | Settings |
|---|---|
| Domain `ZDO_LAS_SALE_STATUS` | CHAR 2, fixed values 01 Raised, 02 Approved, 03 Transfer Initiated, 04 Transferred, 05 Sold, 06 Settled, 07 Rejected, 08 Cancelled |
| Domain `ZDO_LAS_SALE_REASON` | CHAR 2, fixed values 01 Below LTV 3 days, 02 Other |
| Data element `ZDE_LAS_SALE_STATUS` | domain ZDO_LAS_SALE_STATUS, label "Sale Status" |
| Data element `ZDE_LAS_SALE_REASON` | domain ZDO_LAS_SALE_REASON, label "Sale Reason" |

### 10b. Table ZFS_LAS_WEB_T019 (*New → Database Table*, then replace the source)

Replace the `abap.*` types marked *as T003/T007* with the data elements those tables use, so values
convert the same way.

```abap
@EndUserText.label : 'LAS Sale of Securities - request'
@AbapCatalog.enhancement.category : #NOT_EXTENSIBLE
@AbapCatalog.tableCategory : #TRANSPARENT
@AbapCatalog.deliveryClass : #A
@AbapCatalog.dataMaintenance : #RESTRICTED
define table zfs_las_web_t019 {
  key client            : abap.clnt not null;
  key company_code      : bukrs not null;
  key sale_req_no       : abap.numc(8) not null;
  sr_no                 : abap.numc(8);          // as T003 sr_no
  sanction_no           : tb_rfha;
  customer_no           : bu_partner;
  customer_name         : abap.char(80);
  reason                : zde_las_sale_reason;
  @Semantics.amount.currencyCode : 'zfs_las_web_t019.currency'
  sanction_amount       : abap.curr(23,2);
  @Semantics.amount.currencyCode : 'zfs_las_web_t019.currency'
  max_loan_now          : abap.curr(23,2);
  @Semantics.amount.currencyCode : 'zfs_las_web_t019.currency'
  shortfall             : abap.curr(23,2);
  @Semantics.amount.currencyCode : 'zfs_las_web_t019.currency'
  os_amount             : abap.curr(23,2);
  currency              : waers;
  status                : zde_las_sale_status;
  target_demat          : abap.char(16);
  tpi_ref               : abap.char(40);
  receipt_sr_no         : abap.numc(8);          // as T007 sr_no
  remarks               : abap.char(255);
  created_by            : abap.char(12);
  created_date          : abap.dats;
  created_time          : abap.tims;
  approved_by           : abap.char(12);
  approved_date         : abap.dats;
  approved_time         : abap.tims;
  changed_by            : abap.char(12);
  changed_date          : abap.dats;
  changed_time          : abap.tims;
  local_last_changed_at : abp_locinst_lastchange_tstmpl;
  last_changed_at       : abp_lastchange_tstmpl;
}
```

### 10c. Table ZFS_LAS_WEB_T020

```abap
@EndUserText.label : 'LAS Sale of Securities - line'
@AbapCatalog.enhancement.category : #NOT_EXTENSIBLE
@AbapCatalog.tableCategory : #TRANSPARENT
@AbapCatalog.deliveryClass : #A
@AbapCatalog.dataMaintenance : #RESTRICTED
define table zfs_las_web_t020 {
  key client            : abap.clnt not null;
  key company_code      : bukrs not null;
  key sale_req_no       : abap.numc(8) not null;
  key line_no           : abap.numc(4) not null;
  coll_line_no          : abap.numc(8);          // T003 line_no = TPI LineNo
  security              : abap.char(12);         // as T003 security
  isin                  : abap.char(12);
  pledged_qty           : abap.dec(23,3);        // as T003 quantity
  proposed_qty          : abap.dec(23,3);
  approved_qty          : abap.dec(23,3);
  transferred_qty       : abap.dec(23,3);
  sold_qty              : abap.dec(23,3);
  price                 : abap.dec(23,2);
  ltv_pct               : abap.dec(5,2);
  sale_rate             : abap.dec(23,4);
  @Semantics.amount.currencyCode : 'zfs_las_web_t020.currency'
  gross_amount          : abap.curr(23,2);
  @Semantics.amount.currencyCode : 'zfs_las_web_t020.currency'
  charges               : abap.curr(23,2);
  @Semantics.amount.currencyCode : 'zfs_las_web_t020.currency'
  net_amount            : abap.curr(23,2);
  currency              : waers;
  sale_transaction      : tb_rfha;
  contract_note         : abap.char(40);
  settlement_date       : abap.dats;
  status                : zde_las_sale_status;
  local_last_changed_at : abp_locinst_lastchange_tstmpl;
}
```

The table field is `client` here (ADT's default); if your other LAS tables use `mandt`, use `mandt` and keep
the CDS views as they are (the CDS select lists do not name the client).

### 10d. Number range ZFS_LAS13

SNRO → object `ZFS_LAS13`, domain for number length: a NUMC 8 domain (e.g. one created for
`sale_req_no`, or reuse the one ZFS_LAS03 uses, NUMC 8). Intervals → `01`, `00000001` to
`99999999`. In `earlynumbering_create` (section 6a) take the last 8 digits of `number` (`number+12(8)`: `number` is 20 characters).

### 10e. Then sections 4 → 5 → 6 → 7

1. CDS: `ZFS_R_LASSALELINETP` and `ZFS_R_LASSALETP` together (they reference each other), then the two
   `ZFS_C_…` projections. Activate all four at once.
2. BDEF `ZFS_R_LASSALETP` (5a). ADT offers the quick fix "Create behavior implementation class": take it,
   it creates `ZBP_FS_LASSALETP` with empty local handler classes; paste section 6a into the local types
   tab. Then BDEF `ZFS_C_LASSALETP` (5b). Activate BDEFs and class together.
3. Service definition (7), then *New → Service Binding*, `ZAPI_FS_LAS_WEB_T019_O4`, binding type
   **OData V4 - Web API**, Activate, **Publish**.

### 10f. Test without LAS: a console class (EML)

*New → ABAP Class* `ZCL_FS_LASSALE_TEST`, interface `if_oo_adt_classrun`, run with **F9**. It creates
one request with one line, as LAS will, and reads it back. Use a test sanction; delete the row after.

```abap
CLASS zcl_fs_lassale_test DEFINITION PUBLIC FINAL CREATE PUBLIC.
  PUBLIC SECTION.
    INTERFACES if_oo_adt_classrun.
ENDCLASS.

CLASS zcl_fs_lassale_test IMPLEMENTATION.
  METHOD if_oo_adt_classrun~main.
    MODIFY ENTITIES OF zfs_r_lassaletp
      ENTITY LasSale
        CREATE FIELDS ( CompanyCode SrNo SanctionNo CustomerNo CustomerName Reason
                        Shortfall OsAmount Currency Status CreatedBy CreatedDate CreatedTime )
        WITH VALUE #( ( %cid         = 'SALE1'
                        CompanyCode  = '9990'
                        SrNo         = '00000123'
                        SanctionNo   = '1234'
                        CustomerNo   = '0700000763'
                        CustomerName = 'TEST PERSON 1'
                        Reason       = '01'
                        Shortfall    = '80000.00'
                        OsAmount     = '480000.00'
                        Currency     = 'INR'
                        Status       = '01'
                        CreatedBy    = 'MAKER1'
                        CreatedDate  = cl_abap_context_info=>get_system_date( )
                        CreatedTime  = cl_abap_context_info=>get_system_time( ) ) )
        CREATE BY \_Lines
        FIELDS ( LineNo CollLineNo Security Isin PledgedQty ProposedQty Price LtvPct Currency Status )
        WITH VALUE #( ( %cid_ref = 'SALE1'
                        %target  = VALUE #( ( %cid        = 'LINE1'
                                              LineNo      = '0001'
                                              CollLineNo  = '00000002'
                                              Security    = '400118'
                                              Isin        = 'INE002A01018'
                                              PledgedQty  = 65
                                              ProposedQty = 60
                                              Price       = '1340.70'
                                              LtvPct      = 50
                                              Currency    = 'INR'
                                              Status      = '01' ) ) ) )
      MAPPED DATA(mapped)
      FAILED DATA(failed)
      REPORTED DATA(reported).

    IF failed IS NOT INITIAL.
      out->write( 'Create failed:' ).
      LOOP AT reported-lassale INTO DATA(msg).
        out->write( msg-%msg->if_message~get_text( ) ).
      ENDLOOP.
      RETURN.
    ENDIF.

    COMMIT ENTITIES RESPONSE OF zfs_r_lassaletp FAILED DATA(commit_failed) REPORTED DATA(commit_reported).
    IF commit_failed IS NOT INITIAL.
      out->write( 'Save failed (check the status validation and the number range).' ).
      RETURN.
    ENDIF.

    " With early numbering, MAPPED already holds the number SAP gave.
    DATA(no) = mapped-lassale[ 1 ]-SaleReqNo.
    out->write( |Created sale request { no }| ).

    READ ENTITIES OF zfs_r_lassaletp
      ENTITY LasSale ALL FIELDS WITH VALUE #( ( CompanyCode = '9990' SaleReqNo = no ) ) RESULT DATA(sales)
      ENTITY LasSale BY \_Lines ALL FIELDS WITH VALUE #( ( CompanyCode = '9990' SaleReqNo = no ) ) RESULT DATA(lines).
    out->write( sales ).
    out->write( lines ).
  ENDMETHOD.
ENDCLASS.
```

If this works, the OData service works the same way (it runs the same behavior). Then test the HTTP
calls of section 8 in `/IWFND/GW_CLIENT` as FS_DEV, which also proves FS_DEV's authorizations.

### 10g. Common activation errors

| Error | Fix |
|---|---|
| "Field … has no mapping" on BDEF | a field missing in the `mapping for` block (5a) |
| "Early numbering: key field … must be readonly" | `SaleReqNo` must be in `field ( readonly )` |
| CX_NUMBER_RANGES at create | SNRO interval `01` missing, or wrong object name |
| 412 on PATCH | send `If-Match` with the `@odata.etag` from a GET |
| 403 on the service | FS_DEV lacks the service start authorization (SU53) |
