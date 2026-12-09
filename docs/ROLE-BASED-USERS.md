# Role-based LAS users — design and blast radius

Status: steps 1–2 built and merged (d8a8d6a: users table ZFS_LAS_WEB_USR, sign-in against SAP, seed). Step 3 redesigned 2026-12-09 on the SAP roles-and-authorizations model (below); built 2026-12-09 except the superuser's four-eyes override and the audit export (see Build order).

## Authorization model (step 3, user 2026-12-09)

Modelled on SAP PFCG roles and authorization objects.

| SAP | LAS |
|---|---|
| Authorization object | **Area**: customer, customerRequest, proposal, drawdown, receipt, refund, prepayment, sale, closure, collateral, reports, tableLayout, userAdmin, roleAdmin, audit, session |
| `ACTVT` field | **Activity**: display, create, edit, submit, approve, reject, return, reverse, export, login |
| Single role | A role = whitelist of area × activity grants (ZFS_LAS_RL_AUTH) |
| Composite role | A role that contains other roles |
| `AGR_USERS` | User ↔ role assignment with valid from / valid to; one user holds many roles |
| `SAP_ALL` | Role `SUPERUSER` with grant `*` / `*` |

- **Whitelisting.** A user's access is the union of the grants of every currently valid role they hold, composite roles expanded. Anything not granted is denied. Each page, card and button names the grant it needs and is **hidden** when the user lacks it; the backend refuses it as well.
- **The area × activity catalog lives in code** (`src/utils/authorizations.js`, shared by the server and the screens; `server/services/authorizations.mjs` adds sign-in resolution); admins compose roles from it. Grants for an area or activity outside the catalog are refused.
- **Composite roles** may nest; saving a role that would contain itself (directly or through children) is refused.
- **No segregation-of-duties conflict rules.** Roles are never flagged as conflicting.
- **Four-eyes on each item stays**: whoever raised or last edited an item may not approve or reject it. A user holding the `*` / `*` grant may override this only by entering a reason, which is stored in the item's history and appears in the audit export.
- **Sign-in is a grant** (`session` / `login`). The `SYSTEM` role holds only the activities background jobs need and no `session` / `login`, so the system user cannot sign in.
- **Org levels** (company code per grant): later, when a second company code goes live.

## Roles seeded

Seeded from today's `server/services/permissions.mjs`.

| Role | Grants |
|---|---|
| MAKER | session/login, display on every business area, create/edit/submit/return (to customer) on business areas |
| CHECKER | session/login, display on every business area, approve/reject/return/reverse |
| ADMIN | session/login, userAdmin and roleAdmin (display/create/edit), tableLayout/edit, display everywhere |
| AUDIT | session/login, display on every area, audit/export |
| SYSTEM | the activities background jobs perform; no login |
| SUPERUSER | `*` / `*` |

Seed users keep their current access: ananya.ops → MAKER, vikram.fin → CHECKER, rohan.it → ADMIN + SUPERUSER, priya.audits → AUDIT, system → SYSTEM.

Customer-portal actions are stamped with a separate `customer` actor (customer code), not an LAS role.

## Decisions (user, 2026-12-09)

| Question | Answer |
|---|---|
| `operations` approver | Dropped. Checker's approval is final. |
| Roles per user | Many, with validity dates. |
| Grant grain | Area × activity. |
| Composite roles | Yes. |
| Conflict (SoD) rules | None. |
| Superuser | Wildcard role `SUPERUSER`; may bypass four-eyes with a logged reason. |
| System account | A normal role without the sign-in grant. |
| Company-code org levels | Later. |
| Deleting a user | Deactivates (active = false). |
| Admin changes | Apply directly, no second-admin sign-off. Admin cannot change their own roles or deactivate themselves; at least one active holder of userAdmin/edit must remain. |
| Audit export | History CSV, filtered by date range and process. |

## SAP tables

All have `mandt` first and created/changed by, date, time last. Read and written only by the backend.

1. **ZFS_LAS_WEB_USR** (built): user_id, uname, email_id, salt, hash, department, designation, phone_number, active. Its `role` column is retired once role assignments exist.
2. **ZFS_LAS_ROLE**: role_id (`agr_name`, key), description (`agr_title`), composite, active.
3. **ZFS_LAS_RL_AUTH**: role_id (`agr_name`), area, activity (all key).
4. **ZFS_LAS_RL_COMP**: role_id (`agr_name_c`), child_role_id (`agr_name`) (both key).
5. **ZFS_LAS_USR_ROLE**: user_id, role_id (key), valid_from (`agr_fdate`), valid_to (`agr_tdate`).

Standard PFCG data elements where they fit (AGR_NAME, AGR_NAME_C, AGR_TITLE, AGR_FDATE, AGR_TDATE); custom ZFS_LAS_AUTH_AREA (CHAR 30) and ZFS_LAS_AUTH_ACTVT (CHAR 20). One OData V4 service, ZFS_SD_LASROLE / binding ZFS_SB_LASROLE_O4 (entity sets LasRole, LasRoleAuth, LasRoleComp, LasUserRole), transport DS4K907696.

## Blast radius

| Area | Change | Files |
|---|---|---|
| Login and sessions | Token carries user_id; access resolved from SAP roles at sign-in; `/api/me` returns name, roles and grants. | services/auth.mjs, controllers/auth.controller.mjs, workspace/sessions.mjs, middleware/auth.mjs |
| Permissions | `permissions.mjs` command keys map to area × activity; checks go through the user's grants. | services/permissions.mjs, services/authorizations.mjs (new) |
| Four-eyes | Compares user_id; superuser override with reason. | 12 files |
| Attribution | Every actor stamp becomes user_id; history tables gain a role column. | ~60 files |
| Frontend | Grant-gated pages, cards and buttons; real name in navbar; admin pages for users and roles; audit export. | ~24 files plus new pages |
| Seed | scripts/seed-users.mjs and scripts/seed-roles.mjs via sapRequest. | |

## Build order

1. Done: role constants, session token, system/customer actors, four-eyes on user_id, drop ops approval.
2. Done: users table + service, login against SAP, seed script.
3. Built: role tables and service, authorization catalog, sign-in resolution, `can()` on the server, grant-gated sidebar and flags, Users & roles page, seed-roles script.
   Deferred: the superuser's four-eyes override with a logged reason (needs an SAP override log table) and the audit history export (the workspace audit trail has no SAP service yet); both move to step 4 with the history role columns.
4. Attribution columns on history tables, frontend role display, tests.
