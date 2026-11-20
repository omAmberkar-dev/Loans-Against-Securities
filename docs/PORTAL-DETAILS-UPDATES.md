# Customer details-update requests from the portal

A portal customer who is missing Demat details (needed before a sanction) or Bank details (needed before a drawdown)
asks LAS to add them. The request waits in LAS as `Requested`; a LAS maker applies it or declines it. The portal reads
LAS's record of the customer and opens its Apply buttons only once LAS holds the details.

Code: `server/integrations/portal-details-requests.mjs`, `server/controllers/customer-portal-details.controller.mjs`
(routes in `server/routes/index.mjs`), store `data/customer-details-requests.json` (`CUSTOMER_DETAILS_REQUEST_STORE`;
written with `writeStore`, as the refund requests). UI: Customer onboarding, **Details updates** tab
(`src/pages/customers/PortalDetailsRequests.jsx`). Field rules: `server/services/customer-readiness-rules.mjs`.

## Security boundary

The portal key may write nothing to SAP but its customer's loan application rows (`sap/client.mjs`
`runPortalLoanWrite`). So the portal's POST only STORES the request in LAS's own store (it runs in the read-only portal
scope, so a SAP write would be refused anyway). The customer's T009 row (`ZFS_LAS_WEB_T009`, lasWeb) is written only when a
signed-in maker applies the request (`completeDetails` in `integrations/customer-readiness.mjs`, which fills only the
fields the row holds empty). Values include bank account numbers: they are never logged and never returned to the portal.

## Portal API (`X-Portal-Key`, no session; the customer is `portalId`)

| Route | Answer |
| --- | --- |
| `GET /api/customer-portal/readiness?portalId=` | `200 { found, demat: { missing: [{ key, label }], request }, bank: { missing, request } }` |
| `POST /api/customer-portal/details-update-requests` `{ portalId, kind: "demat"\|"bank", values: { key: value } }` | `201 { request: { id, kind, status: "Requested", requestedAt } }` |

`missing` is read from the customer's T009 row (`readiness(partner, kind)`; read only). No SAP partner for the `portalId`,
or no T009 row: `found: false` and `missing: []` for both (LAS does not hold such a customer back). `request` is the
customer's most recent request of that kind, or `null`: `{ id, status, requestedAt, remark }`, status `Requested` (waiting
for the maker), `Applied` (done), `Declined` (`remark` is the reason; `""` otherwise). It never carries the values.
SAP not readable: the plain customer-safe `503`.

Field keys: demat `demat_id`, `dp_id`, `bo_id`, `depository`; bank `account_holder_name`, `bank_name`, `branch_name`,
`bank_account_no`, `ifsc_code`. Values are cleaned and checked with the same rules as the maker's form.

POST refusals (a plain message in `error`, plus `field` for a bad value): `400` bad `portalId`, `kind` not demat or bank,
no non-empty value among that kind's keys (other keys are ignored), or an invalid value (the field's own message);
`404` the `portalId` has no SAP customer, or the customer has no T009 record; `409` the customer already has a
`Requested` request of that kind, or none of the sent keys is currently empty in T009 (nothing to fill). Keys T009
already holds are dropped from the stored request (never replaced). `503` anything SAP did.

## Maker API (session)

`GET /api/portal/details-requests?status=Requested|Applied|Declined|all` -> `{ requests: [{ id, portalId, partner,
customerName, kind, values, status, requestedAt, remark, history }] }`, newest first. Viewing: maker, checker, admin.
`customerName` is `""` (LAS keeps no name with the request; the screen shows the customer number).

`POST /api/portal/details-request-action { id, action: "apply" | "decline", remark }` -> `200 { ok, request }`. Acting:
`permissions.customerCreate` (maker, admin); `403` otherwise. Only a `Requested` request can be acted on (`409`).
- `apply`: `completeDetails(partner, kind, values, user.username)`, then `Applied` with a history entry
  `{ at, by, action: "Applied" }`. If nothing was written because the fields are no longer empty, it is still `Applied`,
  with a `note` in that entry. A failure of the SAP write leaves the request `Requested` and answers the error.
- `decline`: `remark` required; `Declined`, `remark` kept (the customer reads it through `readiness`).

A request id looks like `DU-XXXXXXXX`. Stored: `id, portalId, partner, kind, values, status, requestedAt, requestedBy,
history` and, once acted on, `appliedBy/appliedAt/filled` or `declinedBy/declinedAt/remark`.

## Tests

`tests/portal-details-requests.test.mjs` (create and its refusals, readiness shape, apply, decline, transitions, secrets,
the controller, and the real `completeDetails` against a stand-in T009), `tests/portal-details-requests-ui.test.mjs`
(the tab in an in-memory DOM). The route table itself cannot load (missing `account-statement.controller.mjs`), so the
routes are tested through their handlers.
