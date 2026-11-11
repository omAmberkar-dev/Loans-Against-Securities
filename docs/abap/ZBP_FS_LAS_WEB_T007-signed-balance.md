# ZBP_FS_LAS_WEB_T007 `allocate`: signed due balance, advances and the carry

**Status: proposed, not compiled or activated.** LAS cannot reach the SAP development
system's ABAP editor. An ABAP developer applies these changes to the behaviour pool of
`ZFS_LAS_WEB_T007` (action `allocate`, class `lcl_allocation_queue`), adds the background report
below, then activates and tests them in SAP GUI.

LAS already shows the new rules. Its Confirm dialog (`server/services/allocation-queue.mjs`,
`previewAllocation` / `carryAdvances`) and its result dialog
(`server/integrations/sap/allocation.mjs`) assume them, so SAP must post the same split.

## What changes, and why (business requirement, 2026-11-03)

| # | Change | Why |
|---|--------|-----|
| 1 | `ZFS_LAS_WEB_T008-ZB_AMT` is **signed**: `ZB_AMT = ZA_AMT − ZAMT` | One column shows where every due stands: negative means still owed, positive means paid ahead |
| 2 | `ZA_FULL = 'X'` exactly when `ZA_AMT ≥ ZAMT`, i.e. `ZB_AMT ≥ 0` | A due paid in full or beyond is closed; a short due is open |
| 3 | ~~What a receipt has left after its eligible dues goes onto the last due it paid in this run.~~ **Dropped (business, 2026-11-06): do not implement step 3 (PARK) below.** What a receipt has left after its eligible dues stays on the receipt, T007 `ZB_AMT`, as today; LAS shows it as the Remaining Amount and the Prepayment screen can spend it | The receipt's remaining amount stays visible and usable for a prepayment |
| 4 | **Carry**: before a receipt pays, every advance (`ZB_AMT > 0`) in the receipt's scope pays the open eligible dues **of its own sanction**, in sanction order. The oldest advance goes first | The advance is reused automatically for the next dues |
| 5 | The same carry runs **daily** as a background job, as of today, for every company code | Dues falling due while an advance exists are paid on their due date even if no new receipt comes in, so DPD stays correct |
| 6 | Every carry movement is written to T013 | The register still tells, per receipt, what it paid |

Unchanged: eligibility (company code, T012 priority > 0, `ZPAY_DATE ≤` allocation date, open),
the queue order (sanction-wise and customer-wise), receipt eligibility, and the one-LUW,
all-or-nothing posting.

## Field rules

**T008 (one row per flow)**

| Field | Rule |
|---|---|
| `ZA_AMT` | Everything applied to this due so far. It may exceed `ZAMT` only by an advance |
| `ZB_AMT` | `ZA_AMT − ZAMT`, written on every change of `ZA_AMT` |
| `ZA_FULL` | `'X'` when `ZB_AMT ≥ 0`, else blank |
| `ZALL_NO` | The Allocation No. of the latest run that changed `ZA_AMT`, **including a carry**: a due that gives up its advance gets the new number too. LAS reads the split back by this number |
| `ZREC_NO` | The latest receipt whose money reached the due. On a carry target, this is the source due's `ZREC_NO`, the receipt that originally paid the advance |
| `ZREC_DATE` | On a carry target: the later of the source due's `ZREC_DATE` and the target's `ZPAY_DATE`. The money was there before the due fell due, so the due is not overdue |
| `ZALLOC_DATE` | The run's allocation date, as today |

**T007 (receipt):** `ZB_AMT` is what the receipt still holds (unchanged). After change 3 it is
0 whenever the receipt paid at least one due.

**T013 (history):** one row per receipt per due per run, as today, plus for each carry
movement of `x`:

- source due: `ZA_AMT = −x`, `RECEIPT_ID` = the source due's `ZREC_NO`;
- target due: `ZA_AMT = +x`, same `RECEIPT_ID`;
- both rows carry the run's `ZALLC_NO` and `ZALLC_DATE`.

Summing T013 `ZA_AMT` by receipt therefore still gives what each receipt paid, and summing it by
due gives each due's `ZA_AMT`.

## The `allocate` action, step by step

For receipt `R` as of allocation date `D` (one LUW, all or nothing, as today):

```
0  Take Allocation No. N from number range ZFS_LAS02.
1  CARRY   scope = R's sanction (sanction-wise) or every sanction of R's customer (customer-wise)
           carry_advances( bukrs, scope, D, N )
2  PAY     queue = R's eligible open dues as of D, in queue order (lcl_allocation_queue, unchanged)
           pay each: x = MIN( open, R's balance ); ZA_AMT += x; remember the last due paid
3  (PARK dropped 2026-11-06: R keeps whatever balance it has left on T007)
4  WRITE   every T008 row changed in 1–3: ZB_AMT = ZA_AMT − ZAMT, ZA_FULL, ZALL_NO = N, …
           T007: ZB_AMT = R's balance, ZA_FULL = boolc( R's balance = 0 ), ZALLC_NO = N
           T013: the rows above
5  REFUSE  only when steps 1–3 changed nothing ("No open dues on or before <D> …", as today)
```

The receipt answers success when the carry moved something, even if `R` itself paid nothing.
`R` then keeps its balance.

### `carry_advances`

```abap
METHOD carry_advances.  " iv_bukrs, it_scope (sanctions), iv_asof, iv_allc_no
  " Sources: paid dues holding an advance, oldest first (sanction order).
  SELECT * FROM zfs_las_web_t008
    WHERE zbukrs = @iv_bukrs AND za_full = @abap_true AND za_amt > zamt
      AND zsanction_no IN @it_scope            " see 'Sanction of a due' below
    ORDER BY zpay_date, zpriority, zdisburse_rfha, ztrans_flow
    INTO TABLE @DATA(lt_src).

  LOOP AT lt_src ASSIGNING FIELD-SYMBOL(<src>).
    DATA(lv_adv) = <src>-za_amt - <src>-zamt.
    " Targets: the same sanction's open eligible dues, sanction order.
    SELECT * FROM zfs_las_web_t008
      WHERE zbukrs = @iv_bukrs AND zsanction_no = @<src>-zsanction_no
        AND za_full = @abap_false AND zpriority > 0 AND zpay_date <= @iv_asof
      ORDER BY zpay_date, zpriority, zdisburse_rfha, ztrans_flow
      INTO TABLE @DATA(lt_tgt).
    LOOP AT lt_tgt ASSIGNING FIELD-SYMBOL(<tgt>) WHERE zamt > za_amt.
      DATA(lv_x) = nmin( val1 = lv_adv val2 = <tgt>-zamt - <tgt>-za_amt ).
      <src>-za_amt -= lv_x.  <tgt>-za_amt += lv_x.  lv_adv -= lv_x.
      <tgt>-zrec_no   = <src>-zrec_no.
      <tgt>-zrec_date = nmax( val1 = <src>-zrec_date val2 = <tgt>-zpay_date ).
      set_balance( CHANGING cs_row = <tgt> ).   " zb_amt, za_full, zall_no = iv_allc_no
      add_history( is_from = <src> is_to = <tgt> iv_amount = lv_x iv_allc_no = iv_allc_no ).
      IF lv_adv = 0. EXIT. ENDIF.
    ENDLOOP.
    set_balance( CHANGING cs_row = <src> ).
    " collect <src> and changed <tgt> rows for the single UPDATE in step 4
  ENDLOOP.
ENDMETHOD.

METHOD set_balance.
  cs_row-zb_amt  = cs_row-za_amt - cs_row-zamt.
  cs_row-za_full = xsdbool( cs_row-zb_amt >= 0 ).
  cs_row-zall_no = mv_allc_no.
ENDMETHOD.
```

Adapt the selects to the class's buffering; the targets of one source must see what earlier
sources already paid in the same run. `ZPRIORITY` is CHAR in T008, so compare it with
`<> '0'` / `<> ' '` if `> 0` does not compile.

**Sanction of a due.** `ZSANCTION_NO` is blank on rows made before 2026-10-14. For those rows,
use the sanction of the TRM deal (`ZDISBURSE_RFHA`) as the allocation queue already does. When
no sanction is known, carry within the same `ZDISBURSE_RFHA` only. LAS does the same
(`carryGroup`).

## Daily job: `ZFS_LAS_R_CARRY_ADVANCES` (new report)

Selection: company code (default all), as-of date (default `sy-datum`), test run (default on).
For each company code and each sanction that has an advance, call `carry_advances` with a new
Allocation No. Each sanction is its own LUW, so one failure does not stop the others. Output
an ALV of the moves (source due, target due, amount, Allocation No.). Schedule it in SM36
daily at 00:05, without test run, before the DPD job.

## One-time data correction (run once, after transport)

Existing rows hold `ZB_AMT = ZAMT − ZA_AMT` (positive while short), or 0 / initial. Run this
once, after a backup, in each client:

```abap
UPDATE zfs_las_web_t008 SET zb_amt = za_amt - zamt.
UPDATE zfs_las_web_t008 SET za_full = @abap_true  WHERE za_amt >= zamt AND zamt > 0.
UPDATE zfs_las_web_t008 SET za_full = @abap_false WHERE za_amt <  zamt.
COMMIT WORK.
```

Leave paid-out flows (priority 0, e.g. 1106) as they are, if the business prefers. LAS
ignores them.

## Test cases (ABAP Unit, the same numbers as LAS's tests)

| Case | Data | Expected |
|---|---|---|
| Short | Due 1,000, `ZA_AMT` 100; receipt 600 | `ZA_AMT` 700, `ZB_AMT` −300, `ZA_FULL` blank; T007 `ZB_AMT` 0 |
| Excess | Due 300 on 01-10; receipt 500 as of 01-10 | `ZA_AMT` 300, `ZB_AMT` 0, `ZA_FULL` X; T007 `ZB_AMT` 200, `ZA_FULL` blank |
| Carry | Due 300 on 01-10 already holding an advance (`ZA_AMT` 500, `ZB_AMT` +200), plus due 200 on 12-10; receipt 50 as of 12-10 | First due `ZA_AMT` 300, `ZB_AMT` 0; second `ZA_AMT` 200, `ZB_AMT` 0, X, `ZREC_DATE` 12-10; receipt 50 keeps 50; T013 −200 / +200 under the run's number |
| Carry order | Advance 150 on C1; open C2 100 (priority 2), C3 200 (priority 4), same date; receipt 500 | Carry C1→C2 100, C1→C3 50; the receipt pays C3 150 and keeps 350 (T007 `ZB_AMT` 350) |
| Other sanction | Advance on sanction A, open due on sanction B, customer-wise receipt | No carry to B; the receipt pays B |
| Daily job | Advance 200 on due 1; due 2 (200) falls due today; no receipt | Job carries 200; due 2 X, not overdue in DPD |

## Not in scope here (follow-ups)

- **Prepayment from an advance.** The Prepayment screen spends T007 `ZB_AMT`. An advance on
  T008 cannot be spent there, because LAS cannot write T008 (`PATCH AllocationItem` answers 404,
  see `docs/SAP-INTEGRATION.md`). After the daily carry, an advance waits for the next due. Using
  it for a prepayment needs an SAP action on T008.
- **Refund of an advance** when a loan closes with an advance left over.
