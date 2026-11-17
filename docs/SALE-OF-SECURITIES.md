# Workflow for Sale of Securities (shares)

Decided 2026-11-17 (human): "lets first focus on shares where in we will have to get that with the TPI
thing as we are doing in the Collateral Pledging". Source: `process ppt.pdf` p.4 (LTV Monitoring & Margin
Calls → "No, Security Sale triggered" → Shares) and p.5 ("Workflow to Invoke shares"). Mutual funds later.

```
Limit Monitoring ── below LTV 3 EOD days in a row ──▶ Authority to Sell (maker) ──▶ checker approves
   ──▶ SAP: sale request saved (T011, lines)          ──▶ TPI: POST invocation (status 03 Invocation Initiated)
   ──▶ TPI: depository confirms (04 Invoked: shares in our own demat)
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

TPI already has the pledging API (`GET /pledging`, `POST /pledging`, line statuses 01 Initiated,
02 Pledged, and since 2026-11-16 `LineNo` = T003's line number as the line key). The sale workflow
extends it.

### 1a. `POST` invocation (new)

Sent by LAS when the checker approves a sale request. One request may cover several pledged lines of
one sanction; a line may be invoked in part.

```json
{
  "CompanyCode": "9990",
  "SanctionNo": "1234",
  "CustomerNo": "0700000709",
  "CustomerName": "Acme Industries Pvt Ltd",
  "SaleRequestNo": "00000012",
  "TargetDemat": "IN30012399999999",
  "Collateral": [
    { "LineNo": "00000002", "Security": "400118", "ISIN": "INE002A01018", "DematNumber": "IN30012312345678",
      "InvokeQuantity": 40 }
  ]
}
```

- `SanctionNo` carries the sanction's Request Id (SrNo), as pledging does.
- `SaleRequestNo`: SAP's number of the sale request (T011 below), the key both sides share.
- `TargetDemat`: the lender's own demat ("Initiate share transfer to own Demat"). From config, or TPI's own.
- `InvokeQuantity` ≤ the line's pledged quantity. Refused (409) when the line is not Pledged (02) or an
  invocation of it is still open.
- Answer: 201 with the record as `GET` would show it; 4xx with `{ message }` in words.

### 1b. Line statuses (extended)

| Code | Text | Set by | Meaning |
|---|---|---|---|
| 01 | Initiated | TPI | pledge requested (existing) |
| 02 | Pledged | depository | pledged (existing) |
| **03** | **Invocation Initiated** | TPI | invocation sent to the depository |
| **04** | **Invoked** | depository | shares transferred to our own demat |
| **05** | **Sale Ordered** | TPI | sale order placed with the broker |
| **06** | **Sold** | broker | sale executed and settled |
| **07** | **Invocation Rejected** | depository | refused; the line stays Pledged |
| 08 | Released | TPI | pledge cancelled (loan closure, later) |

A partly invoked line: the remaining quantity stays a **Pledged (02)** line; the invoked part moves on as
its own line (same `LineNo`, its own `Id`), so status and quantity are never mixed on one line.

### 1c. `GET` (extended fields on each line)

```json
{ "Id": 91, "LineNo": "00000002", "SaleRequestNo": "00000012", "Status": "06", "StatusDesc": "Sold",
  "Quantity": 40,
  "InvocationRef": "NSDL-INV-889123", "InvokedAt": "2026-11-18T10:02:00Z",
  "BrokerName": "XYZ Securities", "OrderRef": "ORD-55120", "OrderedAt": "2026-11-18T11:00:00Z",
  "SoldQuantity": 40, "SaleRate": 1322.15, "GrossAmount": 52886.00, "Charges": 63.20,
  "NetAmount": 52822.80, "SettlementDate": "2026-11-19", "ContractNoteNo": "CN-77812",
  "RejectReason": "" }
```

### 1d. Callbacks or polling

Pledging is polled (Refresh, and with the workspace). The same is enough here; a webhook from TPI to LAS
on 04, 06 and 07 would be better later.

### 1e. Questions for TPI
1. Does TPI place the sale order with the broker, or does ops place it and TPI only records the contract note?
2. Partial fill: several sale lines per invoked line, or one line with `SoldQuantity` < `Quantity`?
3. Who pays the charges: is `NetAmount` what reaches our bank account?
4. Our own demat (`TargetDemat`): one per company code?

---

## 2. What LAS needs from SAP

### 2a. Sale request table `ZFS_LAS_WEB_T011` (new), OData V4 like T003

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
- New fields: `SoldQty`, `SaleTransaction` (or the link stays on T011 only, the TRM team's choice).
- T001 header totals (collateral value, LTV, max loan) recomputed from the remaining lines, as for added collateral.

### 2d. Receipt of sale proceeds (existing T007, `LasWebReceipt`)

- One receipt per sale request: `Amount` = sum of NetAmount, `UtrNo` = contract note or settlement ref,
  `Zpurpose` = **new value for "Sale proceeds"**, `Remark` = sale request no.
- Then the existing checker approval (FI posting) and allocation against dues.
- Excess over Os Amt: `ZrefundAmt` / `ZrefundFlag` (already in T007, unused) for the customer refund.

### 2e. Questions for SAP / TRM
1. Number range and authorisations for T011.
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
   - Saved in SAP T011 with status 01.
3. **Checker:** approve or reject (remarks). Approve → T011 02 → TPI `POST` invocation.
4. **Sales tab on Collateral pledging:** each sale request with its lines' TPI status (03–07), refreshed with TPI.
5. **Confirm sale (checker), once every line is 06:** sale deals (2b), T003 update (2c), receipt (2d),
   T011 04 → 05. All or nothing as far as SAP allows; a step that fails is shown and retried, never repeated.
6. **Emails:** the customer told of the invocation and of the sale (amounts, contract note).

Until TPI and SAP have these, LAS can build steps 1–3 and the screens against this contract, with TPI
and SAP calls behind one module each (as `tpi-pledging.mjs`), switched on once the services exist.
