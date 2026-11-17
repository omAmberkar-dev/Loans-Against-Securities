# TPI task: "Collateral Sale" (sell invoked shares through the broker)

> Prompt for the TPI repository (paste it to the coding assistant, or give it to the TPI team as is).
> Written by LAS on 2026-11-17. It follows `docs/TPI-PROMPT-OWNERSHIP-TRANSFER.md` (the Collateral Invocation).

## 1. In short

LAS's Sale of Securities has two stages:

| Stage | What happens | TPI's part |
|---|---|---|
| **Collateral Invocation** (built) | The shares move from the customer's demat to the lender's demat | **Transfer Ownership** on FS NSDL (`ownership_transfer`) |
| **Collateral Sale** (this task) | The lender sells those shares to recover the loan | TPI has the **broker sell** them and records the result |

Flow of the Collateral Sale:

| Who | Does what |
|---|---|
| LAS maker | On a request whose ownership transfer is complete, clicks **Initiate Sale** (every transferred share is sold) |
| LAS checker | Approves → LAS **inserts** a sale order into TPI's tables (status **03 Sale Initiated**) |
| **TPI operator** | Sees the order, sends it to the broker, and when the broker confirms, records per line: units sold, rate, charges; and the contract note and settlement date. Or rejects it with a reason |
| LAS | "Update from TPI" copies **05 Sold** (with the figures) into SAP; the LAS checker then settles (reduces the loan's collateral) |

TPI does **not** approve anything or talk to SAP. LAS does not talk to the broker.

## 2. Tables (MySQL, database `tpi`): please create

```sql
CREATE TABLE collateral_sale (
  id              BIGINT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
  company_code    VARCHAR(4)   NOT NULL,
  sanction_no     VARCHAR(13)  NOT NULL,              -- the SAP Request Id, as pledging's sanction_no
  sale_req_no     VARCHAR(8)   NOT NULL,              -- SAP's Sale Request No. (T019), as ownership_transfer
  attempt         INT UNSIGNED NOT NULL DEFAULT 1,    -- 2, 3 … after an order TPI rejected
  customer_no     VARCHAR(10)  NOT NULL,
  customer_name   VARCHAR(80)  NOT NULL,
  demat_number    VARCHAR(16)  NOT NULL,              -- the lender's demat the shares are in (the transfer's target_demat)
  status          CHAR(2)      NOT NULL,              -- 03 Sale Initiated, 05 Sold, 07 Sale Rejected
  status_desc     VARCHAR(40)  NOT NULL,
  broker_ref      VARCHAR(40)  NULL,                  -- the broker's order / trade reference
  contract_note   VARCHAR(40)  NULL,
  settlement_date DATE         NULL,
  reject_reason   VARCHAR(255) NULL,
  created_at      DATETIME     NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at      DATETIME     NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  updated_by      VARCHAR(50)  NULL,
  UNIQUE KEY uq_collateral_sale (company_code, sale_req_no, attempt)
);

CREATE TABLE collateral_sale_line (
  id            BIGINT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
  sale_id       BIGINT UNSIGNED NOT NULL,
  line_no       CHAR(8)        NOT NULL,              -- the pledging line's line_no (as ownership_transfer_line)
  security      VARCHAR(13)    NOT NULL,
  isin          CHAR(12)       NOT NULL,
  sale_quantity DECIMAL(21,3)  NOT NULL,              -- asked by LAS: every share transferred on that line
  sold_quantity DECIMAL(21,3)  NULL,
  sale_rate     DECIMAL(15,2)  NULL,                  -- per share
  gross_amount  DECIMAL(15,2)  NULL,                  -- sold_quantity × sale_rate
  charges       DECIMAL(15,2)  NULL,                  -- brokerage, STT, stamp duty, … together
  net_amount    DECIMAL(15,2)  NULL,                  -- gross_amount − charges
  status        CHAR(2)        NOT NULL,
  status_desc   VARCHAR(40)    NOT NULL,
  sold_at       DATETIME       NULL,
  reject_reason VARCHAR(255)   NULL,
  created_at    DATETIME       NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at    DATETIME       NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  UNIQUE KEY uq_collateral_sale_line (sale_id, line_no),
  CONSTRAINT fk_collateral_sale_line FOREIGN KEY (sale_id) REFERENCES collateral_sale (id) ON DELETE CASCADE
);
```

**LAS writes** (never change these): company_code, sanction_no, sale_req_no, attempt, customer_no,
customer_name, demat_number, line_no, security, isin, sale_quantity, and the first status 03.
**TPI writes** everything else.

## 3. Screen

On the **FS NSDL** screen, next to **Transfer Ownership**: for a sanction with a `collateral_sale` in `'03'`,
show **Sale requested** (amber) and a **Record Sale** button. Its dialog (one per order):

- Header: Sale Request No., Customer, Demat (the lender's), Broker reference (input).
- One row per `collateral_sale_line`: Security, ISIN, Units to sell, **Units sold** (> 0, ≤ units to sell),
  **Rate per share**, **Charges** (≥ 0), Gross and Net worked out; or **Reject** with a reason (≥ 10 characters).
- **Contract note**, **Settlement date**.
- **Confirm** (one transaction), **Cancel**.

After it: **Sold** (green) or **Sale rejected** (red). Once ownership is transferred the shares are the
lender's, so nothing changes on the pledging table here.

## 4. Rules (one transaction per Confirm)

1. Line sold: `status='05'`, `status_desc='Sold'`, sold_quantity, sale_rate, gross_amount, charges,
   net_amount, `sold_at` = UTC now.
2. Line rejected: `status='07'`, `status_desc='Sale Rejected'`, reject_reason.
3. The order follows its lines: `'05'` when every line is `'05'`; `'07'` when any line is `'07'`; with
   broker_ref, contract_note, settlement_date, reject_reason (from the rejected line), updated_by.
4. An order in `'05'` or `'07'` never changes again. Never delete LAS's rows.
5. After a `'07'`, LAS may insert the same sale request again with `attempt` + 1; show the latest attempt.

## 5. Tests

1. An order inserted by LAS in `'03'` shows **Sale requested** and **Record Sale**; none shows neither.
2. Confirm with every line sold: lines and order `'05'`, figures saved, gross = units × rate, net = gross − charges.
3. Confirm with a line rejected: order `'07'` with the reason.
4. After `'05'` / `'07'` the button is gone; nothing can change.
5. A second attempt (after a `'07'`) is shown instead of the first.
