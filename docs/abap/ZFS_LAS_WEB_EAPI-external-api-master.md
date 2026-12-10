# ZFS_LAS_WEB_EAPI: the external API master (SAP objects)

Addresses LAS calls that are **not** SAP OData: TPI (identity checks, pledging), FSDB market prices, the shared
services (e-mail, WhatsApp, e-mail verification), the customer portal. The OData addresses stay in
`ZFS_LAS_WEB_URLM` (docs/abap/ZFS_LAS_WEB_URLM-url-master.md). Both are read through the connector of
`SAP_CONNECTION_MODE` (direct, relay or bridge), so the bridge handles them like any other SAP read.

Created 2026-12-10, package `ZFS_LAS_2026`, transport `DS4K906954`.

| Object | Type | State |
|---|---|---|
| ZFS_LAS_WEB_EAPI | Table | Active |
| ZFS_R_LASEAPITP | Root view entity | Active |
| ZFS_C_LASEAPITP | Projection view entity | Active |
| ZFS_R_LASEAPITP, ZFS_C_LASEAPITP | Behavior definitions (managed root without `strict`, projection) | Active, warning "should be flagged strict" only |
| ZFS_SD_LASEAPI | Service definition, exposes `ZFS_C_LASEAPITP` as `LasExtApi` | Active |
| ZFS_SB_LASEAPI_O4 | Service binding, OData V4 - Web API | Active; **publish in `/IWFND/V4_ADMIN`** (ADT may not publish in client 100); service group = binding name |

## Table

| Field | Type | Meaning |
|---|---|---|
| client | MANDT | key |
| grp | CHAR 12 | key: TPI, MARKET, SHARED, PORTAL |
| api_key | CHAR 40 | key: the variable name the application asks for (PAN, GSTIN, FSDB, SHARED_SERVICES ...) |
| url | STRING | the full address |
| timeout_ms | INT4 | 0 = the application's default |
| active | abap_boolean | only active rows count |
| descr | CHAR 120 | what it is |
| created_by, created_at, last_changed_by, last_changed_at, local_last_changed_at | RAP log fields | |

Secrets never go in this table (keys stay in `.env` until they move to their own SAP store).
