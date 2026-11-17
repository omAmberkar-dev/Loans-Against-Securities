# TPI task: "Transfer Ownership" on the FS NSDL screen (LAS's Sale of Securities)

> Prompt for the TPI repository (paste it to the coding assistant, or give it to the TPI team as is).
> Written by LAS on 2026-11-17. LAS side: `docs/TPI-OWNERSHIP-TRANSFER.md`, `docs/SALE-OF-SECURITIES.md`.

## 1. In short

**No new screen.** On TPI's existing **FS NSDL** screen (Third Party Services / NSDL, `#nsdl`), where each
SAP sanction's pledged collateral is listed with its **Unpledge** and **Delete** buttons, add one more
button: **Transfer Ownership**. It shows only on a sanction LAS has asked to transfer, and finishes the job
on the same screen.

| Who | Does what |
|---|---|
| LAS maker | Raises a sale from Limit Monitoring (which pledged lines, how many shares) |
| LAS checker | Approves it → LAS **inserts** a transfer request into TPI's tables (status **03 Transfer Initiated**) |
| **TPI operator, FS NSDL screen** | Sees **Transfer requested** on the sanction → clicks **Transfer Ownership** → confirms per line the shares moved to the lender's demat (or rejects with a reason) |
| **TPI system** | Updates the transfer request, and the pledging line's quantity / status |
| LAS | "Update from TPI" copies the outcome into SAP |

TPI does **not** decide what to sell, approve anything, sell on the market, or talk to SAP.

## 2. What the screen must show and do

Today's FS NSDL table: one row per sanction (expandable to "Collateral 1, 2, …"), columns Sanction No,
Customer, Security, ISIN / Demat No, Quantity, Collateral Value, Total Value, LTV %, Max Loan Amount, Status,
and the **Pledging** action column (**Unpledge**, **Delete**).

**Status pill:** when a sanction has an open LAS request (`ownership_transfer.status = '03'` for its
company_code + sanction_no), show **Transfer requested** (amber) on the sanction row and on each collateral
line it covers (match `ownership_transfer_line.line_no` to the pledging row's `line_no`). After it is done:
**Ownership transferred** (grey) or **Transfer rejected** (red) on those lines.

**Button:** in the Pledging column, on that sanction row, a **Transfer Ownership** button (same style as
Unpledge), shown only while the request is `'03'`. Unpledge stays as it is; a line with an open transfer
should not be unpledged at the same time (disable Unpledge on it, with a tooltip "Transfer requested by
LAS").

**Dialog on click** (one per request):
- Header: Sale Request No., Customer, New Account Holder, Target Demat (the lender's), from `ownership_transfer`.
- One row per `ownership_transfer_line`: Collateral (line_no), Security, ISIN, From demat (`demat_number`),
  Units to transfer, **Units transferred** (input, default = units to transfer, > 0 and ≤ that), and a
  choice **Transferred / Reject** (reject needs a reason, ≥ 10 characters).
- **Depository reference** (optional, one per request).
- **Confirm** applies everything in one transaction (section 3). **Cancel** changes nothing.

## 3. Rules (one database transaction per Confirm)

LAS writes to TPI's MySQL database **`tpi`**; the tables exist:
`ownership_transfer` (unique company_code + sale_req_no) and `ownership_transfer_line`
(FK transfer_id ON DELETE CASCADE; unique transfer_id + line_no).
**Do not change the columns LAS writes**: company_code, sanction_no, sale_req_no, customer_no,
customer_name, new_account_holder, target_demat, line_no, security, isin, demat_number, transfer_quantity.

1. **Line transferred:** `status='04'`, `status_desc='Transferred'`, `transferred_quantity`,
   `transferred_at` = UTC now, `updated_at` = UTC now.
2. **Line rejected:** `status='07'`, `status_desc='Transfer Rejected'`, `reject_reason`, `updated_at`.
3. **The request follows its lines:** `'04'` when every line is `'04'`; `'07'` when any line is `'07'`;
   `status_desc` to match; `tpi_ref` = the depository reference; `reject_reason` from the rejected line;
   `updated_at` = UTC now.
4. **The pledging line** (`pledging WHERE company_code AND sanction_no AND line_no`) for each transferred
   line:
   - shares remain: `quantity -= transferred_quantity`, status stays `'02'` Pledged;
   - none remain: **`status='05'`, `status_desc='Ownership Transferred'`** (quantity left as it was, the
     table requires > 0);
   - `updated_at` = UTC now, `updated_by` = the TPI user.
   `'05'` is new: TPI already uses `'03'` / `'04'` for unpledging, so the next free code is used. Allow it
   wherever pledging status is validated, and show it on the screen as **Ownership transferred**.
5. A transfer line or request in `'04'` or `'07'` cannot change again. Never delete or re-insert LAS's rows.

## 4. Also: put LineNo back in the pledging list (bug)

`GET /api/v1/pledging` must return `"LineNo"` (the pledging table's `line_no`, 8 digits, e.g. `"00000002"`)
on every Collateral line. It was returned on 2026-11-16 and is missing now; LAS needs it to tell two pledges
of the same security apart.

## 5. Tests

1. `GET /api/v1/pledging` returns `LineNo` on every line.
2. A sanction with an `ownership_transfer` row in `'03'` shows **Transfer requested** and the **Transfer
   Ownership** button; one without shows neither.
3. Confirm with every line Transferred (full units): request and lines `'04'`; each pledging line `'05'`
   Ownership Transferred.
4. Confirm with fewer units than requested: line `'04'` with that `transferred_quantity`; pledging quantity
   reduced, still `'02'`.
5. Confirm with one line rejected: request `'07'` with its reason; that pledging line unchanged.
6. After `'04'` / `'07'` the button is gone and nothing can be changed again.
7. Unpledge is disabled on a line with an open transfer.

## 6. How LAS uses it

- LAS inserts the `'03'` rows when its checker approves a sale, after checking in `GET /api/v1/pledging`
  that each line is `'02'` Pledged with enough units.
- LAS reads `ownership_transfer` / `ownership_transfer_line`: its Collateral pledging page shows the same
  **Transfer requested / Ownership transferred / Transfer rejected** per line, and its "Update from TPI"
  copies `'04'` / `'07'` into SAP.
- LAS shows TPI's pledging status `'05'` as **Ownership Transferred**.
