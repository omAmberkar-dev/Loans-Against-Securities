# TPI task: Collateral Sale (sell the invoked shares through the broker)

> Prompt for the **FS-TPI-App** repository (branch adil-dev). Paste it to the coding assistant, or give it
> to the TPI team as is. Written by LAS on 2026-11-17, after reading the repository as it stands.
> Follows the Transfer Ownership work (`docs/NSDL-OWNERSHIP-TRANSFER-PLAN.md`, `server/ownership.mjs`).
>
> **Changed 2026-11-17:** TPI itself is the broker, and returns the proceeds' payment (UTR), from which LAS
> creates the receipt. Section 1's broker lookup in `demat_details` no longer applies; see
> `docs/TPI-PROMPT-SALE-TPI-AS-BROKER.md`.

## 0. Where we are

LAS's Sale of Securities has two stages. The first is done on both sides:

| # | Stage | Who | What | State |
|---|---|---|---|---|
| 1 | Invocation | LAS maker / checker | Raises and approves a sale request; LAS inserts `ownership_transfer` **03** | done |
| 2 | Invocation | TPI operator | **Transfer Ownership** on FS NSDL: the shares move to the lender's demat (`ownership_transfer` **04**; pledging line **05** or reduced) | **done in TPI** |
| 3 | Invocation | LAS | "Update from TPI": SAP request **04 Transferred** | done |
| 4 | Sale | LAS maker | **Initiate Sale**: every transferred share is to be sold (SAP 09) | done in LAS |
| 5 | Sale | LAS checker | Approves → **LAS inserts `collateral_sale` 03** | done in LAS; **needs this task's tables** |
| 6 | Sale | **TPI** | Places the sell order with the broker linked to the lender's demat; **Record Sale** with the broker's figures, or rejects | **this task** |
| 7 | Sale | LAS | "Update from TPI": SAP **05 Sold** with TPI's figures | done in LAS |
| 8 | Sale | LAS checker | Settles: the loan's collateral is reduced in SAP (06) | done in LAS |

**Not in TPI's scope:** TPI does not decide what to sell, approve anything, or talk to SAP. LAS does not
talk to the depository or the broker.

**How LAS and TPI share data:** through MySQL database **`tpi`** only. LAS inserts the rows, and TPI updates them.

## 1. The broker: what exists, and what to build now

**What exists today:** TPI has no broker API. "Zerodha" is only data in `demat_details`:
- `broker_code` (e.g. `ZERODHA`) and `linked_trading_account` (e.g. `ZRD0010021`) of a demat account.
- Transfer Ownership is also a manual confirmation by the operator; TPI does not call NSDL.

**Build now, the same way:** the operator places the sell order with the broker (Zerodha Kite / console)
and records the broker's contract-note figures in TPI. The broker is the one linked to the lender's demat:

- `collateral_sale.demat_number` is the lender's demat. It is the transfer's `target_demat`, currently `IN30000000000000` for company code 9990.
- Look it up in `demat_details` (`demat_account_id`) and show its **broker_code** and **linked_trading_account** in the dialog.
- **The lender's demat must be in `demat_details`.** If it isn't there, add it on the Demat updation page: depository NSDL, holder "FOURTH SIGNAL DEMO HOLDER", broker_code `ZERODHA`, linked_trading_account = the lender's Zerodha client ID.
- If it is missing or has no broker, the dialog says so, and **Record Sale** is disabled except **Reject**.

**Keep a seam for a real broker API later.** Put the broker step behind `server/broker.mjs`:
- Mode `manual`: the default and the only one built now. The operator enters the figures.
- Mode `kite`: Zerodha Kite Connect, **not built now**. It would map ISIN → NSE trading symbol, place a SELL / CNC / MARKET order per line, read the fills (trades) for sold quantity and average price, and need `KITE_API_KEY`, `KITE_API_SECRET` and the daily access token in `.env`.
- Nothing else in the code should depend on which mode is used.

## 2. Tables: create them (MySQL `tpi`; same DDL in `server/schema.mysql.sql` and `tools/mysql-schema.mjs`; SQLite in `server/store.mjs`, as `OWNERSHIP_SQLITE`)

```sql
-- One sale order per LAS sale request attempt. LAS creates the rows; TPI sets status, TPI columns and figures.
CREATE TABLE collateral_sale (
  id BIGINT NOT NULL AUTO_INCREMENT PRIMARY KEY,
  company_code VARCHAR(4) NOT NULL,
  sanction_no VARCHAR(13) NOT NULL,
  sale_req_no VARCHAR(8) NOT NULL,
  attempt INT NOT NULL DEFAULT 1 CHECK (attempt > 0),
  customer_no VARCHAR(120) NOT NULL,
  customer_name VARCHAR(120) NOT NULL,
  demat_number VARCHAR(16) NOT NULL,
  status CHAR(2) NOT NULL DEFAULT '03' CHECK (status IN ('03','05','07')),
  status_desc VARCHAR(40) NOT NULL DEFAULT 'Sale Initiated',
  broker_code VARCHAR(20) NULL,
  broker_ref VARCHAR(40) NULL,
  contract_note VARCHAR(40) NULL,
  settlement_date DATE NULL,
  reject_reason VARCHAR(255) NULL,
  updated_by VARCHAR(50) NULL,
  created_at DATETIME(3) NOT NULL DEFAULT UTC_TIMESTAMP(3),
  updated_at DATETIME(3) NOT NULL DEFAULT UTC_TIMESTAMP(3),
  UNIQUE KEY collateral_sale_attempt (company_code, sale_req_no, attempt),
  KEY collateral_sale_sanction (company_code, sanction_no)
) DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_bin;

CREATE TABLE collateral_sale_line (
  id BIGINT NOT NULL AUTO_INCREMENT PRIMARY KEY,
  sale_id BIGINT NOT NULL,
  line_no VARCHAR(8) NOT NULL,
  security VARCHAR(13) NOT NULL,
  isin VARCHAR(12) NOT NULL,
  sale_quantity DECIMAL(21,3) NOT NULL CHECK (sale_quantity > 0),
  sold_quantity DECIMAL(21,3) NULL CHECK (sold_quantity IS NULL OR sold_quantity BETWEEN 0 AND sale_quantity),
  sale_rate DECIMAL(15,2) NULL CHECK (sale_rate IS NULL OR sale_rate > 0),
  gross_amount DECIMAL(15,2) NULL,
  charges DECIMAL(15,2) NULL CHECK (charges IS NULL OR charges >= 0),
  net_amount DECIMAL(15,2) NULL,
  status CHAR(2) NOT NULL DEFAULT '03' CHECK (status IN ('03','05','07')),
  status_desc VARCHAR(40) NOT NULL DEFAULT 'Sale Initiated',
  sold_at DATETIME(3) NULL,
  reject_reason VARCHAR(255) NULL,
  created_at DATETIME(3) NOT NULL DEFAULT UTC_TIMESTAMP(3),
  updated_at DATETIME(3) NOT NULL DEFAULT UTC_TIMESTAMP(3),
  UNIQUE KEY collateral_sale_line_key (sale_id, line_no),
  CONSTRAINT collateral_sale_line_fk FOREIGN KEY (sale_id) REFERENCES collateral_sale (id) ON DELETE CASCADE
) DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_bin;
```

**LAS writes these columns; TPI never writes them:**
- `collateral_sale`: company_code, sanction_no, sale_req_no, attempt, customer_no, customer_name, demat_number.
- `collateral_sale_line`: line_no (the pledging line's, as in `ownership_transfer_line`), security, isin, sale_quantity (every share transferred on that line).
- status `'03'` / `status_desc 'Sale Initiated'` on both.

No app code inserts or deletes these rows; only tests insert fixtures.

## 3. Server: `server/sale.mjs`, `createSale(db, audit)`, in the style of `server/ownership.mjs`

- `list()`: every order with its lines, newest first. Each order also carries the lender demat's `broker_code` and `linked_trading_account` from `demat_details` (null when not found):
  `[{ Id, CompanyCode, SanctionNo, SaleReqNo, Attempt, CustomerNo, CustomerName, DematNumber, BrokerCode, TradingAccount, Status, StatusDesc, BrokerRef, ContractNote, SettlementDate, RejectReason, CreatedAt, UpdatedAt, Lines: [{ LineNo, Security, ISIN, SaleQuantity, SoldQuantity, SaleRate, GrossAmount, Charges, NetAmount, Status, StatusDesc, SoldAt, RejectReason }] }]`
- `confirm(id, input, user)`, with `input = { broker_ref?, contract_note?, settlement_date?, lines: [{ line_no, action: 'sold'|'reject', sold_quantity?, sale_rate?, charges?, reject_reason? }] }`.

**Validation, before any write (400 on any error):**
- `lines` covers every line of the order exactly once.
- A sold line has: sold_quantity > 0 and ≤ sale_quantity (up to 3 decimals); sale_rate > 0 and charges ≥ 0 (up to 2 decimals each).
- A rejected line has a reason of at least 10 and at most 255 characters.
- When any line is sold, contract_note (≤ 40) and settlement_date (YYYY-MM-DD) are required. broker_ref is at most 40.

**One transaction** (with `SELECT … FOR UPDATE` on MySQL):
- The order must exist (404) and be `'03'` (409 "already completed"), and so must every line.
- The lender's demat must have a broker in `demat_details` (409 otherwise), unless every line is rejected.

**Writes:**
- **Sold line:** `'05'` / `'Sold'`, sold_quantity, sale_rate, `gross_amount = sold_quantity × sale_rate`, charges, `net_amount = gross_amount − charges`, `sold_at` = UTC now.
  - Exact arithmetic: integer paise / thousandths (as ownership.mjs uses BigInt), rounded to 2 decimals.
- **Rejected line:** `'07'` / `'Sale Rejected'`, reject_reason.
- **The order:** `'05'` when every line is `'05'`, `'07'` when any line is `'07'`. Also set broker_code (from demat_details), broker_ref, contract_note, settlement_date, reject_reason (from the first rejected line), updated_by and updated_at.
- The `pledging` table is **not** touched: after the ownership transfer the shares are the lender's.
- An audit row, as ownership does.

Return the updated order in the `list()` shape. `'05'` / `'07'` never change again.

**Routes** (`server/app.mjs`, next to the ownership ones; add both to `shared/openapi.mjs`):
- `GET /api/pledging/collateral-sales` → `list()`
- `POST /api/pledging/collateral-sales/:id/confirm` → `confirm()`

**Store:** add `sale=createSale(db,audit)` to `server/store.mjs`, as `ownership`.

## 4. Screen: FS NSDL (`src/NsdlPage.jsx`), no new screen

**Loading and badges:**
- Load `GET /api/pledging/collateral-sales` with the pledging list and the ownership transfers. Per CompanyCode + SanctionNo, take the **latest attempt**.
- Sanction row and the lines it covers:
  - **Sale requested** (amber) while the order is `'03'`.
  - Afterwards, **Sold** (green) or **Sale rejected** (red).
  - The line badge replaces "Ownership transferred" once a sale order exists for that line.

**Record Sale button:** in the Pledging action column of the sanction row, same style as Transfer Ownership, shown only while the order is `'03'`.

**`SaleDialog`** (look at `TransferDialog`):
- **Header:** Sale Request No., Customer, Demat (the lender's), **Broker** (broker_code · linked_trading_account, or a red note "No broker linked to this demat in Demat updation"), **Broker reference** input.
- **One row per line:** Security, ISIN, Units to sell, **Units sold** (default = units to sell), **Rate (₹)**, **Charges (₹)** (default 0), Gross and Net worked out live, and **Sold / Reject**, with a reason box for Reject.
- **Contract note**, **Settlement date** (default today), **Total net proceeds**.
- Client checks mirror the server, and Confirm stays disabled until the form is valid.
- **Confirm** posts the body above; on success it closes, shows a notice and reloads. **Cancel** changes nothing.

## 5. Statuses together

| Table | 03 | 04 | 05 | 07 |
|---|---|---|---|---|
| `ownership_transfer(_line)` | Transfer Initiated | Ownership Transferred | — | Transfer Rejected |
| `pledging` | request_unpledge | Unpledged | Ownership Transferred | — |
| `collateral_sale(_line)` | Sale Initiated | — | Sold | Sale Rejected |

## 6. Tests (`tests/collateral-sale.test.mjs`, the in-memory store and login helper of `tests/ownership-transfer.test.mjs`)

1. **Order shown:** a `'03'` order inserted by SQL is listed with the lender demat's broker. The sanction shows **Sale requested** and **Record Sale**.
2. **All sold:** lines and order become `'05'`, with gross = units × rate, net = gross − charges, and contract note, settlement date, broker_code and broker_ref saved.
3. **Partly sold:** fewer units sold than asked is saved as given, and the line is `'05'`.
4. **One rejected:** the order becomes `'07'` with that reason.
5. **Second confirm:** refused with 409, and nothing changes.
6. **Bad input:** units > to sell, rate 0, negative charges, a reason under 10 characters, or a missing line give 400 with nothing written. A sold line without a contract note or settlement date also gives 400.
7. **No broker:** the lender's demat with no broker gives 409 on a sold confirm; reject-all still works.
8. **Attempt 2:** after a `'07'`, an attempt-2 order (by SQL) is shown instead of attempt 1.
9. **Pledging untouched:** the `pledging` table is unchanged by any confirm.
10. `npm run build` passes, and the existing ownership and pledging tests still pass.
