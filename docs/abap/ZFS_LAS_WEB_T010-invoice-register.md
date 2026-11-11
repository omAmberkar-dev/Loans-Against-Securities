# ZFS_LAS_WEB_T010 invoice register: table change and OData V4 API (SAP changes)

**Status: proposed 2026-11-09, not compiled or activated.** Written against DS4 client 100,
read on 2026-11-09 (read-only ADT): `ZFS_LAS_WEB_T010` (active, 0 rows, no CDS or service on
it), number range `ZFS_LAS05` "Invoice Number" (interval 01, 10000000–99999999, never used),
`VTBFHAPO`, and R019 (`ZFS_LMSDEMO_R019_F01`, forms `MINT_INVOICE_NUMBER` and `POST_ONE_ROW`),
whose register `ZFS_LMSDEMO_T018` T010 copies. Naming follows the drawdown BO
(`ZFS_R_…TP` / `ZFS_C_…TP`, `ZBP_FS_…TP`, `ZFS_SD_…`, package `ZFS_SLC_APP`).

## Decisions (human, 2026-11-09)

| Question | Decision |
|---|---|
| Who numbers invoices | **SAP**, in this API, from `ZFS_LAS05`, with R019's rules |
| When the row is written | **Before TBB1**: created with PostStatus `01` (Pending) and its number; after TBB1 posts, LAS sets PostStatus `02` and SAP completes the row from `VTBFHAPO` |
| T010's key | **Changed**: `zbustransid` (RAW 16) only exists after posting, so it leaves the key |

## How it works

1. Checker's Post to Finance, per flow: LAS **POSTs** one `LasInvoice` row (key + customer,
   amount, currency, flow description, update type, group tag, interest rate and method),
   PostStatus `01`, **no invoice number**.
2. SAP, on save: `SetInvoiceNo` gives the number (R019's rules, below) and the invoice date;
   `CheckInvoiceNo` refuses the row if no number could be had (message 178). LAS reads the
   number back from the POST's answer.
3. LAS posts the flow (TBB1, as today).
4. LAS **PATCHes** PostStatus `02`. SAP, on save, `CompleteFromFlow` fills the FI document,
   fiscal year, calc from/to, days, base days and base amount from the flow's posted
   `VTBFHAPO` row (latest activity, flow type, due date).
5. A post that fails leaves the row at `01` with its number: the next Post to Finance finds the
   row (same key) and reuses it, so no number is spent twice.

### R019's numbering rules (MINT_INVOICE_NUMBER, POST_ONE_ROW)

| Flow | Number |
|---|---|
| Dues: 1110, 1140, 1120, 1200 | The number already given to a Dues row of the **same customer and group tag in the same due month**; else a new one |
| GST: 1915, 1916, 1917 | The number of its **fee**: the latest non-GST, non-Dues row of the same group tag, disbursement and due date; else a new one |
| Any other flow (a fee) | Always a new one |

Format `FY:26-27/10000001`: the Indian financial year of the invoice date (April–March), then
the `ZFS_LAS05` number without leading zeros. **LAS creates the rows one request at a time**
(as R019 commits each row), so a later row finds the earlier rows' numbers in the database.

## 1. Table `ZFS_LAS_WEB_T010` (empty, so safe to change)

Two changes, then activate (SE14 adjust if the activation asks):
- `zbustransid` leaves the key (it stays as an ordinary field);
- `zbase_amt`'s currency reference is `zfs_las_web_t010.currency` (it pointed at
  `zfs_las_web_t008.zcurr`).

```abap
@EndUserText.label : 'Invoice details'
@AbapCatalog.enhancement.category : #NOT_EXTENSIBLE
@AbapCatalog.tableCategory : #TRANSPARENT
@AbapCatalog.deliveryClass : #A
@AbapCatalog.dataMaintenance : #ALLOWED
define table zfs_las_web_t010 {

  key mandt             : mandt not null;
  key zbukrs            : bukrs not null;
  key gsart             : vvsart not null;
  key zsanc_no          : tb_rfha not null;
  key zdisb_no          : tb_rfha not null;
  key zdue_date         : dats not null;
  key zflow             : zde_las_flow not null;
  zbustransid           : tpm_bustransid;
  zflow_desc            : zde_flow_desc;
  zupdate_type          : zde_las_updatetype;
  zcustomer             : kunnr;
  @Semantics.amount.currencyCode : 'zfs_las_web_t010.currency'
  zinv_amt              : tpm_amount;
  currency              : waers;
  zinvoice_no           : zdt_las_invoiceno;
  zdoc_no               : belnr_d;
  zinv_date             : dats;
  zint_calc_method      : zfs_las_icm;
  zint_rate             : zfs_las_irate;
  zgjahr                : gjahr;
  zpost_status          : zde_las_status;
  zcalc_from            : dats;
  zcalc_to              : dats;
  zgroup_tag            : char20;
  @Semantics.amount.currencyCode : 'zfs_las_web_t010.currency'
  zbase_amt             : tpm_amount;
  zno_of_days           : atage;
  remark                : zde_las_remark;
  zbase_days            : zde_las_basedays;
  status                : zde_las_status;
  include zfs_las_log_struc;
  local_created_by      : abp_creation_user;
  local_created_at      : abp_creation_tstmpl;
  local_last_changed_by : abp_locinst_lastchange_user;
  local_last_changed_at : abp_locinst_lastchange_tstmpl;
  last_changed_at       : abp_lastchange_tstmpl;

}
```

## 2. Message, class `ZFS_TRM_MSG`

| No. | Text |
|---|---|
| 178 | `Invoice number could not be generated (number range &1, interval &2).` |

(001–177 are taken: 176/177 are the repayment schedule's.)

## 3. View `ZFS_R_LASINVOICETP`

```abap
@AccessControl.authorizationCheck: #NOT_REQUIRED
@EndUserText.label: 'LAS Invoice Register'
define root view entity ZFS_R_LASINVOICETP
  as select from zfs_las_web_t010
{
  key zbukrs                as CompanyCode,
  key gsart                 as ProductType,
  key zsanc_no              as SanctionNo,
  key zdisb_no              as DisbursementNo,
  key zdue_date             as DueDate,
  key zflow                 as FlowType,
      zbustransid           as BusTransId,
      zflow_desc            as FlowDescription,
      zupdate_type          as UpdateType,
      zcustomer             as Customer,
      @Semantics.amount.currencyCode: 'Currency'
      zinv_amt              as InvoiceAmount,
      currency              as Currency,
      zinvoice_no           as InvoiceNo,
      zdoc_no               as DocumentNo,
      zinv_date             as InvoiceDate,
      zint_calc_method      as InterestCalcMethod,
      zint_rate             as InterestRate,
      zgjahr                as FiscalYear,
      zpost_status          as PostStatus,
      zcalc_from            as CalcFrom,
      zcalc_to              as CalcTo,
      zgroup_tag            as GroupTag,
      @Semantics.amount.currencyCode: 'Currency'
      zbase_amt             as BaseAmount,
      zno_of_days           as NoOfDays,
      zbase_days            as BaseDays,
      remark                as Remark,
      status                as Status,
      created_by            as CreatedBy,
      created_time          as CreatedTime,
      created_date          as CreatedDate,
      changed_by            as ChangedBy,
      changed_time          as ChangedTime,
      changed_date          as ChangedDate,
      @Semantics.user.createdBy: true
      local_created_by      as LocalCreatedBy,
      @Semantics.systemDateTime.createdAt: true
      local_created_at      as LocalCreatedAt,
      @Semantics.user.localInstanceLastChangedBy: true
      local_last_changed_by as LocalLastChangedBy,
      @Semantics.systemDateTime.localInstanceLastChangedAt: true
      local_last_changed_at as LocalLastChangedAt,
      @Semantics.systemDateTime.lastChangedAt: true
      last_changed_at       as LastChangedAt
}
```

## 4. View `ZFS_C_LASINVOICETP`

```abap
@AccessControl.authorizationCheck: #NOT_REQUIRED
@EndUserText.label: 'LAS Invoice Register - Projection'
@ObjectModel.semanticKey: [ 'CompanyCode', 'DisbursementNo', 'DueDate', 'FlowType' ]
define root view entity ZFS_C_LASINVOICETP
  provider contract transactional_query
  as projection on ZFS_R_LASINVOICETP
{
  key CompanyCode,
  key ProductType,
  key SanctionNo,
  key DisbursementNo,
  key DueDate,
  key FlowType,
      BusTransId,
      FlowDescription,
      UpdateType,
      Customer,
      InvoiceAmount,
      Currency,
      InvoiceNo,
      DocumentNo,
      InvoiceDate,
      InterestCalcMethod,
      InterestRate,
      FiscalYear,
      PostStatus,
      CalcFrom,
      CalcTo,
      GroupTag,
      BaseAmount,
      NoOfDays,
      BaseDays,
      Remark,
      Status,
      CreatedBy,
      CreatedTime,
      CreatedDate,
      ChangedBy,
      ChangedTime,
      ChangedDate,
      LocalCreatedBy,
      LocalCreatedAt,
      LocalLastChangedBy,
      LocalLastChangedAt,
      LastChangedAt
}
```

## 5. Behavior definition `ZFS_R_LASINVOICETP` (Managed; save only, then step 6)

```abap
managed implementation in class ZBP_FS_LASINVOICETP unique;
strict ( 2 );

define behavior for ZFS_R_LASINVOICETP alias LasInvoice
persistent table zfs_las_web_t010
etag master LocalLastChangedAt
lock master
authorization master ( global )
{
  field ( mandatory : create, readonly : update )
   CompanyCode, ProductType, SanctionNo, DisbursementNo, DueDate, FlowType;
  field ( mandatory : create ) Customer, InvoiceAmount, Currency;
  field ( readonly )
   InvoiceNo,
   InvoiceDate,
   BusTransId,
   CalcFrom,
   CalcTo,
   NoOfDays,
   BaseDays,
   BaseAmount,
   CreatedBy,
   CreatedTime,
   CreatedDate,
   ChangedBy,
   ChangedTime,
   ChangedDate,
   LocalCreatedBy,
   LocalCreatedAt,
   LocalLastChangedBy,
   LocalLastChangedAt,
   LastChangedAt;

  create;
  update;
  delete;

  determination SetInvoiceNo on save { create; }
  determination CompleteFromFlow on save { field PostStatus; }
  determination SetLogStamps on save { create; update; }
  validation CheckInvoiceNo on save { create; }

  mapping for zfs_las_web_t010
  {
    CompanyCode        = zbukrs;
    ProductType        = gsart;
    SanctionNo         = zsanc_no;
    DisbursementNo     = zdisb_no;
    DueDate            = zdue_date;
    FlowType           = zflow;
    BusTransId         = zbustransid;
    FlowDescription    = zflow_desc;
    UpdateType         = zupdate_type;
    Customer           = zcustomer;
    InvoiceAmount      = zinv_amt;
    Currency           = currency;
    InvoiceNo          = zinvoice_no;
    DocumentNo         = zdoc_no;
    InvoiceDate        = zinv_date;
    InterestCalcMethod = zint_calc_method;
    InterestRate       = zint_rate;
    FiscalYear         = zgjahr;
    PostStatus         = zpost_status;
    CalcFrom           = zcalc_from;
    CalcTo             = zcalc_to;
    GroupTag           = zgroup_tag;
    BaseAmount         = zbase_amt;
    NoOfDays           = zno_of_days;
    BaseDays           = zbase_days;
    Remark             = remark;
    Status             = status;
    CreatedBy          = created_by;
    CreatedTime        = created_time;
    CreatedDate        = created_date;
    ChangedBy          = changed_by;
    ChangedTime        = changed_time;
    ChangedDate        = changed_date;
    LocalCreatedBy     = local_created_by;
    LocalCreatedAt     = local_created_at;
    LocalLastChangedBy = local_last_changed_by;
    LocalLastChangedAt = local_last_changed_at;
    LastChangedAt      = last_changed_at;
  }
}
```

## 6. Class `ZBP_FS_LASINVOICETP`, tab Local Types

Create it with Ctrl+1 on the class name in step 5's first line; leave Global Class as
generated; replace everything in **Local Types** with:

```abap
CLASS lhc_lasinvoice DEFINITION INHERITING FROM cl_abap_behavior_handler.
  PRIVATE SECTION.
    CONSTANTS:
      c_nr_object TYPE cl_numberrange_runtime=>nr_object VALUE 'ZFS_LAS05',
      c_nr_range  TYPE cl_numberrange_runtime=>nr_interval VALUE '01',
      c_posted    TYPE zde_las_status VALUE '02'.

    METHODS get_global_authorizations FOR GLOBAL AUTHORIZATION
      IMPORTING REQUEST requested_authorizations FOR LasInvoice RESULT result.

    METHODS set_invoice_no FOR DETERMINE ON SAVE
      IMPORTING keys FOR LasInvoice~SetInvoiceNo.

    METHODS complete_from_flow FOR DETERMINE ON SAVE
      IMPORTING keys FOR LasInvoice~CompleteFromFlow.

    METHODS set_log_stamps FOR DETERMINE ON SAVE
      IMPORTING keys FOR LasInvoice~SetLogStamps.

    METHODS check_invoice_no FOR VALIDATE ON SAVE
      IMPORTING keys FOR LasInvoice~CheckInvoiceNo.

    METHODS mint_invoice_no
      IMPORTING iv_date      TYPE d
      RETURNING VALUE(rv_no) TYPE zdt_las_invoiceno.

    METHODS is_dues
      IMPORTING iv_flow      TYPE zde_las_flow
      RETURNING VALUE(rv_is) TYPE abap_bool.

    METHODS is_gst
      IMPORTING iv_flow      TYPE zde_las_flow
      RETURNING VALUE(rv_is) TYPE abap_bool.
ENDCLASS.

CLASS lhc_lasinvoice IMPLEMENTATION.
  METHOD get_global_authorizations.
    " Service start authorization is the gate; the BO itself allows every operation (as LasDrawdown).
    result = VALUE #( %create = if_abap_behv=>auth-allowed
                      %update = if_abap_behv=>auth-allowed
                      %delete = if_abap_behv=>auth-allowed ).
  ENDMETHOD.

  METHOD is_dues.
    rv_is = xsdbool( iv_flow = '1110' OR iv_flow = '1140' OR iv_flow = '1120' OR iv_flow = '1200' ).
  ENDMETHOD.

  METHOD is_gst.
    rv_is = xsdbool( iv_flow = '1915' OR iv_flow = '1916' OR iv_flow = '1917' ).
  ENDMETHOD.

  METHOD mint_invoice_no.
    " R019 MINT_INVOICE_NUMBER: ZFS_LAS05 and FY:yy-yy/n, the Indian financial year (April-March).
    DATA number TYPE cl_numberrange_runtime=>nr_number.
    DATA yy_from TYPE n LENGTH 2.
    DATA yy_to   TYPE n LENGTH 2.
    TRY.
        cl_numberrange_runtime=>number_get( EXPORTING nr_range_nr = c_nr_range
                                                      object      = c_nr_object
                                            IMPORTING number      = number ).
      CATCH cx_number_ranges.
        RETURN.
    ENDTRY.
    DATA(year) = CONV i( iv_date(4) ).
    DATA(fy_start) = COND i( WHEN iv_date+4(2) < '04' THEN year - 1 ELSE year ).
    yy_from = fy_start MOD 100.
    yy_to   = ( fy_start + 1 ) MOD 100.
    DATA(digits) = CONV string( number ).
    SHIFT digits LEFT DELETING LEADING '0'.
    rv_no = |FY:{ yy_from }-{ yy_to }/{ digits }|.
  ENDMETHOD.

  METHOD set_invoice_no.
    " R019 POST_ONE_ROW's rules. LAS creates one row per request, so the rows before it are
    " already in the database when this runs.
    READ ENTITIES OF zfs_r_lasinvoicetp IN LOCAL MODE
      ENTITY LasInvoice
        FIELDS ( CompanyCode DisbursementNo DueDate FlowType Customer GroupTag InvoiceNo )
        WITH CORRESPONDING #( keys )
      RESULT DATA(invoices).

    DATA(today) = cl_abap_context_info=>get_system_date( ).
    DATA updates TYPE TABLE FOR UPDATE zfs_r_lasinvoicetp\\LasInvoice.

    LOOP AT invoices INTO DATA(inv) WHERE InvoiceNo IS INITIAL.
      DATA(number) = VALUE zdt_las_invoiceno( ).

      IF is_dues( inv-FlowType ) = abap_true.
        " Dues: one number per customer and group tag in the due month.
        DATA(month_from) = inv-DueDate.
        month_from+6(2) = '01'.
        DATA(next_month) = CONV d( month_from + 31 ).
        next_month+6(2) = '01'.
        DATA(month_to) = CONV d( next_month - 1 ).
        SELECT zinvoice_no FROM zfs_las_web_t010
          WHERE zbukrs      = @inv-CompanyCode
            AND zcustomer   = @inv-Customer
            AND zgroup_tag  = @inv-GroupTag
            AND zflow       IN ( '1110', '1140', '1120', '1200' )
            AND zdue_date   BETWEEN @month_from AND @month_to
            AND zinvoice_no <> @space
          INTO TABLE @DATA(dues_numbers)
          UP TO 1 ROWS.
        IF dues_numbers IS NOT INITIAL.
          number = dues_numbers[ 1 ]-zinvoice_no.
        ENDIF.

      ELSEIF is_gst( inv-FlowType ) = abap_true.
        " GST: the number of its fee, the latest fee row of the same disbursement and due date.
        SELECT zinvoice_no FROM zfs_las_web_t010
          WHERE zbukrs      = @inv-CompanyCode
            AND zgroup_tag  = @inv-GroupTag
            AND zdisb_no    = @inv-DisbursementNo
            AND zdue_date   = @inv-DueDate
            AND zflow       NOT IN ( '1915', '1916', '1917', '1110', '1140', '1120', '1200' )
            AND zinvoice_no <> @space
          ORDER BY created_date DESCENDING, created_time DESCENDING
          INTO TABLE @DATA(fee_numbers)
          UP TO 1 ROWS.
        IF fee_numbers IS NOT INITIAL.
          number = fee_numbers[ 1 ]-zinvoice_no.
        ENDIF.
      ENDIF.

      " Fees always; Dues and GST when there is nothing to reuse.
      IF number IS INITIAL.
        number = mint_invoice_no( today ).
      ENDIF.
      " None to be had: CheckInvoiceNo refuses the row.
      IF number IS NOT INITIAL.
        APPEND VALUE #( %tky        = inv-%tky
                        InvoiceNo   = number
                        InvoiceDate = today ) TO updates.
      ENDIF.
    ENDLOOP.

    IF updates IS NOT INITIAL.
      MODIFY ENTITIES OF zfs_r_lasinvoicetp IN LOCAL MODE
        ENTITY LasInvoice
          UPDATE FIELDS ( InvoiceNo InvoiceDate ) WITH updates.
    ENDIF.
  ENDMETHOD.

  METHOD check_invoice_no.
    READ ENTITIES OF zfs_r_lasinvoicetp IN LOCAL MODE
      ENTITY LasInvoice
        FIELDS ( InvoiceNo ) WITH CORRESPONDING #( keys )
      RESULT DATA(invoices).
    LOOP AT invoices INTO DATA(inv) WHERE InvoiceNo IS INITIAL.
      APPEND VALUE #( %tky = inv-%tky ) TO failed-lasinvoice.
      APPEND VALUE #( %tky = inv-%tky
                      %msg = new_message( id       = 'ZFS_TRM_MSG'
                                          number   = '178'
                                          severity = if_abap_behv_message=>severity-error
                                          v1       = c_nr_object
                                          v2       = c_nr_range ) ) TO reported-lasinvoice.
    ENDLOOP.
  ENDMETHOD.

  METHOD complete_from_flow.
    " After TBB1 (PostStatus 02): the posted flow's VTBFHAPO row at the deal's latest activity,
    " as R019 reads it: the FI document and year, the calc period, days and base.
    READ ENTITIES OF zfs_r_lasinvoicetp IN LOCAL MODE
      ENTITY LasInvoice
        FIELDS ( CompanyCode DisbursementNo DueDate FlowType PostStatus DocumentNo FiscalYear )
        WITH CORRESPONDING #( keys )
      RESULT DATA(invoices).

    DATA updates TYPE TABLE FOR UPDATE zfs_r_lasinvoicetp\\LasInvoice.

    LOOP AT invoices INTO DATA(inv) WHERE PostStatus = c_posted.
      DATA(deal) = CONV tb_rfha( |{ inv-DisbursementNo ALPHA = IN }| ).
      SELECT SINGLE MAX( rfhazu ) FROM vtbfhapo
        WHERE bukrs = @inv-CompanyCode
          AND rfha  = @deal
        INTO @DATA(activity).
      SELECT dbervon, dberbis, atage, abastage, bbasis, belnr, gjahr
        FROM vtbfhapo
        WHERE bukrs   = @inv-CompanyCode
          AND rfha    = @deal
          AND rfhazu  = @activity
          AND sfhazba = @inv-FlowType
          AND dfaell  = @inv-DueDate
        INTO TABLE @DATA(flows)
        UP TO 1 ROWS.
      IF flows IS INITIAL.
        CONTINUE.
      ENDIF.
      DATA(flow) = flows[ 1 ].
      APPEND VALUE #( %tky       = inv-%tky
                      CalcFrom   = flow-dbervon
                      CalcTo     = flow-dberbis
                      NoOfDays   = flow-atage
                      BaseDays   = flow-abastage
                      BaseAmount = flow-bbasis
                      DocumentNo = COND #( WHEN inv-DocumentNo IS INITIAL THEN flow-belnr ELSE inv-DocumentNo )
                      FiscalYear = COND #( WHEN inv-FiscalYear IS INITIAL THEN flow-gjahr ELSE inv-FiscalYear ) )
        TO updates.
    ENDLOOP.

    IF updates IS NOT INITIAL.
      MODIFY ENTITIES OF zfs_r_lasinvoicetp IN LOCAL MODE
        ENTITY LasInvoice
          UPDATE FIELDS ( CalcFrom CalcTo NoOfDays BaseDays BaseAmount DocumentNo FiscalYear ) WITH updates.
    ENDIF.
  ENDMETHOD.

  METHOD set_log_stamps.
    " The ZFS_LAS_LOG_STRUC stamps, as ZBP_FS_LASDRAWDOWNTP does for T004. The MODIFY below
    " re-triggers this determination, so it only writes values that differ.
    READ ENTITIES OF zfs_r_lasinvoicetp IN LOCAL MODE
      ENTITY LasInvoice
        FIELDS ( CreatedBy ChangedBy ChangedDate ChangedTime ) WITH CORRESPONDING #( keys )
      RESULT DATA(rows).
    IF rows IS INITIAL.
      RETURN.
    ENDIF.

    SELECT zbukrs, gsart, zsanc_no, zdisb_no, zdue_date, zflow FROM zfs_las_web_t010
      FOR ALL ENTRIES IN @rows
      WHERE zbukrs    = @rows-CompanyCode
        AND gsart     = @rows-ProductType
        AND zsanc_no  = @rows-SanctionNo
        AND zdisb_no  = @rows-DisbursementNo
        AND zdue_date = @rows-DueDate
        AND zflow     = @rows-FlowType
      INTO TABLE @DATA(persisted).
    SORT persisted BY zbukrs gsart zsanc_no zdisb_no zdue_date zflow.

    DATA(user) = CONV ernam( cl_abap_context_info=>get_user_technical_name( ) ).
    DATA(today) = cl_abap_context_info=>get_system_date( ).
    DATA(now) = cl_abap_context_info=>get_system_time( ).

    DATA created_stamps TYPE TABLE FOR UPDATE zfs_r_lasinvoicetp\\LasInvoice.
    DATA changed_stamps TYPE TABLE FOR UPDATE zfs_r_lasinvoicetp\\LasInvoice.

    LOOP AT rows INTO DATA(row).
      READ TABLE persisted TRANSPORTING NO FIELDS
           WITH KEY zbukrs = row-CompanyCode gsart = row-ProductType zsanc_no = row-SanctionNo
                    zdisb_no = row-DisbursementNo zdue_date = row-DueDate zflow = row-FlowType
           BINARY SEARCH.
      IF sy-subrc <> 0.
        IF row-CreatedBy IS INITIAL.
          APPEND VALUE #( %tky        = row-%tky
                          CreatedBy   = user
                          CreatedDate = today
                          CreatedTime = now ) TO created_stamps.
        ENDIF.
      ELSEIF    row-ChangedBy   <> user
             OR row-ChangedDate <> today
             OR row-ChangedTime <> now.
        APPEND VALUE #( %tky        = row-%tky
                        ChangedBy   = user
                        ChangedDate = today
                        ChangedTime = now ) TO changed_stamps.
      ENDIF.
    ENDLOOP.

    IF created_stamps IS NOT INITIAL.
      MODIFY ENTITIES OF zfs_r_lasinvoicetp IN LOCAL MODE
        ENTITY LasInvoice
          UPDATE FIELDS ( CreatedBy CreatedDate CreatedTime ) WITH created_stamps.
    ENDIF.
    IF changed_stamps IS NOT INITIAL.
      MODIFY ENTITIES OF zfs_r_lasinvoicetp IN LOCAL MODE
        ENTITY LasInvoice
          UPDATE FIELDS ( ChangedBy ChangedDate ChangedTime ) WITH changed_stamps.
    ENDIF.
  ENDMETHOD.
ENDCLASS.
```

## 7. Projection behavior `ZFS_C_LASINVOICETP`

```abap
projection;
strict ( 2 );

define behavior for ZFS_C_LASINVOICETP alias LasInvoice
use etag

{
  use create;
  use update;
  use delete;
}
```

## 8. Service definition `ZFS_SD_LASINVOICE` and binding

```abap
@EndUserText.label: 'LAS Invoice Register Web API'
define service ZFS_SD_LASINVOICE {
  expose ZFS_C_LASINVOICETP as LasInvoice;
}
```

Binding `ZFS_SB_LASINVOICE_O4_API`, **OData V4 - Web API**, activate, **Publish**.

## Status values

`zpost_status` uses domain `ZDO_LAS_STATUS`: LAS writes `01` (texts "Pending") before
posting and `02` after (the domain's text says "Approved"; a text "Posted" would read better,
but the value works as it is). `status` is left for later.

## Test once published (LAS reads; the writes are for the SAP team)

1. `$metadata`: `LasInvoice` with keys CompanyCode, ProductType, SanctionNo, DisbursementNo,
   DueDate, FlowType; InvoiceNo, InvoiceDate, CalcFrom … BaseAmount Computed.
2. POST one row (PostStatus `01`, no InvoiceNo): the answer carries `FY:26-27/10000001` and
   today's InvoiceDate; a second Dues row of the same customer, group tag and month gets the
   same number; a fee gets a new one.
3. PATCH PostStatus `02` on a row whose flow is posted: CalcFrom/To, NoOfDays, BaseDays,
   BaseAmount, DocumentNo, FiscalYear filled from VTBFHAPO.
