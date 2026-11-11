# Drawdown principal repayment: Installment, EMI, User Defined (SAP changes)

**Status: proposed 2026-11-06, not compiled or activated.** Written against the objects as
they are in DS4 client 100, read on 2026-11-06 (read-only ADT): `ZFS_CE_TrmIrateTP` and its
behavior pool `ZBP_FS_TRMIRATETP`, `ZCL_FS_TRM_IRATE_QUERY`, `ZFS_R_LASDRAWDOWNTP` /
`ZFS_C_LASDRAWDOWNTP` (table `ZFS_LAS_WEB_T004`), and the 23A customizing (AT11, AT13).
R004 (`ZFS_LMSDEMO_R004`) is the functional reference.

Today a drawdown records its Principal Repayment Type (`LasDrawdown.PrincipleRepaymentType`,
done 2026-11-06), but every TRM deal is still created with one final repayment. Checked
2026-11-06: drawdowns 10000176 (Installment, deal 70000054) and 10000175 (EMI, deal
70000053) each have one 1120 flow of 3,00,000 on 31-12-2027.

## How each type is built (all in the one `BAPI_FTR_IRATE_DEALCREATE` call)

| `PrincipleRepaymentType` | Deal | Schedule worked out by |
|---|---|---|
| `02` Bullet | As today: no repayment fields | SAP (final repayment) |
| `01` Installment | Instalment repayment condition **1130**, structure **2** | SAP |
| `03` EMI | Annuity repayment condition **1140**, structure **3** | SAP |
| `04` User Defined | One principal main flow **1110** per row of the maker's schedule | The maker (T018) |

Deal and repayment are created together or not at all: there is never a deal without its
repayment, and nothing to clean up after a refusal.

### The codes, as the system holds them (no confirmation needed)

| What | Value | Source |
|---|---|---|
| Condition types allowed on 23A, transaction type 100 | 1130 Instalment repayment, 1140 Annuity repayment, 1150, 1160 Loan: Final Repayment, 1230 Loan: Interest Due | AT11, TZK0A |
| Flow types allowed on 23A, transaction type 100 | 1106, 1108, **1110**, 1118, 1400, 1901 | AT13 |
| `repay_structure` (domain `T_REPAYM_STRUCTURE`) | 1 Final, **2 Instalment**, **3 Annuity** | DD07T |
| `repay_frequency_cat` (`T_SRHYTHM`) | **3 Monthly** (0 manual, 1 end of term, 2 last day of month, 4 daily, 5 first day) | DD07T |
| `repay_frequency_unit` (`T_ARHYTM_UNIT`) | 1 Days, **2 Months** | DD07T |

LAS keeps these in `config/sap-services.json` (`trmIrate.defaults`), not in code.

## What changes

| # | Object | Change |
|---|--------|--------|
| 1 | `ZFS_LAS_WEB_T004` / `LasDrawdown` | Field `PrincipleRepaymentFreq` |
| 2 | New `ZFS_LAS_WEB_T018` + `ZFS_SD_LASREPAYSCH` | The User Defined schedule, from the maker's submit to the checker's Approve |
| 3 | `ZFS_CE_TrmIrateTP` + `ZBP_FS_TRMIRATETP` create | The repayment fields and the User Defined main flows |
| 4 | `ZCL_FS_TRM_IRATE_QUERY=>read_deal` | Return the repayment fields, so a created deal can be checked |
| 5 | Message class `ZFS_TRM_MSG` | Messages 176 and 177 (001–175 are taken; checked in T100 2026-11-06) |

---

## 1. `LasDrawdown`: `PrincipleRepaymentFreq`

How often principal is repaid, for Installment and EMI (blank for Bullet and User Defined).
Same pattern as `PrincipleRepaymentType`, **including the `mapping for` line**: without it
the value is accepted and silently not saved (what happened to `PrincipleRepaymentType` on
2026-11-06 at first).

Values LAS sends: `01` Monthly, `02` Quarterly, `03` Semi-Annually, `04` Annually, blank.

`ZFS_LAS_WEB_T004`:
```abap
  principle_repayment_freq : abap.char(2);
```
`ZFS_R_LASDRAWDOWNTP`, after `PrincipleRepaymentType`:
```abap
      principle_repayment_freq    as PrincipleRepaymentFreq,
```
`ZFS_C_LASDRAWDOWNTP`, after `PrincipleRepaymentType`:
```abap
      PrincipleRepaymentFreq,
```
Behavior definition `ZFS_R_LASDRAWDOWNTP`, `mapping for zfs_las_web_t004`:
```abap
    PrincipleRepaymentFreq = principle_repayment_freq;
```

---

## 2. User Defined schedule: `ZFS_LAS_WEB_T018`, service `ZFS_SD_LASREPAYSCH`

One row per instalment of a User Defined drawdown. LAS writes the rows when the maker submits
(and replaces them on a resubmit); the deal create reads them (section 3). T018 is the first
free number (T001–T017 exist; T020–T022 are reserved for collateral monitoring). A root
entity of its own, keyed by the drawdown's key, so `LasDrawdown` itself does not change.
Named as the drawdown BO is.

### Table `ZFS_LAS_WEB_T018`
```abap
@EndUserText.label : 'LAS: drawdown repayment schedule (User Defined)'
@AbapCatalog.enhancement.category : #NOT_EXTENSIBLE
@AbapCatalog.tableCategory : #TRANSPARENT
@AbapCatalog.deliveryClass : #A
@AbapCatalog.dataMaintenance : #RESTRICTED
define table zfs_las_web_t018 {
  key client            : abap.clnt not null;
  key company_code      : bukrs not null;
  key sr_no             : abap.char(8) not null;
  key seq               : abap.numc(3) not null;
  due_date              : abap.dats;
  @Semantics.amount.currencyCode : 'zfs_las_web_t018.currency'
  principal_amount      : abap.curr(23,2);
  @Semantics.amount.currencyCode : 'zfs_las_web_t018.currency'
  out_before            : abap.curr(23,2);
  @Semantics.amount.currencyCode : 'zfs_las_web_t018.currency'
  out_after             : abap.curr(23,2);
  currency              : waers;
  local_created_by      : abp_creation_user;
  local_created_at      : abp_creation_tstmpl;
  local_last_changed_by : abp_locinst_lastchange_user;
  local_last_changed_at : abp_locinst_lastchange_tstmpl;
  last_changed_at       : abp_lastchange_tstmpl;
}
```
`sr_no` must have the same type as `zfs_las_web_t004-sr_no` (CHAR 8 in `$metadata`).

### `ZFS_R_LASREPAYSCHTP`
```abap
@AccessControl.authorizationCheck: #NOT_REQUIRED
@EndUserText.label: 'LAS Drawdown Repayment Schedule'
define root view entity ZFS_R_LASREPAYSCHTP
  as select from zfs_las_web_t018
{
  key company_code          as CompanyCode,
  key sr_no                 as SrNo,
  key seq                   as Seq,
      due_date              as DueDate,
      @Semantics.amount.currencyCode: 'Currency'
      principal_amount      as PrincipalAmount,
      @Semantics.amount.currencyCode: 'Currency'
      out_before            as OutstandingBefore,
      @Semantics.amount.currencyCode: 'Currency'
      out_after             as OutstandingAfter,
      currency              as Currency,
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
`#NOT_REQUIRED`, as `ZFS_R_LASDRAWDOWNTP`. If a DCL is ever added, `FS_DEV` must be in it:
an access control the user is not in answers **0 rows with HTTP 200**, no error.

### `ZFS_C_LASREPAYSCHTP`
```abap
@AccessControl.authorizationCheck: #NOT_REQUIRED
@EndUserText.label: 'LAS Drawdown Repayment Schedule - Projection'
@ObjectModel.semanticKey: [ 'CompanyCode', 'SrNo', 'Seq' ]
define root view entity ZFS_C_LASREPAYSCHTP
  provider contract transactional_query
  as projection on ZFS_R_LASREPAYSCHTP
{
  key CompanyCode,
  key SrNo,
  key Seq,
      DueDate,
      PrincipalAmount,
      OutstandingBefore,
      OutstandingAfter,
      Currency,
      LocalCreatedBy,
      LocalCreatedAt,
      LocalLastChangedBy,
      LocalLastChangedAt,
      LastChangedAt
}
```

### Behavior definition `ZFS_R_LASREPAYSCHTP`
```abap
managed implementation in class ZBP_FS_LASREPAYSCHTP unique;
strict ( 2 );

define behavior for ZFS_R_LASREPAYSCHTP alias LasRepaySchedule
persistent table zfs_las_web_t018
etag master LocalLastChangedAt
lock master
authorization master ( global )
{
  field ( mandatory : create, readonly : update ) CompanyCode, SrNo, Seq;
  field ( mandatory : create ) DueDate, PrincipalAmount;
  field ( readonly ) LocalCreatedBy, LocalCreatedAt, LocalLastChangedBy,
                     LocalLastChangedAt, LastChangedAt;

  create;
  update;
  delete;

  mapping for zfs_las_web_t018
  {
    CompanyCode        = company_code;
    SrNo               = sr_no;
    Seq                = seq;
    DueDate            = due_date;
    PrincipalAmount    = principal_amount;
    OutstandingBefore  = out_before;
    OutstandingAfter   = out_after;
    Currency           = currency;
    LocalCreatedBy     = local_created_by;
    LocalCreatedAt     = local_created_at;
    LocalLastChangedBy = local_last_changed_by;
    LocalLastChangedAt = local_last_changed_at;
    LastChangedAt      = last_changed_at;
  }
}
```
Behavior pool `ZBP_FS_LASREPAYSCHTP`: only the generated global authorization, answered
"allowed", as `ZBP_FS_TRMIRATETP` does it.

### Projection behavior `ZFS_C_LASREPAYSCHTP`
```abap
projection;
strict ( 2 );

define behavior for ZFS_C_LASREPAYSCHTP alias LasRepaySchedule
{
  use create;
  use update;
  use delete;
}
```

### Service `ZFS_SD_LASREPAYSCH`, binding OData V4 - Web API
```abap
@EndUserText.label: 'LAS Drawdown Repayment Schedule Web API'
define service ZFS_SD_LASREPAYSCH {
  expose ZFS_C_LASREPAYSCHTP as LasRepaySchedule;
}
```
Send LAS the binding name (as `zfs_sb_lasdrawdown_o4_api` for the drawdown).

---

## 3. `ZFS_CE_TrmIrateTP` and its create

### Entity: nine fields after `Facility`
```abap
      RepayStructure       : tb_repaym_structure;
      RepayConditionType   : skoart;
      RepayAmount          : bapitm_repayment_amount;
      RepayFrequencyCat    : tb_srhythm;
      RepayFrequency       : tb_arhytm;
      RepayFrequencyUnit   : tb_arhytm_unit;
      RepayEffectiveFrom   : dguel_kp;
      RepayFirstDueDate    : tbfaeltz;
      ScheduleSrNo         : abap.char(8);
```
None of them is `readonly`: the behavior definition needs no change (the create takes every
field it is sent).

### What LAS sends

| Type | Fields |
|---|---|
| Bullet | none of the nine (the deal is created exactly as today) |
| Installment | `RepayStructure` 2, `RepayConditionType` 1130, `RepayAmount` = drawdown amount ÷ number of instalments (2 decimals), `RepayFrequencyCat` 3, `RepayFrequency` 1/3/6/12, `RepayFrequencyUnit` 2, `RepayEffectiveFrom` = start date, `RepayFirstDueDate` |
| EMI | as Installment with `RepayStructure` 3, `RepayConditionType` 1140, `RepayAmount` = the EMI (R004's formula) |
| User Defined | `ScheduleSrNo` = the drawdown's SrNo (its company code is the deal's `CompanyCode`) |

EMI amount, as R004: `r = rate / 100 × months / 12`; `EMI = P × r × (1 + r)^n / ((1 + r)^n − 1)`,
rounded to 2 decimals. Interest itself stays SAP's (condition 1230, its day count).

### Behavior pool `ZBP_FS_TRMIRATETP`, method `create`

New constants in the `lhc_trmirate` definition, after `c_reversal_reason`:
```abap
    CONSTANTS c_principal_flow TYPE tb_sfhazba VALUE '1110'.  " 23A, AT13
```

In `create`, next to the other declarations:
```abap
    DATA lv_sched_total TYPE p LENGTH 16 DECIMALS 2.
```

In the `LOOP AT entities`, **after** the `Facility` block and **before**
`CALL FUNCTION 'BAPI_FTR_IRATE_DEALCREATE'`:
```abap
      " Principal repayment (LAS 2026-11-06): Instalment (1130) or Annuity (1140) via the
      " repayment fields; SAP works out the schedule. Sent only for those two types.
      IF ls_entity-%control-RepayStructure = if_abap_behv=>mk-on.
        ls_irate-repay_structure       = ls_entity-RepayStructure.
        ls_irate-repay_condition_type  = ls_entity-RepayConditionType.
        ls_irate-repay_amount          = ls_entity-RepayAmount.
        ls_irate-repay_frequency_cat   = ls_entity-RepayFrequencyCat.
        ls_irate-repay_frequency       = ls_entity-RepayFrequency.
        ls_irate-repay_frequency_unit  = ls_entity-RepayFrequencyUnit.
        ls_irate-repay_effective_from  = ls_entity-RepayEffectiveFrom.
        ls_irate-repay_first_due_date  = ls_entity-RepayFirstDueDate.
        ls_iratex-repay_structure      = abap_true.
        ls_iratex-repay_condition_type = abap_true.
        ls_iratex-repay_amount         = abap_true.
        ls_iratex-repay_frequency_cat  = abap_true.
        ls_iratex-repay_frequency      = abap_true.
        ls_iratex-repay_frequency_unit = abap_true.
        ls_iratex-repay_effective_from = abap_true.
        ls_iratex-repay_first_due_date = abap_true.
      ENDIF.

      " User Defined: one principal main flow (1110) per row of the maker's schedule
      " (ZFS_LAS_WEB_T018), as R004 create_mainflow. No schedule, or one that does not add
      " up to the nominal amount: no deal.
      CLEAR: lt_mainflow, lt_mainflowx, lv_sched_total.
      IF ls_entity-%control-ScheduleSrNo = if_abap_behv=>mk-on.
        SELECT seq, due_date, principal_amount
          FROM zfs_las_web_t018
          WHERE company_code = @ls_entity-CompanyCode
            AND sr_no        = @ls_entity-ScheduleSrNo
            AND principal_amount > 0
          ORDER BY seq
          INTO TABLE @DATA(lt_sched).
        LOOP AT lt_sched INTO DATA(ls_sched).
          APPEND VALUE #( flow_type      = c_principal_flow
                          payment_date   = ls_sched-due_date
                          payment_amount = ls_sched-principal_amount ) TO lt_mainflow.
          APPEND VALUE #( flow_type      = abap_true
                          payment_date   = abap_true
                          payment_amount = abap_true ) TO lt_mainflowx.
          lv_sched_total = lv_sched_total + ls_sched-principal_amount.
        ENDLOOP.
        IF lt_sched IS INITIAL OR lv_sched_total <> ls_entity-NominalAmount.
          APPEND VALUE #( %cid        = ls_entity-%cid
                          %fail-cause = if_abap_behv=>cause-unspecific ) TO failed-trmirate.
          APPEND VALUE #( %cid = ls_entity-%cid
                          %msg = to_message( VALUE #(
                                   type       = 'E'
                                   id         = 'ZFS_TRM_MSG'
                                   number     = COND #( WHEN lt_sched IS INITIAL THEN '176' ELSE '177' )
                                   message_v1 = ls_entity-CompanyCode
                                   message_v2 = ls_entity-ScheduleSrNo
                                   message_v3 = |{ lv_sched_total }|
                                   message_v4 = |{ ls_entity-NominalAmount }| ) ) ) TO reported-trmirate.
          CONTINUE.
        ENDIF.
      ENDIF.
```
`lt_mainflow` / `lt_mainflowx` are already declared and already passed to the BAPI
(`mainflow = lt_mainflow`, `mainflowx = lt_mainflowx`): nothing else in the call changes.
The `CLEAR` matters: the method loops over `entities`, and the tables must not carry one
deal's flows into the next.

---

## 4. `ZCL_FS_TRM_IRATE_QUERY=>read_deal`: return the repayment fields

So a created deal can be read back and checked. In the `es_deal = VALUE #( … )` at the end,
after `Frequency = ls_irate-frequency`:
```abap
                       RepayStructure       = ls_irate-repay_structure
                       RepayConditionType   = ls_irate-repay_condition_type
                       RepayAmount          = ls_irate-repay_amount
                       RepayFrequencyCat    = ls_irate-repay_frequency_cat
                       RepayFrequency       = ls_irate-repay_frequency
                       RepayFrequencyUnit   = ls_irate-repay_frequency_unit
                       RepayEffectiveFrom   = ls_irate-repay_effective_from
                       RepayFirstDueDate    = ls_irate-repay_first_due_date
```
(`BAPI_FTR_GETDETAIL_IRATE` has the same `repay_*` fields.) `ScheduleSrNo` stays blank on read.

---

## 5. Messages, class `ZFS_TRM_MSG`

| No. | Text |
|---|---|
| 176 | `No repayment schedule for drawdown &1/&2 in ZFS_LAS_WEB_T018.` |
| 177 | `Schedule of drawdown &1/&2 totals &3, not the nominal amount &4.` |

---

## Test once activated (in this order)

1. `$metadata`: `ZFS_SD_LASDRAWDOWN` has `PrincipleRepaymentFreq`; `ZFS_SD_TRMIRATE` has the
   nine new properties; `ZFS_SD_LASREPAYSCH` answers with `LasRepaySchedule`.
2. POST one `LasRepaySchedule` row and read it back (the mapping check).
3. Test deals on 23A from SE37 / the service, then FTR_DISPLAY:
   - Instalment: condition 1130, principal falling by the instalment each period.
   - Annuity: condition 1140, equal instalments of principal + interest.
   - User Defined: the 1110 flows on the schedule's dates; and a schedule that does not add
     up is refused with 177, no deal created.
4. Tell LAS: it switches each type on in `config/sap-services.json`.
