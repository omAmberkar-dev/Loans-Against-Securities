# URLs in a SAP table (human, 2026-12-10)

Goal: every address LAS calls is a row in a SAP table, read from SAP, so an address changes in SAP and the
application needs no other change (no JSON edit, no `.env` edit, no redeploy). Status: **decisions taken 2026-12-10** (section 5);
the table is created in SAP as listed in section 3, then the application is switched (section 4). AGENTS.md applies: the data lives on SAP.

## 1. Where the URLs are today

| # | Group | Where it is set today | Count |
|---|---|---|---|
| A | SAP OData services (`bp`, `lasSanc`, `lasDrawdown`, `trmFlowPost`, ...) | `config/sap-services.json` `services.<key>.base` (all on `https://vhnlqds4ap01.sap.niififl.in:44300`), plus `client`, `tlsVerify`, `timeoutMs`, `auth` | 45 |
| B | TPI / identity verification (PAN, GSTIN, Aadhaar, demat, pledging, unpledge, bank account, Udyam) | `config/verification-services.json` (two Azure hosts) | 8 |
| C | Market prices (FSDB rates) | `config/market-data-services.json` `url` | 1 |
| D | Shared services and PIN-code lookup | `server/config.mjs` `SHARED_SERVICES_URL` (default `https://fs-quad-shared.azurewebsites.net`); `server/integrations/shared-services.mjs` `PINCODE_URL` | 2 |
| E | Customer portal (stays for now) | `.env` `PORTAL_API_URL` (default `http://127.0.0.1:5000`) | 1 |
| F | Links and origins | `.env` `APP_URL`; `.env` `ALLOWED_ORIGINS` and the static site origin in `server/middleware/cors.mjs` | 2 to 3 |
| G | The way to SAP itself | `.env` `SAP_RELAY_URL` (relay mode), `SAP_BRIDGE_URL` (bridge mode) | 2 |
| H | The screens' backend | `src/api/base.js` `HOSTED_API` (and `VITE_API_BASE`) | 1 |

## 2. What cannot move into SAP (and why)

- **The first call.** To read the table the backend must already reach SAP: the SAP address (`lasUrlConfig`
  below), the technical user, and how it gets there (`SAP_CONNECTION_MODE`, relay or bridge address, group G).
  These stay in `.env` / the registry. They are the only addresses left outside SAP.
- **Passwords and keys.** `SAP_DS4_100_NIIF_PASSWORD`, SMTP, portal and integration keys stay in the environment.
  The table holds addresses and non-secret call settings only, never a secret.
- **Group H** (the screens' backend address). The static screens must know the backend before they can ask it
  anything, so this one cannot come from SAP through the backend.

So moved: groups A, B, C, D (shared services only), F. Not moved: G (bootstrap), H, E (portal, for now), the PIN-code directory (for now) and every secret.

## 3. The SAP table (to be created on the SAP side)

Table **`ZFS_LAS_WEB_URLM`** (human, 2026-12-10; `ZFS_LAS_WEB_URL_MASTER` was refused: a transparent table name is at most 16 characters), package `ZFS_LAS_2026`, created by LAS through ADT with the
LAS logon. Exposed as OData V4: CDS root `ZFS_R_LASURLMASTERTP`, projection `ZFS_C_LASURLMASTERTP`, behavior
definitions (external key; create/update/delete so administrators can enter rows), service definition
`ZFS_SD_LASURLMASTER`, binding `ZFS_SB_LASURLMASTER_O4`, entity set `LasUrlMaster`.

| Field | Type | Meaning |
|---|---|---|
| `Grp` (key) | CHAR 12 | `SAP`, `TPI`, `MARKET`, `SHARED`, `PORTAL`, `LINK` |
| `SvcKey` (key) | CHAR 40 | the name the code already uses: `lasDrawdown`, `PAN`, `GSTIN`, `FSDB`, `PINCODE`, `PORTAL_API`, ... |
| `Url` | STRING (up to 1024) | the address |
| `Client` | CHAR 3 | SAP client, `SAP` group only |
| `TlsVerify` | CHAR 1 | `X` = verify certificate |
| `TimeoutMs` | INT4 | call timeout, 0 = the code's default |
| `Active` | CHAR 1 | `X` = in use; a blank row is ignored |
| `Descr` | CHAR 120 | what it is |
| `CreatedBy/On`, `ChangedBy/On` | standard | audit |

Seeding: one script reads the three JSON files and `.env` defaults and prints the rows to enter (or the
OData POSTs), so the first values equal today's.

## 4. How the application reads it

- **`lasUrlConfig`**: one entry that stays in `config/sap-services.json` (its address is the bootstrap).
- **`server/integrations/url-config.mjs`** (new): at start, and again when the **Reload addresses** button
  (Settings, checker/admin) or `POST /api/sap/url-config/reload` is used, reads `LasUrlMaster` and keeps the rows in memory only (no file, no database:
  AGENTS.md). `urlOf(group, key)` answers from it.
- **Consumers switched to `urlOf`** (the only code change, once):
  `server/integrations/sap/client.mjs` (`loadServices` overlays `base`, `client`, `tlsVerify`, `timeoutMs` per
  service from the SAP rows), `identity-verification.mjs`, `fsdb-rates.mjs`, `shared-services.mjs`,
  `server/config.mjs` (shared services, `APP_URL`), `cors.mjs` allowed origins.
- **SAP only** (human, 2026-12-10): no address comes from the JSON files or `.env` any more except the bootstrap
  (group G, `lasUrlConfig`). A key with no row is refused in words naming the key (`No address for TPI PAN in
  ZFS_LAS_WEB_URLM`), never guessed. So the table must be filled (seed script) before the switch.
- **If SAP cannot be read at a reload**, the rows already read stay in use and the failure is said; at start with
  no rows at all, the calls that need an address are refused until a reload succeeds.
- **Settings screen**: `GET /api/sap/connection` already shows the mode; it will also show where each address
  came from (SAP row or fallback), never a secret.

## 5. Decisions (human, 2026-12-10)

1. Table `ZFS_LAS_WEB_URLM`, created by LAS in SAP (package `ZFS_LAS_2026`), after its change list is approved.
2. No environment key: one set of rows.
3. Read at start, and on a **Reload addresses** button. No timer.
4. SAP only: no file/`.env` fallback (except the bootstrap).
5. `PINCODE_URL` (India Post) and the portal address do **not** move for now (stay as they are).

## Update 2026-12-10: two tables

The external services (TPI, FSDB, shared services) moved to their own table, **ZFS_LAS_WEB_EAPI** (service
ZFS_SD_LASEAPI, entity set LasExtApi, key grp + api_key; docs/abap/ZFS_LAS_WEB_EAPI-external-api-master.md).
ZFS_LAS_WEB_URLM keeps the SAP OData addresses (group SAP) and the links (group LINK). Both are read through the
connector of SAP_CONNECTION_MODE, so in bridge mode the bridge reads them too. The addresses of both tables are the
only bootstraps left in config/sap-services.json (lasUrlConfig, lasExtApi), with the SAP host in .env for now. A
failed read is retried with a growing wait (5 s doubling to 5 min) and the screens say the connection is not
established.
