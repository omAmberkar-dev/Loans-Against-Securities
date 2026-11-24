# Customer refund requests from the portal

A portal customer asks for the excess of their receipts to be refunded. The request lands in LAS as a maker task
(status `Requested`); the maker forwards it to the existing checker approval or declines it. The checker's approval
is unchanged (claim, SAP refund, e-mail, `refundNotice` push to the portal).

Code: `server/integrations/portal-refunds.mjs`, `server/controllers/customer-portal-refunds.controller.mjs`, store
`data/refund-requests.json` (shared with the makers' own requests, `refund-requests.controller.mjs`).
UI: Refund page, **Customer Requests** tab (`src/pages/collections/Prepayment.jsx`, `RefundRequests.jsx`).

## Portal API (`X-Portal-Key`, no session; the customer is `portalId`, as the drawdown routes)

Amounts are rupees (decimal). Refusals are plain, customer-readable messages.

| Route | Answer |
| --- | --- |
| `GET /api/customer-portal/refund-options?portalId=` | `200 { receipts: [{ receiptId, srNo, date, utrNo, sanctionNo, disbursementNo, amount, dues, excess, currency, open }], asOf, notAvailable: [{ receiptId, srNo, date, amount, reason }] }` only receipts with `excess > 0`; `open` when a request is in flight (Requested, Pending, Approving). Any **approved** receipt may be refunded whatever its date (2026-11-24: future-dated ones included; the Prepayment screens still hold back receipts dated after the Prepayment Date). `notAvailable`: the customer's 10 newest other receipts, each with why (not approved, fully allocated, dues take it all, nothing left) |
| `GET /api/customer-portal/refund-requests?portalId=` | `200 { requests: [{ id, status, source, amount, currency, requestedAt, lines: [{ receiptId, srNo, amount }], remark, history: [{ at, action }] }] }` newest first |
| `POST /api/customer-portal/refund-requests` `{ portalId, lines: [{ receiptId, amount }], note? }` | `201 { request }` |

Statuses: `Requested` (waiting for the maker), `Pending` (forwarded, with the checker), `Approving`, `Approved`,
`Rejected` (checker), `Declined` (maker). `source` is `customer` or `maker`. `remark` is the reject / decline reason.

POST refusals: `400` malformed (no lines, amount <= 0 or not a number, duplicate receipt, more than 50 lines, bad
`portalId`); `409` amount above the excess LAS works out itself (the Refund page's computation, as of today in India),
a receipt that is not this customer's or has no excess, a receipt with a request in flight, or receipts of more than
one company code; `422` the customer has no SAP account yet; `503` anything SAP did. Amounts are rounded to 2 decimals.

## Maker action (session, `permissions.receiptRefund`)

`POST /api/portal/refund-action { id, action: "forward" | "decline", remark }` -> `200 { ok, request, message }`.
Only a `Requested` request can be acted on (`409` otherwise). `forward`: Requested -> Pending (the forwarding user may
not also claim or reject it: four eyes). `decline`: Requested -> Declined, `remark` required; the customer is also sent
a plain notice (`type: "email"`) through `portal-events.mjs announce`, and a failed push never undoes the decline.
