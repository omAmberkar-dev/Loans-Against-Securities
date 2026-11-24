# Customer requests: legal entity type, key individuals and the document holder

**Status: proposed 2026-11-24, code written, not compiled or activated.** Direction (human, 2026-11-24): SAP is the only
database for these; LAS keeps no copy. Claude has no write access to SAP, so an ABAP developer creates the objects below in ADT,
activates and tests them, and tells LAS; LAS then reads `$metadata` and builds its client against what is really there. Source:
`docs/KEY-INDIVIDUALS-GUIDE.md` (the feature), `docs/KEY-INDIVIDUALS-PLAN.md` (the tracker). Same shape as
`ZFS_SD_LASWEB-demat-fields.md` and `ZFS_LAS_WEB_T019-sale-request.md`: ask LAS before choosing other names or lengths; they must
match what LAS writes.

## What changes, and why

| # | Change | Why |
|---|--------|-----|
| 1 | `legal_entity_type` on the customer request table `ZFS_LAS_WEB_T009` (service `ZFS_SD_LASWEB`, entity set `LasWebTP`) | The legal entity type decides who the key individuals are (Partner, Director, Co-Parcener, Trustee) and which documents are asked for |
| 2 | A new table `ZFS_LAS_WEB_T023` (confirm the number is free) with its views, behavior, class, service `ZFS_SD_LASKEYIND` and binding `ZAPI_FS_LAS_WEB_T023_O4`, entity set `LasKeyIndividual` | The people behind a firm, company, HUF or trust, each with a verified PAN |
| 3 | `holder` and `doc_type_id` on the document link table `ZFS_LAS_WEB_T017` (service `ZAPI_FS_LAS_WEB_T017_O4`, entity set `LasCustomerDocument`) | Who a document is about, and which document it is when SAP's type is the catch-all D06 |
| 4 | (Optional) more DMS types in category C67 | Only if SAP should tell the document types apart itself |

Every new column is `NOT NULL` with an initial value, so every existing row reads as blank and nothing needs a backfill.
Create everything in one package and one transport. Order: 1 and 3 (small), then 2, then test (section 5).

---

## 1. `ZFS_LAS_WEB_T009` (`LasWebTP`): the legal entity type

**Done by the SAP team, read 2026-11-24:** `$metadata` of `ZFS_SD_LASWEB` declares **`LegalEntityType`** (Edm.String, MaxLength 30) on `LasWebTPType`. LAS writes that name and that length (the table below shows the first proposal: `legal_entity_type`, 24; what SAP built counts).

| Property (OData) | Column | Type | Length | What LAS sends |
|---|---|---|---|---|
| `legal_entity_type` | `legal_entity_type` | CHAR | 24 | `Sole proprietorship`, `Partnership`, `LLP`, `Private limited company`, `Public limited company`, `HUF`, `Trust`, `Other`; blank for an Individual |

The lower-case property spelling is the one `$metadata` already uses for `demat_id` and `dp_id`. The longest value is 23 characters.
The names of the existing T009 objects are not in the LAS repo (only the projection `ZFS_C_LASWEBTP` and the service
`ZFS_SD_LASWEB`): add the lines below to each of them, in the same place as the demat fields.

**Table** (append after the last field, before the closing brace):

```abap
  legal_entity_type : abap.char(24) not null;
```

**Interface view** (the one the projection `ZFS_C_LASWEBTP` reads), next to `demat_id as DematId`:

```abap
      legal_entity_type as legal_entity_type,
```

**Projection `ZFS_C_LASWEBTP`**, in the field list:

```abap
      legal_entity_type,
```

**Behavior definition of the interface view**, in `mapping for zfs_las_web_t009` (not `readonly`):

```abap
    legal_entity_type = legal_entity_type;
```

The projection behavior definition needs no change. The service `ZFS_SD_LASWEB` exposes the projection already.

---

## 2. `ZFS_LAS_WEB_T023`: the key individuals

Objects:

| Object | Type | Purpose |
|---|---|---|
| `ZFS_LAS_WEB_T023` | Table | One row per person, key `request_id` + `row_no` |
| `ZFS_R_LASKEYINDTP` | CDS root view entity | Interface view |
| `ZFS_C_LASKEYINDTP` | CDS projection | What the service exposes |
| `ZFS_R_LASKEYINDTP` (BDEF) / `ZFS_C_LASKEYINDTP` (BDEF) | Behavior definitions | Managed, client-given keys |
| `ZBP_FS_LASKEYINDTP` | Class | Format checks and the audit fields |
| `ZFS_SD_LASKEYIND` | Service definition | Exposes `LasKeyIndividual` |
| `ZAPI_FS_LAS_WEB_T023_O4` | Service binding | OData V4 - Web API |

### 2a. Table (*New → Database Table*, then replace the source)

```abap
@EndUserText.label : 'LAS key individuals of a customer request'
@AbapCatalog.enhancement.category : #NOT_EXTENSIBLE
@AbapCatalog.tableCategory : #TRANSPARENT
@AbapCatalog.deliveryClass : #A
@AbapCatalog.dataMaintenance : #RESTRICTED
define table zfs_las_web_t023 {
  key client            : abap.clnt not null;
  key request_id        : abap.char(10) not null;   // the T009 request, as T017's RequestID
  key row_no            : abap.numc(2) not null;    // 01, 02, ...: the order entered
  pan                   : abap.char(10) not null;
  person_name           : abap.char(100) not null;
  aadhaar               : abap.char(20) not null;   // the masked form only: XXXX XXXX 1234
  mobile                : abap.char(16) not null;   // +91 and ten digits
  address_line1         : abap.char(100) not null;
  address_line2         : abap.char(100) not null;
  address_line3         : abap.char(100) not null;
  district              : abap.char(60) not null;
  city                  : abap.char(60) not null;
  state_name            : abap.char(60) not null;
  pin_code              : abap.char(10) not null;
  pan_verified          : abap.char(1) not null;    // X or blank; written by LAS only
  pan_verified_date     : abap.dats;
  pan_verified_time     : abap.tims;
  created_by            : abap.char(12) not null;
  created_date          : abap.dats;
  created_time          : abap.tims;
  changed_by            : abap.char(12) not null;
  changed_date          : abap.dats;
  changed_time          : abap.tims;
  local_last_changed_at : timestampl;
}
```

Technical settings: data class APPL1, size category 0, no buffering.

### 2b. Interface view `ZFS_R_LASKEYINDTP`

```abap
@AccessControl.authorizationCheck: #NOT_REQUIRED
@EndUserText.label: 'LAS Key Individual'
define root view entity ZFS_R_LASKEYINDTP
  as select from zfs_las_web_t023
{
  key request_id            as RequestID,
  key row_no                as RowNo,
      pan                   as Pan,
      person_name           as PersonName,
      aadhaar               as Aadhaar,
      mobile                as Mobile,
      address_line1         as AddressLine1,
      address_line2         as AddressLine2,
      address_line3         as AddressLine3,
      district              as District,
      city                  as City,
      state_name            as StateName,
      pin_code              as PinCode,
      pan_verified          as PanVerified,
      pan_verified_date     as PanVerifiedDate,
      pan_verified_time     as PanVerifiedTime,
      created_by            as CreatedBy,
      created_date          as CreatedDate,
      created_time          as CreatedTime,
      changed_by            as ChangedBy,
      changed_date          as ChangedDate,
      changed_time          as ChangedTime,
      @Semantics.systemDateTime.localInstanceLastChangedAt: true
      local_last_changed_at as LocalLastChangedAt
}
```

### 2c. Projection `ZFS_C_LASKEYINDTP`

```abap
@AccessControl.authorizationCheck: #NOT_REQUIRED
@ObjectModel.semanticKey: [ 'RequestID', 'RowNo' ]
define root view entity ZFS_C_LASKEYINDTP
  provider contract transactional_query
  as projection on ZFS_R_LASKEYINDTP
{
  key RequestID,
  key RowNo,
      Pan, PersonName, Aadhaar, Mobile,
      AddressLine1, AddressLine2, AddressLine3,
      District, City, StateName, PinCode,
      PanVerified, PanVerifiedDate, PanVerifiedTime,
      CreatedBy, CreatedDate, CreatedTime,
      ChangedBy, ChangedDate, ChangedTime,
      LocalLastChangedAt
}
```

### 2d. Behavior definitions

`ZFS_R_LASKEYINDTP` (managed; the keys come from LAS, so no numbering):

```abap
managed implementation in class zbp_fs_laskeyindtp unique;
strict ( 2 );

define behavior for ZFS_R_LASKEYINDTP alias LasKeyIndividual
persistent table zfs_las_web_t023
lock master
authorization master ( global )
etag master LocalLastChangedAt
{
  create;
  update;
  delete;                                   // LAS replaces a list by deleting its rows by key

  field ( mandatory : create, readonly : update ) RequestID, RowNo;
  field ( readonly ) LocalLastChangedAt;     // the Created* and Changed* fields are written by LAS, as on T017 and T019

  validation checkFormat on save { create; update; field Pan, Aadhaar, Mobile, PinCode; }

  mapping for zfs_las_web_t023
  {
    RequestID = request_id;            RowNo = row_no;
    Pan = pan;                         PersonName = person_name;
    Aadhaar = aadhaar;                 Mobile = mobile;
    AddressLine1 = address_line1;      AddressLine2 = address_line2;   AddressLine3 = address_line3;
    District = district;               City = city;                    StateName = state_name;
    PinCode = pin_code;
    PanVerified = pan_verified;        PanVerifiedDate = pan_verified_date;   PanVerifiedTime = pan_verified_time;
    CreatedBy = created_by;            CreatedDate = created_date;     CreatedTime = created_time;
    ChangedBy = changed_by;            ChangedDate = changed_date;     ChangedTime = changed_time;
    LocalLastChangedAt = local_last_changed_at;
  }
}
```

`ZFS_C_LASKEYINDTP` (projection):

```abap
projection;
strict ( 2 );

define behavior for ZFS_C_LASKEYINDTP alias LasKeyIndividual
use etag
{
  use create;
  use update;
  use delete;
}
```

If the SAP team prefers the rows as a composition child of `LasWebTP` (so deleting a request removes them), say so: LAS then
reads and writes them as `LasWebTP(...)/_KeyIndividuals` and the OData paths change. Without it, LAS deletes the rows itself
before it deletes a request (a request is rejected or approved, never deleted in normal use).

### 2e. Class `ZBP_FS_LASKEYINDTP`

**Changed 2026-11-24 after a short dump** (`LCX_ABAP_BEHV_DETVAL_ERROR`): the first version had a `setAudit` determination that updated the entity it ran on, which RAP refused; it is removed, and the authorization is global as on T017. The format check is a safety net: LAS checks the same rules (`key-individuals-rules.mjs`) before it sends, and a blank is always accepted, because a draft saves half-filled.

```abap
CLASS lhc_laskeyindividual DEFINITION INHERITING FROM cl_abap_behavior_handler.
  PRIVATE SECTION.
    METHODS get_global_authorizations FOR GLOBAL AUTHORIZATION
      IMPORTING REQUEST requested_authorizations FOR LasKeyIndividual RESULT result.
    METHODS checkformat FOR VALIDATE ON SAVE
      IMPORTING keys FOR LasKeyIndividual~checkFormat.
ENDCLASS.

CLASS lhc_laskeyindividual IMPLEMENTATION.
  METHOD get_global_authorizations.
    " As T017 and the other LAS services: the technical user's authorizations decide.
  ENDMETHOD.

  " A value that is there must be well formed; a blank passes (a draft).
  METHOD checkformat.
    " ... as in the active class (PAN, masked Aadhaar, mobile, pin code; failed- and reported-laskeyindividual)
  ENDMETHOD.
ENDCLASS.
```

The full `checkformat` body is the active one in SAP (read it in ADT).

### 2f. Service definition and binding

```abap
@EndUserText.label: 'LAS Key Individuals'
define service ZFS_SD_LASKEYIND {
  expose ZFS_C_LASKEYINDTP as LasKeyIndividual;
}
```

Binding **ZAPI_FS_LAS_WEB_T023_O4**: type **OData V4 - Web API**, service definition `ZFS_SD_LASKEYIND`. Activate, then **Publish**
(local service endpoint). Check it in `/IWFND/V4_ADMIN` under the service group, and give the technical user (FS_DEV) the same
authorizations as the other LAS services (SU53 if the first call is refused). The URL then follows the others:
`/sap/opu/odata4/sap/zapi_fs_las_web_t023_o4/srvd_a2x/sap/zfs_sd_laskeyind/0001/`

---

## 3. `ZFS_LAS_WEB_T017` (`LasCustomerDocument`): the holder and the type id

**The real object names (read from SAP 2026-11-24):** table `ZFS_LAS_WEB_T017`; interface view `ZR_FS_LAS_WEB_T017`; projection `ZC_FS_LAS_WEB_T017`; behavior definitions `ZR_FS_LAS_WEB_T017` (managed, class `ZBP_FS_LAS_WEB_T017`) and `ZC_FS_LAS_WEB_T017`; service definition `ZAPI_FS_LAS_WEB_T017_O4`, which exposes `ZC_FS_LAS_WEB_T017 as LasCustomerDocument`. Four edits: the table, `ZR_FS_LAS_WEB_T017` (view), `ZC_FS_LAS_WEB_T017` (projection) and the mapping of the `ZR_FS_LAS_WEB_T017` behavior definition. The projection behavior definition, the service definition and the class need none.

Two columns, added like the T009 one: to the table, the interface view, the projection, the behavior definition's `mapping for`
(writable on POST and PATCH, not `readonly`). The existing views and the behavior of T017 are not in the LAS repo: add the lines
below next to `DocType` and `FileName`.

| Property | Column | Type | Length | Values |
|---|---|---|---|---|
| `Holder` | `holder` | CHAR | 20 | blank (the customer itself, banking and tax, and every row that exists today), `signatory`, or `ki:<PAN>` (pattern `^(signatory\|ki:[A-Z]{5}[0-9]{4}[A-Z])?$`) |
| `DocTypeId` | `doc_type_id` | CHAR | 64 | the shared document type id (`^[a-z][a-z0-9_]{0,63}$`: `pan`, `aadhaar`, `gstin`, `bank`, `cin`, `other`, `passport`, `partnership_deed`, ...); blank for every row that exists today |

**Table:**

```abap
  holder      : abap.char(20) not null;
  doc_type_id : abap.char(64) not null;
```

**Interface view:**

```abap
      holder      as Holder,
      doc_type_id as DocTypeId,
```

**Projection:**

```abap
      Holder,
      DocTypeId,
```

**Behavior definition, `mapping for zfs_las_web_t017`:**

```abap
    Holder = holder;
    DocTypeId = doc_type_id;
```

`DocType` stays SAP's DMS type (D01 to D06). A document of a type SAP has no code for is filed under D06 and carries its id in
`DocTypeId`, so LAS can tell a passport from a partnership deed. The key stays `RequestID` + `DocNumber`; "the same type and the same
holder" decides a replacement, which is LAS's rule (blank and `signatory` are one slot). A D06 may hold more than the three files it
holds today: LAS's own limit (`MULTI_FILE_TYPES`) is raised, SAP keeps none.

## 4. DMS category C67 (optional)

SAP has D01 PAN card, D02 Aadhaar card, D03 GST registration certificate, D04 Bank account proof, D05 CIN / certificate of
incorporation, D06 Other supporting documents. Because everything else is filed under D06 with its `DocTypeId`, **nothing is
required here**. If SAP should tell them apart, add one type per id from D07 and tell LAS; LAS keeps the id in `DocTypeId` either way.
The ids beyond the six (shared with the portal, labels in its `backend/portal/services/document_requirements.json`): `passport`,
`driving_licence`, `voter_id`, `signature_verification`, `udyam_certificate`, `shop_establishment_licence`, `partnership_deed`,
`registration_certificate`, `authority_letter`, `llp_resolution`, `memorandum_articles`, `board_resolution`, `huf_declaration`,
`huf_ca_letter`, `huf_authorisation_letter`, `huf_bank_statement`, `trust_deed`, `trust_resolution`, `field_investigation_report`.

The business partner (`API_BUSINESS_PARTNER`) has no node for these people and none is asked for. Recording the directors as business
partner relationships is a separate decision.

---

## 5. How LAS will call it (to test in the Gateway client, `/IWFND/GW_CLIENT`)

**Create two people of request `CR00000001`:**

```http
POST .../LasKeyIndividual
Content-Type: application/json
X-CSRF-Token: <fetched>

{ "RequestID": "CR00000001", "RowNo": "01", "Pan": "ABCPD1234E", "PersonName": "Asha Rao",
  "Aadhaar": "XXXX XXXX 1234", "Mobile": "+919876543210",
  "AddressLine1": "12 MG Road", "City": "Bengaluru", "StateName": "Karnataka", "PinCode": "560001",
  "PanVerified": "X", "PanVerifiedDate": "2026-11-24", "PanVerifiedTime": "11:05:00" }
```

Answer 201. A second POST with `"RowNo": "02"` and another PAN.

**Read a request's people:** `GET .../LasKeyIndividual?$filter=RequestID eq 'CR00000001'&$orderby=RowNo`.

**Replace the list (LAS):** `DELETE .../LasKeyIndividual(RequestID='CR00000001',RowNo='01')` with `If-Match`, then the new POSTs.

**Format refused:** `POST` with `"Pan": "ABC"` answers 400 with the message of `checkFormat`.

**Holder:** `PATCH .../LasCustomerDocument(RequestID='CR00000001',DocNumber='10000123')` with `If-Match` and
`{ "Holder": "ki:ABCPD1234E", "DocTypeId": "passport" }`, then a `GET` of it shows both.

**Legal entity type:** `PATCH .../LasWebTP('CR00000001')` with `If-Match` and `{ "legal_entity_type": "Partnership" }`.

## 6. Checklist

1. Section 1 (T009) and section 3 (T017): table, interface view, projection, behavior mapping; activate.
2. Section 2a to 2e (T023): table, views, behavior definitions, class; activate together.
3. Section 2f: service definition and binding, publish, authorize FS_DEV.
4. Test section 5 in `/IWFND/GW_CLIENT`.
5. Send LAS the three `$metadata` documents (`ZFS_SD_LASWEB`, `ZAPI_FS_LAS_WEB_T017_O4`, `ZAPI_FS_LAS_WEB_T023_O4`) and the new
   service URL; LAS adds the service (`lasKeyInd` in `config/sap-services.json`).

## 7. What LAS does once these exist (not started: it needs the live `$metadata`)

1. `customer-requests.mjs`: write and read `legal_entity_type` (`toRow`, `rowToRequest`), with the length check by name as for the demat fields.
2. A new client for `LasKeyIndividual` (like `customer-documents.mjs`): list by request, replace the whole list, delete with the request;
   the masked Aadhaar only; `PanVerified` set only from LAS's own signed proof, or from the portal's authenticated event by row position and the same PAN.
3. `customer-documents.mjs`: write and read `Holder` and `DocTypeId`; a replacement is the same type and the same holder; the checklist
   groups; "Invalid document holder" (400); the holder of an inbound portal document is resolved, never rejected (the guide's B6).
4. Accept `key_individuals`, `document_groups`, `holder` and `legal_entity_type` from the portal (additive, optional) before the portal sends them.
5. The form, validation and screens (the tracker's Stages 2, 4 and 6).
