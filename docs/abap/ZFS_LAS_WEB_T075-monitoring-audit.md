# ZFS_LAS_WEB_T075 — monitoring audit (created 2026-12-04)

Package ZFS_LAS_2026, transport DS4K906954 (with T004: release together).

| Object | |
|---|---|
| `ZFS_LAS_WEB_T075` | table: `audit_id` (key, char 40), `event_at`, `actor`, `process_kind` (COLLATERAL / LIMIT), `action`, `entity_type`, `entity_key`, `check_date`, `prior_dates`, `outcome`, `run_id`, `detail` (string), `local_last_changed_at`; every field labelled |
| `ZFS_R_LASMONAUDIT` | root view entity over T075 |
| `ZFS_R_LASMONAUDIT` (BDEF) | managed, **create only** (no update, no delete) |
| `ZFS_SD_LASMON` | `expose ZFS_R_LASMONAUDIT as LasMonAudit` (binding ZFS_SB_LASMON_O4) |

Purpose: the trail of collateral and limit monitoring decisions. It will also hold the planned shortfall rule (mail only when the shortfall
held on the two previous EOD days, rates from FSDB): each check records the dates looked at, the outcome, and why a mail was sent or skipped.
The 53 entries of data/collateral-monitoring.json's `audit` are copied here (process_kind COLLATERAL) when collateral monitoring moves.
