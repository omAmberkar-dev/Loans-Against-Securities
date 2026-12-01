# Change-request queue on SAP: build, integrate, test

Status: **not built yet.** The LAS change-request queue still calls the portal at `/las/change-requests`, which the Customer Onboarding backend no longer serves (404). This guide replaces that call with a read from SAP.

Scope: a **read-only** CDS view and OData service over the existing change-request tables `ZFS_LAS_WEB_T044` (header) and `ZFS_LAS_WEB_T045` (values). Actions (approve, return, reject) are not part of this guide.

Rule: SAP writes are allowed only for the named LAS objects below, and each change must be listed before it is made. The objects in section 1 are the full list.

---

## 1. Objects to create (SAP, package `ZFS_LAS_2026`)

| # | Object | Type | Source |
|---|---|---|---|
| 1 | `ZFS_I_LASCHGREQ` | CDS view entity | section 1.1 |
| 2 | `ZFS_SD_LASCHGREQ` | Service definition | section 1.2 |
| 3 | `ZFS_SD_LASCHGREQ_O4` (or `_O2`) | Service binding, OData V4 (or V2) | section 1.3 |

Nothing else is created or changed. Tables `ZFS_LAS_WEB_T044`, `ZFS_LAS_WEB_T045` and number ranges `ZFS_LAS21`, `ZFS_LAS22` already exist and are not modified.

### 1.1 CDS view entity `ZFS_I_LASCHGREQ`

```abap
@AccessControl.authorizationCheck: #NOT_REQUIRED
@EndUserText.label: 'LAS customer change requests'
define view entity ZFS_I_LASCHGREQ
  as select from zfs_las_web_t044 as h
    left outer join zfs_las_web_t045 as v
      on v.change_req_id = h.change_req_id
{
  key h.change_req_id     as ChangeReqID,
  key cast( coalesce( v.field_key, '' ) as abap.char(40) ) as FieldKey,
      h.customer_id       as CustomerID,
      h.business_partner  as BusinessPartner,
      h.kind              as Kind,
      h.origin            as Origin,
      h.status            as Status,
      h.origin_status     as OriginStatus,
      h.requested_by_user as RequestedBy,
      h.requested_at      as RequestedAt,
      h.maker_user        as MakerUser,
      h.maker_at          as MakerAt,
      h.checker_user      as CheckerUser,
      h.checker_at        as CheckerAt,
      h.applied_at        as AppliedAt,
      h.customer_reason   as CustomerReason,
      v.t009_field        as T009Field,
      v.old_value         as OldValue,
      v.new_value         as NewValue
}
```

Key: `ChangeReqID` plus `FieldKey` (one row per changed field). A request with no values still appears once, with `FieldKey` empty.

Corrections to the first draft of this view (2026-11-30, checked against the T044/T045 definitions read from SAP, which match the field names used):
- The first draft declared only `ChangeReqID` as key, so two changed fields of one request would have been two rows with the same key. `FieldKey` is now part of the key. It comes from the outer-join side, so it is wrapped in `coalesce( … , '' )` and a `cast`: a request with no values gets an empty `FieldKey`, not a null key. If ADT refuses a key built from an expression, tell me the error text before changing it.
- The join no longer compares `client`: a view entity joins client-dependent tables on the session client by itself, and naming the client column is an error there.
- Service binding name and URL: this guide names the binding `ZFS_SD_LASCHGREQ_O4`; the other LAS bindings are `ZFS_SB_*_O4` (e.g. `ZFS_SB_LASRETURN_O4`). Either name works, but `config/sap-services.json` (service `lasChangeReq`) must carry the URL the binding shows after Publish. A binding made as Web API (UI off) serves under `/srvd_a2x/`, as the others do; the example URL in section 2 step 4 (`/srvd/`) is what a UI binding would show.

### 1.2 Service definition `ZFS_SD_LASCHGREQ`

```abap
@EndUserText.label: 'LAS change request service'
define service ZFS_SD_LASCHGREQ {
  expose ZFS_I_LASCHGREQ as LasChangeRequest;
}
```

### 1.3 Service binding

Create in ADT: right-click `ZFS_SD_LASCHGREQ` → New Service Binding → OData V4 (UI off), name `ZFS_SD_LASCHGREQ_O4`, activate. Use V2 if the LAS OData client in `server/integrations/sap` already uses V2 for the other LAS services. Check first, and match it.

---

## 2. Build (in ADT)

1. Create 1.1 in `ZFS_LAS_2026`, check, activate.
2. Create 1.2, check, activate.
3. Create 1.3, activate, then **Publish** the binding.
4. Note the service URL shown in the binding, e.g. `/sap/opu/odata4/sap/zfs_sd_laschgreq_o4/srvd/sap/zfs_sd_laschgreq/0001/`.

If activation fails, stop and send the error text. Do not change the tables.

---

## 3. Integrate (LAS repo)

Code points, from the current code:

- `server/integrations/portal.mjs`: `listChangeRequests(queue)` calls `/las/change-requests` on the portal. This is the call to replace.
- `server/controllers/portal.controller.mjs`: `getPortalChangeRequests` (route `GET /api/portal/change-requests`, `queue=maker|checker|all`) calls it. Keep the route and response shape so the frontend (`src/api/endpoints.js`, `getPortalChangeRequests`) does not change.
- `server/routes/index.mjs` line ~170: the route stays as it is.

Steps:

1. Add a SAP read in `server/integrations/sap/` (a new file, e.g. `change-requests.mjs`), using the same OData helper and client settings as the other `sap/*.mjs` files. Do not add a new HTTP client.
2. Query `LasChangeRequest` with `$filter` on `Status`, and group the rows by `ChangeReqID` into one object per request, with its `FieldKey` rows as `values`.
3. Map `queue`:
   - `maker`: status is `REQUESTED` (or `RETURNED`, per the maker's queue rule).
   - `checker`: status is `FORWARDED`.
   - `all`: every open status.
   Confirm the mapping against the portal's old behaviour before switching. The portal's rules are in the Customer Onboarding `docs/no-db/SAP-SCHEMA-PLAN.md` §5.4 (T044 status values).
4. Switch `getPortalChangeRequests` to the SAP read when `PORTAL_PATH_SAP` is on (same switch as the other portal paths, `server/config.mjs` `sapPortalPath()`). Keep the portal call as the fallback while the switch is off.
5. Keep errors as they are: a SAP failure returns a 503 that says what to fix, not a 404.

Environment (LAS `.env`): no new keys. `PORTAL_PATH_SAP=on` turns the SAP path on for this queue. The SAP connection uses the same settings as the rest of LAS.

---

## 4. Test

Run in this order. Stop at the first failure.

### 4.1 SAP side (in ADT or a browser, once)

1. Open the service `$metadata` once. Check that `LasChangeRequest` and the properties in section 1.1 are listed.
2. Read `LasChangeRequest` with `$top=5`. Record the count.
   - If the response is **401**, stop. The SAP user may be locked. Do not retry with other passwords (see Rakshit's note on FS_DEV).
   - If the response is **empty**, T044 has no rows yet. That is valid. Continue to 4.3 with the empty case.

### 4.2 LAS unit check

Run only the test file for the new SAP read, not the whole suite:

```powershell
cd "C:\Users\FSL020 OM\OneDrive\Desktop\TL\Loans-Against-Securities"
node --test tests/<new-change-requests-test>.test.mjs
```

The test should mock the SAP response (no live call) and check: grouping by `ChangeReqID`, the `queue` mapping, and that a SAP error gives a 503.

### 4.3 Live check (LAS running, VPN on, SAP relay on localhost:3001)

1. Start LAS with `PORTAL_PATH_SAP=on`.
2. `GET /api/portal/change-requests?queue=all` (signed in as a reviewer). Expect 200 and a list. If T044 is empty, expect an empty list, not an error.
3. Open the Change Requests tab in the UI. Expect the same count as step 2 and no "Not found" message.
4. Check one request's old and new values against T045 (`ZFS_LAS_WEB_T045`, key `CHANGE_REQ_ID`).

### 4.4 Pass criteria

- 4.1 read returns 200.
- 4.2 tests pass.
- 4.3 the tab loads without the 404 error in the browser console.

Report which step failed and the exact text of the error.

---

## 5. Rollback

- SAP: delete the service binding, then the service definition, then the view entity (in that order). Nothing else was changed.
- LAS: turn `PORTAL_PATH_SAP` off. The portal fallback path is used again (it still returns 404 until the portal route exists, so the tab stays broken until the SAP path is on).

---

## 6. Open items

- The status-to-queue mapping in section 3.3 needs confirming against the portal rules.
- Actions (approve, return, reject) on change requests are not part of this guide. Rakshit's note lists cancel (T044/T046) as not built.
- Whether T044 has data is unknown. The first table read failed with a CSRF error, and no retry was made.
