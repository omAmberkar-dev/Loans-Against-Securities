# TPI change: TPI is the broker, and it returns the proceeds' payment (UTR)

> Prompt for the **FS-TPI-App** repository (branch adil-dev). It is a change to the Collateral Sale already
> built from `docs/TPI-PROMPT-SALE-OF-SECURITIES.md` (`server/sale.mjs`, `collateral_sale(_line)`,
> **Record Sale** / `SaleDialog` on FS NSDL). Written by LAS on 2026-11-17.

## Why

TPI itself is the third party that sells the shares, acting as the broker (as Zerodha would). TPI does
not hand the order to a broker linked to the lender's demat. So:

- TPI no longer looks up a broker in `demat_details`. The lender's demat does not need a broker there.
- When TPI records the sale, it also records **the payment of the net proceeds to the lender**: its UTR
  type, UTR number and payment date.
- LAS reads them, and from them **creates the receipt** for the proceeds in SAP (sanction level, purpose
  "Asset Sold"). The receipt then goes through LAS's receipt checker and allocation against the loan.

## 1. Database (MySQL `tpi`; same in `server/schema.mysql.sql`, `tools/mysql-schema.mjs`, and SQLite in `server/store.mjs`)

The tables already exist, so ALTER them (and change the CREATE TABLE in the schema files to match):

```sql
ALTER TABLE collateral_sale
  ADD COLUMN utr_type CHAR(1) NULL AFTER settlement_date,
  ADD COLUMN utr_no VARCHAR(22) NULL AFTER utr_type,
  ADD COLUMN payment_date DATE NULL AFTER utr_no,
  ADD CONSTRAINT collateral_sale_utr_type CHECK (utr_type IS NULL OR utr_type IN ('R','N','C','F','A','I','O','T')),
  ADD UNIQUE KEY collateral_sale_utr (utr_no);
```

- `broker_code` stays, and confirm sets it to `'TPI'` (TPI sold it). `broker_ref` stays: TPI's own order or
  trade reference, optional.
- MySQL allows many NULLs in a UNIQUE key, so orders not yet paid are fine. Two orders can't share a UTR.

## 2. Server (`server/sale.mjs`)

**`list()`:**
- Each order adds `UtrType`, `UtrNo` and `PaymentDate`.
- Drop the `demat_details` join. `BrokerCode` is the column's value.

**`confirm(id, input, user)`:**
- `input` adds `utr_type`, `utr_no` and `payment_date`.
- Remove the rule "the lender's demat must have a broker in demat_details (409)".
- **When any line is sold**, also require, before any write (400 on error):
  - `utr_type`: one of
    - `R` RTGS
    - `N` NEFT
    - `C` Cheque
    - `F` Fund Transfer
    - `A` ACH-ECS
    - `I` IMPS
    - `O` Other Online
    - `T` Control Bank
  - `utr_no`: trimmed and upper-cased, letters and digits only, and matching its type:

    | Type | Rule |
    |---|---|
    | R | 22 characters: 4 letters, then 18 letters or digits (`^[A-Z]{4}[A-Z0-9]{18}$`) |
    | N | 16 letters or digits |
    | I | 12 digits |
    | C | 6 digits |
    | others | 6 to 22 letters or digits |

    LAS checks the same rules. A UTR that fails them gets no receipt.
  - `payment_date`: YYYY-MM-DD, not before the settlement date.
  - `utr_no` used by another order → 409 "UTR already recorded on sale request …".
- **When every line is rejected:** the UTR fields must be empty.
- **Writes, on the order:**
  - `utr_type`, `utr_no` and `payment_date`.
  - `broker_code = 'TPI'`, plus the existing fields.
  - The amount paid is **the sum of `net_amount` of the sold lines**. It is not stored separately, so it can't differ from them.
- Everything else stays the same: one transaction, exact arithmetic, the audit row, and `'05'` / `'07'` never change again.

## 3. Screen (`src/NsdlPage.jsx`, `SaleDialog`)

**Header:**
- Remove the **Broker** field and its red note "No broker linked to this demat in Demat updation".
- Show **Sold by: TPI** instead.
- Keep **Broker reference**, renamed **TPI order ref (optional)**.

**Lines:** unchanged.

**New "Payment to lender" section**, shown when any line is Sold:
- **Amount** (read only): the total net of the sold lines.
- **UTR type** (select, the list above).
- **UTR No.**, with the same rule shown under it as the user types.
- **Payment date** (default the settlement date).

Confirm stays disabled until these are valid. Remove the message "A sold line needs a broker…".

## 4. Tests (`tests/collateral-sale.test.mjs`)

- **Replace test 7 (No broker)** with:
  - **No UTR:** a sold confirm without `utr_no` → 400.
  - **Bad UTR:** an RTGS UTR of 16 characters → 400.
  - **UTR reused:** the same UTR on a second order → 409.
- **All sold:** utr_type, utr_no and payment_date are saved, `broker_code = 'TPI'`, and `list()` returns them.
- **Reject all:** the UTR fields stay NULL.

## 5. What LAS does with it (already built in LAS, nothing for TPI)

1. LAS's **Update from TPI** reads `collateral_sale` `'05'`, then marks the SAP sale request **05 Sold** with each line's figures.
2. It then creates the **receipt** in SAP (T007):
   - company, customer and sanction of the sale; no disbursement
   - purpose **04 Asset Sold/Repo Sale**
   - TPI's `utr_type` / `utr_no`
   - date = `payment_date`
   - amount = total net
   - created by `TPI`, status **Pending**
3. The receipt's number is written onto the sale request (ReceiptSrNo).
4. If the UTR is missing or invalid, or SAP fails, the sale stays Sold and the next Update from TPI tries again.
5. A receipt SAP already holds with that UTR is reused, never duplicated.
6. LAS's receipt checker approves the receipt, and LAS allocates it against the sanction's dues.
7. LAS's checker **Settles** the sale: the loan's collateral is reduced in SAP.

## 6. Data

**Sale request 10000002** (ACME IND, 400118, 1 unit) is open (`'03'`). After this change, record it with a test UTR. Example: NEFT `N311261234567890`, or a fresh one; a UTR is accepted once.
