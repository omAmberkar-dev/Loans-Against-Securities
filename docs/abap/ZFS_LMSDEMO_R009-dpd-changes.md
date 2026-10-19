# ZFS_LMSDEMO_R009 (DPD / Ageing Report): changes for parity with LAS

**Status: proposed, not compiled or activated.** LAS cannot reach the SAP development
system's ABAP editor; an ABAP developer applies these to the program's TOP and F01 includes
and to the SMW0 object `ZFS_DPDAGEINGREPORT`, then activates and tests them in SAP GUI.

LAS runs the same report logic in its own server (`server/services/dpd-report.mjs`) on
`ZFS_LAS_WEB_T008`; these changes make the SAP GUI program agree with it, so both give the
same rows for the same Key Date and selection.

## What changes, and why

| # | Change | Why |
|---|--------|-----|
| 1 | Customer No. From–To and Loan Account No. From–To become one **Customer No.** (`cust`) and one **Disbursement No.** (`disb`) | Business requirement (2026-10-15): one identifier each; the loan identifier is the Disbursement No. (`ZDISB_NO`) |
| 2 | Both are converted with `CONVERSION_EXIT_ALPHA_INPUT` before the select | `KONTRH` / `ZDISB_NO` are stored with leading zeros; a number typed without them matched nothing |
| 3 | Amount Conversion (`unit`, `gv_unit`, `iv_div`) removed | Business requirement: amounts in their own currency, never divided |
| 4 | DPD runs from the **oldest** due unpaid as of the Key Date | Defect: only the latest due on or before the Key Date was looked at; when that one was paid in time DPD was 0 even with older dues unpaid |
| 5 | Amounts are what remains unpaid, `ZAMT − ZA_AMT` | Defect: a part-paid due counted at its whole `ZAMT` |
| 6 | A due received after the Key Date (`ZREC_DATE > Key Date`) is unpaid as of the Key Date, for the amounts as well as for DPD | Defect: DPD used the receipt date but the amounts used today's `ZA_FULL`, so such a due showed DPD with no amount |
| 7 | Column label "Loan Account Number" → "Disbursement No" | Terminology |
| 8 | Principal is every principal repayment flow, not 1120 alone: `zflow IN ( '1200', '1120', '1108' )` in `get_data` and `get_overall_buckets`, and `WHEN '1120' OR '1108'` in `build_final` | Defect: DS4 schedules principal repayments on flow 1108 (verified on disbursement 70000014, 2026-10-15: ₹100 due 14-10-2026, unpaid); the prototype never saw them. SAP to confirm the full list of principal flow types (LAS takes them by FlowCategory 11, 12, 13) |

Unchanged: interest is flow 1200; fees count for nothing; a disbursement is listed once its
first due is on or before the Key Date; a due is overdue when due strictly before the Key Date
(the old `interval − 1` is `Key Date − due date`, which ABAP date arithmetic gives directly);
the T010 band lookup (last match wins); Test Run and `save_results` (a final run still writes
T012, T013 and `VTBFHA-ZASSET_CLASS`); the analysis and lifetime buckets; the hotspots.

## TOP include

Replace the four range variables and the unit:

```abap
DATA: gv_keydate  TYPE dats,
      gv_cust     TYPE zfs_lmsdemo_t005-kontrh,
      gv_disb     TYPE zfs_lmsdemo_t007-zdisb_no,
      gv_testrun  TYPE abap_bool VALUE abap_true,
      gv_message  TYPE string,
      gv_msg_type TYPE string,
      gv_okcode   TYPE sy-ucomm.
```

## F01 include

### FORM initialize_dashboard

Delete `gv_unit = '4'.`

### FORM build_final (replaces the whole form)

```abap
FORM build_final USING iv_ref_date TYPE dats
                        it_draw    TYPE ty_draw_tab
                        it_sched   TYPE ty_sched_tab
               CHANGING ct_final   TYPE ty_final_tab.
  DATA: lt_sched     TYPE ty_sched_tab,
        lt_last      TYPE ty_sched_tab,
        lt_cust      TYPE ty_cust_tab,
        lt_asset     TYPE ty_asset_tab,
        lv_first_due TYPE dats,
        lv_oldest    TYPE dats,
        lv_open      TYPE zfs_lmsdemo_t007-zamt,
        lv_prin      TYPE zfs_lmsdemo_t007-zamt,
        lv_int       TYPE zfs_lmsdemo_t007-zamt,
        ls_final     TYPE ty_final.

  CLEAR ct_final.
  lt_sched = it_sched.
  IF it_draw IS INITIAL OR lt_sched IS INITIAL.
    RETURN.
  ENDIF.

  SELECT partner, client_name1, client_name2
    FROM zfs_lmsdemo_t001
    INTO TABLE @lt_cust
    FOR ALL ENTRIES IN @it_draw
    WHERE partner = @it_draw-kontrh.

  SELECT asset_status, asset_type_description, days_from, days_to
    FROM zfs_lmsdemo_t010
    INTO TABLE @lt_asset.

  SORT lt_sched BY zdisb_no zdue_date.
  lt_last = lt_sched.
  DELETE ADJACENT DUPLICATES FROM lt_last COMPARING zdisb_no.

  LOOP AT lt_last INTO DATA(ls_last).
    " Listed once its first due has come (lt_sched is in due-date order per disbursement).
    READ TABLE lt_sched INTO DATA(ls_first) WITH KEY zdisb_no = ls_last-zdisb_no BINARY SEARCH.
    lv_first_due = ls_first-zdue_date.
    IF lv_first_due > iv_ref_date.
      CONTINUE.
    ENDIF.

    CLEAR: ls_final, lv_oldest, lv_prin, lv_int.
    ls_final-zloan_acc = ls_last-zdisb_no.
    ls_final-zsanc_no  = ls_last-zsanc_no.

    READ TABLE it_draw INTO DATA(ls_draw) WITH KEY zsanc_no = ls_last-zsanc_no.
    IF sy-subrc = 0.
      ls_final-zbp      = ls_draw-kontrh.
      ls_final-zintrate = ls_draw-zintrate.
      READ TABLE lt_cust INTO DATA(ls_cust) WITH KEY partner = ls_draw-kontrh.
      IF sy-subrc = 0.
        ls_final-zbp_name = |{ ls_cust-client_name1 } { ls_cust-client_name2 }|.
      ENDIF.
    ENDIF.

    " Every due before the key date that was unpaid on it.
    LOOP AT lt_sched INTO DATA(ls_sc) WHERE zdisb_no = ls_last-zdisb_no AND zdue_date < iv_ref_date.
      IF ls_sc-zrec_date IS NOT INITIAL AND ls_sc-zrec_date > iv_ref_date.
        lv_open = ls_sc-zamt.                      " received after the key date: unpaid then
      ELSEIF ls_sc-za_full = 'X'.
        lv_open = 0.
      ELSE.
        lv_open = ls_sc-zamt - ls_sc-za_amt.       " what remains of a part-paid due
      ENDIF.
      IF lv_open <= 0.
        CONTINUE.
      ENDIF.
      IF lv_oldest IS INITIAL OR ls_sc-zdue_date < lv_oldest.
        lv_oldest = ls_sc-zdue_date.
      ENDIF.
      CASE ls_sc-zflow.
        WHEN '1120' OR '1108'. lv_prin = lv_prin + lv_open.
        WHEN '1200'.           lv_int  = lv_int + lv_open.
      ENDCASE.
    ENDLOOP.

    IF lv_oldest IS NOT INITIAL.
      ls_final-zdpd = iv_ref_date - lv_oldest.     " days past the oldest unpaid due
    ENDIF.

    LOOP AT lt_asset INTO DATA(ls_asset) WHERE days_from <= ls_final-zdpd AND days_to >= ls_final-zdpd.
      ls_final-zasset_class = ls_asset-asset_status.
      ls_final-zasset_desc  = ls_asset-asset_type_desc.
    ENDLOOP.

    ls_final-zprincipal = lv_prin.
    ls_final-zinterest  = lv_int.
    APPEND ls_final TO ct_final.
  ENDLOOP.
ENDFORM.
```

### FORM get_data (the selection part)

```abap
FORM get_data.
  DATA: lr_cust TYPE RANGE OF zfs_lmsdemo_t005-kontrh,
        lr_loan TYPE RANGE OF zfs_lmsdemo_t007-zdisb_no,
        lv_cust TYPE zfs_lmsdemo_t005-kontrh,
        lv_disb TYPE zfs_lmsdemo_t007-zdisb_no.

  CLEAR: gt_draw, gt_sched, gt_final.

  IF gv_cust IS NOT INITIAL.
    CALL FUNCTION 'CONVERSION_EXIT_ALPHA_INPUT' EXPORTING input = gv_cust IMPORTING output = lv_cust.
    APPEND VALUE #( sign = 'I' option = 'EQ' low = lv_cust ) TO lr_cust.
  ENDIF.
  IF gv_disb IS NOT INITIAL.
    CALL FUNCTION 'CONVERSION_EXIT_ALPHA_INPUT' EXPORTING input = gv_disb IMPORTING output = lv_disb.
    APPEND VALUE #( sign = 'I' option = 'EQ' low = lv_disb ) TO lr_loan.
  ENDIF.

  " ... the two SELECTs and their messages, unchanged ...

  PERFORM build_final USING gv_keydate gt_draw gt_sched CHANGING gt_final.

  IF gv_testrun = abap_false.
    PERFORM save_results.
  ENDIF.
ENDFORM.
```

### FORM get_overall_buckets

`PERFORM build_final USING gv_keydate lt_draw_all lt_sched_all CHANGING lt_final_all.` (no `'1'`).

### FORM build_columns

`APPEND VALUE #( fname = 'ZLOAN_ACC' label = 'Disbursement No' ctype = 'text' ) TO gt_columns.`

### FORM build_json_context

```abap
  cv_json = |\{"keyDate":"{ gv_keydate }",| &&
            |"cust":"{ gv_cust }",| &&
            |"disb":"{ gv_disb }",| &&
            |"testRun":"{ lv_testrun }",| &&
            |"analysisDate":"{ gv_keydate }",| &&
            |"message":"{ lv_msg }",| &&
            |"messageType":"{ gv_msg_type }"\}|.
```

### FORM handle_dpd_generate

Read `cust` and `disb` instead of `custFrom`, `custTo`, `loanFrom`, `loanTo` and `unit`:

```abap
  PERFORM get_field_val USING it_fields 'cust' CHANGING lv_val.
  gv_cust = lv_val.
  PERFORM get_field_val USING it_fields 'disb' CHANGING lv_val.
  gv_disb = lv_val.
```

### FORM handle_dpd_reset

`CLEAR: gv_keydate, gv_cust, gv_disb, gv_message, gv_msg_type, gt_columns, gt_final.` and delete
`gv_unit = '4'.`

## SMW0 `ZFS_DPDAGEINGREPORT` (the HTML)

- Optional Selection: replace the two `filter-range` fields with two single inputs,
  `<input type="text" class="sel-input" id="f-cust" maxlength="10"/>` labelled "Customer No." and
  `<input type="text" class="sel-input" id="f-disb" maxlength="13"/>` labelled "Disbursement No.".
- Delete the Amount Conversion section.
- `gatherParams()`: `p.cust = I("f-cust").value.trim(); p.disb = I("f-disb").value.trim();`
  and no `custFrom`, `custTo`, `loanFrom`, `loanTo` or `unit`.
- `resetFilters()` and `window.onload`: the same two fields (`ctx.cust`, `ctx.disb`) in place of
  the four range fields and the unit radio.
- `showToast()` returns before doing anything, so "Key Date is mandatory", "No Data Found" and the
  success messages are never shown: remove that early `return`.

The SAP event names (`dpd_generate`, `dpd_reset`, `dpd_hotspot_cust`, `dpd_hotspot_loan`) and the
injected variables (`SAP_DPD_*`) are unchanged.
