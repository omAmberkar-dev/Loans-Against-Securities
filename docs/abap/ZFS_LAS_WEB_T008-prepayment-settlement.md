# Prepayment settlement: `settlePrepayment` (SAP side), restarted 2026-12-09

**Status:** proposed, not compiled or activated. Restarted from scratch: the earlier two-entity parameter (parent plus child with a to-parent association) would not activate, so this design uses a single flat parameter and **one due per call**.

## Why

On a checker's Approve, LAS posts the 1108 flows to the TRM deal and lowers the funding receipt's balance. Nothing marks the T008 due as paid and nothing writes T013. Every screen that reads T008 (cash flow, allocation, DPD, penal, Loan Closure) keeps showing the prepaid due as open. Example: deal 80000051, customer 700000910, sanction 100204, receipt 10000147 (purpose 06).

## What changes

One new action `settlePrepayment` on `ZR_FS_LAS_WEB_T007`, handled in `lhc_LasWebReceipt` of `ZBP_FS_LAS_WEB_T007`. It reuses what the existing `allocate` already has: `lcl_t013_buffer`, the number range `ZFS_LAS02`, `refusal`, the saver that inserts T013. Never write T013 with a direct `INSERT` or T008 with a plain `UPDATE`.

Sign of `ZB_AMT`: the signed form, `ZB_AMT = ZA_AMT − ZAMT` (negative = still owed). Decided 2026-12-09. The existing `allocate` writes the opposite (`ZAMT − ZA_AMT − piece`); that is a separate change to be listed and approved before it is made.

## Step 1: parameter (one flat abstract entity)

Create a Data Definition `ZFS_AE_LasPrepaySettleParam`, template abstract entity. No key, no association, no child.

```abap
@EndUserText.label: 'Prepayment settle: parameter'
define abstract entity ZFS_AE_LasPrepaySettleParam
{
  DisbursementNo : tb_rfha;
  SettleDate     : dats;
  PayDate        : dats;
  FlowType       : zde_las_flow;
  Amount         : abap.dec(15,2);
}
```

`Amount` is `abap.dec(15,2)`: a money type needs a currency reference and fails activation. If a type name is not found, use the data element the T008 column uses.

## Step 2: action in the behavior definition (`ZR_FS_LAS_WEB_T007`)

After the `allocate` action line:
```abap
  action settlePrepayment parameter ZFS_AE_LasPrepaySettleParam result [1] $self;
```
and in `get_global_authorizations` add `%action-settlePrepayment = if_abap_behv=>auth-allowed`.

## Step 3: declare the method (`lhc_laswebreceipt`, PRIVATE SECTION)

```abap
    METHODS settlePrepayment FOR MODIFY
      IMPORTING keys FOR ACTION LasWebReceipt~settlePrepayment RESULT result.
```

## Step 4: implement the method

Written against the `allocate` code. All-or-nothing: any refusal marks the receipt failed and writes nothing.

```abap
  METHOD settlePrepayment.
    READ ENTITIES OF zr_fs_las_web_t007 IN LOCAL MODE
      ENTITY LasWebReceipt ALL FIELDS WITH CORRESPONDING #( keys )
      RESULT DATA(receipts).

    LOOP AT receipts INTO DATA(receipt).
      DATA(param) = keys[ KEY entity %tky = receipt-%tky ]-%param.

      " 1. Receipt: approved and live (as allocate_receipt)
      IF receipt-Zstatus <> c_approved
         OR receipt-ZcancFlag IS NOT INITIAL
         OR receipt-ZcancApp IS NOT INITIAL
         OR receipt-ZwriteOff IS NOT INITIAL.
        APPEND VALUE #( %tky = receipt-%tky ) TO failed-laswebreceipt.
        APPEND VALUE #( %tky = receipt-%tky
                        %msg = refusal( number = '148' v1 = receipt-SrNo v2 = receipt-Zstatus ) ) TO reported-laswebreceipt.
        CONTINUE.
      ENDIF.

      " 2. Receipt balance: Amount less what T013 already holds for it (as allocate_receipt)
      DATA(receipt_key) = VALUE lcl_t013_buffer=>ty_receipt_key( company_code = receipt-CompanyCode
                                                                 sr_no        = receipt-SrNo ).
      IF lcl_t013_buffer=>is_allocated( receipt_key ).
        APPEND VALUE #( %tky = receipt-%tky ) TO failed-laswebreceipt.
        APPEND VALUE #( %tky = receipt-%tky
                        %msg = refusal( number = '152' v1 = receipt-SrNo ) ) TO reported-laswebreceipt.
        CONTINUE.
      ENDIF.
      DATA(receipt_id) = CONV zde_receiptid( receipt-SrNo ).
      SELECT SUM( za_amt ) FROM zfs_las_web_t013
        WHERE zbukrs = @receipt-CompanyCode AND receipt_id = @receipt_id
        INTO @DATA(already).
      DATA(remaining) = CONV lcl_allocation_queue=>ty_amount( receipt-Amount - already ).
      DATA(piece)     = CONV lcl_allocation_queue=>ty_amount( param-Amount ).
      IF piece <= 0 OR piece > remaining.
        APPEND VALUE #( %tky = receipt-%tky ) TO failed-laswebreceipt.
        APPEND VALUE #( %tky = receipt-%tky
                        %msg = refusal( number = '150' v1 = receipt-SrNo ) ) TO reported-laswebreceipt.
        CONTINUE.
      ENDIF.

      " 3. The due: exactly one T008 row, with room for the piece
      SELECT * FROM zfs_las_web_t008
        WHERE zbukrs         = @receipt-CompanyCode
          AND zdisburse_rfha = @param-DisbursementNo
          AND zpay_date      = @param-PayDate
          AND zflow          = @param-FlowType
        INTO TABLE @DATA(rows_t008) UP TO 2 ROWS.
      IF lines( rows_t008 ) <> 1 OR ( rows_t008[ 1 ]-zamt - rows_t008[ 1 ]-za_amt ) < piece.
        APPEND VALUE #( %tky = receipt-%tky ) TO failed-laswebreceipt.
        APPEND VALUE #( %tky = receipt-%tky
                        %msg = refusal( number = '151'
                                        v1 = |{ param-PayDate DATE = USER }|
                                        v2 = `Due`
                                        v3 = param-FlowType ) ) TO reported-laswebreceipt.
        CONTINUE.
      ENDIF.
      DATA(due) = rows_t008[ 1 ].
      DATA(paid_key) = VALUE lcl_allocation_queue=>ty_dues( ( CORRESPONDING #( due ) ) ).
      IF lcl_t013_buffer=>any_paid( paid_key ).
        APPEND VALUE #( %tky = receipt-%tky ) TO failed-laswebreceipt.
        APPEND VALUE #( %tky = receipt-%tky
                        %msg = refusal( number = '152' v1 = receipt-SrNo ) ) TO reported-laswebreceipt.
        CONTINUE.
      ENDIF.

      " 4. Allocation No. (the number range allocate uses)
      DATA number TYPE cl_numberrange_runtime=>nr_number.
      TRY.
          cl_numberrange_runtime=>number_get( EXPORTING nr_range_nr = c_allocation_nr
                                                        object      = c_allocation_object
                                              IMPORTING number      = number ).
        CATCH cx_number_ranges.
          APPEND VALUE #( %tky = receipt-%tky ) TO failed-laswebreceipt.
          APPEND VALUE #( %tky = receipt-%tky
                          %msg = refusal( number = '053' v1 = c_allocation_object v2 = 'ZallcNo' ) ) TO reported-laswebreceipt.
          CONTINUE.
      ENDTRY.
      DATA(allocation_no) = CONV numc10( number ).

      DATA(today) = cl_abap_context_info=>get_system_date( ).
      DATA(now)   = cl_abap_context_info=>get_system_time( ).
      DATA(user)  = CONV aenam( cl_abap_context_info=>get_user_technical_name( ) ).
      DATA stamp  TYPE timestampl.
      GET TIME STAMP FIELD stamp.

      TRY.
          DATA(transaction_id) = cl_system_uuid=>create_uuid_x16_static( ).
        CATCH cx_uuid_error.
          APPEND VALUE #( %tky = receipt-%tky ) TO failed-laswebreceipt.
          APPEND VALUE #( %tky = receipt-%tky
                          %msg = refusal( number = '153' v1 = receipt-SrNo ) ) TO reported-laswebreceipt.
          CONTINUE.
      ENDTRY.

      " 5. T008 through its business object (takes the lock); signed ZbAmt = ZaAmt - Zamt
      DATA(new_paid) = CONV lcl_allocation_queue=>ty_amount( due-za_amt + piece ).
      MODIFY ENTITIES OF zr_fs_las_web_t008
        ENTITY AllocationItem
          UPDATE FIELDS ( ZaAmt ZbAmt ZaFull ZallNo ZrecNo ZrecDate ZallocDate ChangedBy ChangedDate ChangedTime )
          WITH VALUE #( ( Zbukrs        = due-zbukrs
                          Zcustomer     = due-zcustomer
                          Zranl         = due-zranl
                          ZdisburseRfha = due-zdisburse_rfha
                          ZpayDate      = due-zpay_date
                          Zsno          = due-zsno
                          ZcDate        = due-zc_date
                          ZcTime        = due-zc_time
                          ZtransFlow    = due-ztrans_flow
                          Zflow         = due-zflow
                          ZsanctionNo   = due-zsanction_no
                          ZaAmt         = new_paid
                          ZbAmt         = new_paid - due-zamt
                          ZaFull        = xsdbool( new_paid >= due-zamt )
                          ZallNo        = allocation_no
                          ZrecNo        = receipt-SrNo
                          ZrecDate      = receipt-ZrecDate
                          ZallocDate    = param-SettleDate
                          ChangedBy     = user
                          ChangedDate   = today
                          ChangedTime   = now ) )
        FAILED DATA(due_failed).
      IF due_failed-allocationitem IS NOT INITIAL.
        APPEND VALUE #( %tky = receipt-%tky ) TO failed-laswebreceipt.
        APPEND VALUE #( %tky = receipt-%tky
                        %msg = refusal( number = '152' v1 = receipt-SrNo ) ) TO reported-laswebreceipt.
        CONTINUE.
      ENDIF.

      " 6. Under the lock the due must still hold what was read (as allocate)
      SELECT SINGLE za_amt FROM zfs_las_web_t008
        WHERE zbukrs = @due-zbukrs AND zcustomer = @due-zcustomer AND zranl = @due-zranl
          AND zdisburse_rfha = @due-zdisburse_rfha AND zpay_date = @due-zpay_date
          AND zsno = @due-zsno AND zc_date = @due-zc_date AND zc_time = @due-zc_time
          AND ztrans_flow = @due-ztrans_flow AND zflow = @due-zflow
          AND zsanction_no = @due-zsanction_no
        INTO @DATA(committed).
      IF sy-subrc <> 0 OR committed <> due-za_amt.
        APPEND VALUE #( %tky = receipt-%tky ) TO failed-laswebreceipt.
        APPEND VALUE #( %tky = receipt-%tky
                        %msg = refusal( number = '152' v1 = receipt-SrNo ) ) TO reported-laswebreceipt.
        CONTINUE.
      ENDIF.

      " 7. The receipt keeps what is left, with the Allocation No.
      DATA(left) = CONV lcl_allocation_queue=>ty_amount( remaining - piece ).
      MODIFY ENTITIES OF zr_fs_las_web_t007 IN LOCAL MODE
        ENTITY LasWebReceipt
          UPDATE FIELDS ( ZbAmt ZaFull ZallcNo ChangedBy ChangedDate ChangedTime )
          WITH VALUE #( ( %tky        = receipt-%tky
                          ZbAmt       = left
                          ZaFull      = xsdbool( left <= 0 )
                          ZallcNo     = allocation_no
                          ChangedBy   = user
                          ChangedDate = today
                          ChangedTime = now ) )
        FAILED DATA(receipt_failed).
      IF receipt_failed-laswebreceipt IS NOT INITIAL.
        APPEND VALUE #( %tky = receipt-%tky ) TO failed-laswebreceipt.
        APPEND VALUE #( %tky = receipt-%tky
                        %msg = refusal( number = '152' v1 = receipt-SrNo ) ) TO reported-laswebreceipt.
        CONTINUE.
      ENDIF.

      " 8. T013: one row, buffered for the saver (never INSERTed here)
      APPEND VALUE #( zbukrs                = due-zbukrs
                      gsart                 = due-zprd_type
                      zsanc_no              = due-zsanction_no
                      zdisb_no              = due-zdisburse_rfha
                      zpay_date             = due-zpay_date
                      zflow                 = due-zflow
                      zbustransid           = transaction_id
                      receipt_id            = receipt_id
                      zallc_no              = allocation_no
                      zallc_date            = param-SettleDate
                      za_amt                = piece
                      currency              = COND #( WHEN due-zcurr IS INITIAL THEN receipt-Currency ELSE due-zcurr )
                      created_by            = user
                      created_date          = today
                      created_time          = now
                      local_created_by      = user
                      local_created_at      = stamp
                      local_last_changed_by = user
                      local_last_changed_at = stamp
                      last_changed_at       = stamp ) TO lcl_t013_buffer=>rows.
      lcl_t013_buffer=>remember( receipt = receipt_key dues = paid_key ).

      READ ENTITIES OF zr_fs_las_web_t007 IN LOCAL MODE
        ENTITY LasWebReceipt ALL FIELDS WITH VALUE #( ( %tky = receipt-%tky ) )
        RESULT DATA(settled).
      result = VALUE #( BASE result FOR s IN settled ( %tky = s-%tky %param = s ) ).
    ENDLOOP.
  ENDMETHOD.
```

Check on compile: message 151's text must read sensibly for "no open amount on this due" (its text is for "no dues"; add a new message if not); `ty_dues` is a table type, so `VALUE #( ( CORRESPONDING #( due ) ) )` gives a one-line table.

## Step 5: activate

The abstract entity, then `ZR_FS_LAS_WEB_T007`, then `ZBP_FS_LAS_WEB_T007`. Fix errors from the Problems view.

## Step 6: expose

Add the action to the service that exposes `allocate`; activate the service binding; confirm `settlePrepayment` shows in the preview.

## Step 7: test (on a test deal, not 80000051)

1. Call with one due and a small amount.
2. T008: `ZA_AMT`, `ZB_AMT` (signed), `ZA_FULL`, `ZREC_NO`, `ZALLOC_DATE` set.
3. T013: one new row with the new `ZALLC_NO`.
4. T007: `ZB_AMT` reduced.
5. Call again with the same due: refused, not paid twice.

## Step 8: backfill (earlier prepayments)

A one-time report: for each approved T014 prepayment with no T013 row, list the due and receipt it should settle; run as a list first, then apply through this action. Deals: 80000051 (receipt 10000147), 80000031, 80000036, 80000019.

## Step 9: LAS side (after step 7 passes)

`server/integrations/sap/prepayment.mjs`: on Approve, call `settlePrepayment` once per due (disbursement, settle date, pay date, flow type, amount), in place of the `ZB_AMT` patch; stop and report on the first refusal (earlier dues stay settled, and the room check stops double-paying). Closure, allocation, DPD and penal need no change.

## Known gaps

- One due per call: a prepayment covering several dues makes several calls, each its own LUW.
- Only principal is settled; interest and GST would be further dues.
- Not compiled; written from the pasted `allocate` code.
