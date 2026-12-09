# ZFS_LAS_WEB_URLM: the URL master (every address LAS calls)

**Requested by:** the business, 2026-12-10 (`docs/URL-CONFIG-IN-SAP.md`): every address LAS calls is a row here, read
from SAP, so an address changes in SAP with no change to the application.
**Built by:** LAS through ADT with the LAS logon (FS_DEV), 2026-12-10, transport **DS4K906954**, package `ZFS_LAS_2026`.
The name asked for, `ZFS_LAS_WEB_URL_MASTER`, was refused by SAP (a transparent table name is at most 16 characters).

| Object | Type | State |
|---|---|---|
| ZFS_LAS_WEB_URLM | Table | Active |
| ZFS_R_LASURLMASTERTP | CDS root view entity | Active |
| ZFS_C_LASURLMASTERTP | CDS projection (transactional_query) | Active |
| ZFS_R_LASURLMASTERTP / ZFS_C_LASURLMASTERTP | Behavior definitions, managed, create/update/delete | Active (not `strict`: no implementation class is needed; SAP warns that it "should be flagged as strict") |
| ZFS_SD_LASURLMASTER | Service definition, exposes `LasUrlMaster` | Active |
| ZFS_SB_LASURLMASTER_O4 | Service binding, OData V4 - Web API | Active and **published** 2026-12-10 in `/IWFND/V4_ADMIN` (ADT may not publish in client 100, a customizing client); service group ZFS_SB_LASURLMASTER_O4. Seeded with 55 rows by `scripts/seed-url-master.mjs` |

URL: `/sap/opu/odata4/sap/zfs_sb_lasurlmaster_o4/srvd_a2x/sap/zfs_sd_lasurlmaster/0001/LasUrlMaster`
(service `lasUrlConfig` in `config/sap-services.json`).

## Table (as built)

```
@EndUserText.label : 'LAS URL master (addresses LAS calls)'
@AbapCatalog.enhancement.category : #NOT_EXTENSIBLE
@AbapCatalog.tableCategory : #TRANSPARENT
@AbapCatalog.deliveryClass : #A
@AbapCatalog.dataMaintenance : #RESTRICTED
define table zfs_las_web_urlm {
  key client            : mandt not null;
  key grp               : abap.char(12) not null;    " SAP, TPI, MARKET, SHARED, LINK
  key svc_key           : abap.char(40) not null;    " the key the code uses: lasDrawdown, PAN, FSDB, ...
  url                   : abap.string(0);
  sap_client            : abap.char(3);             " SAP group only
  tls_verify            : abap_boolean;
  timeout_ms            : abap.int4;                " 0 = the code's default
  active                : abap_boolean;             " blank rows are ignored
  descr                 : abap.char(120);
  created_by            : abp_creation_user;
  created_at            : abp_creation_tstmpl;
  last_changed_by       : abp_lastchange_user;
  last_changed_at       : abp_lastchange_tstmpl;
  local_last_changed_at : abp_locinst_lastchange_tstmpl;
}
```

The managed behavior fills the audit fields itself (`@Semantics.user.createdBy` and friends on the root view).
No secret is ever stored here: passwords and keys stay in the environment.

## Root behavior definition (as built)

```
managed;

define behavior for ZFS_R_LASURLMASTERTP alias LasUrlMaster
persistent table zfs_las_web_urlm
lock master
etag master local_last_changed_at
{
  create;
  update;
  delete;

  field ( mandatory : create, readonly : update ) grp, svc_key;
  field ( mandatory ) url;
  field ( readonly ) created_by, created_at, last_changed_by, last_changed_at, local_last_changed_at;
}
```

## Removed

`ZFS_LAS_URL_MSTR` (table, inactive, empty, no source) was created by an interrupted attempt with an earlier name
and deleted the same day (2026-12-10, on DS4K906954, with the user's approval).
