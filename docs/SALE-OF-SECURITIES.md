# Workflow for Sale of Securities (shares)

Decided 2026-11-17 (human): "lets first focus on shares where in we will have to get that with the TPI
thing as we are doing in the Collateral Pledging". Source: `process ppt.pdf` p.4 (LTV Monitoring & Margin
Calls → "No, Security Sale triggered" → Shares) and p.5 ("Workflow to Invoke shares"). Mutual funds later.

```
Limit Monitoring ── below LTV 3 EOD days in a row ──▶ Authority to Sell (maker) ──▶ checker approves
   ──▶ SAP: sale request saved (T019/T020)          ──▶ TPI: POST change of account holder (03 Transfer Initiated)
   ──▶ TPI: shares in our own demat (04 Transferred)
   ──▶ TPI: sale order to broker (05 Sale Ordered) ──▶ broker confirms (06 Sold: rate, amount, charges)
   ──▶ checker confirms the sale in LAS
         SAP: sale security deal per line (TRM, TransactionType 200)
         SAP: T003 line quantity reduced (or closed)
         SAP: receipt of the net proceeds (T007) ──▶ allocation against dues (existing)
         excess over Os Amt ──▶ customer refund (later: payment run)
```

The same split as pledging: **TPI talks to the depository and the broker; SAP holds the books; LAS runs
the workflow** (maker/checker, the rules, the screens) and calls both.

---

## 1. What LAS needs from TPI

Decided 2026-11-17 (human): "we are not going to handle what TPI is doing ... it must go to tpi for
changing the account holder name (like from the actual owner to the Maker/checker)". LAS sends TPI one
request per approved sale: **change the account holder** of the pledged shares from the customer to the
lender (our own demat). How TPI does that with the depository is TPI's. LAS only sends the request and
reads the status back, as it does for pledging.

### 1a. `POST` transfer of ownership

```json
{
  "CompanyCode": "9990",
  "SanctionNo": "00000123",
  "CustomerNo": "0700000763",
  "CustomerName": "TEST PERSON 1",
  "SaleReqNo": "00000001",
  "NewAccountHolder": "Fourth Signal Capital (lender)",
  "TargetDemat": "IN30012399999999",
  "Collateral": [
    { "LineNo": "00000002", "Security": "400118", "ISIN": "INE002A01018",
      "DematNumber": "IN30012312345678", "TransferQuantity": 60 }
  ]
}
```

- `SanctionNo` carries the sanction's Request Id (SrNo), as pledging does; `LineNo` is T003's line number.
- `SaleReqNo` is SAP's number of the sale request (T019), the key both sides share.
- Refused (409) when the line is not Pledged (02) or a transfer of it is still open.

### 1b. Line statuses TPI shows (extended)

| Code | Text | Meaning |
|---|---|---|
| 01 | Initiated | pledge requested (existing) |
| 02 | Pledged | pledged (existing) |
| **03** | **Transfer Initiated** | TPI took the change of account holder |
| **04** | **Transferred** | the shares are in our demat |
| **07** | **Transfer Rejected** | refused; the line stays Pledged |

On `GET`, each transferred line also gives `SaleReqNo`, `TransferredQuantity`, `TpiRef` and `TransferredAt`.
A partly transferred line: the rest stays a Pledged line of its own, as with pledging.

### 1c. Questions for TPI
1. The new account holder: our demat number only, or also a name/PAN TPI needs?
2. Polling is enough to start (as pledging); a callback to LAS on 04 and 07 would be better later.

---

## 2. What LAS needs from SAP

### 2a. Sale request tables `ZFS_LAS_WEB_T019` (header) and `ZFS_LAS_WEB_T020` (lines), OData V4 like T003

The full table schema and the steps to build the OData V4 service: `docs/abap/ZFS_LAS_WEB_T019-sale-request.md`.

Header (`LasSaleRequest`):

| Field | Type | Notes |
|---|---|---|
| CompanyCode | 4 | key |
| SaleReqNo | NUMC 8 | key, early numbering (new number range, e.g. ZFS_LAS13) |
| SrNo | NUMC 8 | the sanction's Request Id |
| SanctionNo | 13 | Facility No |
| CustomerNo | 10 | |
| Reason | 2 | 01 LTV shortfall 3 days, 02 other |
| Shortfall, OsAmount | DEC 21,2 | as of the request |
| Status | 2 | 01 Raised, 02 Approved, 03 Invoked, 04 Sold, 05 Settled, 06 Rejected, 07 Cancelled |
| Remarks | 255 | rejection reason |
| CreatedBy/On/At, ApprovedBy/On/At, ChangedBy/On/At | | maker and checker (four eyes) |

Lines (`_Lines`, `LasSaleRequestLine`):

| Field | Type | Notes |
|---|---|---|
| CompanyCode, SaleReqNo, LineNum | | key |
| CollLineNum | NUMC 8 | T003 `LineNum` of the pledged line (= TPI `LineNo`) |
| Security, Isin | | |
| ProposedQty, ApprovedQty | QUAN | system proposal, then the checker's |
| InvokedQty, SoldQty | QUAN | from TPI |
| SaleRate, GrossAmount, Charges, NetAmount | DEC | from TPI (contract note) |
| SaleTransaction | 13 | TRM sale deal number (2b) |
| ContractNoteNo, InvocationRef, SettlementDate | | from TPI |

Create, PATCH (with ETag), deep read with `$expand=_Lines`, filter by SrNo and Status.

### 2b. Sale security deal (TRM, existing service `SecurityDeal`)

LAS creates purchase deals today (TransactionType `100`). For a sale it needs:
- **TransactionType `200`** (sale) on the same ProductType, securities account and valuation class.
- Quantity = SoldQty, price = SaleRate, value date = SettlementDate, charges as a flow (flow type to be given).
- Confirm that the deal reduces the position bought by the line's purchase deal (`PurTransaction` on T003).

### 2c. T003 collateral line

- After the sale: `Quantity` reduced by SoldQty, or the line closed when all of it is sold.
- New fields: `SoldQty`, `SaleTransaction` (or the link stays on T020 only, the TRM team's choice).
- T001 header totals (collateral value, LTV, max loan) recomputed from the remaining lines, as for added collateral.

### 2d. Receipt of sale proceeds (existing T007, `LasWebReceipt`)

- One receipt per sale request: `Amount` = sum of NetAmount, `UtrNo` = contract note or settlement ref,
  `Zpurpose` = **new value for "Sale proceeds"**, `Remark` = sale request no.
- Then the existing checker approval (FI posting) and allocation against dues.
- Excess over Os Amt: `ZrefundAmt` / `ZrefundFlag` (already in T007, unused) for the customer refund.

### 2e. Questions for SAP / TRM
1. Number range and authorisations for T019/T020 (number range ZFS_LAS13).
2. Sale TransactionType, and the flow types for brokerage and charges.
3. Does the sale deal need its own securities account (our own demat) instead of the customer's?
4. `Zpurpose` code for sale proceeds.

---

## 3. What LAS builds

1. **Report: below LTV 3 EOD days in a row.** Reuses the limit monitoring EOD store (the 3 consecutive
   days rule already exists). Facilities listed there get **Authority to Sell** active in the action
   pop-up.
2. **Sale request (maker):** each pledged line (TPI 02) with its price now, LTV and quantity.
   - **Proposal:** units = ⌈ shortfall ÷ (price × LTV ÷ 100) ⌉. The most liquid line is taken first
     (highest value), capped at its pledged quantity, then the next line. The maker may change it.
   - Saved in SAP T019/T020 with status 01.
3. **Checker:** approve or reject (remarks). Approve → T019 02 → TPI `POST` change of account holder.
4. **Sales tab on Collateral pledging:** each sale request with its lines' TPI status (03–07), refreshed with TPI.
5. **Confirm sale (checker), once every line is 06:** sale deals (2b), T003 update (2c), receipt (2d),
   T019 05 → 06. All or nothing as far as SAP allows; a step that fails is shown and retried, never repeated.
6. **Emails:** the customer told of the transfer and of the sale (amounts, contract note).

Until TPI and SAP have these, LAS can build steps 1–3 and the screens against this contract, with TPI
and SAP calls behind one module each (as `tpi-pledging.mjs`), switched on once the services exist.

## Collateral Sale (2026-11-17)

The process has two stages:

1. **Collateral Invocation**: raise → approve → TPI ownership transfer → **04 Transferred**. The shares are now in the lender's demat.
2. **Collateral Sale**: the maker clicks **Initiate Sale** on a Transferred request (every transferred share) → **09 Sale Raised** → a checker approves → LAS inserts a sale order into TPI's `collateral_sale` / `collateral_sale_line` → **10 Sale Initiated** → TPI has the broker sell and records the figures → "Update from TPI" → **05 Sold** (figures copied to T020) → the checker **Settles** (T003 reduced, T001 totals) → **06 Settled**.

A rejected sale goes back to **04 Transferred**: the checker's Reject, or TPI's `'07'`. The maker can then initiate it again; TPI's next order is attempt + 1.

What still has to be done outside LAS:

- **SAP:** add 09 and 10 to ZDO_LAS_SALE_STATUS, and widen `checkStatus` to `'01'..'10'`. See `docs/abap/ZFS_LAS_WEB_T019-sale-request.md`.
- **TPI:** create the two tables and the Record Sale dialog. See `docs/TPI-PROMPT-COLLATERAL-SALE.md`.
