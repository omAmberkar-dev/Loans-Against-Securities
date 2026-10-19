# ZFS_SD_LASWEB (customer requests, LasWebTP): Demat Account Details

**Status: done 2026-10-19.** The SAP team added the columns without the CamelCase aliases below:
`$metadata` declares `demat_id`, `dp_id`, `bo_id`, `depository` (and `status`, CHAR 2), and LAS writes
those names (`DEMAT_COLUMNS`). The proposal is kept below for the record.

**Was: proposed, not compiled or activated.** LAS cannot reach the SAP development
system's ABAP editor; an ABAP developer adds these to the customer request table behind
`LasWebTP` and to its CDS views and behavior definition, then activates and tests them.

The Request customer account form (Customer onboarding → New customer, Customer step, after the customer information) has a
**Demat Account Details** section since 2026-10-16. `LasWebTP` has no property for any of
its fields, so LAS does not write them yet (`DEMAT_COLUMNS` in
`server/integrations/sap/customer-requests.mjs`): SAP refuses a whole row that names a
property it does not have. Until the columns exist a request reaches SAP without its demat
details, as it does without its CIN.

## What changes, and why

| # | Change | Why |
|---|--------|-----|
| 1 | Four columns on the customer request table, all `NOT NULL` with initial value, like the others | Keep the form's Demat ID, DP ID, BO ID and Depository with the request |
| 2 | The same four in the interface view, the projection view `ZFS_C_LASWEBTP` and the service `ZFS_SD_LASWEB` | So `$metadata` declares them and POST / GET carry them |
| 3 | The four in the behavior definition's `mapping for` the table, and none of them `readonly` | The maker's Send request writes them on create |

All four are optional on the form: a blank is sent as an empty string, never left out.

| Property (OData) | Column (suggested) | Type | Length | What LAS sends |
|---|---|---|---|---|
| `DematId` | `DEMAT_ID` | CHAR | 16 | The Demat ID: 8–16 letters or digits, capitals, no spaces |
| `DpId` | `DP_ID` | CHAR | 8 | NSDL: `IN` + 6 digits (`IN300214`); CDSL: 8 digits (`12081600`) |
| `BoId` | `BO_ID` | CHAR | 16 | NSDL: DP ID + 8-digit client ID (`IN30021412345678`); CDSL: 16 digits |
| `Depository` | `DEPOSITORY` | CHAR | 4 | `CDSL` or `NSDL` (a domain with these two fixed values is welcome; LAS sends the text) |

LAS checks these formats before sending (`server/services/vendor-request-rules.mjs`), and a
value longer than its column is refused by name, never cut (`DEMAT_LIMITS`). Ask LAS before
choosing other names or lengths: they must match `DEMAT_COLUMNS` and `DEMAT_LIMITS`.

## Table

```abap
  demat_id   : abap.char(16) not null;
  dp_id      : abap.char(8)  not null;
  bo_id      : abap.char(16) not null;
  depository : abap.char(4)  not null;
```

## Interface and projection views

```abap
      demat_id   as DematId,
      dp_id      as DpId,
      bo_id      as BoId,
      depository as Depository,
```

and in `ZFS_C_LASWEBTP`:

```abap
      DematId,
      DpId,
      BoId,
      Depository,
```

## Behavior definition

```abap
  mapping for <customer request table>
  {
    ...
    DematId    = demat_id;
    DpId       = dp_id;
    BoId       = bo_id;
    Depository = depository;
  }
```

## LAS, once SAP has them

1. Check that `$metadata` of `ZFS_SD_LASWEB` lists `DematId`, `DpId`, `BoId` and `Depository`
   on `LasWebTP` with the lengths above.
2. Set `"dematColumns": true` under `requestCodes` in `config/sap-customer-fields.json`.

Nothing else changes in LAS: a row is already read for the four (blank while SAP does not
return them), so the checker's customer record shows them.
