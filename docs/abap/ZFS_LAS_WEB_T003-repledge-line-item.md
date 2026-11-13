# ZFS_LAS_WEB_T003: pledge the same security again on a sanction

**Requested by:** the business, 2026-11-12. The request: "the same collateral can be pledged for the
same sanction again so as to increase the value (in the Pledge collateral scenario)."
**Owner:** ABAP team. LAS reads and writes T003 only through `LasSanctionCollateral` in
ZFS_SD_LASSANCTION.

## Status (read from DS4 on 2026-11-12)

| Object | State |
|---|---|
| Table ZFS_LAS_WEB_T003 | **Done.** Key is `mandt + company_code + sr_no + line_no` (`line_no` NUMC 8); `security` is not a key field |
| Number range object ZFS_LAS12 | **Done**, as reported. Interval `01` must exist in SNRO |
| CDS ZFS_R_LASSANCTIONCOLTP | **To do.** Still `key security as Security`; has no `LineNum` |
| CDS ZFS_C_LASSANCTIONCOLTP | **To do.** Still keys `Security`; semantic key `CompanyCode, SrNo, Security` |
| BDEF ZFS_R_LASSANCTIONTP (collateral part) | **To do.** No `LineNum`, no numbering, no mapping |
| Class ZBP_FS_LASSANCTIONTP | **To do.** Collateral stamps and purchase deals read lines by `security` |

Until the CDS and BDEF are changed, the service no longer matches its table: every
`LasSanctionCollateral` read, create or change may fail. Please activate the changes below
together.

Check after activation that existing rows came through the table conversion (SE14 log). Today each
sanction has one line, with `line_no` `00000000`.

## 1. ZFS_R_LASSANCTIONCOLTP

```abap
  key company_code          as CompanyCode,
  key sr_no                 as SrNo,
  key line_no               as LineNum,
      security              as Security,
      ...
```

## 2. ZFS_C_LASSANCTIONCOLTP

```abap
@ObjectModel.semanticKey: [ 'CompanyCode', 'SrNo', 'LineNum' ]
define view entity ZFS_C_LASSANCTIONCOLTP
  as projection on ZFS_R_LASSANCTIONCOLTP
{
  key CompanyCode,
  key SrNo,
  key LineNum,
      Security,
      ...
```

## 3. BDEF ZFS_R_LASSANCTIONTP: the collateral entity

Make these changes to the collateral entity:
- add `early numbering`;
- add `LineNum` to the read-only fields;
- add `LineNum = line_no` to the mapping.

`Security` stays mandatory on create and read-only on update.

```abap
define behavior for ZFS_R_LASSANCTIONCOLTP alias LasSanctionCollateral
persistent table zfs_las_web_t003
early numbering
lock dependent by _Sanction
authorization dependent by _Sanction
etag master LocalLastChangedAt
{
  field ( mandatory : create, readonly : update )
   Security;

  field ( readonly )
   CompanyCode,
   SrNo,
   LineNum,
   ...

  mapping for zfs_las_web_t003
  {
    CompanyCode = company_code;
    SrNo = sr_no;
    LineNum = line_no;
    Security = security;
    ...
```

The header entity creates collateral through `association _Collateral { create; }`. With early
numbering on the child, that association needs its own numbering method in the parent's handler
(section 4a).

## 4. Class ZBP_FS_LASSANCTIONTP

### 4a. Number the new line (lhc_lassanction)

```abap
    CONSTANTS:
      c_line_nr_object TYPE cl_numberrange_runtime=>nr_object   VALUE 'ZFS_LAS12',
      c_line_nr_range  TYPE cl_numberrange_runtime=>nr_interval VALUE '01'.

    METHODS earlynumbering_cba_collateral FOR NUMBERING
      IMPORTING entities FOR CREATE LasSanction\_Collateral.
```

```abap
  METHOD earlynumbering_cba_collateral.
    DATA number TYPE cl_numberrange_runtime=>nr_number.

    LOOP AT entities INTO DATA(entity).
      LOOP AT entity-%target INTO DATA(target).
        TRY.
            cl_numberrange_runtime=>number_get( EXPORTING nr_range_nr = c_line_nr_range
                                                          object      = c_line_nr_object
                                                IMPORTING number      = number ).
          CATCH cx_number_ranges.
            APPEND VALUE #( %cid = target-%cid ) TO failed-lassanctioncollateral.
            APPEND VALUE #( %cid = target-%cid
                            %msg = new_message( id       = 'ZFS_TRM_MSG'
                                                number   = '053'
                                                severity = if_abap_behv_message=>severity-error
                                                v1       = c_line_nr_object
                                                v2       = 'LineNum' ) ) TO reported-lassanctioncollateral.
            CONTINUE.
        ENDTRY.
        APPEND VALUE #( %cid        = target-%cid
                        CompanyCode = entity-CompanyCode
                        SrNo        = entity-SrNo
                        LineNum      = CONV #( number ) ) TO mapped-lassanctioncollateral.
      ENDLOOP.
    ENDLOOP.
  ENDMETHOD.
```

### 4b. `set_col_log_stamps` (lhc_collateral): find persisted lines by `line_no`

```abap
    SELECT company_code, sr_no, line_no FROM zfs_las_web_t003
      FOR ALL ENTRIES IN @lines
      WHERE company_code = @lines-CompanyCode
        AND sr_no        = @lines-SrNo
        AND line_no      = @lines-LineNum
      INTO TABLE @DATA(persisted).
    SORT persisted BY company_code sr_no line_no.
    ...
      READ TABLE persisted TRANSPORTING NO FIELDS
           WITH KEY company_code = line-CompanyCode sr_no = line-SrNo line_no = line-LineNum
           BINARY SEARCH.
```

### 4c. `create_purchase_deals` (lhc_lassanction): one deal per line, not per security

Two lines of the same security must each get their own deal:
- read `LineNum` with the lines;
- build `%cid` from `LineNum`, in both places it is built.

```abap
    READ ENTITIES OF zfs_r_lassanctiontp IN LOCAL MODE
      ENTITY LasSanction BY \_Collateral
        FIELDS ( LineNum Security Quantity CollateralValue PurTransaction ) WITH CORRESPONDING #( sanctions )
      RESULT DATA(lines).
    ...
      APPEND VALUE #( %cid = |{ line-CompanyCode }{ line-SrNo }{ line-LineNum }|
    ...
      DATA(deal) = deals[ %cid = |{ line-CompanyCode }{ line-SrNo }{ line-LineNum }| ].
```

The messages may keep naming the security (`v1 = line-Security`).

## 5. Other readers of T003

Check any program that reads T003 assuming one line per security, and make it treat two lines of
the same security as two holdings. In particular:
- the TRM purchase deal BAdI;
- the DPD / collateral monitoring reports.

## LAS (done 2026-11-12, works with the service before and after the change)

- Each collateral line keeps SAP's `LineNum` (`server/workspace/sap-workspace.mjs`).
- A line is addressed by `LineNum` when SAP gives one, else by `Security`
  (`collateralLinePath` and `lineKey` in `server/integrations/sap/loan-sanction.mjs`). This covers:
  - recording the purchase deal and the Sanction No;
  - the application edit;
  - Add collateral's undo;
  - the checker's Reject.
- Add collateral may pledge a security already on the sanction. The "already pledged" blocks are
  gone from the form and the rules.
- TPI: an addition is matched to the newest line of its security in the sanction's added pledgings,
  never the original pledge's line. Adding a security again is refused only while an earlier
  addition of it is still Initiated in TPI.
