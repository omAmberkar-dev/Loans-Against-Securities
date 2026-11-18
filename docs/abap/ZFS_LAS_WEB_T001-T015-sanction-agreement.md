# SAP changes: the sanction's agreement stage (ZFS_LAS_WEB_T001)

Human, 2026-11-18. This supports the new sanction flow:

```
checker approves → customer signs the agreement → TPI pledges → facility created (Sanction No)
```

It is LAS's side of docs/LAS-PROMPT-SANCTION-AGREEMENT.md.

**Package `ZFS_LAS_2026`.** The objects below were read from DS4/100 on 2026-11-18 through ADT
(read only). The code shows each object as it is now, with the new lines marked `NEW`.

**What stays the same:**
- No Status change: `ZDE_LAS_STATUS` / `ZDO_LAS_STATUS` keep 01–04.
- No change to `ZFS_LAS_WEB_T015`. The document's type travels in its `Comments`.
- No change to the service definition `ZFS_SD_LASSANCTION`.

| #   | Object                                              | Change                                  |
| --- | --------------------------------------------------- | --------------------------------------- |
| 1   | Domain `ZDM_LAS_SANC_STAGE`                         | new                                     |
| 2   | Data element `ZDE_LAS_SANC_STAGE`                   | new                                     |
| 3   | Table `ZFS_LAS_WEB_T001`                            | 5 fields added                          |
| 4   | CDS `ZFS_R_LASSANCTIONTP` (root view)               | 5 fields added                          |
| 5   | CDS `ZFS_C_LASSANCTIONTP` (projection)              | 5 fields added                          |
| 6   | BDEF `ZFS_R_LASSANCTIONTP`                          | 5 mapping lines added                   |
| 7   | BDEF `ZFS_C_LASSANCTIONTP`                          | no change (`use update` covers them)    |
| 8   | Service binding of `ZFS_SD_LASSANCTION`             | check it is published; clear the metadata cache |
| 9   | `ZFS_T_018` (optional)                              | DMS types D03–D05 in category C65       |

---

## 1. Domain `ZDM_LAS_SANC_STAGE`

Built like `ZDM_LAS_TPI_ST`.

| Setting     | Value                                |
| ----------- | ------------------------------------ |
| Short text  | Sanction agreement stage for LAS     |
| Data type   | CHAR                                 |
| Length      | 2                                    |

Fixed values (Value Range tab):

| Fixed value | Short text            |
| ----------- | --------------------- |
| `10`        | Agreement offered     |
| `20`        | Agreement signed      |
| `30`        | Pledged               |
| `40`        | Facility created      |
| `91`        | Declined by customer  |
| `92`        | Agreement expired     |

Blank (initial) means the application is with the maker or the checker.

## 2. Data element `ZDE_LAS_SANC_STAGE`

| Setting       | Value                          |
| ------------- | ------------------------------ |
| Short text    | Sanction agreement stage       |
| Domain        | `ZDM_LAS_SANC_STAGE`           |
| Field labels  | Short `Agr.Stage` · Medium `Agreement Stage` · Long `Sanction Agreement Stage` · Heading `Agreement Stage` |

The other four fields use standard data elements: `xubname` (CHAR 12, user name) and `dats`.

## 3. Table `ZFS_LAS_WEB_T001`

Add the fields after `tpi_status`. They are non-key, so the table is adjusted at activation; check
SE14 if activation asks.

```abap
@EndUserText.label : 'Sanction Details'
@AbapCatalog.enhancement.category : #NOT_EXTENSIBLE
@AbapCatalog.tableCategory : #TRANSPARENT
@AbapCatalog.deliveryClass : #A
@AbapCatalog.dataMaintenance : #ALLOWED
define table zfs_las_web_t001 {

  key mandt             : mandt not null;
  key company_code      : bukrs not null;
  key sr_no             : numc08 not null;
  status                : zde_las_status;
  proposal_date         : dats;
  customer_code         : tb_kunnr_new;
  customer_name         : char255;
  customer_type         : char20;
  penal_interest        : pkond;
  loan_type             : gsart;
  @Semantics.amount.currencyCode : 'vtbfhapo.wzbetr'
  requested_amount      : tpm_amount;
  start_date            : dats;
  end_date              : dats;
  collateral_type       : vvsart;
  security              : ranl;
  @Semantics.amount.currencyCode : 'vtbfhapo.wzbetr'
  quantity              : tpm_amount;
  currency              : waers;
  @Semantics.amount.currencyCode : 'vtbfhapo.wzbetr'
  collateral_value      : tpm_amount;
  ltv_pct               : pkond;
  @Semantics.amount.currencyCode : 'vtbfhapo.wzbetr'
  max_loan_amount       : tpm_amount;
  sanction_no           : tb_rfha;
  remark                : zde_las_remark;
  tpi_status            : zde_las_tpi_st;
  sanc_stage            : zde_las_sanc_stage;   // NEW (18-11-2026) agreement stage
  checker_appr_by       : xubname;              // NEW (18-11-2026) LAS checker who approved
  checker_appr_on       : dats;                 // NEW (18-11-2026) date the checker approved
  agreement_signed_on   : dats;                 // NEW (18-11-2026) signed agreement received
  pledged_on            : dats;                 // NEW (18-11-2026) TPI pledged every line
  include zfs_las_log_struc;
  local_created_by      : abp_creation_user;
  local_created_at      : abp_creation_tstmpl;
  local_last_changed_by : abp_locinst_lastchange_user;
  local_last_changed_at : abp_locinst_lastchange_tstmpl;
  last_changed_at       : abp_lastchange_tstmpl;

}
```

## 4. CDS `ZFS_R_LASSANCTIONTP` (root view)

Add the fields after `remark as Remark`. The element names must be exactly these, because LAS
sends and reads them by name.

```abap
      tpi_status            as TpiStatus,
      remark                as Remark,           // added by OM (19-10-2026)
      sanc_stage            as SancStage,          // NEW (18-11-2026)
      checker_appr_by       as CheckerApprovedBy,  // NEW (18-11-2026)
      checker_appr_on       as CheckerApprovedOn,  // NEW (18-11-2026)
      agreement_signed_on   as AgreementSignedOn,  // NEW (18-11-2026)
      pledged_on            as PledgedOn,          // NEW (18-11-2026)
      created_by            as CreatedBy,
```

## 5. CDS `ZFS_C_LASSANCTIONTP` (projection)

```abap
      TpiStatus,
      Remark,   // added by OM (19-10-2026)
      SancStage,          // NEW (18-11-2026)
      CheckerApprovedBy,  // NEW (18-11-2026)
      CheckerApprovedOn,  // NEW (18-11-2026)
      AgreementSignedOn,  // NEW (18-11-2026)
      PledgedOn,          // NEW (18-11-2026)
      CreatedBy,
```

## 6. Behavior definition `ZFS_R_LASSANCTIONTP`

Add the five lines to `mapping for zfs_las_web_t001`.

- Do **not** add them to `field ( readonly )`: LAS writes all five.
- Do **not** add a determination or validation on them.
- `SetLogStamps` stays as it is, and keeps stamping `ChangedBy` / `ChangedDate` / `ChangedTime` on
  every update, these included.
- `CreatePurchaseDeals` keeps reacting to `TpiStatus` only. LAS never writes `TpiStatus`, so it is
  not triggered. In the new flow, LAS's job creates the purchase deals when it creates the facility.

```abap
  mapping for zfs_las_web_t001
  {
    ...
    TpiStatus = tpi_status;
    Remark = remark;             // added by OM (19-10-2026)
    SancStage = sanc_stage;                    // NEW (18-11-2026)
    CheckerApprovedBy = checker_appr_by;       // NEW (18-11-2026)
    CheckerApprovedOn = checker_appr_on;       // NEW (18-11-2026)
    AgreementSignedOn = agreement_signed_on;   // NEW (18-11-2026)
    PledgedOn = pledged_on;                    // NEW (18-11-2026)
    CreatedBy = created_by;
    ...
  }
```

## 7. Behavior definition `ZFS_C_LASSANCTIONTP`

No change. `use update;` already exposes every field of the projection for PATCH.

## 8. Activate and publish

1. Activate everything in this order:
   1. the domain;
   2. the data element;
   3. the table;
   4. `ZFS_R_LASSANCTIONTP` (view, then BDEF);
   5. `ZFS_C_LASSANCTIONTP` (view).
2. In the OData V4 service binding of `ZFS_SD_LASSANCTION`, check the service is still published.
   If the new properties don't show in `$metadata`, unpublish and republish it.
3. Clear the gateway metadata cache: `/IWFND/CACHE_CLEANUP` (and `/IWBEP/CACHE_CLEANUP` on the
   backend).

## 9. (Optional) DMS types in `ZFS_T_018`

These let SAP name the documents. Without them LAS uses its own names. C65 already holds D01
Sanction Letter and D02 Drawdown Letter.

| Category | DocType | Description                         |
| -------- | ------- | ----------------------------------- |
| C65      | `D03`   | Sanction Dossier                    |
| C65      | `D04`   | Loan Agreement (as offered)         |
| C65      | `D05`   | Loan Agreement (signed by customer) |

ZFS_LAS_WEB_T015 is **not** changed. Please only confirm that FS_DEV may create T015 rows and
PATCH their `Comments` (with the row's `@odata.etag` as If-Match), as T017 allows.

---

## How LAS uses the fields

| Event                                  | T001 PATCH (one request, with If-Match)                         |
| -------------------------------------- | --------------------------------------------------------------- |
| Checker approves                       | `SancStage '10'`, `CheckerApprovedBy`, `CheckerApprovedOn` (Status stays `01`) |
| Customer signs / maker uploads signed  | `SancStage '20'`, `AgreementSignedOn`                           |
| TPI pledged every line (LAS's job)     | `SancStage '30'`, `PledgedOn`                                   |
| Facility created (LAS's job)           | `Status '02'`, `SanctionNo`, `SancStage '40'`                   |
| Customer declines                      | `Status '03'`, `SancStage '91'`, `Remark`                       |
| Offer expires (LAS's job)              | `Status '03'`, `SancStage '92'`, `Remark`                       |
| Checker withdraws the offer            | `Status '04'`, `SancStage ''`, `Remark`                         |

## Checking it is done (read only)

In the `$metadata` of
`/sap/opu/odata4/sap/zfs_sb_lassanction_o4_api/srvd_a2x/sap/zfs_sd_lassanction/0001/`,
`LasSanctionType` has these properties:
- `SancStage` (String 2);
- `CheckerApprovedBy` (String 12);
- `CheckerApprovedOn` (Date);
- `AgreementSignedOn` (Date);
- `PledgedOn` (Date).

Tell me when it is done and I will check it.

## Switching the flow on in LAS

After the check, set `"StageProperty": "SancStage"` under `lasSanction.defaults` in
`config/sap-services.json`. Until then it stays `""` and LAS keeps the old flow, where the
checker's Approve creates the facility.
